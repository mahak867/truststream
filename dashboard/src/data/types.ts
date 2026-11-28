/**
 * Data contract shared with the pipeline (see 01_DESIGN.md, section 2).
 * The dashboard only reads curated-layer records (incidents, counters, vehicle
 * positions) and writes disputes/decisions. Field names match the topics.
 */

export type VehicleType = "TRUCK" | "BUS";

export type IncidentType =
  | "CRASH"
  | "PANIC"
  | "HARSH_BRAKE"
  | "OVERSPEED_ZONE"
  | "GEOFENCE_EXIT"
  | "LONG_IDLE";

export type IncidentStatus = "OPEN" | "DISPUTED" | "CONFIRMED" | "DISMISSED";

export type Detector = "STATIC" | "ADAPTIVE";

/** Severity band derived from severity_score (0-100). */
export type SeverityBand = "critical" | "serious" | "warning" | "good";

export interface Vehicle {
  vehicle_id: string;
  vehicle_type: VehicleType;
  driver_name: string;
  route: string;
  lat: number | null;
  lon: number | null;
  speed_kph: number;
  heading_deg: number;
  ignition: boolean;
  /** Last packet event time (epoch ms). */
  last_ts: number;
  /** True while the vehicle is inside a network dead zone (no packets). */
  in_dead_zone: boolean;
  /** True while the adaptive detector is still warming up (< 200 samples). */
  uncalibrated: boolean;
}

export interface TimelinePoint {
  ts: number;
  value: number;
}

export interface Evidence {
  /** Signal plotted on the evidence chart (e.g. accel_long_g, speed_kph). */
  signal: string;
  unit: string;
  timeline: TimelinePoint[];
  baseline_mean: number;
  baseline_std: number;
  /** Rule threshold that fired (static) or absolute floor (adaptive). */
  threshold: number | null;
  peak_value: number;
  /** Deterministic template sentence. Never model-generated. */
  why: string;
}

/** One hop of an incident's provenance through the Condense pipeline. */
export interface LineageHop {
  stage: "raw" | "clean" | "detected" | "incident";
  app: string;
  topic: string;
  partition: number;
  /** First offset of the records that fed this hop. */
  offset: number;
  records: number;
  ts: number;
  note: string;
}

/** An alarm the static-threshold baseline raised on the same stream. */
export interface StaticAlert {
  id: string;
  ts: number;
  vehicle_id: string;
  type: IncidentType;
  reading: string;
  /** Scored against the generator's truth topic: did a real event happen? */
  verdict: "real" | "false";
  cause: string;
}

/** Arrival pattern of the most recent dead-zone recovery, for the late-data chart. */
export interface BurstTrace {
  vehicle_id: string;
  gap_s: number;
  recovered_at: number;
  points: { event_ts: number; arrival_ts: number; status: "L" | "H" }[];
}

export interface Incident {
  incident_id: string;
  vehicle_id: string;
  type: IncidentType;
  first_ts: number;
  last_ts: number;
  n_events: number;
  severity_score: number;
  /** Detected from buffered (history) packets after the vehicle left a dead zone. */
  detected_late: boolean;
  /** Manager notified (severity >= 50, or CRASH/PANIC). */
  notified: boolean;
  status: IncidentStatus;
  dispute_reason?: string;
  evidence: Evidence;
  location: { lat: number; lon: number } | null;
  /** Raw packets -> clean -> detections -> this incident, with topic offsets. */
  lineage: LineageHop[];
  /** Benchmark runs only: matched an injected truth event (null outside benchmark runs). */
  truth_match: boolean | null;
}

export interface PipelineCounters {
  packets_in: number;
  dupes_dropped: number;
  history_accepted: number;
  jitter_suppressed: number;
  dead_letter: number;
  dead_zones: number;
  incidents_open: number;
  truth_missed: number;
}

export interface DeadLetterRecord {
  ts: number;
  vehicle_id: string;
  reason: "schema_missing_field" | "out_of_range" | "too_late" | "bad_type";
  detail: string;
}

export interface DetectorScore {
  detector: "Static thresholds" | "TrustStream";
  alerts_per_vehicle_day: number;
  precision: number;
  recall: number;
  median_ttd_s: number;
  p95_ttd_s: number;
}

export interface Benchmark {
  /** "demo" until real held-out seed results are loaded. */
  source: "demo" | "measured";
  seeds: string;
  scores: [DetectorScore, DetectorScore];
  /** Alerts reaching the manager per hour of sim time, both systems. */
  hourly: { hour: number; static: number; truststream: number }[];
  /** One row per held-out seed; headline scores are the mean of these. */
  per_seed?: SeedResult[];
}

export interface SeedResult {
  seed: number;
  static: { apvd: number; precision: number; recall: number };
  truststream: { apvd: number; precision: number; recall: number };
}

export interface Zone {
  id: string;
  name: string;
  kind: "DEPOT" | "SPEED_ZONE" | "DEAD_ZONE" | "JITTER_YARD";
  /** Polygon ring of [lat, lon]. */
  polygon: [number, number][];
  speed_limit_kph?: number;
}

export interface Snapshot {
  now: number;
  vehicles: Vehicle[];
  incidents: Incident[];
  counters: PipelineCounters;
  /** Rolling per-minute packet rate for the pipeline view. */
  throughput: number[];
  deadLetters: DeadLetterRecord[];
  benchmark: Benchmark;
  zones: Zone[];
  /** dispute_weight per "vehicle_id|type" (1.0 default, floor 0.5). */
  dispute_weights: Record<string, number>;
  /** Most recent static-threshold alarms (newest first) for the side-by-side feed. */
  static_feed: StaticAlert[];
  last_burst: BurstTrace | null;
  /** Live pipeline latency, measured by the API (live mode only). */
  latency?: {
    ingest_p50_ms: number | null;
    ingest_p95_ms: number | null;
    samples: number;
    freshness_s: Record<string, number>;
  };
}

export type Decision = "CONFIRMED" | "DISMISSED";

/**
 * Everything a view needs. The mock source implements it today; the live
 * source (the TrustStream API on Condense) implements the same interface during the build.
 */
export interface DataSource {
  readonly mode: "mock" | "live";
  getSnapshot(): Snapshot;
  subscribe(listener: () => void): () => void;
  dispute(incidentId: string, reason: string): Promise<void>;
  decide(incidentId: string, decision: Decision): Promise<void>;
  /** Demo controls. Live mode forwards these to the generator's control topic. */
  triggerDeadZone(vehicleId: string): Promise<void>;
  triggerPanic(vehicleId: string): Promise<void>;
  triggerCrash(vehicleId: string): Promise<void>;
}
