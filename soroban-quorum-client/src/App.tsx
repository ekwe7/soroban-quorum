import { useEffect, useState } from "react";
import { apiClient } from "./services/api";
import type {
  SigningRequestDetail,
  SigningRequestSummary,
  SmartAccountItem,
} from "./types/api";

export function App() {
  const [accounts, setAccounts] = useState<SmartAccountItem[]>([]);
  const [requests, setRequests] = useState<SigningRequestSummary[]>([]);
  const [selected, setSelected] = useState<SigningRequestDetail | null>(null);
  const [rpcLedger, setRpcLedger] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [contractId, setContractId] = useState("");
  const [label, setLabel] = useState("");
  const [feePayer, setFeePayer] = useState("");
  const [resimOutput, setResimOutput] = useState<string | null>(null);

  async function refresh() {
    setError(null);
    try {
      const [ready, accs, reqs] = await Promise.all([
        apiClient.getReady().catch(() => ({ status: "degraded", rpcLatestLedger: undefined })),
        apiClient.listSmartAccounts(),
        apiClient.listRequests(),
      ]);
      setRpcLedger(ready.rpcLatestLedger ?? null);
      setAccounts(accs.accounts);
      setRequests(reqs.requests);
      if (selected) {
        setSelected(await apiClient.getRequest(selected.id));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  useEffect(() => {
    void refresh();
  }, []);

  async function onRegisterAccount(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      await apiClient.registerSmartAccount({ contractId: contractId.trim(), label: label.trim() });
      setContractId("");
      setLabel("");
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  async function onSelectRequest(id: string) {
    setError(null);
    setResimOutput(null);
    try {
      setSelected(await apiClient.getRequest(id));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  async function onResimulate() {
    if (!selected || !feePayer.trim()) return;
    setError(null);
    try {
      const res = await apiClient.resimulate(selected.id, feePayer.trim());
      setResimOutput(
        `Re-simulated at ledger ${res.latestLedger} (minResourceFee=${res.minResourceFee})\nXDR:\n${res.assembledTransactionXdr}`,
      );
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }

  return (
    <div style={{ fontFamily: "system-ui, sans-serif", maxWidth: 1100, margin: "0 auto", padding: 24 }}>
      <header style={{ display: "flex", justifyContent: "space-between", alignItems: "center", borderBottom: "1px solid #ddd", paddingBottom: 12 }}>
        <div>
          <h1 style={{ margin: 0 }}>Soroban Quorum</h1>
          <small style={{ color: "#555" }}>
            Self-Hosted Async Co-Signing Console (Phase 1 — Zero Private-Key Custody)
          </small>
        </div>
        <div style={{ textAlign: "right" }}>
          <div>Latest RPC Ledger: {rpcLedger ?? "unavailable"}</div>
          <button onClick={() => void refresh()} style={{ marginTop: 6 }}>
            Refresh
          </button>
        </div>
      </header>

      {error && (
        <div style={{ background: "#fee2e2", color: "#991b1b", padding: 12, marginTop: 12, borderRadius: 6 }}>
          {error}
        </div>
      )}

      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 24, marginTop: 20 }}>
        <section>
          <h2>Registered Smart Accounts</h2>
          <form onSubmit={onRegisterAccount} style={{ display: "flex", gap: 8, marginBottom: 12 }}>
            <input
              placeholder="Contract ID (C...)"
              value={contractId}
              onChange={(e) => setContractId(e.target.value)}
              style={{ flex: 2, padding: 6 }}
            />
            <input
              placeholder="Label"
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              style={{ flex: 1, padding: 6 }}
            />
            <button type="submit">Register</button>
          </form>
          <ul style={{ listStyle: "none", padding: 0 }}>
            {accounts.map((acc) => (
              <li key={acc.id} style={{ border: "1px solid #e5e7eb", padding: 10, borderRadius: 6, marginBottom: 8 }}>
                <strong>{acc.label}</strong> ({acc.authDigestScheme})
                <div style={{ fontSize: 12, fontFamily: "monospace", color: "#444" }}>{acc.contractId}</div>
              </li>
            ))}
          </ul>
        </section>

        <section>
          <h2>Signing Requests</h2>
          <ul style={{ listStyle: "none", padding: 0 }}>
            {requests.map((req) => (
              <li
                key={req.id}
                onClick={() => void onSelectRequest(req.id)}
                style={{
                  border: selected?.id === req.id ? "2px solid #2563eb" : "1px solid #e5e7eb",
                  padding: 10,
                  borderRadius: 6,
                  marginBottom: 8,
                  cursor: "pointer",
                }}
              >
                <div style={{ display: "flex", justifyContent: "space-between" }}>
                  <strong>{req.title}</strong>
                  <span>{req.status}</span>
                </div>
                <div style={{ fontSize: 12, color: "#555" }}>
                  Signatures: {req.verifiedSignatureCount}/{req.requiredThreshold} | Expires Ledger: {req.minExpirationLedger}
                  {req.isWalletMutation ? " | MUTATION GUARD" : ""}
                </div>
              </li>
            ))}
          </ul>
        </section>
      </div>

      {selected && (
        <section style={{ marginTop: 24, borderTop: "1px solid #ddd", paddingTop: 16 }}>
          <h2>Request Detail: {selected.title}</h2>
          {selected.isWalletMutation && (
            <div style={{ background: "#fef3c7", color: "#92400e", padding: 10, borderRadius: 6, marginBottom: 12 }}>
              Warning: Invokes wallet mutation function(s): {selected.walletMutationFunctions.join(", ")}
            </div>
          )}
          <div style={{ fontFamily: "monospace", fontSize: 12, background: "#f8fafc", padding: 12, borderRadius: 6 }}>
            <div>Status: {selected.status} | Frozen Hash: {selected.frozenContextHash}</div>
            <div>Root Entry Digest: {selected.entries[0]?.authDigestHex}</div>
            <div>Invocation: {JSON.stringify(selected.invocationSummary)}</div>
          </div>

          <h3>Participants & Signatures ({selected.collectedSignatures.length}/{selected.requiredThreshold})</h3>
          <ul>
            {selected.participants.map((p) => {
              const signed = selected.collectedSignatures.find(
                (s) => s.signerFingerprint === p.signerFingerprint,
              );
              return (
                <li key={p.id}>
                  <code>{p.signerFingerprint}</code> ({p.label ?? p.signerType}) —{" "}
                  <strong>{signed ? `Verified @ ${signed.verifiedAt}` : "Pending"}</strong>
                </li>
              );
            })}
          </ul>

          <div style={{ display: "flex", gap: 8, marginTop: 12 }}>
            <input
              placeholder="Fee-payer G... address for re-simulation"
              value={feePayer}
              onChange={(e) => setFeePayer(e.target.value)}
              style={{ flex: 1, padding: 6 }}
            />
            <button onClick={() => void onResimulate()}>Re-simulate Outer Transaction</button>
          </div>
          {resimOutput && (
            <pre style={{ background: "#111827", color: "#e5e7eb", padding: 12, marginTop: 12, overflowX: "auto" }}>
              {resimOutput}
            </pre>
          )}
        </section>
      )}
    </div>
  );
}
