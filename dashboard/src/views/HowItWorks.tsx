import { ARCHITECTURE_SVG } from "../components/architectureSvg";
import { Card } from "../components/ui";

const STAGES = [
  {
    name: "Sanitize",
    does: [
      "Drops retransmitted packets by msg_id (30-minute window).",
      "Live packets may be 30 s late; buffered (H) packets from dead zones up to 30 min.",
      "Freezes position while parked and rejects impossible GPS jumps (> 150 km/h implied).",
      "Sends malformed or out-of-range packets to dead_letter with a reason.",
    ],
  },
  {
    name: "Detect",
    does: [
      "Static rules: the baseline a typical device alarm would fire.",
      "Adaptive rules: each vehicle's own running normal (EWMA), z < −3 plus an absolute floor.",
      "Geofences on de-jittered positions only; overspeed must last 10 s.",
      "Crash and panic patterns bypass every filter.",
    ],
  },
  {
    name: "Incident",
    does: [
      "Groups detections of one type per vehicle within 5 minutes.",
      "Scores severity 0–100; notifies the manager at 50+ (crash and panic always).",
      "Writes a template 'why' sentence and the evidence timeline; no generated text.",
      "Records the topic, partition and offsets of every input as the proof trail.",
    ],
  },
];

export function HowItWorks() {
  return (
    <>
      <div className="page-head">
        <div>
          <h1>How it works</h1>
          <p className="muted">One real-time pipeline on Condense, from messy device packets to a few incidents a manager can trust.</p>
        </div>
      </div>

      <Card title="Architecture" sub="Each arrow is a Kafka topic (prefix truststream_) or a call, labelled with what flows.">
        <figure className="diagram">
          <div className="diagram-svg" dangerouslySetInnerHTML={{ __html: ARCHITECTURE_SVG }} />
          <figcaption className="note">
            Device packets become incidents in three custom Condense apps, raw → clean → curated. Only the benchmark scorer reads the generator's truth topic, so the detectors can't see the answers. Manager decisions on disputes flow back and adjust per-vehicle weights.
          </figcaption>
        </figure>
      </Card>

      <div className="grid grid-3">
        {STAGES.map((s) => (
          <Card key={s.name} title={s.name}>
            <ul className="bullets">{s.does.map((d) => <li key={d}>{d}</li>)}</ul>
          </Card>
        ))}
      </div>

      <div className="grid grid-2">
        <Card title="How the numbers are measured">
          <ul className="bullets">
            <li>The generator injects labelled events (harsh brakes, overspeed, idle, crash, panic) and <strong>hard negatives</strong> designed to fool thresholds: firm city-bus braking, GPS jitter, ignition flicker.</li>
            <li>Thresholds are tuned on seeds 1–5 and frozen. Reported numbers come from <strong>unseen seeds 6–10</strong>, as the mean and range.</li>
            <li>An alert is correct when the vehicle and type match a truth event within [start, end + 60 s]. Each truth event counts once.</li>
            <li>Every run streams through the live Condense pipeline. Nothing is computed in batch from files.</li>
          </ul>
        </Card>
        <Card title="Limitations, stated plainly">
          <ul className="bullets">
            <li>All data is synthetic. The results show the method works, not real-world accuracy.</li>
            <li>We built both the generator and the detectors. Held-out seeds reduce this bias but don't remove it.</li>
            <li>Thresholds suit this fleet mix; a real deployment would calibrate per fleet.</li>
            <li>The packet format is loosely modelled on AIS-140-style trackers. We make no compliance claim.</li>
            <li>New vehicles use static rules for their first 200 samples, and their alerts are marked "uncalibrated".</li>
          </ul>
        </Card>
      </div>

      <Card title="Why a fleet would pay for this" sub="Business case. Pricing and rollout figures are illustrative, not quotes.">
        <div className="grid grid-3" style={{ gap: 16 }}>
          <div>
            <h3 style={{ marginBottom: 6 }}>Who pays</h3>
            <ul className="bullets">
              <li><strong>Fleet operators</strong> (trucking, buses, logistics): fewer false alerts, faster response to the real ones.</li>
              <li><strong>Insurers</strong>: evidence-backed incidents for usage-based insurance and claims.</li>
              <li><strong>Telematics and OEM platforms</strong>: an alert-quality layer they can offer on top of their device data.</li>
            </ul>
          </div>
          <div>
            <h3 style={{ marginBottom: 6 }}>How it fits in</h3>
            <ul className="bullets">
              <li>Runs on the packets fleets already stream. No new hardware.</li>
              <li>Works with any tracker that sends position, speed and acceleration, including AIS-140-style devices.</li>
              <li>Built on Condense, so it can run in the customer's own cloud (BYOC), as Condense's large OEM deployments do.</li>
            </ul>
          </div>
          <div>
            <h3 style={{ marginBottom: 6 }}>Rollout</h3>
            <ul className="bullets">
              <li><strong>Pilot:</strong> one depot, 50–100 vehicles, run beside the existing alarms for 4 weeks and compare.</li>
              <li><strong>Pricing:</strong> per vehicle per month, plus an insurer export tier.</li>
              <li><strong>Scale:</strong> every topic is keyed by vehicle, so more vehicles means more partitions and app replicas, not a redesign.</li>
            </ul>
          </div>
        </div>
      </Card>

      <Card title="Built for Configure 2026: disclosures">
        <ul className="bullets">
          <li>The pipeline, generator, Condense applications and read API were written inside the 48-hour build window.</li>
          <li>This dashboard frontend was prepared before the window with mock data, which the rules allow when disclosed.</li>
          <li>AI tools: Claude (planning, code and writing help) and Condense's Vapr assistant (platform questions). The team reviewed and tested everything submitted.</li>
          <li>Open-source libraries: React, Vite, Leaflet and React-Leaflet. Map tiles © OpenStreetMap contributors and © CARTO.</li>
        </ul>
      </Card>
    </>
  );
}
