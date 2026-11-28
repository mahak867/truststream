/**
 * Hand-built SVG charts following the dataviz mark specs:
 * 2px lines, >=8px markers with a 2px surface ring, <=24px bars with 4px
 * rounded data-ends square at the baseline, hairline solid grid, one y-axis,
 * hover tooltips, legend for >=2 series, and a table view for every chart.
 */
import { useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { TimelinePoint } from "../data/types";

function useWidth<T extends HTMLElement>(fallback = 600) {
  const ref = useRef<T>(null);
  const [w, setW] = useState(fallback);
  useLayoutEffect(() => {
    if (!ref.current) return;
    const ro = new ResizeObserver(([e]) => setW(Math.max(240, Math.floor(e.contentRect.width))));
    ro.observe(ref.current);
    return () => ro.disconnect();
  }, []);
  return [ref, w] as const;
}

function niceMax(v: number) {
  if (v <= 0) return 1;
  const p = 10 ** Math.floor(Math.log10(v));
  const n = v / p;
  const step = n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10;
  return step * p;
}

function ticks(min: number, max: number, count = 4) {
  const span = max - min;
  const raw = span / count;
  const p = 10 ** Math.floor(Math.log10(raw || 1));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * p).find((s) => span / s <= count) ?? raw;
  const out: number[] = [];
  for (let v = Math.ceil(min / step) * step; v <= max + 1e-9; v += step) out.push(+v.toFixed(6));
  return out;
}

/** Bar path: square at the baseline (left), 4px rounded data-end (right). */
function hBarPath(x: number, y: number, w: number, h: number, r = 4) {
  const rr = Math.min(r, w, h / 2);
  return `M${x},${y} H${x + w - rr} Q${x + w},${y} ${x + w},${y + rr} V${y + h - rr} Q${x + w},${y + h} ${x + w - rr},${y + h} H${x} Z`;
}

function TableToggle({ open, onClick }: { open: boolean; onClick: () => void }) {
  return (
    <button className="table-toggle" onClick={onClick} aria-expanded={open}>
      {open ? "Hide table" : "Show as table"}
    </button>
  );
}

