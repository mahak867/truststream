/**
 * Mock data source: a seeded, self-running simulation of the 20-vehicle demo
 * fleet so the dashboard can be built and demoed before the pipeline exists.
 * Every number here is SYNTHETIC and the UI labels it "Demo data".
 */
import { along, BUS_LOOP, HIGHWAY, inPolygon, ZONES } from "./geo";
import type {
  Benchmark,
  DataSource,
  DeadLetterRecord,
  Decision,
  Evidence,
  Incident,
  IncidentType,
  LineageHop,
  PipelineCounters,
  StaticAlert,
  Snapshot,
  Vehicle,
} from "./types";

/* ---------- deterministic PRNG ---------- */
function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const DRIVERS = [
  "Ravi K.", "Suresh M.", "Anil P.", "Manoj R.", "Prakash S.", "Imran A.", "Venkat N.",
  "Karthik B.", "Joseph D.", "Ramesh G.", "Selvam T.", "Dinesh V.", "Arjun L.", "Farooq H.",
  "Lakshmi R.", "Meena S.", "Gopal K.", "Nisha P.", "Vijay A.", "Bhavana C.",
];

const TYPE_KEY: Record<IncidentType, string> = {
  CRASH: "crash pattern",
  PANIC: "panic flag",
  HARSH_BRAKE: "z < -3 and < -0.30 g",
  OVERSPEED_ZONE: "> limit + 5 km/h for 10 s",
  GEOFENCE_EXIT: "outside corridor for 30 s",
  LONG_IDLE: "idle > 5 min outside depot",
};

const BASE_SCORE: Record<IncidentType, number> = {
  CRASH: 100,
  PANIC: 100,
  HARSH_BRAKE: 40,
  OVERSPEED_ZONE: 35,
  GEOFENCE_EXIT: 30,
  LONG_IDLE: 15,
};

interface Motion {
  path: [number, number][];
  t: number;
  /** fraction of path per second */
  rate: number;
  forcedDeadUntil: number;
  buffered: number;
  stoppedUntil: number;
}

export class MockSource implements DataSource {
  readonly mode = "mock" as const;
  private rnd = mulberry32(20261128);
  private listeners = new Set<() => void>();
  private snapshot: Snapshot;
  private motion = new Map<string, Motion>();
  private seq = 1;
  private staticSeq = 1;
  private offsets = { raw: 1_204_880, clean: 1_168_310, detected: 48_211, incident: 3_906 };
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor() {
    const now = Date.now();
    const vehicles: Vehicle[] = [];
    for (let i = 0; i < 20; i++) {
      const isTruck = i < 14;
      const id = isTruck ? `KA01-T${String(i + 1).padStart(3, "0")}` : `KA57-B${String(i - 13).padStart(3, "0")}`;
      const path = isTruck ? HIGHWAY : BUS_LOOP;
      const t = this.rnd();
      const pos = along(path, t);
      this.motion.set(id, {
        path,
        t,
        rate: isTruck ? 0.00011 + this.rnd() * 0.00006 : 0.0006 + this.rnd() * 0.0004,
        forcedDeadUntil: 0,
        buffered: 0,
        stoppedUntil: 0,
      });
      vehicles.push({
        vehicle_id: id,
        vehicle_type: isTruck ? "TRUCK" : "BUS",
        driver_name: DRIVERS[i],
        route: isTruck ? "Bengaluru – Chennai (NH48)" : "Bengaluru city loop",
        lat: pos.lat,
        lon: pos.lon,
        speed_kph: isTruck ? 55 + this.rnd() * 20 : 18 + this.rnd() * 14,
        heading_deg: pos.heading,
        ignition: true,
        last_ts: now,
        in_dead_zone: false,
        uncalibrated: i === 19,
      });
    }

    this.snapshot = {
      now,
      vehicles,
      incidents: [],
      counters: {
        packets_in: 184_220,
        dupes_dropped: 5_412,
        history_accepted: 3_904,
        jitter_suppressed: 1_187,
        dead_letter: 212,
        dead_zones: 37,
        incidents_open: 0,
        truth_missed: 2,
      },
      throughput: Array.from({ length: 30 }, () => 1100 + Math.round(this.rnd() * 120)),
      deadLetters: this.seedDeadLetters(now),
      benchmark: demoBenchmark(this.rnd),
      zones: ZONES,
      dispute_weights: {},
      static_feed: [],
      last_burst: null,
      latency: { ingest_p50_ms: 38, ingest_p95_ms: 112, samples: 2000,
        freshness_s: { raw_telemetry: 0.2, clean_telemetry: 0.3, events_detected: 0.6, incidents_ranked: 1.1, pipeline_stats: 4.0 } },
    };
    for (let k = 14; k >= 0; k--) this.pushStatic(now - k * 4_000);
    this.seedIncidents(now);
    this.recount();
  }

