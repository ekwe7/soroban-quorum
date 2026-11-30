import crypto from "node:crypto";
import { desc, sql } from "drizzle-orm";
import type { AuditEntityType } from "../../shared/types.js";
import { auditEvents } from "../../database/schema/index.js";
import type { QuorumDb } from "../../database/connection/index.js";

export const GENESIS_AUDIT_HASH = "0".repeat(64);
const AUDIT_CHAIN_LOCK_ID = 99887766;

export interface AuditEventRecord {
  id: string;
  seq: number;
  entityType: string;
  entityId: string;
  eventType: string;
  actor: string;
  payload: Record<string, unknown>;
  prevEventHash: string;
  eventHash: string;
  createdAt: Date;
}

function stableSortValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(stableSortValue);
  }
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      out[key] = stableSortValue((value as Record<string, unknown>)[key]);
    }
    return out;
  }
  return value;
}

export function computeAuditEventHash(params: {
  prevEventHash: string;
  entityType: string;
  entityId: string;
  eventType: string;
  actor: string;
  payload: Record<string, unknown>;
  createdAtIso: string;
}): string {
  const canonical = JSON.stringify({
    prevEventHash: params.prevEventHash,
    entityType: params.entityType,
    entityId: params.entityId,
    eventType: params.eventType,
    actor: params.actor,
    payload: stableSortValue(params.payload),
    createdAtIso: params.createdAtIso,
  });
  return crypto.createHash("sha256").update(canonical).digest("hex");
}

/**
 * Append an immutable hash-chained audit event inside an active Drizzle transaction.
 * Acquires a PostgreSQL transaction-scoped advisory lock to serialize `prevEventHash` reads.
 */
export async function appendAuditEvent(
  tx: Pick<QuorumDb, "select" | "insert" | "execute">,
  input: {
    entityType: AuditEntityType;
    entityId: string;
    eventType: string;
    actor: string;
    payload: Record<string, unknown>;
  },
): Promise<AuditEventRecord> {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(${AUDIT_CHAIN_LOCK_ID})`);

  const [latest] = await tx
    .select({ eventHash: auditEvents.eventHash })
    .from(auditEvents)
    .orderBy(desc(auditEvents.seq))
    .limit(1);

  const prevEventHash = latest?.eventHash ?? GENESIS_AUDIT_HASH;
  const now = new Date();
  const createdAtIso = now.toISOString();
  const id = crypto.randomUUID();
  const eventHash = computeAuditEventHash({
    prevEventHash,
    entityType: input.entityType,
    entityId: input.entityId,
    eventType: input.eventType,
    actor: input.actor,
    payload: input.payload,
    createdAtIso,
  });

  const [inserted] = await tx
    .insert(auditEvents)
    .values({
      id,
      entityType: input.entityType,
      entityId: input.entityId,
      eventType: input.eventType,
      actor: input.actor,
      payload: input.payload,
      prevEventHash,
      eventHash,
      createdAt: now,
    })
    .returning();

  return inserted;
}

export function verifyAuditChain(events: readonly AuditEventRecord[]): {
  valid: boolean;
  brokenAtSeq?: number;
  reason?: string;
} {
  const sorted = [...events].sort((a, b) => a.seq - b.seq);
  let expectedPrev = GENESIS_AUDIT_HASH;

  for (const ev of sorted) {
    if (ev.prevEventHash !== expectedPrev) {
      return {
        valid: false,
        brokenAtSeq: ev.seq,
        reason: `prevEventHash mismatch at seq ${ev.seq}`,
      };
    }
    const recomputed = computeAuditEventHash({
      prevEventHash: ev.prevEventHash,
      entityType: ev.entityType,
      entityId: ev.entityId,
      eventType: ev.eventType,
      actor: ev.actor,
      payload: ev.payload,
      createdAtIso:
        ev.createdAt instanceof Date
          ? ev.createdAt.toISOString()
          : new Date(ev.createdAt).toISOString(),
    });
    if (recomputed !== ev.eventHash) {
      return {
        valid: false,
        brokenAtSeq: ev.seq,
        reason: `eventHash mismatch at seq ${ev.seq}`,
      };
    }
    expectedPrev = ev.eventHash;
  }

  return { valid: true };
}
