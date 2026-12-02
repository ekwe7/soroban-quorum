import type {
  SigningRequestStatus,
  SigningSessionStatus,
  TransactionAttemptStatus,
} from "../../types/api";

export type StatusBadgeValue =
  SigningRequestStatus | SigningSessionStatus | TransactionAttemptStatus | "MUTATION_GUARD";

type StatusTone = "ready" | "open" | "warn" | "danger" | "muted";

interface StatusPresentation {
  tone: StatusTone;
  icon: string;
  label: string;
}

const STATUS_PRESENTATIONS: Record<StatusBadgeValue, StatusPresentation> = {
  READY: { tone: "ready", icon: "✓", label: "READY" },
  EXECUTED: { tone: "ready", icon: "✓", label: "EXECUTED" },
  SUCCESS: { tone: "ready", icon: "✓", label: "SUCCESS" },
  COMPLETED: { tone: "ready", icon: "✓", label: "COMPLETED" },
  OPEN: { tone: "open", icon: "●", label: "OPEN" },
  ACTIVE: { tone: "open", icon: "●", label: "ACTIVE" },
  RESIMULATED: { tone: "open", icon: "●", label: "RESIMULATED" },
  SUBMITTED: { tone: "warn", icon: "⏳", label: "SUBMITTED" },
  TIMEOUT: { tone: "warn", icon: "⏳", label: "TIMEOUT" },
  FAILED: { tone: "danger", icon: "✕", label: "FAILED" },
  INVALIDATED: { tone: "danger", icon: "⚠", label: "INVALIDATED" },
  MUTATION_GUARD: { tone: "danger", icon: "⚠", label: "MUTATION GUARD" },
  EXPIRED: { tone: "muted", icon: "—", label: "EXPIRED" },
  CLOSED: { tone: "muted", icon: "—", label: "CLOSED" },
  CANCELLED: { tone: "muted", icon: "—", label: "CANCELLED" },
};

export interface StatusBadgeProps {
  status: StatusBadgeValue;
}

export function StatusBadge({ status }: StatusBadgeProps) {
  const presentation = STATUS_PRESENTATIONS[status];

  return (
    <span className={`status-badge status-badge--${presentation.tone}`}>
      <style>{STATUS_BADGE_STYLES}</style>
      <span aria-hidden="true">{presentation.icon}</span>
      <span>{presentation.label}</span>
    </span>
  );
}

const STATUS_BADGE_STYLES = `
.status-badge {
  display: inline-flex;
  align-items: center;
  gap: var(--space-1);
  padding: 2px var(--space-2);
  border-radius: var(--radius-pill);
  font-size: var(--text-meta-size);
  line-height: var(--text-meta-line);
  font-weight: var(--text-meta-weight);
  white-space: nowrap;
}

.status-badge--ready { background-color: var(--status-ready-bg); color: var(--status-ready-fg); }
.status-badge--open { background-color: var(--status-open-bg); color: var(--status-open-fg); }
.status-badge--warn { background-color: var(--status-warn-bg); color: var(--status-warn-fg); }
.status-badge--danger { background-color: var(--status-danger-bg); color: var(--status-danger-fg); }
.status-badge--muted { background-color: var(--status-muted-bg); color: var(--status-muted-fg); }
`;