  /* ---------- DataSource ---------- */
  getSnapshot = (): Snapshot => this.snapshot;

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    if (!this.timer) this.timer = setInterval(() => this.tick(), 1000);
    return () => {
      this.listeners.delete(listener);
      if (this.listeners.size === 0 && this.timer) {
        clearInterval(this.timer);
        this.timer = null;
      }
    };
  };

  async dispute(incidentId: string, reason: string) {
    this.mutateIncident(incidentId, (inc) => ({ ...inc, status: "DISPUTED", dispute_reason: reason }));
  }

  async decide(incidentId: string, decision: Decision) {
    const inc = this.snapshot.incidents.find((x) => x.incident_id === incidentId);
    if (!inc) return;
    if (decision === "DISMISSED" && inc.type !== "CRASH" && inc.type !== "PANIC") {
      const key = `${inc.vehicle_id}|${inc.type}`;
      const current = this.snapshot.dispute_weights[key] ?? 1;
      this.snapshot = {
        ...this.snapshot,
        dispute_weights: { ...this.snapshot.dispute_weights, [key]: Math.max(0.5, +(current - 0.15).toFixed(2)) },
      };
    }
    this.mutateIncident(incidentId, (x) => ({ ...x, status: decision }));
  }

  async triggerDeadZone(vehicleId: string) {
    const m = this.motion.get(vehicleId);
    if (!m) return;
    m.forcedDeadUntil = Date.now() + 12_000;
    this.emit();
  }

  async triggerPanic(vehicleId: string) {
    this.raise(vehicleId, "PANIC", { late: false });
  }

  async triggerCrash(vehicleId: string) {
    const m = this.motion.get(vehicleId);
    if (m) m.stoppedUntil = Date.now() + 60_000;
    this.raise(vehicleId, "CRASH", { late: false });
  }

  /* ---------- simulation ---------- */
  private tick() {
    const now = Date.now();
    const counters: PipelineCounters = { ...this.snapshot.counters };
    let packets = 0;
    const lateBursts: string[] = [];

    const vehicles = this.snapshot.vehicles.map((v) => {
      const m = this.motion.get(v.vehicle_id)!;
      const stopped = m.stoppedUntil > now;
      if (!stopped) m.t = (m.t + m.rate) % 1;
      const pos = along(m.path, m.t);
      const geoDead = ZONES.some((z) => z.kind === "DEAD_ZONE" && inPolygon(pos.lat, pos.lon, z.polygon));
      const dead = geoDead || m.forcedDeadUntil > now;

      if (dead) {
        if (!v.in_dead_zone) counters.dead_zones += 1;
        m.buffered += 1;
        return { ...v, in_dead_zone: true };
      }
      if (v.in_dead_zone && m.buffered > 0) {
        counters.history_accepted += m.buffered;
        packets += m.buffered;
        lateBursts.push(v.vehicle_id);
        this.recordBurst(v.vehicle_id, m.buffered, now);
        m.buffered = 0;
      }
      packets += 1;
      const speed = stopped ? 0 : Math.max(0, v.speed_kph + (this.rnd() - 0.5) * 4);
      return {
        ...v,
        lat: pos.lat,
        lon: pos.lon,
        heading_deg: pos.heading,
        speed_kph: speed,
        last_ts: now,
        in_dead_zone: false,
      };
    });

    counters.packets_in += packets;
    if (this.rnd() < 0.6) counters.dupes_dropped += 1 + Math.floor(this.rnd() * 2);
    if (this.rnd() < 0.35) counters.jitter_suppressed += 1;

    let deadLetters = this.snapshot.deadLetters;
    if (this.rnd() < 0.08) {
      counters.dead_letter += 1;
      const v = vehicles[Math.floor(this.rnd() * vehicles.length)];
      deadLetters = [randomDeadLetter(now, v.vehicle_id, this.rnd), ...deadLetters].slice(0, 25);
    }

    // Static thresholds fire on almost everything: jitter, firm braking, flicker.
    if (this.rnd() < 0.75) this.pushStatic(now);
    if (this.rnd() < 0.25) this.pushStatic(now - 400);

    const throughput = [...this.snapshot.throughput.slice(1), 1080 + Math.round(this.rnd() * 160) + packets];
    this.snapshot = { ...this.snapshot, now, vehicles, counters, throughput, deadLetters };

    // A buffered burst that hid a harsh brake: detected late, not lost.
    for (const id of lateBursts) {
      if (this.rnd() < 0.5) this.raise(id, "HARSH_BRAKE", { late: true });
    }
    // Background event rate.
    if (this.rnd() < 0.04) {
      const types: IncidentType[] = ["HARSH_BRAKE", "OVERSPEED_ZONE", "LONG_IDLE", "GEOFENCE_EXIT"];
      const v = vehicles[Math.floor(this.rnd() * vehicles.length)];
      if (!v.in_dead_zone) this.raise(v.vehicle_id, types[Math.floor(this.rnd() * types.length)], { late: false });
    }
    this.recount();
    this.emit();
  }

  private raise(vehicleId: string, type: IncidentType, opts: { late: boolean; ts?: number; status?: Incident["status"] }) {
    const v = this.snapshot.vehicles.find((x) => x.vehicle_id === vehicleId);
    if (!v) return;
    const ts = opts.ts ?? Date.now();
    const weight = type === "CRASH" || type === "PANIC" ? 1 : this.snapshot.dispute_weights[`${vehicleId}|${type}`] ?? 1;
    const n_events = type === "CRASH" || type === "PANIC" ? 1 : 1 + Math.floor(this.rnd() * 3);
    const zExcess = this.rnd() * 2.4;
    const raw = BASE_SCORE[type] + 10 * (n_events - 1) + 15 * zExcess;
    const severity_score = Math.round(Math.min(100, raw) * weight);
    const evidence = makeEvidence(type, ts, v, this.rnd, n_events, opts.late);
    const inc: Incident = {
      incident_id: `INC-${String(this.seq++).padStart(5, "0")}`,
      vehicle_id: vehicleId,
      type,
      first_ts: ts - (n_events - 1) * 70_000,
      last_ts: ts,
      n_events,
      severity_score,
      detected_late: opts.late,
      notified: severity_score >= 50 || type === "CRASH" || type === "PANIC",
      status: opts.status ?? "OPEN",
      evidence,
      location: v.lat != null && v.lon != null ? { lat: v.lat, lon: v.lon } : null,
      lineage: this.lineage(type, n_events, ts, vehicleId, opts.late),
      truth_match: type === "CRASH" || type === "PANIC" ? true : this.rnd() < 0.84,
    };
    this.snapshot = { ...this.snapshot, incidents: [inc, ...this.snapshot.incidents].slice(0, 200) };
    this.recount();
    this.emit();
  }

  private lineage(type: IncidentType, n: number, ts: number, vehicleId: string, late: boolean): LineageHop[] {
    const partition = [...vehicleId].reduce((a, c) => a + c.charCodeAt(0), 0) % 6;
    const raw = 12 + n * 9 + Math.floor(this.rnd() * 8);
    const dupes = Math.floor(this.rnd() * 3);
    const o = this.offsets;
    o.raw += raw + 400; o.clean += raw - dupes + 380; o.detected += n + 11; o.incident += 1;
    return [
      { stage: "raw", app: "Fleet generator", topic: "truststream_raw_telemetry", partition, offset: o.raw - raw, records: raw, ts: ts - 46_000,
        note: late ? `Buffered (H) packets, arrived in a burst after the dead zone` : "Live (L) device packets" },
      { stage: "clean", app: "Sanitize", topic: "truststream_clean_telemetry", partition, offset: o.clean - (raw - dupes), records: raw - dupes, ts: ts - 45_200,
        note: `${dupes} duplicate${dupes === 1 ? "" : "s"} dropped, ordered by event time${type === "OVERSPEED_ZONE" || type === "GEOFENCE_EXIT" ? ", GPS de-jittered" : ""}` },
      { stage: "detected", app: "Detect", topic: "truststream_events_detected", partition, offset: o.detected - n, records: n,
        ts: ts - 300, note: `${n} ADAPTIVE detection${n > 1 ? "s" : ""} (${TYPE_KEY[type]})` },
      { stage: "incident", app: "Incident", topic: "truststream_incidents_ranked", partition, offset: o.incident - 1, records: 1, ts,
        note: "Grouped, scored and served by the TrustStream API (output connector)" },
    ];
  }

  private pushStatic(ts: number) {
    const v = this.snapshot.vehicles[Math.floor(this.rnd() * this.snapshot.vehicles.length)];
    const r = this.rnd();
    const real = r < 0.22;
    let alert: Omit<StaticAlert, "id" | "ts" | "vehicle_id" | "verdict">;
    if (real) {
      alert = { type: "HARSH_BRAKE", reading: `${(-0.45 - this.rnd() * 0.2).toFixed(2)} g`, cause: "Real harsh brake" };
    } else if (r < 0.45) {
      alert = { type: "GEOFENCE_EXIT", reading: `${180 + Math.floor(this.rnd() * 200)} m jump`, cause: "GPS jitter while parked" };
    } else if (r < 0.65) {
      alert = { type: "HARSH_BRAKE", reading: `${(-0.36 - this.rnd() * 0.04).toFixed(2)} g`, cause: "Firm but normal city-bus braking" };
    } else if (r < 0.8) {
      alert = { type: "OVERSPEED_ZONE", reading: `${41 + Math.floor(this.rnd() * 4)} km/h`, cause: "1–4 km/h over for under 10 s" };
    } else if (r < 0.92) {
      alert = { type: "LONG_IDLE", reading: `${3 + Math.floor(this.rnd() * 2)} min`, cause: "Idle inside depot / ignition flicker" };
    } else {
      alert = { type: "HARSH_BRAKE", reading: "duplicate", cause: "Retransmitted packet counted twice" };
    }
    const item: StaticAlert = { id: `S-${this.staticSeq++}`, ts, vehicle_id: v.vehicle_id, verdict: real ? "real" : "false", ...alert };
    this.snapshot = { ...this.snapshot, static_feed: [item, ...this.snapshot.static_feed].slice(0, 40) };
  }

  private recordBurst(vehicleId: string, buffered: number, now: number) {
    const gap = buffered;
    const points: { event_ts: number; arrival_ts: number; status: "L" | "H" }[] = [];
    const startGap = now - gap * 1000;
    for (let i = 20; i > 0; i--) {
      const e = startGap - i * 1000;
      points.push({ event_ts: e, arrival_ts: e + 250 + this.rnd() * 500, status: "L" });
    }
    for (let i = 0; i < gap; i++) {
      const e = startGap + i * 1000;
      points.push({ event_ts: e, arrival_ts: now + (i / gap) * 2500 + this.rnd() * 300, status: "H" });
    }
    for (let i = 1; i <= 6; i++) {
      const e = now + 2500 + i * 1000;
      points.push({ event_ts: e, arrival_ts: e + 250 + this.rnd() * 500, status: "L" });
    }
    this.snapshot = { ...this.snapshot, last_burst: { vehicle_id: vehicleId, gap_s: gap, recovered_at: now, points } };
  }

  private seedIncidents(now: number) {
    const plan: [number, IncidentType, number, Incident["status"], boolean][] = [
      [2, "HARSH_BRAKE", 4, "OPEN", false],
      [5, "OVERSPEED_ZONE", 9, "OPEN", false],
      [16, "GEOFENCE_EXIT", 14, "DISPUTED", false],
      [7, "HARSH_BRAKE", 21, "OPEN", true],
      [11, "LONG_IDLE", 33, "OPEN", false],
      [1, "PANIC", 47, "CONFIRMED", false],
      [9, "OVERSPEED_ZONE", 58, "DISMISSED", false],
      [3, "HARSH_BRAKE", 72, "CONFIRMED", false],
      [17, "HARSH_BRAKE", 95, "DISPUTED", false],
      [12, "GEOFENCE_EXIT", 120, "OPEN", false],
      [4, "LONG_IDLE", 150, "DISMISSED", false],
      [13, "OVERSPEED_ZONE", 185, "CONFIRMED", true],
    ];
    for (const [idx, type, minsAgo, status, late] of plan) {
      const v = this.snapshot.vehicles[idx];
      this.raise(v.vehicle_id, type, { late, ts: now - minsAgo * 60_000, status });
    }
    // Seeded disputes carry a reason.
    this.snapshot = {
      ...this.snapshot,
      incidents: this.snapshot.incidents
        .map((i) =>
          i.status === "DISPUTED"
            ? { ...i, dispute_reason: i.type === "GEOFENCE_EXIT" ? "Parked in the yard under the flyover – GPS jumped." : "Car cut in front; braking was needed." }
            : i,
        )
        .sort((a, b) => b.last_ts - a.last_ts),
    };
  }

  private seedDeadLetters(now: number): DeadLetterRecord[] {
    return Array.from({ length: 8 }, (_, i) => randomDeadLetter(now - i * 95_000, `KA01-T${String(1 + Math.floor(this.rnd() * 14)).padStart(3, "0")}`, this.rnd));
  }

  private mutateIncident(id: string, fn: (i: Incident) => Incident) {
    this.snapshot = { ...this.snapshot, incidents: this.snapshot.incidents.map((i) => (i.incident_id === id ? fn(i) : i)) };
    this.recount();
    this.emit();
  }

  private recount() {
    const open = this.snapshot.incidents.filter((i) => i.status === "OPEN" || i.status === "DISPUTED").length;
    this.snapshot = { ...this.snapshot, counters: { ...this.snapshot.counters, incidents_open: open } };
  }

  private emit() {
    this.listeners.forEach((l) => l());
  }
}

