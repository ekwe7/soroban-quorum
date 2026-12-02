import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from "react";

export interface OperatorCredentials {
  token: string | null;
  actorLabel: string;
}

export interface OperatorAuthContextValue extends OperatorCredentials {
  isAuthenticated: boolean;
  isAuthModalOpen: boolean;
  setCredentials: (token: string, actorLabel?: string) => void;
  clearCredentials: () => void;
  onUnauthorized: () => void;
  closeAuthModal: () => void;
}

const DEFAULT_ACTOR_LABEL = "operator";

const OperatorAuthContext = createContext<OperatorAuthContextValue | null>(null);

export interface OperatorAuthProviderProps {
  children: ReactNode;
  initialToken?: string | null;
  initialActorLabel?: string;
  onUnauthorizedCallback?: () => void;
}

/**
 * Holds operator Bearer credentials and actor identity strictly in React component state
 * in memory so secrets are never written to browser storage.
 */
export function OperatorAuthProvider({
  children,
  initialToken = null,
  initialActorLabel = DEFAULT_ACTOR_LABEL,
  onUnauthorizedCallback,
}: OperatorAuthProviderProps) {
  const [token, setToken] = useState<string | null>(() => {
    const trimmedToken = initialToken?.trim() ?? "";
    return trimmedToken.length > 0 ? trimmedToken : null;
  });
  const [actorLabel, setActorLabel] = useState<string>(() => {
    const trimmedLabel = initialActorLabel.trim();
    return trimmedLabel.length > 0 ? trimmedLabel : DEFAULT_ACTOR_LABEL;
  });
  const [isAuthModalOpen, setIsAuthModalOpen] = useState(false);

  const setCredentials = useCallback((nextToken: string, nextActorLabel?: string) => {
    const normalizedToken = nextToken.trim();
    setToken(normalizedToken.length > 0 ? normalizedToken : null);

    if (nextActorLabel !== undefined) {
      const normalizedActor = nextActorLabel.trim();
      setActorLabel(normalizedActor.length > 0 ? normalizedActor : DEFAULT_ACTOR_LABEL);
    }

    if (normalizedToken.length > 0) {
      setIsAuthModalOpen(false);
    }
  }, []);

  const clearCredentials = useCallback(() => {
    setToken(null);
    setActorLabel(DEFAULT_ACTOR_LABEL);
  }, []);

  const onUnauthorized = useCallback(() => {
    setIsAuthModalOpen(true);
    onUnauthorizedCallback?.();
  }, [onUnauthorizedCallback]);

  const closeAuthModal = useCallback(() => {
    setIsAuthModalOpen(false);
  }, []);

  const contextValue = useMemo<OperatorAuthContextValue>(
    () => ({
      token,
      actorLabel,
      isAuthenticated: token !== null,
      isAuthModalOpen,
      setCredentials,
      clearCredentials,
      onUnauthorized,
      closeAuthModal,
    }),
    [
      actorLabel,
      clearCredentials,
      closeAuthModal,
      isAuthModalOpen,
      onUnauthorized,
      setCredentials,
      token,
    ],
  );

  return (
    <OperatorAuthContext.Provider value={contextValue}>{children}</OperatorAuthContext.Provider>
  );
}

export function useOperatorAuth(): OperatorAuthContextValue {
  const contextValue = useContext(OperatorAuthContext);
  if (!contextValue) {
    throw new Error("useOperatorAuth must be used within an OperatorAuthProvider");
  }
  return contextValue;
}
