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
