import crypto from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  GENESIS_AUDIT_HASH,
  computeAuditEventHash,
  verifyAuditChain,
  verifyAuditChainInBatches,
  type AuditEventRecord,
} from "../../src/modules/audit/index.js";

describe("@soroban-quorum/database audit hash chain", () => {
  function buildChain(): AuditEventRecord[] {
    const t1 = new Date("2026-11-30T12:00:00.000Z");
    const h1 = computeAuditEventHash({
      prevEventHash: GENESIS_AUDIT_HASH,
      entityType: "SIGNING_REQUEST",
      entityId: "req-1",
      eventType: "SIGNING_REQUEST_CREATED",
      actor: "initiator",
      payload: { requiredThreshold: 2 },
      createdAtIso: t1.toISOString(),
    });

    const t2 = new Date("2026-11-30T12:05:00.000Z");
    const h2 = computeAuditEventHash({
      prevEventHash: h1,
      entityType: "SIGNING_REQUEST",
      entityId: "req-1",
      eventType: "SIGNATURE_COLLECTED",
      actor: "ed25519:abc",
      payload: { signerType: "ED25519_EXTERNAL" },
      createdAtIso: t2.toISOString(),
    });

    return [
      {
        id: crypto.randomUUID(),
        seq: 1,
        entityType: "SIGNING_REQUEST",
        entityId: "req-1",
        eventType: "SIGNING_REQUEST_CREATED",
        actor: "initiator",
        payload: { requiredThreshold: 2 },
        prevEventHash: GENESIS_AUDIT_HASH,
        eventHash: h1,
        createdAt: t1,
      },
      {
        id: crypto.randomUUID(),
        seq: 2,
        entityType: "SIGNING_REQUEST",
        entityId: "req-1",
        eventType: "SIGNATURE_COLLECTED",
        actor: "ed25519:abc",
        payload: { signerType: "ED25519_EXTERNAL" },
        prevEventHash: h1,
        eventHash: h2,
        createdAt: t2,
      },
    ];
  }

  it("verifies valid hash chain and detects payload tampering", () => {
    const events = buildChain();
    expect(verifyAuditChain(events)).toEqual({ valid: true });

    const tampered = structuredClone(events);
    tampered[0].payload = { requiredThreshold: 1 };
    const result = verifyAuditChain(tampered);
    expect(result.valid).toBe(false);
    expect(result.brokenAtSeq).toBe(1);
  });

  it("supports checkpoint continuation and bounded multi-batch verification", async () => {
    const events = buildChain();
    // Verifying only tail [seq=2] starting from seq=1's hash succeeds
    expect(verifyAuditChain([events[1]], events[0].eventHash)).toEqual({ valid: true });

    // Simulate cursor-paginated DB select in verifyAuditChainInBatches with batchSize=1
    let selectCalls = 0;
    const mockDb = {
      select: () => ({
        from: () => ({
          where: () => ({
            orderBy: () => ({
              limit: async (limitCount: number) => {
                expect(limitCount).toBe(1);
                const row = events[selectCalls];
                selectCalls += 1;
                return row ? [row] : [];
              },
            }),
          }),
        }),
      }),
    };

    const result = await verifyAuditChainInBatches(mockDb as never, { batchSize: 1 });
    expect(result.valid).toBe(true);
    expect(result.verifiedThroughSeq).toBe(2);
    expect(result.lastVerifiedHash).toBe(events[1].eventHash);
    expect(result.batchesProcessed).toBe(2);
  });
});