/* ---------- helpers ---------- */

function randomDeadLetter(ts: number, vehicleId: string, rnd: () => number): DeadLetterRecord {
  const options: [DeadLetterRecord["reason"], string][] = [
    ["schema_missing_field", "missing field: speed_kph"],
    ["out_of_range", "accel_long_g = -7.80 (|g| > 4)"],
    ["out_of_range", "lat = 0.000, lon = 0.000 (outside India bounds)"],
    ["too_late", "live packet 48 s behind watermark (limit 30 s)"],
    ["bad_type", "ignition = \"Y\" (expected boolean)"],
  ];
  const [reason, detail] = options[Math.floor(rnd() * options.length)];
  return { ts, vehicle_id: vehicleId, reason, detail };
}

function demoBenchmark(rnd: () => number): Benchmark {
  const hourly = Array.from({ length: 24 }, (_, hour) => {
    const traffic = 0.55 + 0.45 * Math.sin(((hour - 6) / 24) * Math.PI * 2) ** 2;
    return {
      hour,
      static: Math.round((28 + rnd() * 10) * traffic),
      truststream: Math.round((2 + rnd() * 2.2) * traffic),
    };
  });
  const per_seed = [6, 7, 8, 9, 10].map((seed) => ({
    seed,
    static: { apvd: +(41.3 + (rnd() - 0.5) * 5).toFixed(1), precision: +(0.22 + (rnd() - 0.5) * 0.05).toFixed(2), recall: +(0.91 + (rnd() - 0.5) * 0.04).toFixed(2) },
    truststream: { apvd: +(3.4 + (rnd() - 0.5) * 0.8).toFixed(1), precision: +(0.81 + (rnd() - 0.5) * 0.06).toFixed(2), recall: +(0.88 + (rnd() - 0.5) * 0.05).toFixed(2) },
  }));
  // Headline scores are the mean of the held-out seeds, exactly as the real benchmark reports them.
  const mean = (f: (r: (typeof per_seed)[number]) => number) => per_seed.reduce((a, r) => a + f(r), 0) / per_seed.length;
  return {
    source: "demo",
    seeds: "Demo values – replaced by held-out seeds 6–10",
    scores: [
      { detector: "Static thresholds", alerts_per_vehicle_day: +mean((r) => r.static.apvd).toFixed(1), precision: mean((r) => r.static.precision), recall: mean((r) => r.static.recall), median_ttd_s: 2, p95_ttd_s: 4 },
      { detector: "TrustStream", alerts_per_vehicle_day: +mean((r) => r.truststream.apvd).toFixed(1), precision: mean((r) => r.truststream.precision), recall: mean((r) => r.truststream.recall), median_ttd_s: 9, p95_ttd_s: 31 },
    ],
    hourly,
    per_seed,
  };
}

