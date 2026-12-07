import crypto from "node:crypto";
import { asc, desc, eq, gt, sql } from "drizzle-orm";
import type { AuditEntityType } from "../../shared/types.js";
import { auditCheckpoints, auditEvents } from "../../database/schema/index.js";
import type { QuorumDb } from "../../database/connection/index.js";

export const GENESIS_AUDIT_HASH = "0".repeat(64);
export const DEFAULT_AUDIT_VERIFY_BATCH_SIZE = 500;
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

export interface AuditChainVerificationResult {
  valid: boolean;
  brokenAtSeq?: number;
  reason?: string;
}

export function verifyAuditChain(
  events: readonly AuditEventRecord[],
  initialPrevEventHash: string = GENESIS_AUDIT_HASH,
): AuditChainVerificationResult {
  const sorted = [...events].sort((a, b) => a.seq - b.seq);
  let expectedPrev = initialPrevEventHash;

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

export interface BatchedAuditVerificationResult extends AuditChainVerificationResult {
  verifiedThroughSeq: number;
  lastVerifiedHash: string;
  batchesProcessed: number;
}

/**
 * Verifies `audit_events` in bounded cursor batches ordered by `seq ASC`,
 * preventing full-table memory loads while preserving strict sequential hash verification.
 */
export async function verifyAuditChainInBatches(
  db: Pick<QuorumDb, "select">,
  options: {
    startAfterSeq?: number;
    initialPrevEventHash?: string;
    batchSize?: number;
  } = {},
): Promise<BatchedAuditVerificationResult> {
  const batchSize = Math.max(1, options.batchSize ?? DEFAULT_AUDIT_VERIFY_BATCH_SIZE);
  let cursorSeq = options.startAfterSeq ?? 0;
  let expectedPrev = options.initialPrevEventHash ?? GENESIS_AUDIT_HASH;
  let batchesProcessed = 0;

  while (true) {
    const batch = await db
      .select()
      .from(auditEvents)
      .where(gt(auditEvents.seq, cursorSeq))
      .orderBy(asc(auditEvents.seq))
      .limit(batchSize);

    if (batch.length === 0) {
      break;
    }

    batchesProcessed += 1;
    const batchResult = verifyAuditChain(batch, expectedPrev);
    if (!batchResult.valid) {
      return {
        ...batchResult,
        verifiedThroughSeq: cursorSeq,
        lastVerifiedHash: expectedPrev,
        batchesProcessed,
      };
    }

    const lastEvent = batch[batch.length - 1];
    cursorSeq = lastEvent.seq;
    expectedPrev = lastEvent.eventHash;

    if (batch.length < batchSize) {
      break;
    }
  }

  return {
    valid: true,
    verifiedThroughSeq: cursorSeq,
    lastVerifiedHash: expectedPrev,
    batchesProcessed,
  };
}

/**
 * Verifies the audit chain from the latest verified checkpoint forward (or from genesis when
 * `fullVerify` is true or no checkpoint exists). Always re-validates the checkpoint anchor row
 * in `audit_events` so tampering or deletion at the checkpoint sequence cannot go undetected.
 */
export async function verifyAuditChainFromLatestCheckpoint(
  db: Pick<QuorumDb, "select">,
  options: {
    fullVerify?: boolean;
    batchSize?: number;
  } = {},
): Promise<BatchedAuditVerificationResult> {
  if (!options.fullVerify) {
    const [latestCheckpoint] = await db
      .select()
      .from(auditCheckpoints)
      .orderBy(desc(auditCheckpoints.checkpointSeq))
      .limit(1);

    if (latestCheckpoint) {
      const [anchorEvent] = await db
        .select({ seq: auditEvents.seq, eventHash: auditEvents.eventHash })
        .from(auditEvents)
        .where(eq(auditEvents.seq, latestCheckpoint.checkpointSeq))
        .limit(1);

      if (!anchorEvent || anchorEvent.eventHash !== latestCheckpoint.eventHash) {
        return {
          valid: false,
          brokenAtSeq: latestCheckpoint.checkpointSeq,
          reason: `checkpoint anchor mismatch at seq ${latestCheckpoint.checkpointSeq}`,
          verifiedThroughSeq: Math.max(0, latestCheckpoint.checkpointSeq - 1),
          lastVerifiedHash: GENESIS_AUDIT_HASH,
          batchesProcessed: 0,
        };
      }

      return verifyAuditChainInBatches(db, {
        startAfterSeq: latestCheckpoint.checkpointSeq,
        initialPrevEventHash: latestCheckpoint.eventHash,
        batchSize: options.batchSize,
      });
    }
  }

  return verifyAuditChainInBatches(db, {
    startAfterSeq: 0,
    initialPrevEventHash: GENESIS_AUDIT_HASH,
    batchSize: options.batchSize,
  });
}

/**
 * Verifies any uncheckpointed tail (or full chain if `fullVerify` is set) and persists a new
 * checkpoint row if new valid events were verified.
 */
export async function advanceAuditCheckpoint(
  db: Pick<QuorumDb, "select" | "insert">,
  options: {
    fullVerify?: boolean;
    batchSize?: number;
  } = {},
): Promise<BatchedAuditVerificationResult & { checkpointCreated: boolean }> {
  const verification = await verifyAuditChainFromLatestCheckpoint(db, options);
  if (!verification.valid || verification.verifiedThroughSeq === 0) {
    return { ...verification, checkpointCreated: false };
  }

  const [existing] = await db
    .select({ checkpointSeq: auditCheckpoints.checkpointSeq })
    .from(auditCheckpoints)
    .where(eq(auditCheckpoints.checkpointSeq, verification.verifiedThroughSeq))
    .limit(1);

  if (existing) {
    return { ...verification, checkpointCreated: false };
  }

  await db
    .insert(auditCheckpoints)
    .values({
      id: crypto.randomUUID(),
      checkpointSeq: verification.verifiedThroughSeq,
      eventHash: verification.lastVerifiedHash,
    })
    .onConflictDoNothing();

  return { ...verification, checkpointCreated: true };
}
