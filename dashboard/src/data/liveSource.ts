/**
 * Live data source: polls a small read API that serves the curated layer
 * (MongoDB collections written by the Condense output connector) and posts
 * driver disputes / manager decisions back. The API itself is built during the
 * build window; this client only fixes the contract the frontend expects.
 *
 *   GET  {API}/snapshot                -> Snapshot
 *   POST {API}/incidents/:id/dispute   { reason }
 *   POST {API}/incidents/:id/decision  { decision: "CONFIRMED" | "DISMISSED" }
 *   POST {API}/demo/:action            { vehicle_id }   action = dead-zone | panic | crash
 */
import type { DataSource, Decision, Snapshot } from "./types";

const EMPTY: Snapshot = {
  now: Date.now(),
  vehicles: [],
  incidents: [],
  counters: {
    packets_in: 0,
    dupes_dropped: 0,
    history_accepted: 0,
    jitter_suppressed: 0,
    dead_letter: 0,
    dead_zones: 0,
    incidents_open: 0,
    truth_missed: 0,
  },
  throughput: [],
  deadLetters: [],
  benchmark: { source: "measured", seeds: "", scores: [
    { detector: "Static thresholds", alerts_per_vehicle_day: 0, precision: 0, recall: 0, median_ttd_s: 0, p95_ttd_s: 0 },
    { detector: "TrustStream", alerts_per_vehicle_day: 0, precision: 0, recall: 0, median_ttd_s: 0, p95_ttd_s: 0 },
  ], hourly: [] },
  zones: [],
  dispute_weights: {},
  static_feed: [],
  last_burst: null,
};

export class LiveSource implements DataSource {
  readonly mode = "live" as const;
  private snapshot: Snapshot = EMPTY;
  private listeners = new Set<() => void>();
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(private readonly api: string, private readonly intervalMs = 2000) {}

  getSnapshot = () => this.snapshot;

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    if (!this.timer) {
      void this.poll();
      this.timer = setInterval(() => void this.poll(), this.intervalMs);
    }
    return () => {
      this.listeners.delete(listener);
      if (this.listeners.size === 0 && this.timer) {
        clearInterval(this.timer);
        this.timer = null;
      }
    };
  };

  async dispute(incidentId: string, reason: string) {
    await this.post(`/incidents/${encodeURIComponent(incidentId)}/dispute`, { reason });
  }

  async decide(incidentId: string, decision: Decision) {
    await this.post(`/incidents/${encodeURIComponent(incidentId)}/decision`, { decision });
  }

  async triggerDeadZone(vehicleId: string) {
    await this.post("/demo/dead-zone", { vehicle_id: vehicleId });
  }

  async triggerPanic(vehicleId: string) {
    await this.post("/demo/panic", { vehicle_id: vehicleId });
  }

  async triggerCrash(vehicleId: string) {
    await this.post("/demo/crash", { vehicle_id: vehicleId });
  }

  private async poll() {
    try {
      const res = await fetch(`${this.api}/snapshot`, { headers: { Accept: "application/json" } });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      this.snapshot = (await res.json()) as Snapshot;
      this.listeners.forEach((l) => l());
    } catch (err) {
      console.warn("[TrustStream] snapshot poll failed", err);
    }
  }

  private async post(path: string, body: unknown) {
    const res = await fetch(`${this.api}${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    await this.poll();
  }
}
