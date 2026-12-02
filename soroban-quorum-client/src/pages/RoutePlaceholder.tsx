import { Link, useLocation, useParams } from "react-router-dom";

export interface RoutePlaceholderProps {
  routeId: string;
  title: string;
  description: string;
  badgeLabel?: string;
  badgeVariant?: "open" | "ready" | "warn" | "danger" | "muted";
}

export function RoutePlaceholder({
  routeId,
  title,
  description,
  badgeLabel = "Placeholder View",
  badgeVariant = "open",
}: RoutePlaceholderProps) {
  const routeParams = useParams();
  const currentLocation = useLocation();
  const paramEntries = Object.entries(routeParams).filter(
    (entry): entry is [string, string] => typeof entry[1] === "string",
  );

  return (
    <section data-route-id={routeId} aria-labelledby="route-placeholder-title">
      <style>{ROUTE_PLACEHOLDER_STYLES}</style>

      <div className="page-header">
        <div>
          <h1 id="route-placeholder-title" className="text-page-title">
            {title}
          </h1>
          <p className="text-body">{description}</p>
        </div>
        <span className={`status-badge status-badge--${badgeVariant}`}>{badgeLabel}</span>
      </div>

      <div className="grid-12">
        <div className="card col-span-12">
          <div className="card-header">
            <h2 className="text-section-title">Route Context</h2>
            <span className="text-meta text-mono-code">{currentLocation.pathname}</span>
          </div>

          {paramEntries.length > 0 && (
            <dl className="route-params text-body">
              {paramEntries.map(([paramName, paramValue]) => (
                <div key={paramName} className="route-param-row">
                  <dt className="text-meta">{paramName}</dt>
                  <dd className="text-mono-code route-param-value">{paramValue}</dd>
                </div>
              ))}
            </dl>
          )}

          <div>
            <Link to="/" className="btn btn-secondary">
              Return to Overview
            </Link>
          </div>
        </div>
      </div>
    </section>
  );
}

const ROUTE_PLACEHOLDER_STYLES = `
.page-header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--space-4);
  margin-bottom: var(--space-6);
  flex-wrap: wrap;
}

.card {
  background-color: var(--bg-surface);
  border: 1px solid var(--border-default);
  border-radius: var(--radius-card);
  padding: var(--space-5);
}

.card-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--space-3);
  margin-bottom: var(--space-4);
}

.route-params {
  margin: 0 0 var(--space-4);
  display: flex;
  flex-direction: column;
  gap: var(--space-2);
}

.route-param-row {
  display: flex;
  align-items: baseline;
  gap: var(--space-3);
}

.route-param-value {
  margin: 0;
}
`;
