import { useId, useRef, type ReactNode } from "react";
import { useDialogFocus } from "./useDialogFocus";

export interface SlideOverDrawerProps {
  isOpen: boolean;
  title: string;
  onClose: () => void;
  preventClose?: boolean;
  children: ReactNode;
}

export function SlideOverDrawer({
  isOpen,
  title,
  onClose,
  preventClose = false,
  children,
}: SlideOverDrawerProps) {
  const drawerPanelRef = useRef<HTMLElement | null>(null);
  const headingId = useId();

  useDialogFocus({
    isOpen,
    preventClose,
    onClose,
    dialogRef: drawerPanelRef,
  });

  if (!isOpen) {
    return null;
  }

  return (
    <div
      className="drawer-backdrop"
      onClick={(clickEvent) => {
        if (clickEvent.target === clickEvent.currentTarget && !preventClose) {
          onClose();
        }
      }}
    >
      <style>{SLIDE_OVER_DRAWER_STYLES}</style>
      <section
        ref={drawerPanelRef}
        className="drawer-panel"
        role="dialog"
        aria-modal="true"
        aria-labelledby={headingId}
        tabIndex={-1}
      >
        <div className="drawer-header">
          <h2 id={headingId} className="text-section-title">
            {title}
          </h2>
          <button
            type="button"
            className="btn btn-ghost drawer-close-button"
            onClick={onClose}
            disabled={preventClose}
            aria-label={`Close ${title}`}
          >
            Close
          </button>
        </div>
        <div className="drawer-body">{children}</div>
      </section>
    </div>
  );
}

const SLIDE_OVER_DRAWER_STYLES = `
.drawer-backdrop {
  position: fixed;
  inset: 0;
  background-color: rgba(15, 23, 42, 0.5);
  z-index: var(--z-backdrop);
  display: flex;
  justify-content: flex-end;
}

.drawer-panel {
  width: 100%;
  max-width: 540px;
  height: 100%;
  background-color: var(--bg-surface);
  border-left: 1px solid var(--border-default);
  padding: var(--space-6);
  overflow-y: auto;
  z-index: var(--z-modal);
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
}

.drawer-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
  padding-bottom: var(--space-3);
  border-bottom: 1px solid var(--border-default);
}

.drawer-close-button {
  min-height: 32px;
  padding: var(--space-1) var(--space-3);
}

.drawer-body {
  display: flex;
  flex-direction: column;
  gap: var(--space-4);
}
`;
