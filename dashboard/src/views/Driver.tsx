import { useEffect, useState } from "react";
import { useSnapshot } from "../data";
import { EvidenceCard } from "../components/EvidenceCard";
import { Card, Icon, SeverityBadge, StatusPill } from "../components/ui";
import { TYPE_LABEL, ago } from "../lib/format";

/**
 * Driver view: the same evidence the manager sees, for one vehicle.
 * In production this would sit behind the driver's own login; for the demo a
 * selector stands in for authentication.
 */
export function Driver() {
  const snap = useSnapshot();
  // Default to a driver who has something to act on: an open, disputable, notified incident.
  const actionable = snap.incidents.find((i) => i.status === "OPEN" && i.notified && i.type !== "CRASH" && i.type !== "PANIC");
  // The default is worked out on every render, so it still appears when the first snapshot arrives after the page opens.
  const [picked, setVehicleId] = useState<string | undefined>();
  const vehicleId = picked ?? actionable?.vehicle_id ?? snap.vehicles[0]?.vehicle_id;
  useEffect(() => {
    if (!picked && vehicleId) setVehicleId(vehicleId); // pin the default once data has arrived
  }, [picked, vehicleId]);
  const v = snap.vehicles.find((x) => x.vehicle_id === vehicleId);
  const mine = snap.incidents.filter((i) => i.vehicle_id === vehicleId && i.notified).sort((a, b) => b.last_ts - a.last_ts);
  const [selectedId, setSelectedId] = useState<string | undefined>();
  const selected = mine.find((i) => i.incident_id === selectedId) ?? mine[0];
  const confirmed = mine.filter((i) => i.status === "CONFIRMED").length;
  const dismissed = mine.filter((i) => i.status === "DISMISSED").length;

  if (!v) return <p className="muted">No vehicles yet.</p>;

  return (
    <>
      <div className="page-head">
        <div className="driver-hero">
          <div className="avatar" aria-hidden>{v.driver_name.slice(0, 1)}</div>
          <div>
            <h1>{v.driver_name}</h1>
            <p className="muted">{v.vehicle_id} · {v.vehicle_type === "BUS" ? "City bus" : "Truck"} · {v.route}</p>
          </div>
        </div>
        <label className="filters tiny muted">
          Demo: view as driver of
          <select className="select" value={vehicleId} onChange={(e) => { setVehicleId(e.target.value); setSelectedId(undefined); }}>
            {snap.vehicles.map((x) => <option key={x.vehicle_id} value={x.vehicle_id}>{x.vehicle_id} · {x.driver_name}</option>)}
          </select>
        </label>
      </div>

      <div className="demo-banner">
        <Icon name="info" />
        <div>
          <strong>What drivers see.</strong> Every alert your manager receives about your vehicle appears here with the same evidence.
          If something was flagged unfairly, dispute it and explain. Crash and panic alerts are safety alerts and can't be disputed.
        </div>
      </div>

      <div className="grid grid-3">
        <Card title="Incidents this shift"><div className="stat-value">{mine.length}</div></Card>
        <Card title="Confirmed by manager"><div className="stat-value">{confirmed}</div></Card>
        <Card title="Dismissed after your dispute"><div className="stat-value">{dismissed}</div></Card>
      </div>

      <div className="split">
        <section className="card" aria-label="Your incidents">
          <div className="inbox" role="listbox">
            {mine.length === 0 && <p className="empty">No incidents on your vehicle. Drive safe!</p>}
            {mine.map((i) => (
              <button key={i.incident_id} role="option" className="inbox-item" aria-selected={selected?.incident_id === i.incident_id} onClick={() => setSelectedId(i.incident_id)}>
                <SeverityBadge score={i.severity_score} />
                <span className="title">{TYPE_LABEL[i.type]}</span>
                <span className="tiny muted">{ago(i.last_ts, snap.now)}</span>
                <span className="meta"><StatusPill status={i.status} /></span>
              </button>
            ))}
          </div>
        </section>
        {selected ? <EvidenceCard incident={selected} role="driver" /> : <div className="card empty">No incident selected.</div>}
      </div>
    </>
  );
}
