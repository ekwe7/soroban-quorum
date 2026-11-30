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

export interface SmartAccountItem {
  id: string;
  networkPassphrase: string;
  contractId: string;
  label: string;
  currentWasmHash: string | null;
  authDigestScheme: "legacy-concat" | "preimage-v1";
  createdAt: string;
}

export interface SigningRequestSummary {
  id: string;
  smartAccountId: string;
  smartAccountContractId: string;
  title: string;
  status: string;
  requiredThreshold: number;
  verifiedSignatureCount: number;
  minExpirationLedger: number;
  isWalletMutation: boolean;
  frozenContextHash: string;
  createdAt: string;
}

export interface SigningRequestDetail extends SigningRequestSummary {
  description: string | null;
  hostFunctionXdr: string;
  invocationSummary: Record<string, unknown>;
  walletMutationFunctions: string[];
  entries: Array<{
    id: string;
    entryIndex: number;
    entryRole: string;
    nonce: string;
    signatureExpirationLedger: number;
    contextRuleIds: number[];
    signaturePayloadHex: string;
    authDigestHex: string;
  }>;
  participants: Array<{
    id: string;
    signerType: string;
    signerFingerprint: string;
    verifierAddress: string | null;
    publicKeyHex: string | null;
    accountAddress: string | null;
    label: string | null;
  }>;
  collectedSignatures: Array<{
    id: string;
    signerType: string;
    signerFingerprint: string;
    verifiedAt: string;
  }>;
  attempts: Array<{
    id: string;
    submissionChannel: string;
    status: string;
    txHash: string | null;
    ledgerNumber: number | null;
    assembledTxXdr: string | null;
    errorMessage: string | null;
    createdAt: string;
  }>;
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
