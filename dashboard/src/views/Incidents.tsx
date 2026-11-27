import { useMemo, useState } from "react";
import { useSnapshot } from "../data";
import type { IncidentStatus, IncidentType } from "../data/types";
import { EvidenceCard } from "../components/EvidenceCard";
import { LatePill, SeverityBadge, StatusPill } from "../components/ui";
import { TYPE_LABEL, ago } from "../lib/format";

type StatusFilter = "ACTIVE" | IncidentStatus | "ALL";

export function Incidents({ selectedId }: { selectedId?: string }) {
  const snap = useSnapshot();
  const [status, setStatus] = useState<StatusFilter>("ACTIVE");
  const [type, setType] = useState<IncidentType | "ALL">("ALL");
  const [notifiedOnly, setNotifiedOnly] = useState(true);

  const list = useMemo(
    () =>
      snap.incidents
        .filter((i) => (status === "ALL" ? true : status === "ACTIVE" ? i.status === "OPEN" || i.status === "DISPUTED" : i.status === status))
        .filter((i) => (type === "ALL" ? true : i.type === type))
        .filter((i) => (notifiedOnly ? i.notified : true))
        .sort((a, b) => b.severity_score - a.severity_score || b.last_ts - a.last_ts),
    [snap.incidents, status, type, notifiedOnly],
  );

  const selected = snap.incidents.find((i) => i.incident_id === selectedId) ?? list[0];
  const suppressed = snap.incidents.filter((i) => !i.notified).length;

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Incident inbox</h1>
          <p className="muted">Ranked by severity. Each incident groups related events and carries its own evidence.</p>
        </div>
        <div className="filters" role="group" aria-label="Filters">
          <div className="seg" role="group" aria-label="Status">
            {(["ACTIVE", "DISPUTED", "CONFIRMED", "DISMISSED", "ALL"] as StatusFilter[]).map((s) => (
              <button key={s} aria-pressed={status === s} onClick={() => setStatus(s)}>
                {s === "ACTIVE" ? "Needs action" : s === "ALL" ? "All" : s[0] + s.slice(1).toLowerCase()}
              </button>
            ))}
          </div>
          <select className="select" value={type} onChange={(e) => setType(e.target.value as IncidentType | "ALL")} aria-label="Incident type">
            <option value="ALL">All types</option>
            {(Object.keys(TYPE_LABEL) as IncidentType[]).map((t) => <option key={t} value={t}>{TYPE_LABEL[t]}</option>)}
          </select>
          <label className="tiny" style={{ display: "inline-flex", gap: 6, alignItems: "center" }}>
            <input type="checkbox" checked={notifiedOnly} onChange={(e) => setNotifiedOnly(e.target.checked)} />
            Notified only ({suppressed} below threshold hidden)
          </label>
        </div>
      </div>

      <div className="split">
        <section className="card" aria-label="Incidents">
          <div className="inbox" role="listbox" aria-label="Incident list">
            {list.length === 0 && <p className="empty">Nothing here. Change the filters to see more.</p>}
            {list.map((i) => (
              <a
                key={i.incident_id}
                role="option"
                aria-selected={selected?.incident_id === i.incident_id}
                className="inbox-item"
                href={`#/incidents/${i.incident_id}`}
                style={{ color: "inherit", textDecoration: "none" }}
              >
                <SeverityBadge score={i.severity_score} />
                <span className="title">{TYPE_LABEL[i.type]}</span>
                <span className="tiny muted">{ago(i.last_ts, snap.now)}</span>
                <span className="meta">
                  <span>{i.vehicle_id}</span>
                  <span>·</span>
                  <span>{i.n_events} event{i.n_events > 1 ? "s" : ""}</span>
                  <StatusPill status={i.status} />
                  {i.detected_late && <LatePill />}
                </span>
              </a>
            ))}
          </div>
        </section>
        {selected ? <EvidenceCard incident={selected} role="manager" /> : <div className="card empty">Select an incident to see its evidence.</div>}
      </div>
    </>
  );
}
