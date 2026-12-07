import { useEffect, useRef, useState } from "react";

export interface XdrViewerProps {
  label: string;
  xdr: string;
  maxHeight?: number;
  collapsible?: boolean;
  defaultOpen?: boolean;
  downloadFilename?: string;
}

const COPIED_RESET_DELAY_MS = 2_000;

export function XdrViewer({
  label,
  xdr,
  maxHeight = 280,
  collapsible = false,
  defaultOpen = false,
  downloadFilename,
}: XdrViewerProps) {
  const [hasCopied, setHasCopied] = useState(false);
  const resetTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (resetTimerRef.current !== null) {
        clearTimeout(resetTimerRef.current);
      }
    };
  }, []);

  async function handleCopyXdr() {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(xdr);
    }

    setHasCopied(true);
    if (resetTimerRef.current !== null) {
      clearTimeout(resetTimerRef.current);
    }
    resetTimerRef.current = setTimeout(() => {
      setHasCopied(false);
    }, COPIED_RESET_DELAY_MS);
  }

  function handleDownloadXdr() {
    const filename =
      downloadFilename ?? `${label.toLowerCase().replace(/[^a-z0-9]+/g, "-")}.xdr.txt`;
    const xdrBlob = new Blob([xdr], { type: "text/plain;charset=utf-8" });
    const objectUrl = URL.createObjectURL(xdrBlob);
    const downloadLink = document.createElement("a");
    downloadLink.href = objectUrl;
    downloadLink.download = filename;
    downloadLink.click();
    URL.revokeObjectURL(objectUrl);
  }

  const viewerContent = (
    <>
      <div className="xdr-viewer-toolbar">
        <span className="text-meta text-mono-code">{xdr.length} chars</span>
        <div className="xdr-viewer-actions">
          <button
            type="button"
            className="btn btn-ghost xdr-viewer-button"
            onClick={() => void handleCopyXdr()}
          >
            {hasCopied ? "Copied!" : "Copy XDR"}
          </button>
          <button
            type="button"
            className="btn btn-ghost xdr-viewer-button"
            onClick={handleDownloadXdr}
          >
            Download .xdr.txt
          </button>
        </div>
      </div>

      <pre className="xdr-well" style={{ maxHeight: `${maxHeight}px` }} aria-label={label}>
        {xdr}
      </pre>
    </>
  );

  if (collapsible) {
    return (
      <details className="xdr-viewer-container" open={defaultOpen}>
        <style>{XDR_VIEWER_STYLES}</style>
        <summary className="xdr-viewer-summary text-meta">{label}</summary>
        <div className="xdr-viewer-body">{viewerContent}</div>
      </details>
    );
  }

  return (
    <div className="xdr-viewer-container">
      <style>{XDR_VIEWER_STYLES}</style>
      <div className="xdr-viewer-header">
        <span className="field-label">{label}</span>
      </div>
      {viewerContent}
    </div>
  );
}

const XDR_VIEWER_STYLES = `
.xdr-viewer-container {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}

.xdr-viewer-header,
.xdr-viewer-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-2);
  flex-wrap: wrap;
}

.xdr-viewer-actions {
  display: flex;
  align-items: center;
  gap: var(--space-1);
}

.xdr-viewer-button {
  min-height: 28px;
  padding: 2px var(--space-2);
  font-size: var(--text-meta-size);
  line-height: var(--text-meta-line);
}

.xdr-viewer-summary {
  cursor: pointer;
  padding: var(--space-2) 0;
  color: var(--text-primary);
}

.xdr-viewer-body {
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}

.xdr-well {
  margin: 0;
  padding: var(--space-3);
  background-color: var(--bg-subtle);
  border: 1px solid var(--border-default);
  border-radius: var(--radius-control);
  font-family: var(--font-mono);
  font-size: var(--text-mono-code-size);
  line-height: var(--text-mono-code-line);
  color: var(--text-primary);
  overflow-x: auto;
  overflow-y: auto;
  overflow-wrap: anywhere;
  white-space: pre-wrap;
}
`;
