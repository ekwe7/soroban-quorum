import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import type { ParticipantInputPayload } from "../types/api";

/**
 * Fields that are safe to carry over when cloning an expired or failed signing request.
 * Excludes: signatureExpirationLedger (stale), collectedSignatures (stale), and
 * session/attempt history (not relevant to a fresh creation).
 */
export interface RequestDraftState {
  smartAccountId: string;
  title: string;
  description: string;
  requiredThreshold: number;
  contextRuleIds: number[];
  hostFunctionXdr: string;
  authEntryXdrs: string[];
  participants: ParticipantInputPayload[];
}

export interface CloneRequestDraftContextValue {
  draft: RequestDraftState | null;
  setDraft: (nextDraft: RequestDraftState) => void;
  clearDraft: () => void;
}

const CloneRequestDraftContext = createContext<CloneRequestDraftContextValue | null>(null);

export interface CloneRequestDraftProviderProps {
  children: ReactNode;
}

/**
 * Holds an in-memory signing request draft for seamless cloning after expiry or failure.
 * Intentionally never persists to localStorage — the draft is volatile by design.
 */
export function CloneRequestDraftProvider({ children }: CloneRequestDraftProviderProps) {
  const [draft, setDraftState] = useState<RequestDraftState | null>(null);

  const setDraft = useCallback((nextDraft: RequestDraftState) => {
    setDraftState(nextDraft);
  }, []);

  const clearDraft = useCallback(() => {
    setDraftState(null);
  }, []);

  const contextValue = useMemo<CloneRequestDraftContextValue>(
    () => ({ draft, setDraft, clearDraft }),
    [draft, setDraft, clearDraft],
  );

  return (
    <CloneRequestDraftContext.Provider value={contextValue}>
      {children}
    </CloneRequestDraftContext.Provider>
  );
}

export function useCloneRequestDraft(): CloneRequestDraftContextValue {
  const contextValue = useContext(CloneRequestDraftContext);
  if (!contextValue) {
    throw new Error("useCloneRequestDraft must be used within a CloneRequestDraftProvider");
  }
  return contextValue;
}
