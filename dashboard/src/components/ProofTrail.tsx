import type { Incident } from "../data/types";
import { clock } from "../lib/format";
import { Icon } from "./ui";

const STAGE_LABEL = { raw: "Raw", clean: "Clean", detected: "Curated", incident: "Curated" } as const;

/**
 * Provenance of one incident through the Condense pipeline: which topic,
 * partition and offsets fed each step. Anyone can replay those offsets and get
 * the same incident, which is what "provable" means here.
 */
export function ProofTrail({ incident }: { incident: Incident }) {
  if (!incident.lineage?.length) return null;
  return (
    <details className="proof" open>
      <summary>
        <Icon name="pipeline" size={14} /> Proof trail through the Condense pipeline
        <span className="tiny muted"> · replay these offsets to reproduce this incident</span>
      </summary>
      <ol className="proof-steps">
        {incident.lineage.map((h) => (
          <li key={h.stage}>
            <div className="proof-dot" aria-hidden />
            <div className="proof-body">
              <div className="proof-head">
                <span className="layer">{STAGE_LABEL[h.stage]}</span>
                <strong>{h.app}</strong>
                <span className="tiny muted tabular">{clock(h.ts)}</span>
              </div>
              <div className="mono proof-topic">
                {h.topic} · partition {h.partition} · {h.records > 1 ? `offsets ${h.offset}–${h.offset + h.records - 1}` : `offset ${h.offset}`} ({h.records} record{h.records > 1 ? "s" : ""})
              </div>
              <div className="tiny muted">{h.note}</div>
            </div>
          </li>
        ))}
      </ol>
    </details>
  );
}
