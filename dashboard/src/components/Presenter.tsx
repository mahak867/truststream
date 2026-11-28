import { useCallback, useEffect, useState } from "react";
import { useSource, useSnapshot } from "../data";
import type { DataSource, Snapshot } from "../data/types";
import { Icon } from "./ui";

interface Step {
  title: string;
  route: string;
  /** Element id to scroll into view after navigating. */
  focus?: string;
  say: string;
  run?: (src: DataSource, snap: Snapshot) => Promise<void>;
}

/** Picks a moving truck so the dead-zone scene always has a visible burst. */
function demoTruck(snap: Snapshot) {
  return (snap.vehicles.find((v) => v.vehicle_type === "TRUCK" && !v.in_dead_zone && v.speed_kph > 20) ?? snap.vehicles[0]).vehicle_id;
}

/** Narration mirrors 03_PITCH.md so the video and the live demo tell one story. */
const STEPS: Step[] = [
  {
    title: "The problem",
    route: "#/",
    focus: "top",
    say: "Fleet managers get dozens of telematics alerts per vehicle per day and act on a handful. GPS jitter, network dead zones and crude thresholds create noise, so drivers stop trusting the system. Everything you see is synthetic data.",
  },
  {
    title: "Built on Condense",
    route: "#/pipeline",
    focus: "top",
    say: "Device packets enter through a custom input connector. Three custom Condense apps (Sanitize, Detect and Incident) take them from raw to clean to curated, and a custom output connector serves this app over Condense's HTTPS ingress. Every topic is keyed by vehicle.",
  },
  {
    title: "Same stream, two systems",
    route: "#/",
    focus: "live-feed",
    say: "On the left, typical device alarms: most are false because of GPS jitter, firm-but-normal braking and duplicates, and we know that because the generator logs the truth. On the right, TrustStream: a few grouped incidents, each with evidence.",
  },
  {
    title: "Measured, not claimed",
    route: "#/",
    focus: "benchmark",
    say: "Thresholds were frozen on seeds one to five; these numbers come from unseen seeds six to ten. Far fewer alerts per vehicle-day, much higher precision, and recall stays close.",
  },
  {
    title: "Every incident carries proof",
    route: "#/incidents",
    focus: "top",
    say: "The evidence card shows why it fired: this truck's own normal braking, today's spike and the timeline. The proof trail lists the exact topic offsets in Condense, so anyone can replay them and get the same incident.",
  },
  {
    title: "Drivers can dispute",
    route: "#/driver",
    focus: "top",
    say: "Drivers see the same evidence and can dispute it. Only a manager's decision lowers the weight, with a floor, so nobody can silence their own alerts.",
  },
  {
    title: "Network dead zone",
    route: "#/pipeline",
    focus: "burst",
    say: "This truck just entered a highway stretch with no signal. Its device buffers packets; when coverage returns they arrive in a burst. Every buffered packet is accepted, duplicates are dropped, and events inside the gap are flagged as recovered, not lost.",
    run: async (src, snap) => src.triggerDeadZone(demoTruck(snap)),
  },
  {
    title: "Safety always gets through",
    route: "#/",
    focus: "top",
    say: "A panic-button press bypasses every filter and reaches the manager within seconds. Crash and panic can never be disputed down.",
    run: async (src, snap) => {
      // a vehicle with coverage, and not the dead-zone truck, so the alert arrives within seconds
      const dz = demoTruck(snap);
      const v = snap.vehicles.find((x) => x.vehicle_id !== dz && !x.in_dead_zone) ?? snap.vehicles[0];
      return src.triggerPanic(v.vehicle_id);
    },
  },
  {
    title: "Why it matters",
    route: "#/",
    focus: "impact",
    say: "TrustStream sits on top of existing tracking devices, priced per vehicle per month, with incident exports for usage-based insurance. Fewer alerts, each one proven, and the ones that matter always get through.",
  },
];

export function Presenter({ onClose }: { onClose: () => void }) {
  const src = useSource();
  const snap = useSnapshot();
  const [i, setI] = useState(0);
  const step = STEPS[i];

  const go = useCallback(
    async (n: number) => {
      const next = Math.max(0, Math.min(STEPS.length - 1, n));
      setI(next);
      const s = STEPS[next];
      if (window.location.hash !== s.route) window.location.hash = s.route;
      if (s.run) await s.run(src, src.getSnapshot());
      window.setTimeout(() => {
        if (!s.focus || s.focus === "top") window.scrollTo({ top: 0, behavior: "smooth" });
        else document.getElementById(s.focus)?.scrollIntoView({ behavior: "smooth", block: "center" });
      }, s.run ? 400 : 150);
    },
    [src],
  );

  useEffect(() => {
    void go(0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      if (e.key === "ArrowRight" || e.key === "PageDown") void go(i + 1);
      if (e.key === "ArrowLeft" || e.key === "PageUp") void go(i - 1);
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [i, go, onClose]);

  return (
    <aside className="presenter" role="dialog" aria-label="Guided demo" aria-live="polite">
      <div className="presenter-progress" aria-hidden>
        {STEPS.map((_, k) => <span key={k} className={k <= i ? "on" : ""} />)}
      </div>
      <div className="presenter-body">
        <div className="presenter-step tiny muted">Step {i + 1} of {STEPS.length} · {snap.vehicles.length} vehicles live</div>
        <h2>{step.title}</h2>
        <p>{step.say}</p>
      </div>
      <div className="presenter-actions">
        <button className="btn btn-sm" onClick={() => go(i - 1)} disabled={i === 0} aria-label="Previous step">←</button>
        {i < STEPS.length - 1 ? (
          <button className="btn btn-primary btn-sm" onClick={() => go(i + 1)}>Next <Icon name="arrow" size={14} /></button>
        ) : (
          <button className="btn btn-primary btn-sm" onClick={onClose}>Finish</button>
        )}
        <button className="btn btn-sm" onClick={onClose} aria-label="Exit guided demo"><Icon name="x" size={14} /></button>
      </div>
    </aside>
  );
}
