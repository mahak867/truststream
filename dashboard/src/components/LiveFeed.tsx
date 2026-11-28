import { useSnapshot } from "../data";
import { TYPE_LABEL, ago } from "../lib/format";
import { Icon, SeverityBadge } from "./ui";

/**
 * The demo's core visual: on the same stream, the static baseline floods the
 * manager while TrustStream sends a few incidents. Every static alarm is
 * scored against the generator's truth topic, so false alarms are labelled.
 */
export function LiveFeed() {
  const snap = useSnapshot();
  const windowMs = 10 * 60_000; // simulated time
  const staticRecent = snap.static_feed.filter((a) => snap.now - a.ts <= windowMs);
  const falseShare = staticRecent.length ? staticRecent.filter((a) => a.verdict === "false").length / staticRecent.length : 0;
  const tsRecent = snap.incidents.filter((i) => i.notified && snap.now - i.last_ts <= windowMs);
  const shownTs = snap.incidents.filter((i) => i.notified).slice(0, 7);

  return (
    <section className="card" aria-label="Live alert feeds">
      <div className="card-head">
        <div>
          <h2>Right now, on the same stream</h2>
          <p className="card-sub">Left: what a manager receives from typical device alarms. Right: what TrustStream sends.</p>
        </div>
      </div>
      <div className="compare feed-compare">
        <div>
          <div className="compare-title">
            <i className="key key-2" />Static thresholds
            <span className="feed-rate tabular">{staticRecent.length} alarms in the last 10 min · {Math.round(falseShare * 100)}% false</span>
          </div>
          <ul className="feed" aria-live="off">
            {snap.static_feed.slice(0, 7).map((a) => (
              <li key={a.id} className="feed-item">
                <span className={`verdict verdict-${a.verdict}`}>
                  <Icon name={a.verdict === "real" ? "check" : "x"} size={12} />
                  {a.verdict === "real" ? "Real" : "False alarm"}
                </span>
                <span className="feed-main">
                  <span><strong>{TYPE_LABEL[a.type]}</strong> · {a.vehicle_id} · <span className="tabular">{a.reading}</span></span>
                  <span className="feed-cause">{a.cause}</span>
                </span>
                <span className="tiny muted tabular">{ago(a.ts, snap.now)}</span>
              </li>
            ))}
          </ul>
        </div>
        <div>
          <div className="compare-title">
            <i className="key key-1" />TrustStream
            <span className="feed-rate tabular">{tsRecent.length} incident{tsRecent.length === 1 ? "" : "s"} in the last 10 minutes</span>
          </div>
          <ul className="feed">
            {shownTs.map((i) => (
              <li key={i.incident_id} className="feed-item">
                <SeverityBadge score={i.severity_score} />
                <a className="feed-main" href={`#/incidents/${i.incident_id}`}>
                  <span><strong>{TYPE_LABEL[i.type]}</strong> · {i.vehicle_id}</span>
                  <span className="feed-cause">{i.n_events} event{i.n_events > 1 ? "s" : ""} grouped · evidence attached{i.detected_late ? " · recovered after dead zone" : ""}</span>
                </a>
                <span className="tiny muted tabular">{ago(i.last_ts, snap.now)}</span>
              </li>
            ))}
          </ul>
        </div>
      </div>
    </section>
  );
}
