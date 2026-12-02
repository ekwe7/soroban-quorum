import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { apiClient } from "../services/api";
import { normalizeApiError } from "../services/apiErrors";
import type { ReadyResponse } from "../types/api";

export interface NodeStatusClient {
  getReady: () => Promise<ReadyResponse>;
}

export interface NodeStatusContextValue {
  ready: ReadyResponse | null;
  isChecking: boolean;
  isNodeDegraded: boolean;
  rpcLatestLedger: number | null;
  lastCheckedAt: string | null;
  networkLabel: string;
  errorMessage: string | null;
  refreshNodeStatus: () => Promise<void>;
}

const NodeStatusContext = createContext<NodeStatusContextValue | null>(null);

export interface NodeStatusProviderProps {
  children: ReactNode;
  readinessClient?: NodeStatusClient;
  networkLabel?: string;
}

export function NodeStatusProvider({
  children,
  readinessClient = apiClient,
  networkLabel = "Stellar Testnet",
}: NodeStatusProviderProps) {
  const [ready, setReady] = useState<ReadyResponse | null>(null);
  const [isChecking, setIsChecking] = useState(true);
  const [isNodeDegraded, setIsNodeDegraded] = useState(false);
  const [rpcLatestLedger, setRpcLatestLedger] = useState<number | null>(null);
  const [lastCheckedAt, setLastCheckedAt] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const isMountedRef = useRef(true);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  const refreshNodeStatus = useCallback(async () => {
    if (isMountedRef.current) {
      setIsChecking(true);
    }

    try {
      const readinessResponse = await readinessClient.getReady();
      if (!isMountedRef.current) {
        return;
      }

      const checkedAt = new Date().toISOString();
      setReady(readinessResponse);
      setLastCheckedAt(checkedAt);

      if (readinessResponse.status !== "ready") {
        setIsNodeDegraded(true);
        setErrorMessage(readinessResponse.error ?? "Coordinator database or RPC is not ready.");
        return;
      }

      setIsNodeDegraded(false);
      setErrorMessage(null);
      if (typeof readinessResponse.rpcLatestLedger === "number") {
        setRpcLatestLedger(readinessResponse.rpcLatestLedger);
      }
    } catch (caughtError) {
      if (!isMountedRef.current) {
        return;
      }

      const normalizedError = normalizeApiError(caughtError);
      setReady(null);
      setIsNodeDegraded(true);
      setErrorMessage(normalizedError.userMessage);
      setLastCheckedAt(new Date().toISOString());
    } finally {
      if (isMountedRef.current) {
        setIsChecking(false);
      }
    }
  }, [readinessClient]);

  useEffect(() => {
    void refreshNodeStatus();
  }, [refreshNodeStatus]);

  const contextValue = useMemo<NodeStatusContextValue>(
    () => ({
      ready,
      isChecking,
      isNodeDegraded,
      rpcLatestLedger,
      lastCheckedAt,
      networkLabel,
      errorMessage,
      refreshNodeStatus,
    }),
    [
      errorMessage,
      isChecking,
      isNodeDegraded,
      lastCheckedAt,
      networkLabel,
      ready,
      refreshNodeStatus,
      rpcLatestLedger,
    ],
  );

  return <NodeStatusContext.Provider value={contextValue}>{children}</NodeStatusContext.Provider>;
}

export function useNodeStatus(): NodeStatusContextValue {
  const contextValue = useContext(NodeStatusContext);
  if (!contextValue) {
    throw new Error("useNodeStatus must be used within a NodeStatusProvider");
  }
  return contextValue;
}
