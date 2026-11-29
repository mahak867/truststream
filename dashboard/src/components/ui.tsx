import type { ReactNode } from "react";
import type { IncidentStatus, SeverityBand } from "../data/types";
import { BAND_LABEL, STATUS_LABEL, band } from "../lib/format";

/* ---------- icons (inline, 16px, currentColor) ---------- */
type IconName =
  | "overview" | "inbox" | "map" | "driver" | "pipeline" | "sun" | "moon" | "alert"
  | "check" | "x" | "flag" | "clock" | "signal-off" | "info" | "arrow" | "bolt" | "truck" | "bus" | "download";

const PATHS: Record<IconName, ReactNode> = {
  overview: <><rect x="2" y="2" width="5" height="5" rx="1" /><rect x="9" y="2" width="5" height="5" rx="1" /><rect x="2" y="9" width="5" height="5" rx="1" /><rect x="9" y="9" width="5" height="5" rx="1" /></>,
  inbox: <><path d="M2 9h3l1 2h4l1-2h3" /><path d="M3.5 3h9L14 9v4H2V9z" /></>,
  map: <><path d="M6 3 2 4.5v9L6 12l4 1.5 4-1.5v-9L10 4.5z" /><path d="M6 3v9M10 4.5v9" /></>,
  driver: <><circle cx="8" cy="5.5" r="2.5" /><path d="M3 14c.8-2.8 2.8-4 5-4s4.2 1.2 5 4" /></>,
  pipeline: <><circle cx="3" cy="8" r="1.6" /><circle cx="13" cy="4" r="1.6" /><circle cx="13" cy="12" r="1.6" /><path d="M4.5 8h3M7.5 8 11.5 4.5M7.5 8l4 3.5" /></>,
  sun: <><circle cx="8" cy="8" r="3" /><path d="M8 1.5v1.5M8 13v1.5M1.5 8H3M13 8h1.5M3.4 3.4l1 1M11.6 11.6l1 1M3.4 12.6l1-1M11.6 4.4l1-1" /></>,
  moon: <path d="M13 9.5A5.5 5.5 0 0 1 6.5 3a5.5 5.5 0 1 0 6.5 6.5z" />,
  alert: <><path d="M8 2 14.5 13.5h-13z" /><path d="M8 6.5v3M8 11.5v.01" /></>,
  check: <path d="m3 8.5 3 3 7-7" />,
  download: <><path d="M8 2.5v8M4.5 7 8 10.5 11.5 7" /><path d="M2.5 13.5h11" /></>,
  x: <path d="m4 4 8 8M12 4l-8 8" />,
  flag: <><path d="M3.5 14V2.5" /><path d="M3.5 3h8l-1.5 3 1.5 3h-8" /></>,
  clock: <><circle cx="8" cy="8" r="6" /><path d="M8 4.5V8l2.5 1.5" /></>,
  "signal-off": <><path d="M2 2l12 12" /><path d="M5.2 8.6a4 4 0 0 1 2-1M3 6.4a7 7 0 0 1 3-1.8M10.6 7.6a4 4 0 0 1 .7.6M8 12.5v.01" /></>,
  info: <><circle cx="8" cy="8" r="6" /><path d="M8 7v4M8 5v.01" /></>,
  arrow: <path d="M3 8h10M9.5 4.5 13 8l-3.5 3.5" />,
  bolt: <path d="M9 1.5 3.5 9H8l-1 5.5L12.5 7H8z" />,
  truck: <><path d="M1.5 4h8v6.5h-8zM9.5 6.5h3l2 2.5v1.5h-5" /><circle cx="4" cy="11.5" r="1.3" /><circle cx="12" cy="11.5" r="1.3" /></>,
  bus: <><rect x="3" y="2" width="10" height="10" rx="2" /><path d="M3 7.5h10M5 12v1.5M11 12v1.5" /></>,
};

export function Icon({ name, size = 16, label }: { name: IconName; size?: number; label?: string }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      role={label ? "img" : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
    >
      {PATHS[name]}
    </svg>
  );
}

/* ---------- severity (status colour + icon + label, never colour alone) ---------- */
const BAND_ICON: Record<SeverityBand, IconName> = { critical: "alert", serious: "alert", warning: "info", good: "check" };

export function SeverityBadge({ score }: { score: number }) {
  const b = band(score);
  return (
    <span className="badge" title={`Severity ${score}/100`}>
      <span style={{ color: `var(--${b === "serious" ? "serious" : b})` }}>
        <Icon name={BAND_ICON[b]} size={14} />
      </span>
      {BAND_LABEL[b]} · {score}
    </span>
  );
}

export function StatusPill({ status }: { status: IncidentStatus }) {
  return <span className={`pill pill-status-${status}`}>{STATUS_LABEL[status]}</span>;
}

export function LatePill() {
  return (
    <span className="pill pill-late" title="Detected from buffered packets sent after the vehicle left a network dead zone">
      <Icon name="signal-off" size={12} /> After dead zone
    </span>
  );
}

/* ---------- containers ---------- */
export function Card({ title, sub, action, children, pad = true }: { title?: ReactNode; sub?: ReactNode; action?: ReactNode; children: ReactNode; pad?: boolean }) {
  return (
    <section className="card">
      {(title || action) && (
        <div className="card-head">
          <div>
            {title && <h2>{title}</h2>}
            {sub && <p className="card-sub">{sub}</p>}
          </div>
          {action}
        </div>
      )}
      {pad ? <div className="card-body">{children}</div> : children}
    </section>
  );
}

export function StatTile({ label, value, foot, icon }: { label: string; value: ReactNode; foot?: ReactNode; icon?: IconName }) {
  return (
    <div className="card stat">
      <div className="stat-label">
        {icon && <Icon name={icon} size={14} />}
        {label}
      </div>
      <div className="stat-value">{value}</div>
      {foot && <div className="stat-foot">{foot}</div>}
    </div>
  );
}
