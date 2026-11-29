import { Fragment, useEffect, useState } from "react";
import { useSnapshot, useSource } from "../data";
import { BurstChart, Sparkline } from "../components/charts";
import { Card, Icon, StatTile } from "../components/ui";
import { clock, compact, num } from "../lib/format";

const STAGES = [
  { kind: "Input connector", name: "Fleet generator", topic: "truststream_raw_telemetry", custom: true },
  { kind: "Custom app", name: "Sanitize", topic: "truststream_clean_telemetry · dead_letter", custom: true },
  { kind: "Custom app", name: "Detect (incl. geofence)", topic: "truststream_events_detected", custom: true },
  { kind: "Custom app", name: "Incident", topic: "truststream_incidents_ranked", custom: true },
  { kind: "Output connector", name: "TrustStream API", topic: "HTTPS · dashboard + live benchmark", custom: true },
];

const REASON_LABEL: Record<string, string> = {
  schema_missing_field: "Missing field",
  out_of_range: "Out of range",
  too_late: "Too late",
  bad_type: "Wrong type",
};

export function Pipeline() {
  const snap = useSnapshot();
  const src = useSource();
  const c = snap.counters;
  // Default to a moving truck with network coverage, so demo alerts arrive immediately.
  const [picked, setVehicleId] = useState<string | undefined>();
  const vehicleId = picked
    ?? (snap.vehicles.find((v) => v.vehicle_type === "TRUCK" && !v.in_dead_zone && v.speed_kph > 20) ?? snap.vehicles[0])?.vehicle_id
    ?? "KA01-T001";
  useEffect(() => {
    if (!picked && snap.vehicles.length) setVehicleId(vehicleId); // pin the default once data has arrived
  }, [picked, snap.vehicles.length, vehicleId]);
  const selectedDead = snap.vehicles.find((v) => v.vehicle_id === vehicleId)?.in_dead_zone;
  const [last, setLast] = useState<string | null>(null);
  const rate = snap.throughput[snap.throughput.length - 1] ?? 0;

  // End-to-end alert latency, measured from this browser: button press -> control topic -> generator ->
  // sanitize -> detect -> incident -> API -> this dashboard. It is what a fleet manager actually waits.
  const [probe, setProbe] = useState<{ vid: string; type: "PANIC" | "CRASH"; label: string; t0: number; before: Set<string> } | null>(null);
  const [alertMs, setAlertMs] = useState<{ type: string; ms: number } | null>(null);

  useEffect(() => {
    if (!probe) return;
    const hit = snap.incidents.find((i) => i.vehicle_id === probe.vid && i.type === probe.type && !probe.before.has(i.incident_id));
    if (hit) {
      const ms = Date.now() - probe.t0;
      setAlertMs({ type: probe.type, ms });
      setLast(`${probe.label} on ${probe.vid} reached this dashboard in ${(ms / 1000).toFixed(1)} s, end to end through Condense.`);
      setProbe(null);
    } else if (Date.now() - probe.t0 > 90_000) {
      setLast(`${probe.label} on ${probe.vid} not back yet. If the vehicle is in a no-signal stretch, it arrives when coverage returns.`);
      setProbe(null);
    }
  }, [snap, probe]);

  async function act(label: string, fn: () => Promise<void>, type?: "PANIC" | "CRASH") {
    const before = new Set(snap.incidents.filter((i) => i.vehicle_id === vehicleId && i.type === type).map((i) => i.incident_id));
    const t0 = Date.now();
    await fn();
    if (type) setProbe({ vid: vehicleId, type, label, t0, before });
    setLast(`${label} sent for ${vehicleId} at ${clock(t0)}${type ? ". Timing it end to end…" : ""}`);
  }

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Pipeline & data quality</h1>
          <p className="muted">What happens to messy device data before anything reaches a manager.</p>
        </div>
      </div>

      <Card title="Condense pipeline" sub="Every topic is keyed by vehicle_id, so the pipeline scales by adding partitions.">
        <div className="flow" role="list">
          {STAGES.map((s, i) => (
            <Fragment key={s.name}>
              {i > 0 && <div className="flow-arrow" aria-hidden><Icon name="arrow" /></div>}
              <div className={`flow-node${s.custom ? " custom" : ""}`} role="listitem">
                <div className="kind">{s.kind}</div>
                <div className="name">{s.name}</div>
                <div className="topic mono">{s.topic}</div>
              </div>
            </Fragment>
          ))}
        </div>
        <p className="note" style={{ marginTop: 12 }}>
          Safety lane: a fourth custom app, <strong>Safety dispatch</strong>, reads crash and panic incidents. It pages the fleet manager at once,
          escalates to an emergency contact if nobody acknowledges within 2 minutes, and writes everything to <span className="mono">truststream_safety_alerts</span>.
          Confirming the incident here is the acknowledgement.
        </p>
      </Card>

      <div className="grid grid-4">
        <StatTile icon="pipeline" label="Packets in" value={compact(c.packets_in)} foot={`${num(rate)} / min now`} />
        <StatTile icon="x" label="Duplicates dropped" value={compact(c.dupes_dropped)} foot="Retransmits deduped by msg_id" />
        <StatTile icon="signal-off" label="Buffered packets accepted" value={compact(c.history_accepted)} foot={`${num(c.dead_zones)} dead zones · up to 30 min late`} />
        <StatTile icon="map" label="GPS jumps suppressed" value={compact(c.jitter_suppressed)} foot="Parked jitter & impossible speed" />
      </div>

      {snap.latency && (
        <Card title="Pipeline latency and freshness" sub="Measured live: how long a safety alert takes to reach the manager, the ingest delay on Condense, and how recently each stage produced data.">
          <div className="grid grid-4" style={{ gap: 12 }}>
            <div>
              <div className="tiny muted">Safety alert → manager, end to end</div>
              <div className="stat-value">{alertMs ? `${(alertMs.ms / 1000).toFixed(1)} s` : "–"}</div>
              <div className="tiny muted">
                {alertMs
                  ? alertMs.type === "CRASH" ? "includes the 10 s no-movement rule" : "button press to this screen"
                  : "Press Panic button below to measure"}
              </div>
            </div>
            <div>
              <div className="tiny muted">Device → clean record, median / p95</div>
              <div className="stat-value">
                {snap.latency.ingest_p50_ms != null ? `${snap.latency.ingest_p50_ms} / ${snap.latency.ingest_p95_ms} ms` : "–"}
              </div>
              <div className="tiny muted">{snap.latency.ingest_p50_ms != null ? "send time to clean record on Condense" : "needs device send timestamps"}</div>
            </div>
            <div><div className="tiny muted">Samples</div><div className="stat-value">{num(snap.latency.samples)}</div></div>
            <div><div className="tiny muted">Stages live</div><div className="stat-value">{Object.values(snap.latency.freshness_s).filter((s) => s < 30).length} / {Object.keys(snap.latency.freshness_s).length}</div></div>
          </div>
          <table className="data" style={{ marginTop: 12 }}>
            <thead><tr><th>Topic</th><th className="num">Last message</th><th>Status</th></tr></thead>
            <tbody>
              {Object.entries(snap.latency.freshness_s).map(([t, s]) => (
                <tr key={t}>
                  <td className="mono">truststream_{t}</td>
                  <td className="num">{s < 1 ? "<1 s ago" : `${Math.round(s)} s ago`}</td>
                  <td>{s < 30 ? <span className="pill" style={{ color: "var(--good-text)" }}><Icon name="check" size={12} /> Live</span> : <span className="pill"><Icon name="clock" size={12} /> Idle</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}

      <div className="grid grid-2">
        <Card title="Throughput" sub="Packets per minute, last 30 minutes">
          <Sparkline values={snap.throughput} label={`Throughput, latest ${rate} packets per minute`} />
          <div className="grid grid-2" style={{ marginTop: 14 }}>
            <div><div className="tiny muted">Quarantined (dead letter)</div><div className="stat-value" style={{ fontSize: 20 }}>{num(c.dead_letter)}</div></div>
            <div><div className="tiny muted">Truth events missed</div><div className="stat-value" style={{ fontSize: 20 }}>{num(c.truth_missed)}</div></div>
          </div>
        </Card>

        <Card title="Demo controls" sub="Trigger real-world situations on one vehicle. In live mode these go to the generator.">
          <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
            <label className="filters tiny muted">
              Vehicle
              <select className="select" value={vehicleId} onChange={(e) => setVehicleId(e.target.value)}>
                {snap.vehicles.map((v) => <option key={v.vehicle_id} value={v.vehicle_id}>{v.vehicle_id} · {v.driver_name}{v.in_dead_zone ? " · no signal" : ""}</option>)}
              </select>
            </label>
            <div className="actions">
              <button className="btn" onClick={() => act("Network dead zone", () => src.triggerDeadZone(vehicleId))}><Icon name="signal-off" /> Network dead zone</button>
              <button className="btn" onClick={() => act("Panic button", () => src.triggerPanic(vehicleId), "PANIC")}><Icon name="bolt" /> Panic button</button>
              <button className="btn btn-danger" onClick={() => act("Crash", () => src.triggerCrash(vehicleId), "CRASH")}><Icon name="alert" /> Crash</button>
            </div>
            <p className="note" aria-live="polite">{last ?? "The dead zone silences the vehicle for 12 s, then its buffered packets arrive as a burst."}</p>
            {selectedDead && <p className="note">{vehicleId} is in a no-signal stretch right now. Its device buffers, so anything triggered here arrives when coverage returns.</p>}
          </div>
        </Card>
      </div>

      <section id="burst">
        <Card
          title="Late data, handled"
          sub={snap.last_burst
            ? `${snap.last_burst.vehicle_id} lost network for ${snap.last_burst.gap_s} s. Its buffered packets arrived in one burst and were all accepted, tagged late.`
            : "Trigger a network dead zone above to see how buffered packets arrive."}
        >
          {snap.last_burst ? <BurstChart trace={snap.last_burst} /> : <p className="empty">No dead-zone recovery yet in this session.</p>}
        </Card>
      </section>

      <Card title="Dead-letter queue" sub="Rejected records and why. Nothing is dropped silently." pad={false}>
        <div style={{ overflow: "auto", maxHeight: 340 }}>
          <table className="data">
            <thead><tr><th>Time</th><th>Vehicle</th><th>Reason</th><th>Detail</th></tr></thead>
            <tbody>
              {snap.deadLetters.map((d, i) => (
                <tr key={`${d.ts}-${i}`}>
                  <td className="tabular">{clock(d.ts)}</td>
                  <td>{d.vehicle_id}</td>
                  <td>{REASON_LABEL[d.reason]}</td>
                  <td className="mono">{d.detail}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>
    </>
  );
}