/* ====================================================================== */
/* Two-series line chart: alerts reaching the manager per hour            */
/* ====================================================================== */
export function HourlyAlertsChart({ data }: { data: { hour: number; static: number; truststream: number }[] }) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);
  const [table, setTable] = useState(false);
  const h = 240;
  const m = { t: 12, r: 92, b: 28, l: 36 };
  const iw = width - m.l - m.r;
  const ih = h - m.t - m.b;
  const max = niceMax(Math.max(1, ...data.map((d) => d.static)));
  const x = (i: number) => m.l + (iw * i) / Math.max(1, data.length - 1);
  const y = (v: number) => m.t + ih - (ih * v) / max;
  const line = (k: "static" | "truststream") => data.map((d, i) => `${i ? "L" : "M"}${x(i)},${y(d[k])}`).join(" ");
  const last = data.length - 1;
  const totals = useMemo(() => ({
    s: data.reduce((a, d) => a + d.static, 0),
    t: data.reduce((a, d) => a + d.truststream, 0),
  }), [data]);

  if (!data.length) return <p className="muted">No benchmark run loaded yet.</p>;

  return (
    <div>
      <div className="legend" style={{ marginBottom: 8 }}>
        <span><i className="line-key" style={{ background: "var(--series-2)" }} />Static thresholds · {totals.s} alerts</span>
        <span><i className="line-key" style={{ background: "var(--series-1)" }} />TrustStream · {totals.t} incidents</span>
      </div>
      <div ref={ref} className="chart-wrap">
        <svg className="chart" width={width} height={h} role="img" aria-label={`Alerts reaching the manager per hour. Static thresholds ${totals.s} total, TrustStream ${totals.t} total.`}
          onMouseLeave={() => setHover(null)}
          onMouseMove={(e) => {
            const r = (e.currentTarget as SVGSVGElement).getBoundingClientRect();
            const i = Math.round(((e.clientX - r.left - m.l) / iw) * last);
            setHover(i >= 0 && i <= last ? i : null);
          }}>
          {ticks(0, max).map((t) => (
            <g key={t}>
              <line className="grid-line" x1={m.l} x2={m.l + iw} y1={y(t)} y2={y(t)} />
              <text x={m.l - 8} y={y(t)} dy="0.32em" textAnchor="end" className="tabular">{t}</text>
            </g>
          ))}
          <line className="axis-line" x1={m.l} x2={m.l + iw} y1={m.t + ih} y2={m.t + ih} />
          {data.map((d, i) => (i % 3 === 0 ? <text key={i} x={x(i)} y={h - 8} textAnchor="middle">{String(d.hour).padStart(2, "0")}:00</text> : null))}
          <path d={line("static")} fill="none" stroke="var(--series-2)" strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
          <path d={line("truststream")} fill="none" stroke="var(--series-1)" strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
          {/* end labels (text ink, coloured key beside) */}
          {(["static", "truststream"] as const).map((k) => (
            <g key={k}>
              <circle cx={x(last)} cy={y(data[last][k])} r={4} fill={k === "static" ? "var(--series-2)" : "var(--series-1)"} stroke="var(--surface-1)" strokeWidth={2} />
              <text x={x(last) + 10} y={y(data[last][k])} dy="0.32em" style={{ fill: "var(--text-primary)", fontWeight: 600 }}>
                {k === "static" ? "Static" : "TrustStream"} {data[last][k]}
              </text>
            </g>
          ))}
          {hover != null && (
            <g>
              <line x1={x(hover)} x2={x(hover)} y1={m.t} y2={m.t + ih} stroke="var(--axis)" />
              <circle cx={x(hover)} cy={y(data[hover].static)} r={4} fill="var(--series-2)" stroke="var(--surface-1)" strokeWidth={2} />
              <circle cx={x(hover)} cy={y(data[hover].truststream)} r={4} fill="var(--series-1)" stroke="var(--surface-1)" strokeWidth={2} />
            </g>
          )}
        </svg>
        {hover != null && (
          <div className="tooltip" style={{ left: Math.min(x(hover) + 12, width - 170), top: 8 }}>
            <div style={{ fontWeight: 600, marginBottom: 4 }}>{String(data[hover].hour).padStart(2, "0")}:00 – {String(data[hover].hour + 1).padStart(2, "0")}:00</div>
            <div className="row"><span><i className="key key-2" /> Static</span><b>{data[hover].static}</b></div>
            <div className="row"><span><i className="key key-1" /> TrustStream</span><b>{data[hover].truststream}</b></div>
          </div>
        )}
      </div>
      <TableToggle open={table} onClick={() => setTable(!table)} />
      {table && (
        <table className="data" style={{ marginTop: 8 }}>
          <thead><tr><th>Hour</th><th className="num">Static thresholds</th><th className="num">TrustStream</th></tr></thead>
          <tbody>{data.map((d) => <tr key={d.hour}><td>{String(d.hour).padStart(2, "0")}:00</td><td className="num">{d.static}</td><td className="num">{d.truststream}</td></tr>)}</tbody>
        </table>
      )}
    </div>
  );
}

/* ====================================================================== */
/* Horizontal bars: one metric, two detectors                             */
/* ====================================================================== */
export function CompareBars({ label, rows, format }: {
  label: string;
  rows: { name: string; value: number; series: 1 | 2 }[];
  format: (v: number) => string;
}) {
  const [ref, width] = useWidth<HTMLDivElement>(320);
  const [hover, setHover] = useState<number | null>(null);
  const barH = 22;
  const gap = 14;
  const labelW = 120;
  const valueW = 64;
  const h = rows.length * (barH + gap) - gap + 4;
  const max = Math.max(...rows.map((r) => r.value), 1e-9);
  const iw = width - labelW - valueW;
  return (
    <div ref={ref} className="chart-wrap">
      <svg className="chart" width={width} height={h} role="img" aria-label={`${label}: ${rows.map((r) => `${r.name} ${format(r.value)}`).join(", ")}`}>
        {rows.map((r, i) => {
          const y = i * (barH + gap);
          const w = Math.max(2, (iw * r.value) / max);
          return (
            <g key={r.name} onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(null)}>
              <rect x={0} y={y - 4} width={width} height={barH + 8} fill="transparent" />
              <text x={0} y={y + barH / 2} dy="0.32em" style={{ fill: "var(--text-primary)" }}>{r.name}</text>
              <path d={hBarPath(labelW, y, w, barH)} fill={`var(--series-${r.series})`} opacity={hover == null || hover === i ? 1 : 0.55} />
              <text x={labelW + w + 8} y={y + barH / 2} dy="0.32em" className="tabular" style={{ fill: "var(--text-primary)", fontWeight: 600 }}>{format(r.value)}</text>
            </g>
          );
        })}
        <line className="axis-line" x1={labelW} x2={labelW} y1={-4} y2={h} />
      </svg>
    </div>
  );
}

