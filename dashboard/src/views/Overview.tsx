import { useSnapshot } from "../data";
import { CompareBars, ChartNote, HourlyAlertsChart } from "../components/charts";
import type { SeedResult } from "../data/types";
import { LiveFeed } from "../components/LiveFeed";
import { Fragment } from "react";
import { Card, Icon, SeverityBadge, StatTile } from "../components/ui";
import { TYPE_LABEL, ago, compact, num, pct, needsAttention } from "../lib/format";

export function Overview() {
  const snap = useSnapshot();
  const [st, ts] = snap.benchmark.scores;
  const reduction = st.alerts_per_vehicle_day > 0 ? 1 - ts.alerts_per_vehicle_day / st.alerts_per_vehicle_day : 0;
  const critical = snap.incidents.filter((i) => (i.type === "CRASH" || i.type === "PANIC") && i.status === "OPEN");
  const recent = snap.incidents.filter((i) => i.notified).slice(0, 5);
  const inDeadZone = snap.vehicles.filter((v) => v.in_dead_zone).length;
  const live = snap.benchmark.source === "measured";

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Fleet overview</h1>
          <p className="muted">Same live stream, two systems: device-style thresholds vs TrustStream.</p>
        </div>
      </div>

      {critical.length > 0 && (
        <div className="card" role="alert" style={{ borderColor: "var(--critical)", padding: "12px 16px", display: "flex", gap: 10, alignItems: "center" }}>
          <span style={{ color: "var(--critical)" }}><Icon name="alert" size={18} /></span>
          <strong>{critical.length} safety alert{critical.length > 1 ? "s" : ""} open:</strong>
          <span>{critical.map((c) => `${TYPE_LABEL[c.type]} · ${c.vehicle_id}`).join(" · ")}</span>
          <a className="btn btn-sm" style={{ marginLeft: "auto" }} href={`#/incidents/${critical[0].incident_id}`}>Open</a>
        </div>
      )}

      <LiveFeed />

      <section className="card" id="benchmark" aria-label="Benchmark">
        <div className="compare">
          <div>
            <div className="compare-title"><i className="key key-2" />Static thresholds (typical device alarms)</div>
            <div className="metric-row"><span>Alerts per vehicle-day</span><span>{st.alerts_per_vehicle_day.toFixed(1)}</span></div>
            <div className="metric-row"><span>Precision</span><span>{pct(st.precision)}</span></div>
            <div className="metric-row"><span>Recall</span><span>{pct(st.recall)}</span></div>
            <div className="metric-row"><span>Median time to detect</span><span>{st.median_ttd_s} s</span></div>
          </div>
          <div>
            <div className="compare-title"><i className="key key-1" />TrustStream</div>
            <div className="metric-row"><span>Alerts per vehicle-day</span><span>{ts.alerts_per_vehicle_day.toFixed(1)}</span></div>
            <div className="metric-row"><span>Precision</span><span>{pct(ts.precision)}</span></div>
            <div className="metric-row"><span>Recall</span><span>{pct(ts.recall)}</span></div>
            <div className="metric-row"><span>Median time to detect</span><span>{ts.median_ttd_s} s</span></div>
          </div>
        </div>
      </section>

      <div className="grid grid-3">
        <div className="card stat">
          <div className="stat-label">Fewer alerts reaching the manager</div>
          <div className="hero">{pct(reduction)}</div>
          <div className="stat-foot">{st.alerts_per_vehicle_day.toFixed(1)} → {ts.alerts_per_vehicle_day.toFixed(1)} per vehicle-day · {snap.benchmark.seeds}</div>
        </div>
        <Card title="Alerts per vehicle-day" sub="Lower is better, at similar recall">
          <CompareBars
            label="Alerts per vehicle-day"
            format={(v) => v.toFixed(1)}
            rows={[
              { name: "Static thresholds", value: st.alerts_per_vehicle_day, series: 2 },
              { name: "TrustStream", value: ts.alerts_per_vehicle_day, series: 1 },
            ]}
          />
        </Card>
        <Card title="Precision" sub="Share of alerts that match a real event">
          <CompareBars
            label="Precision"
            format={pct}
            rows={[
              { name: "Static thresholds", value: st.precision, series: 2 },
              { name: "TrustStream", value: ts.precision, series: 1 },
            ]}
          />
        </Card>
      </div>

      {snap.benchmark.per_seed && <SeedTable rows={snap.benchmark.per_seed} />}

      <Card title="Alerts reaching the manager, per hour" sub={live ? "Live run on Condense, 20 vehicles, completed simulated hours" : "One simulated fleet-day, 20 vehicles"}>
        <HourlyAlertsChart data={live ? snap.benchmark.hourly.slice(0, -1) : snap.benchmark.hourly} />
        <ChartNote>{live
          ? "Synthetic data, measured live: every alert is checked against the generator's ground-truth topic. The current, incomplete hour is not shown."
          : "Synthetic data. Thresholds frozen on seeds 1–5; reported numbers come from unseen seeds 6–10."}</ChartNote>
      </Card>

      <ImpactRow alertsAvoidedPerVehicleDay={st.alerts_per_vehicle_day - ts.alerts_per_vehicle_day} vehicles={snap.vehicles.length} falseBefore={st.alerts_per_vehicle_day * (1 - st.precision)} falseAfter={ts.alerts_per_vehicle_day * (1 - ts.precision)} />

      <div className="grid grid-4">
        <StatTile icon="truck" label="Vehicles reporting" value={`${snap.vehicles.length - inDeadZone} / ${snap.vehicles.length}`} foot={inDeadZone ? `${inDeadZone} in a network dead zone, buffering` : "All online"} />
        <StatTile icon="inbox" label="Needs attention" value={num(needsAttention(snap.incidents, snap.now).length)} foot="Notified, open, last hour" />
        <StatTile icon="pipeline" label="Packets processed" value={compact(snap.counters.packets_in)} foot={`${compact(snap.counters.dupes_dropped)} duplicates dropped`} />
        <StatTile icon="signal-off" label="Buffered packets recovered" value={compact(snap.counters.history_accepted)} foot={`${num(snap.counters.dead_zones)} dead zones crossed`} />
      </div>

      <Card title="Latest notified incidents" action={<a className="btn btn-sm" href="#/incidents">View all</a>} pad={false}>
        <div className="inbox" style={{ maxHeight: "none" }}>
          {recent.length === 0 && <p className="empty">No incidents yet.</p>}
          {recent.map((i) => (
            <a key={i.incident_id} className="inbox-item" href={`#/incidents/${i.incident_id}`} style={{ color: "inherit", textDecoration: "none" }}>
              <SeverityBadge score={i.severity_score} />
              <span className="title">{TYPE_LABEL[i.type]} · {i.vehicle_id}</span>
              <span className="tiny muted">{ago(i.last_ts, snap.now)}</span>
              <span className="meta">{i.evidence.why}</span>
            </a>
          ))}
        </div>
      </Card>
    </>
  );
}

