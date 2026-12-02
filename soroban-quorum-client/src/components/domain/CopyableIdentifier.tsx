import { useEffect, useRef, useState } from "react";
import { truncateMiddle } from "../../utils/formatting";

export interface CopyableIdentifierProps {
  value: string;
  kind?: "contract" | "account" | "hash" | "tx";
  truncate?: boolean;
  leadingChars?: number;
  trailingChars?: number;
}

const COPIED_RESET_DELAY_MS = 2_000;

export function CopyableIdentifier({
  value,
  kind,
  truncate = false,
  leadingChars = 6,
  trailingChars = 6,
}: CopyableIdentifierProps) {
  const [hasCopied, setHasCopied] = useState(false);
  const resetTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (resetTimerRef.current !== null) {
        clearTimeout(resetTimerRef.current);
      }
    };
  }, []);

  async function handleCopyClick() {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(value);
    }

    setHasCopied(true);
    if (resetTimerRef.current !== null) {
      clearTimeout(resetTimerRef.current);
    }
    resetTimerRef.current = setTimeout(() => {
      setHasCopied(false);
    }, COPIED_RESET_DELAY_MS);
  }

  const displayedText = truncate ? truncateMiddle(value, leadingChars, trailingChars) : value;

  return (
    <span className="copyable-identifier" data-identifier-kind={kind}>
      <style>{COPYABLE_IDENTIFIER_STYLES}</style>
      <code className="text-mono-code copyable-identifier-code" title={value} aria-label={value}>
        {displayedText}
      </code>
      <button
        type="button"
        className="btn btn-ghost copyable-identifier-button touch-target"
        onClick={() => void handleCopyClick()}
        aria-label={`Copy ${value}`}
      >
        {hasCopied ? "Copied!" : "Copy"}
      </button>
    </span>
  );
}

const COPYABLE_IDENTIFIER_STYLES = `
.copyable-identifier {
  display: inline-flex;
  align-items: center;
  gap: var(--space-2);
  max-width: 100%;
  min-width: 0;
}

.copyable-identifier-code {
  background-color: var(--bg-subtle);
  border: 1px solid var(--border-default);
  border-radius: var(--radius-control);
  padding: 2px var(--space-2);
  color: var(--text-primary);
  overflow-wrap: anywhere;
}

.copyable-identifier-button {
  min-height: 28px;
  padding: 2px var(--space-2);
  font-size: var(--text-meta-size);
  line-height: var(--text-meta-line);
}
`;