/* ====================================================================== */
/* Evidence chart: signal vs the vehicle's own baseline band              */
/* ====================================================================== */
export function EvidenceChart({ points, mean, std, threshold, unit, signal, height = 220 }: {
  points: TimelinePoint[];
  mean: number;
  std: number;
  threshold: number | null;
  unit: string;
  signal: string;
  height?: number;
}) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);
  const [table, setTable] = useState(false);
  const m = { t: 14, r: 16, b: 26, l: 48 };
  const iw = width - m.l - m.r;
  const ih = height - m.t - m.b;
  const vals = points.map((p) => p.value);
  const bandLo = mean - 2 * std;
  const bandHi = mean + 2 * std;
  const extra = threshold != null ? [threshold] : [];
  let lo = Math.min(...vals, bandLo, ...extra);
  let hi = Math.max(...vals, bandHi, ...extra);
  const pad = (hi - lo || 1) * 0.12;
  lo -= pad;
  hi += pad;
  const t0 = points[0]?.ts ?? 0;
  const t1 = points[points.length - 1]?.ts ?? 1;
  const x = (ts: number) => m.l + (iw * (ts - t0)) / Math.max(1, t1 - t0);
  const y = (v: number) => m.t + ih - (ih * (v - lo)) / (hi - lo);
  const path = points.map((p, i) => `${i ? "L" : "M"}${x(p.ts)},${y(p.value)}`).join(" ");
  // The peak is the most extreme value in the direction the rule fires (braking: lowest; speed: highest).
  // Without a rule, fall back to the largest deviation from this vehicle's normal.
  const peakIdx = vals.reduce((best, v, i) => {
    if (threshold != null) return (threshold < 0 ? v < vals[best] : v > vals[best]) ? i : best;
    return Math.abs(v - mean) > Math.abs(vals[best] - mean) ? i : best;
  }, 0);
  const fmt = (v: number) => (Math.abs(v) < 10 ? v.toFixed(2) : v.toFixed(0));
  const yt = ticks(lo, hi, 4);

  return (
    <div>
      <div className="legend" style={{ marginBottom: 8 }}>
        <span><i className="line-key" style={{ background: "var(--series-1)" }} />{signal}{unit ? ` (${unit})` : ""}</span>
        {std > 0 && <span><i className="band-key" />This vehicle's normal (mean ± 2σ)</span>}
        {threshold != null && <span><i className="dash-key" />Rule threshold {fmt(threshold)} {unit}</span>}
      </div>
      <div ref={ref} className="chart-wrap">
        <svg className="chart" width={width} height={height} role="img"
          aria-label={`${signal} over 60 seconds. Peak ${fmt(vals[peakIdx])} ${unit}; vehicle baseline ${fmt(mean)} plus or minus ${fmt(std)}.`}
          onMouseLeave={() => setHover(null)}
          onMouseMove={(e) => {
            const r = (e.currentTarget as SVGSVGElement).getBoundingClientRect();
            const ts = t0 + ((e.clientX - r.left - m.l) / iw) * (t1 - t0);
            let best = 0;
            points.forEach((p, i) => { if (Math.abs(p.ts - ts) < Math.abs(points[best].ts - ts)) best = i; });
            setHover(best);
          }}>
          {yt.map((t) => (
            <g key={t}>
              <line className="grid-line" x1={m.l} x2={m.l + iw} y1={y(t)} y2={y(t)} />
              <text x={m.l - 8} y={y(t)} dy="0.32em" textAnchor="end" className="tabular">{fmt(t)}</text>
            </g>
          ))}
          {std > 0 && <rect x={m.l} y={y(bandHi)} width={iw} height={Math.max(1, y(bandLo) - y(bandHi))} fill="var(--series-1-wash)" />}
          {std > 0 && <line x1={m.l} x2={m.l + iw} y1={y(mean)} y2={y(mean)} stroke="var(--series-1)" strokeOpacity={0.35} />}
          {threshold != null && <line x1={m.l} x2={m.l + iw} y1={y(threshold)} y2={y(threshold)} stroke="var(--text-secondary)" strokeDasharray="4 4" />}
          <line className="axis-line" x1={m.l} x2={m.l + iw} y1={m.t + ih} y2={m.t + ih} />
          {[0, 15, 30, 45, 60].map((s) => (
            <text key={s} x={x(t0 + s * 1000)} y={height - 8} textAnchor="middle">{s === 45 ? "event" : `${s - 45}s`}</text>
          ))}
          <path d={path} fill="none" stroke="var(--series-1)" strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
          <circle cx={x(points[peakIdx].ts)} cy={y(vals[peakIdx])} r={5} fill="var(--series-1)" stroke="var(--surface-1)" strokeWidth={2} />
          <text x={x(points[peakIdx].ts)} y={y(vals[peakIdx])} dy={vals[peakIdx] < mean ? 18 : -10} textAnchor="middle" style={{ fill: "var(--text-primary)", fontWeight: 600 }}>
            Peak {fmt(vals[peakIdx])}
          </text>
          {hover != null && (
            <g>
              <line x1={x(points[hover].ts)} x2={x(points[hover].ts)} y1={m.t} y2={m.t + ih} stroke="var(--axis)" />
              <circle cx={x(points[hover].ts)} cy={y(points[hover].value)} r={4} fill="var(--series-1)" stroke="var(--surface-1)" strokeWidth={2} />
            </g>
          )}
        </svg>
        {hover != null && (
          <div className="tooltip" style={{ left: Math.min(x(points[hover].ts) + 12, width - 170), top: 6 }}>
            <div style={{ fontWeight: 600, marginBottom: 4 }}>{Math.round((points[hover].ts - t0) / 1000) - 45}s from event</div>
            <div className="row"><span>{signal}</span><b>{fmt(points[hover].value)} {unit}</b></div>
            {std > 0 && <div className="row"><span>Normal range</span><b>{fmt(bandLo)} – {fmt(bandHi)}</b></div>}
          </div>
        )}
      </div>
      <TableToggle open={table} onClick={() => setTable(!table)} />
      {table && (
        <div style={{ maxHeight: 200, overflow: "auto", marginTop: 8 }}>
          <table className="data">
            <thead><tr><th>Seconds from event</th><th className="num">{signal}{unit ? ` (${unit})` : ""}</th></tr></thead>
            <tbody>{points.map((p) => <tr key={p.ts}><td>{Math.round((p.ts - t0) / 1000) - 45}</td><td className="num">{fmt(p.value)}</td></tr>)}</tbody>
          </table>
        </div>
      )}
    </div>
  );
}

