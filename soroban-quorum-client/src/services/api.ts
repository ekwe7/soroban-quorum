import type {
  SigningRequestDetail,
  SigningRequestSummary,
  SmartAccountItem,
} from "../types/api";

export type { SigningRequestDetail, SigningRequestSummary, SmartAccountItem };

const API_BASE =
  (import.meta as { env?: Record<string, string> }).env?.VITE_API_BASE_URL ??
  "http://localhost:3001";

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${API_BASE}${path}`, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      ...(init?.headers ?? {}),
    },
  });
  const body = await res.json();
  if (!res.ok) {
    throw new Error(body?.error?.message ?? `HTTP ${res.status}`);
  }
  return body as T;
}

export const apiClient = {
  getReady: () => request<{ status: string; rpcLatestLedger?: number }>("/ready"),
  listSmartAccounts: () => request<{ accounts: SmartAccountItem[] }>("/v1/smart-accounts"),
  registerSmartAccount: (payload: { contractId: string; label: string }) =>
    request<SmartAccountItem>("/v1/smart-accounts", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  listRequests: () => request<{ requests: SigningRequestSummary[] }>("/v1/signing-requests"),
  getRequest: (id: string) => request<SigningRequestDetail>(`/v1/signing-requests/${id}`),
  assemble: (id: string) =>
    request<{ assembledAuthEntryXdrs: string[]; frozenContextHash: string }>(
      `/v1/signing-requests/${id}/assemble`,
      { method: "POST", body: JSON.stringify({}) },
    ),
  resimulate: (id: string, feePayerAddress: string) =>
    request<{ assembledTransactionXdr: string; minResourceFee: string; latestLedger: number }>(
      `/v1/signing-requests/${id}/resimulate`,
      { method: "POST", body: JSON.stringify({ feePayerAddress }) },
    ),
  submitEd25519Signature: (
    id: string,
    payload: {
      expectedFrozenContextHash: string;
      verifierAddress: string;
      publicKeyHex: string;
      signatureHex: string;
    },
  ) =>
    request<SigningRequestDetail>(`/v1/signing-requests/${id}/signatures`, {
      method: "POST",
      body: JSON.stringify({ signerType: "ED25519_EXTERNAL", ...payload }),
    }),
};
