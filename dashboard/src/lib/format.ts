import type { IncidentStatus, IncidentType, SeverityBand } from "../data/types";

export const TYPE_LABEL: Record<IncidentType, string> = {
  CRASH: "Crash",
  PANIC: "Panic button",
  HARSH_BRAKE: "Harsh braking",
  OVERSPEED_ZONE: "Overspeed in zone",
  GEOFENCE_EXIT: "Left route corridor",
  LONG_IDLE: "Long idle",
};

export const STATUS_LABEL: Record<IncidentStatus, string> = {
  OPEN: "Open",
  DISPUTED: "Disputed",
  CONFIRMED: "Confirmed",
  DISMISSED: "Dismissed",
};

export function band(score: number): SeverityBand {
  if (score >= 80) return "critical";
  if (score >= 50) return "serious";
  if (score >= 30) return "warning";
  return "good";
}

export const BAND_LABEL: Record<SeverityBand, string> = {
  critical: "Critical",
  serious: "High",
  warning: "Medium",
  good: "Low",
};

const nf = new Intl.NumberFormat("en-IN");
export const num = (n: number) => nf.format(Math.round(n));

export function compact(n: number): string {
  if (Math.abs(n) >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (Math.abs(n) >= 10_000) return `${(n / 1_000).toFixed(1)}K`;
  return num(n);
}

export const pct = (x: number) => `${Math.round(x * 100)}%`;

export function ago(ts: number, now: number): string {
  const s = Math.max(0, Math.round((now - ts) / 1000));
  if (s < 60) return `${s}s ago`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.floor(m / 60);
  return `${h} h ${m % 60} min ago`;
}

export const clock = (ts: number) =>
  new Date(ts).toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false });

/** Notified incidents still open or disputed whose latest event is within the window (default 1 h of fleet time). */
export function needsAttention<T extends { status: string; notified?: boolean; last_ts: number }>(incidents: T[], now: number, windowMs = 3_600_000): T[] {
  return incidents.filter((i) => (i.status === "OPEN" || i.status === "DISPUTED") && i.notified && i.last_ts >= now - windowMs);
}