/* ====================================================================== */
/* Late-data chart: event time vs arrival delay around a dead zone        */
/* ====================================================================== */
export function BurstChart({ trace }: { trace: { vehicle_id: string; gap_s: number; points: { event_ts: number; arrival_ts: number; status: "L" | "H" }[] } }) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);
  const [table, setTable] = useState(false);
  const h = 230;
  const m = { t: 12, r: 16, b: 30, l: 44 };
  const iw = width - m.l - m.r;
  const ih = h - m.t - m.b;
  const pts = trace.points;
  const t0 = pts[0].event_ts;
  const t1 = pts[pts.length - 1].event_ts;
  const delays = pts.map((p) => (p.arrival_ts - p.event_ts) / 1000);
  const max = niceMax(Math.max(5, ...delays));
  const x = (ts: number) => m.l + (iw * (ts - t0)) / Math.max(1, t1 - t0);
  const y = (d: number) => m.t + ih - (ih * d) / max;
  const hs = pts.filter((p) => p.status === "H");
  const gapStart = hs[0]?.event_ts;
  const gapEnd = hs[hs.length - 1]?.event_ts;

  return (
    <div>
      <div className="legend" style={{ marginBottom: 8 }}>
        <span><i className="key key-1" style={{ borderRadius: "50%" }} />Live packet (L)</span>
        <span><i className="key" style={{ background: "var(--series-3)", borderRadius: "50%" }} />Buffered packet (H), accepted</span>
        <span><i className="swatch" style={{ background: "var(--surface-3)" }} />No network</span>
      </div>
      <div ref={ref} className="chart-wrap">
        <svg className="chart" width={width} height={h} role="img"
          aria-label={`${trace.vehicle_id} lost network for ${trace.gap_s} seconds; ${hs.length} buffered packets arrived late and were all accepted.`}
          onMouseLeave={() => setHover(null)}
          onMouseMove={(e) => {
            const r = (e.currentTarget as SVGSVGElement).getBoundingClientRect();
            const mx = e.clientX - r.left;
            const my = e.clientY - r.top;
            let best = 0;
            let bd = Infinity;
            pts.forEach((p, i) => {
              const d = (x(p.event_ts) - mx) ** 2 + (y(delays[i]) - my) ** 2;
              if (d < bd) { bd = d; best = i; }
            });
            setHover(bd < 900 ? best : null);
          }}>
          {gapStart != null && gapEnd != null && (
            <rect x={x(gapStart) - 3} y={m.t} width={Math.max(6, x(gapEnd) - x(gapStart) + 6)} height={ih} fill="var(--surface-3)" />
          )}
          {ticks(0, max).map((t) => (
            <g key={t}>
              <line className="grid-line" x1={m.l} x2={m.l + iw} y1={y(t)} y2={y(t)} />
              <text x={m.l - 8} y={y(t)} dy="0.32em" textAnchor="end" className="tabular">{t}s</text>
            </g>
          ))}
          <line className="axis-line" x1={m.l} x2={m.l + iw} y1={m.t + ih} y2={m.t + ih} />
          <text x={m.l} y={h - 8}>event time →</text>
          <text x={m.l + iw} y={h - 8} textAnchor="end">delay = arrival − event</text>
          {pts.map((p, i) => (
            <circle key={i} cx={x(p.event_ts)} cy={y(delays[i])} r={hover === i ? 5 : 4}
              fill={p.status === "H" ? "var(--series-3)" : "var(--series-1)"} stroke="var(--surface-1)" strokeWidth={2} />
          ))}
          {hs.length > 0 && (
            <text x={x(hs[0].event_ts) + 6} y={y(delays[pts.indexOf(hs[0])]) - 10} style={{ fill: "var(--text-primary)", fontWeight: 600 }}>
              {hs.length} buffered packets, up to {Math.round(Math.max(...delays))} s late
            </text>
          )}
        </svg>
        {hover != null && (
          <div className="tooltip" style={{ left: Math.min(x(pts[hover].event_ts) + 12, width - 180), top: 8 }}>
            <div style={{ fontWeight: 600, marginBottom: 4 }}>{pts[hover].status === "H" ? "Buffered (H)" : "Live (L)"} packet</div>
            <div className="row"><span>Arrived late by</span><b>{delays[hover].toFixed(1)} s</b></div>
            <div className="row"><span>Outcome</span><b>{pts[hover].status === "H" ? "accepted, tagged late" : "accepted"}</b></div>
          </div>
        )}
      </div>
      <TableToggle open={table} onClick={() => setTable(!table)} />
      {table && (
        <div style={{ maxHeight: 200, overflow: "auto", marginTop: 8 }}>
          <table className="data">
            <thead><tr><th>Event time (s)</th><th>Type</th><th className="num">Delay (s)</th></tr></thead>
            <tbody>{pts.map((p, i) => <tr key={i}><td>{Math.round((p.event_ts - t0) / 1000)}</td><td>{p.status === "H" ? "Buffered" : "Live"}</td><td className="num">{delays[i].toFixed(1)}</td></tr>)}</tbody>
          </table>
        </div>
      )}
    </div>
  );
}

