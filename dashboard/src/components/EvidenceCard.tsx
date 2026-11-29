import { useState } from "react";
import { useSnapshot, useSource } from "../data";
import type { Incident } from "../data/types";
import { TYPE_LABEL, ago, clock } from "../lib/format";
import { EvidenceChart } from "./charts";
import { ProofTrail } from "./ProofTrail";
import { openEvidencePack } from "./evidencePack";
import { Icon, LatePill, SeverityBadge, StatusPill } from "./ui";

type Role = "manager" | "driver";

export function EvidenceCard({ incident, role }: { incident: Incident; role: Role }) {
  const snap = useSnapshot();
  const src = useSource();
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [disputing, setDisputing] = useState(false);
  const v = snap.vehicles.find((x) => x.vehicle_id === incident.vehicle_id);
  const ev = incident.evidence;
  const locked = incident.type === "CRASH" || incident.type === "PANIC";
  const weight = snap.dispute_weights[`${incident.vehicle_id}|${incident.type}`] ?? 1;
  const fmt = (n: number) => (Math.abs(n) < 10 ? n.toFixed(2) : n.toFixed(0));

  async function run(fn: () => Promise<void>) {
    setBusy(true);
    try {
      await fn();
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="card" aria-labelledby={`h-${incident.incident_id}`}>
      <div className="card-head" style={{ flexWrap: "wrap" }}>
        <div>
          <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
            <h2 id={`h-${incident.incident_id}`} style={{ fontSize: 17 }}>{TYPE_LABEL[incident.type]}</h2>
            <SeverityBadge score={incident.severity_score} />
            <StatusPill status={incident.status} />
            {incident.detected_late && <LatePill />}
            {incident.truth_match != null && (
              <span className="pill" title="Benchmark runs only: checked against the generator's truth topic">
                <Icon name={incident.truth_match ? "check" : "x"} size={12} />
                {incident.truth_match ? "Matches an injected event" : "No matching injected event"}
              </span>
            )}
          </div>
          <p className="card-sub">
            {incident.vehicle_id} · {v?.driver_name ?? "Unknown driver"} · {v?.route} · {clock(incident.last_ts)} ({ago(incident.last_ts, snap.now)}) · <span className="mono">{incident.incident_id}</span>
          </p>
        </div>
        <button className="btn btn-sm" onClick={() => void openEvidencePack(incident, v, weight)}
          title="Printable report for an insurer, a claim or a dispute, with a tamper-evident fingerprint">
          <Icon name="download" size={14} /> Evidence pack
        </button>
      </div>

      <div className="card-body" style={{ display: "flex", flexDirection: "column", gap: 16 }}>
        <p className="why"><strong>Why this was flagged: </strong>{ev.why}</p>

        <EvidenceChart points={ev.timeline} mean={ev.baseline_mean} std={ev.baseline_std}
          threshold={locked ? null : ev.threshold /* crash threshold is in g, the chart shows speed */} unit={ev.unit} signal={ev.signal} />

        <dl className="facts" style={{ margin: 0 }}>
          {incident.type === "PANIC" ? <div><dt>Trigger</dt><dd>Panic button</dd></div>
            : incident.type === "CRASH" ? <div><dt>Impact</dt><dd>{fmt(Math.abs(ev.peak_value))} g</dd></div>
            : <div><dt>Peak</dt><dd>{fmt(ev.peak_value)} {ev.unit}</dd></div>}
          <div><dt>This vehicle's normal</dt><dd>{ev.baseline_std > 0 ? `${fmt(ev.baseline_mean)} ± ${fmt(ev.baseline_std)}` : "—"} {ev.baseline_std > 0 ? ev.unit : ""}</dd></div>
          <div><dt>Events grouped</dt><dd>{incident.n_events} in {Math.max(1, Math.round((incident.last_ts - incident.first_ts) / 60000))} min</dd></div>
          <div><dt>Dispute weight</dt><dd>{locked ? "Fixed 1.00" : weight.toFixed(2)}</dd></div>
        </dl>

        <ProofTrail incident={incident} />

        {incident.dispute_reason && (
          <div className="demo-banner" style={{ borderStyle: "solid" }}>
            <Icon name="flag" />
            <div><strong>Driver's dispute:</strong> “{incident.dispute_reason}”</div>
          </div>
        )}

        {role === "manager" && (
          <div className="actions">
            {(incident.status === "OPEN" || incident.status === "DISPUTED") ? (
              <>
                <button className="btn btn-primary" disabled={busy} onClick={() => run(() => src.decide(incident.incident_id, "CONFIRMED"))}>
                  <Icon name="check" /> Confirm incident
                </button>
                <button className="btn" disabled={busy || locked} onClick={() => run(() => src.decide(incident.incident_id, "DISMISSED"))}
                  title={locked ? "Crash and panic incidents cannot be dismissed" : undefined}>
                  <Icon name="x" /> Dismiss as false alert
                </button>
                <span className="note">
                  {locked
                    ? "Crash and panic incidents can't be dismissed or down-weighted."
                    : `Dismissing lowers this vehicle's ${TYPE_LABEL[incident.type].toLowerCase()} weight by 0.15 (floor 0.50).`}
                </span>
              </>
            ) : (
              <span className="note">Decision recorded: {incident.status.toLowerCase()}.</span>
            )}
          </div>
        )}

        {role === "driver" && (
          <div className="actions" style={{ flexDirection: "column", alignItems: "stretch" }}>
            {incident.status === "OPEN" && !locked && !disputing && (
              <div className="actions">
                <button className="btn" onClick={() => setDisputing(true)}><Icon name="flag" /> Dispute this incident</button>
                <span className="note">Your manager sees the same evidence and decides. Only a manager can lower the weight.</span>
              </div>
            )}
            {disputing && (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  if (!reason.trim()) return;
                  void run(async () => {
                    await src.dispute(incident.incident_id, reason.trim());
                    setDisputing(false);
                    setReason("");
                  });
                }}
                style={{ display: "flex", flexDirection: "column", gap: 8 }}
              >
                <label htmlFor={`r-${incident.incident_id}`} className="tiny muted">What happened? Your manager will read this.</label>
                <textarea id={`r-${incident.incident_id}`} className="textarea" value={reason} maxLength={280}
                  placeholder="e.g. A car cut in front of me; braking was needed." onChange={(e) => setReason(e.target.value)} />
                <div className="actions">
                  <button className="btn btn-primary" type="submit" disabled={busy || !reason.trim()}>Send dispute</button>
                  <button className="btn" type="button" onClick={() => setDisputing(false)}>Cancel</button>
                </div>
              </form>
            )}
            {incident.status === "DISPUTED" && <span className="note">Dispute sent. Waiting for your manager's decision.</span>}
            {incident.status === "DISMISSED" && <span className="note" style={{ color: "var(--good-text)" }}>Your manager dismissed this incident.</span>}
            {incident.status === "CONFIRMED" && <span className="note">Your manager confirmed this incident.</span>}
            {locked && incident.status === "OPEN" && <span className="note">Safety alerts (crash, panic) can't be disputed. Help is being arranged.</span>}
          </div>
        )}
      </div>
    </section>
  );
}
