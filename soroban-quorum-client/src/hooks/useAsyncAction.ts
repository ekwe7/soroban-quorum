import { useCallback, useRef, useState } from "react";
import { normalizeApiError, type NormalizedApiError } from "../services/apiErrors";

export interface UseAsyncActionResult<TArgs extends unknown[], TResult> {
  execute: (...argumentsList: TArgs) => Promise<TResult | undefined>;
  isPending: boolean;
  error: NormalizedApiError | null;
  clearError: () => void;
}

/**
 * Serializes async UI actions with an in-flight ref mutex so rapid double-clicks
 * cannot fire duplicate mutations.
 */
export function useAsyncAction<TArgs extends unknown[], TResult>(
  actionHandler: (...argumentsList: TArgs) => Promise<TResult>,
): UseAsyncActionResult<TArgs, TResult> {
  const inFlightRef = useRef(false);
  const [isPending, setIsPending] = useState(false);
  const [error, setError] = useState<NormalizedApiError | null>(null);

  const clearError = useCallback(() => {
    setError(null);
  }, []);

  const execute = useCallback(
    async (...argumentsList: TArgs): Promise<TResult | undefined> => {
      if (inFlightRef.current) {
        return undefined;
      }

      inFlightRef.current = true;
      setIsPending(true);
      setError(null);

      try {
        return await actionHandler(...argumentsList);
      } catch (caughtError) {
        setError(normalizeApiError(caughtError));
        return undefined;
      } finally {
        inFlightRef.current = false;
        setIsPending(false);
      }
    },
    [actionHandler],
  );

  return {
    execute,
    isPending,
    error,
    clearError,
  };
}
