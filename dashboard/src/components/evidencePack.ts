import type { Incident, Vehicle } from "../data/types";
import { TYPE_LABEL } from "../lib/format";

/**
 * Evidence pack: a self-contained, printable report for one incident, for an insurer, a claims
 * handler or a driver dispute. Everything in it comes from the incident record the pipeline
 * produced. It adds a SHA-256 fingerprint of that record so a later copy can be checked
 * against it.
 */

const esc = (s: unknown) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const iso = (ts: number) => new Date(ts).toISOString().replace("T", " ").replace(/\.\d+Z$/, " UTC");
const num = (v: number) => (Math.abs(v) < 10 ? v.toFixed(2) : v.toFixed(0));

async function sha256(text: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function chartSvg(inc: Incident): string {
  const ev = inc.evidence;
  const pts = ev.timeline;
  if (pts.length < 2) return "<p class='muted'>No signal window recorded for this incident.</p>";
  const W = 720, H = 220, m = { l: 48, r: 12, t: 12, b: 28 };
  const locked = inc.type === "CRASH" || inc.type === "PANIC";
  const vals = pts.map((p) => p.value);
  const extra = [...(ev.baseline_std > 0 ? [ev.baseline_mean - 2 * ev.baseline_std, ev.baseline_mean + 2 * ev.baseline_std] : []),
    ...(!locked && ev.threshold != null ? [ev.threshold] : [])];
  let lo = Math.min(...vals, ...extra), hi = Math.max(...vals, ...extra);
  const pad = (hi - lo || 1) * 0.12; lo -= pad; hi += pad;
  const t0 = pts[0].ts, t1 = pts[pts.length - 1].ts;
  const x = (t: number) => m.l + ((W - m.l - m.r) * (t - t0)) / Math.max(1, t1 - t0);
  const y = (v: number) => m.t + (H - m.t - m.b) - ((H - m.t - m.b) * (v - lo)) / (hi - lo);
  const band = ev.baseline_std > 0
    ? `<rect x="${m.l}" width="${W - m.l - m.r}" y="${y(ev.baseline_mean + 2 * ev.baseline_std)}" height="${Math.max(1, y(ev.baseline_mean - 2 * ev.baseline_std) - y(ev.baseline_mean + 2 * ev.baseline_std))}" fill="#257de0" opacity="0.12"/>`
    : "";
  const thr = !locked && ev.threshold != null
    ? `<line x1="${m.l}" x2="${W - m.r}" y1="${y(ev.threshold)}" y2="${y(ev.threshold)}" stroke="#555" stroke-dasharray="5 4"/><text x="${m.l + 4}" y="${y(ev.threshold) - 4}" font-size="11" fill="#555">rule ${num(ev.threshold)} ${esc(ev.unit)}</text>`
    : "";
  const line = pts.map((p, i) => `${i ? "L" : "M"}${x(p.ts).toFixed(1)},${y(p.value).toFixed(1)}`).join(" ");
  const ticks = [lo + pad, (lo + hi) / 2, hi - pad].map((v) =>
    `<text x="${m.l - 6}" y="${y(v) + 4}" text-anchor="end" font-size="11" fill="#555">${num(v)}</text>`).join("");
  return `<svg viewBox="0 0 ${W} ${H}" width="100%" role="img" aria-label="${esc(ev.signal)} over the ${Math.round((t1 - t0) / 1000)} s before and after the event">
    ${band}${thr}<path d="${line}" fill="none" stroke="#257de0" stroke-width="2"/>${ticks}
    <text x="${m.l}" y="${H - 8}" font-size="11" fill="#555">${esc(iso(t0))}</text>
    <text x="${W - m.r}" y="${H - 8}" text-anchor="end" font-size="11" fill="#555">${esc(iso(t1))}</text></svg>`;
}

export async function openEvidencePack(inc: Incident, vehicle: Vehicle | undefined, weight: number) {
  const win = window.open("", "_blank"); // opened synchronously inside the click, so pop-up blockers allow it
  if (!win) return;
  const record = JSON.stringify(inc, null, 2);
  const fingerprint = await sha256(record);
  const ev = inc.evidence;
  const locked = inc.type === "CRASH" || inc.type === "PANIC";
  const loc = inc.location ? `${inc.location.lat.toFixed(5)}, ${inc.location.lon.toFixed(5)}` : "Not available";
  const maps = inc.location ? `https://maps.google.com/?q=${inc.location.lat.toFixed(5)},${inc.location.lon.toFixed(5)}` : null;
  const peak = inc.type === "PANIC" ? "Panic button pressed" : inc.type === "CRASH" ? `${num(Math.abs(ev.peak_value))} g impact` : `${num(ev.peak_value)} ${ev.unit}`;
  const rows: [string, string][] = [
    ["Incident", `${TYPE_LABEL[inc.type]} · ${inc.incident_id}`],
    ["Vehicle", `${inc.vehicle_id} (${vehicle?.vehicle_type ?? "vehicle"})`],
    ["Driver", vehicle?.driver_name ?? "Unknown"],
    ["Route", vehicle?.route ?? "Unknown"],
    ["First event", iso(inc.first_ts)],
    ["Last event", iso(inc.last_ts)],
    ["Events grouped", String(inc.n_events)],
    ["Severity", `${inc.severity_score} / 100${inc.notified ? ", manager notified" : ", below the notification threshold"}`],
    ["Status", inc.status + (inc.dispute_reason ? ` · driver's dispute: "${inc.dispute_reason}"` : "")],
    ["Location", loc],
    ["Peak reading", peak],
    ["Vehicle's normal", ev.baseline_std > 0 ? `${num(ev.baseline_mean)} ± ${num(ev.baseline_std)} ${ev.unit} (mean ± std of its own recent history)` : "Not applicable"],
    ["Dispute weight", locked ? "Fixed at 1.00: safety alerts cannot be down-weighted" : weight.toFixed(2)],
    ["Data delivery", inc.detected_late ? "Detected from buffered packets delivered after a network dead zone" : "Live packets"],
    ["Ground truth", inc.truth_match == null ? "Not a benchmark run" : inc.truth_match ? "Matches an injected event (synthetic benchmark)" : "No matching injected event (synthetic benchmark)"],
  ];
  const lineage = inc.lineage.map((h) => `<tr><td>${esc(h.stage)}</td><td>${esc(h.app)}</td><td class="mono">${esc(h.topic)}</td>
    <td class="mono">${h.partition == null ? "–" : h.partition}</td><td class="mono">${h.offset == null ? "keyed by incident_id" : h.offset}</td>
    <td>${h.records}</td><td>${esc(iso(h.ts))}</td><td>${esc(h.note)}</td></tr>`).join("");
  const samples = ev.timeline.slice(-15).map((p) => `<tr><td>${esc(iso(p.ts))}</td><td class="num">${num(p.value)} ${esc(ev.unit)}</td></tr>`).join("");

  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Evidence pack ${esc(inc.incident_id)}</title>
<style>
  :root{color-scheme:light}body{font:14px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif;color:#1a1a1a;background:#fff;max-width:860px;margin:24px auto;padding:0 16px}
  h1{font-size:22px;margin:0 0 4px}h2{font-size:16px;margin:24px 0 8px;border-bottom:1px solid #ddd;padding-bottom:4px}
  .muted{color:#666}.mono{font-family:ui-monospace,Menlo,Consolas,monospace;font-size:12px}.num{text-align:right}
  table{border-collapse:collapse;width:100%}td,th{border-bottom:1px solid #eee;padding:5px 8px;text-align:left;vertical-align:top}th{width:180px;color:#444;font-weight:600}
  .why{background:#f3f7fd;border-left:4px solid #257de0;padding:10px 12px;margin:0}.fp{word-break:break-all}
  .bar{display:flex;gap:8px;margin:12px 0}button{font:inherit;padding:6px 12px;border:1px solid #bbb;border-radius:6px;background:#fff;cursor:pointer}
  @media print{.bar{display:none}body{margin:0}}
</style></head><body>
<div class="bar"><button onclick="window.print()">Print / save as PDF</button><button id="dl">Download the incident record (JSON)</button></div>
<h1>Incident evidence pack</h1>
<p class="muted">TrustStream on Condense · generated ${esc(iso(Date.now()))} · synthetic demo data</p>
<h2>Summary</h2><table>${rows.map(([k, v]) => `<tr><th>${esc(k)}</th><td>${esc(v)}</td></tr>`).join("")}
${maps ? `<tr><th>Map</th><td><a href="${esc(maps)}">${esc(maps)}</a></td></tr>` : ""}</table>
<h2>Why it was flagged</h2><p class="why">${esc(ev.why)}</p>
<p class="muted">This sentence comes from a fixed template filled in with the measured values. No model wrote it.</p>
<h2>Signal: ${esc(ev.signal)} (${esc(ev.unit)})</h2>${chartSvg(inc)}
<p class="muted">Blue band: this vehicle's own normal range (mean ± 2 std).${!locked && ev.threshold != null ? " Dashed line: the rule that fired." : ""}</p>
${samples ? `<table><tr><th>Time</th><th class="num">Reading</th></tr>${samples}</table>` : ""}
<h2>Proof trail through the Condense pipeline</h2>
<table><tr><th>Stage</th><th>App</th><th>Topic</th><th>Partition</th><th>Offset</th><th>Records</th><th>Time</th><th>Note</th></tr>${lineage}</table>
<p class="muted">Replaying these Kafka offsets through the same apps reproduces this incident.</p>
<h2>Integrity</h2><p>SHA-256 of the incident record below: <span class="mono fp">${fingerprint}</span></p>
<p class="muted">Recompute the hash over the downloaded JSON to confirm that this copy has not been changed.</p>
<script id="record" type="application/json">${record.replace(/</g, "\\u003c")}</script>
<script>document.getElementById("dl").onclick=function(){var t=JSON.stringify(JSON.parse(document.getElementById("record").textContent),null,2);var a=document.createElement("a");a.href=URL.createObjectURL(new Blob([t],{type:"application/json"}));a.download=${JSON.stringify(inc.incident_id + ".json")};a.click();};</script>
</body></html>`;
  win.document.open();
  win.document.write(html);
  win.document.close();
}