/* ====================================================================== */
/* Area sparkline for pipeline throughput                                 */
/* ====================================================================== */
export function Sparkline({ values, height = 56, label }: { values: number[]; height?: number; label: string }) {
  const [ref, width] = useWidth<HTMLDivElement>(300);
  if (values.length < 2) return <div ref={ref} style={{ height }} />;
  const lo = Math.min(...values) * 0.95;
  const hi = Math.max(...values) * 1.02;
  const x = (i: number) => (width * i) / (values.length - 1);
  const y = (v: number) => height - 4 - ((height - 8) * (v - lo)) / (hi - lo || 1);
  const line = values.map((v, i) => `${i ? "L" : "M"}${x(i)},${y(v)}`).join(" ");
  return (
    <div ref={ref}>
      <svg className="chart" width={width} height={height} role="img" aria-label={label}>
        <path d={`${line} L${width},${height} L0,${height} Z`} fill="var(--series-1-wash)" />
        <path d={line} fill="none" stroke="var(--series-1)" strokeWidth={2} strokeLinejoin="round" />
        <circle cx={x(values.length - 1)} cy={y(values[values.length - 1])} r={4} fill="var(--series-1)" stroke="var(--surface-1)" strokeWidth={2} />
      </svg>
    </div>
  );
}

export function ChartNote({ children }: { children: ReactNode }) {
  return <p className="note" style={{ marginTop: 10 }}>{children}</p>;
}