function makeEvidence(type: IncidentType, ts: number, v: Vehicle, rnd: () => number, n: number, late: boolean): Evidence {
  const pts = 61;
  const start = ts - 45_000;
  const step = 1000;
  const noise = (s: number) => (rnd() - 0.5) * s;
  const lateNote = late ? " Detected from buffered packets after the vehicle left a network dead zone." : "";

  switch (type) {
    case "HARSH_BRAKE": {
      const mean = -0.15 - rnd() * 0.06;
      const std = 0.05 + rnd() * 0.02;
      const peak = -(0.45 + rnd() * 0.2);
      const z = (peak - mean) / std;
      const timeline = Array.from({ length: pts }, (_, i) => {
        const d = Math.abs(i - 45);
        if (d === 0) return { ts: start + i * step, value: +peak.toFixed(3) };
        const spike = d < 4 ? (peak - mean) * (1 - d / 4) : 0;
        // Keep the shoulders less extreme than the peak so chart and facts agree.
        return { ts: start + i * step, value: +Math.max(peak + 0.02, mean + noise(std * 1.6) + spike).toFixed(3) };
      });
      const windowMin = Math.max(1, Math.round(((n - 1) * 70) / 60));
      return {
        signal: "Longitudinal acceleration",
        unit: "g",
        timeline,
        baseline_mean: +mean.toFixed(2),
        baseline_std: +std.toFixed(2),
        threshold: -0.3,
        peak_value: +peak.toFixed(2),
        why: `Braked at ${peak.toFixed(2)} g; this ${v.vehicle_type === "BUS" ? "bus" : "truck"}'s normal is ${mean.toFixed(2)} ± ${std.toFixed(2)} g (z = ${z.toFixed(1)}); ${n} event${n > 1 ? "s" : ""} in ${windowMin} min.${lateNote}`,
      };
    }
    case "OVERSPEED_ZONE": {
      const limit = 40;
      const mean = 34 + rnd() * 4;
      const peak = 54 + rnd() * 10;
      const timeline = Array.from({ length: pts }, (_, i) => {
        const over = i > 25 && i < 52 ? (peak - mean) * Math.sin(((i - 25) / 27) * Math.PI) : 0;
        return { ts: start + i * step, value: +(mean + noise(3) + over).toFixed(1) };
      });
      const secsOver = timeline.filter((p) => p.value > limit + 5).length;
      return {
        signal: "Speed (de-jittered GPS)",
        unit: "km/h",
        timeline,
        baseline_mean: +mean.toFixed(0),
        baseline_std: 4,
        threshold: limit + 5,
        peak_value: +peak.toFixed(0),
        why: `${peak.toFixed(0)} km/h in a ${limit} km/h town zone; above ${limit + 5} km/h for ${secsOver} s (rule: 10 s). Positions de-jittered before checking.${lateNote}`,
      };
    }
    case "GEOFENCE_EXIT": {
      const peak = 300 + rnd() * 400;
      const timeline = Array.from({ length: pts }, (_, i) => ({ ts: start + i * step, value: i < 15 ? 0 : +Math.min(peak, (i - 15) * (peak / 30)).toFixed(0) }));
      return {
        signal: "Distance outside route corridor",
        unit: "m",
        timeline,
        baseline_mean: 0,
        baseline_std: 0,
        threshold: 0,
        peak_value: +peak.toFixed(0),
        why: `Left the approved route corridor by ${peak.toFixed(0)} m and stayed outside for 46 s (rule: 30 s). Jitter filter passed: ${8 + Math.floor(rnd() * 5)} satellites, implied speed plausible.${lateNote}`,
      };
    }
    case "LONG_IDLE": {
      const mins = 7 + Math.floor(rnd() * 12);
      const timeline = Array.from({ length: pts }, (_, i) => ({ ts: start + i * step, value: +((mins * i) / (pts - 1)).toFixed(1) }));
      return {
        signal: "Idle time, ignition on",
        unit: "min",
        timeline,
        baseline_mean: 2,
        baseline_std: 1,
        threshold: 5,
        peak_value: mins,
        why: `Engine idling for ${mins} min outside a depot (rule: 5 min). Ignition flicker under 20 s ignored.${lateNote}`,
      };
    }
    case "CRASH": {
      const before = 52 + rnd() * 12;
      const timeline = Array.from({ length: pts }, (_, i) => ({ ts: start + i * step, value: i < 43 ? +(before + noise(2)).toFixed(1) : i < 45 ? +(before * (1 - (i - 42) / 2.5)).toFixed(1) : 0 }));
      return {
        signal: "Speed",
        unit: "km/h",
        timeline,
        baseline_mean: +before.toFixed(0),
        baseline_std: 3,
        threshold: null,
        peak_value: 0,
        why: `Speed fell from ${before.toFixed(0)} km/h to 0 in 2 s with a ${(2.6 + rnd()).toFixed(1)} g impact, then no movement for 30 s. Crash pattern: always notified, cannot be down-weighted.`,
      };
    }
    case "PANIC": {
      const timeline = Array.from({ length: pts }, (_, i) => ({ ts: start + i * step, value: i >= 45 ? 1 : 0 }));
      return {
        signal: "Panic button",
        unit: "",
        timeline,
        baseline_mean: 0,
        baseline_std: 0,
        threshold: null,
        peak_value: 1,
        why: "Driver pressed the panic button. Panic alerts bypass every filter and cannot be disputed down.",
      };
    }
  }
}