/** Business impact, computed from the benchmark with one stated assumption. */
function ImpactRow({ alertsAvoidedPerVehicleDay, vehicles, falseBefore, falseAfter }: { alertsAvoidedPerVehicleDay: number; vehicles: number; falseBefore: number; falseAfter: number }) {
  const avoidedPerHour = (alertsAvoidedPerVehicleDay * vehicles) / 24;
  const falseAvoided = (falseBefore - falseAfter) * vehicles;
  return (
    <section className="card" id="impact" aria-label="Impact">
      <div className="card-head">
        <div>
          <h2>What this means for a {vehicles}-vehicle fleet</h2>
          <p className="card-sub">Computed from the benchmark above.</p>
        </div>
      </div>
      <div className="grid grid-3 card-body" style={{ gap: 0 }}>
        <div className="impact-cell"><div className="stat-value">{Math.round(avoidedPerHour)}</div><div className="stat-foot">fewer alerts to judge every hour</div></div>
        <div className="impact-cell"><div className="stat-value">{Math.round(falseAvoided)}</div><div className="stat-foot">false alarms avoided per day</div></div>
        <div className="impact-cell"><div className="stat-value">100%</div><div className="stat-foot">of crash and panic events delivered: never filtered, by design</div></div>
      </div>
    </section>
  );
}

function SeedTable({ rows }: { rows: SeedResult[] }) {
  const stat = (vals: number[]) => ({ mean: vals.reduce((a, b) => a + b, 0) / vals.length, min: Math.min(...vals), max: Math.max(...vals) });
  const f1 = (v: number) => v.toFixed(1);
  const fp = (v: number) => `${Math.round(v * 100)}%`;
  const cols: { key: "apvd" | "precision" | "recall"; label: string; f: (v: number) => string }[] = [
    { key: "apvd", label: "Alerts / vehicle-day", f: f1 },
    { key: "precision", label: "Precision", f: fp },
    { key: "recall", label: "Recall", f: fp },
  ];
  return (
    <Card title="Held-out seeds" sub="Thresholds frozen on seeds 1–5. Each row is one simulated fleet-day streamed through the pipeline; the summary row shows mean (min–max)." pad={false}>
      <div style={{ overflowX: "auto" }}>
        <table className="data seed-table">
          <thead>
            <tr>
              <th rowSpan={2}>Seed</th>
              {cols.map((c) => <th key={c.key} colSpan={2} className="num">{c.label}</th>)}
            </tr>
            <tr>
              {cols.map((c) => (
                <Fragment key={c.key}>
                  <th className="num"><i className="key key-2" /> Static</th>
                  <th className="num"><i className="key key-1" /> TrustStream</th>
                </Fragment>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.seed}>
                <td>{r.seed}</td>
                {cols.map((c) => (
                  <Fragment key={c.key}>
                    <td className="num">{c.f(r.static[c.key])}</td>
                    <td className="num">{c.f(r.truststream[c.key])}</td>
                  </Fragment>
                ))}
              </tr>
            ))}
            <tr className="summary">
              <td>Mean (range)</td>
              {cols.map((c) => {
                const s1 = stat(rows.map((r) => r.static[c.key]));
                const s2 = stat(rows.map((r) => r.truststream[c.key]));
                return (
                  <Fragment key={c.key}>
                    <td className="num">{c.f(s1.mean)} <span className="muted">({c.f(s1.min)}–{c.f(s1.max)})</span></td>
                    <td className="num">{c.f(s2.mean)} <span className="muted">({c.f(s2.min)}–{c.f(s2.max)})</span></td>
                  </Fragment>
                );
              })}
            </tr>
          </tbody>
        </table>
      </div>
    </Card>
  );
}
