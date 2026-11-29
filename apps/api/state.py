"""Live state for the TrustStream API: everything the dashboard shows, built
from the pipeline's topics, plus a live benchmark scored against ground truth.

Pure logic; server.py feeds it Kafka messages and serves snapshot().
Benchmark rule (same as 02_BENCHMARK_METHOD): an alert is correct when the
vehicle and type match a real (non-hard-negative) truth event and the alert
time is within [start, end + 60 s]. Each truth event counts once.
"""
from __future__ import annotations

import threading
import time
from collections import deque

REAL_TYPES = {"HARSH_BRAKE", "OVERSPEED_ZONE", "LONG_IDLE", "CRASH", "PANIC", "GEOFENCE_EXIT"}
MATCH_GRACE_MS = 60_000
SESSION_RESET_MS = 60 * 60_000  # live data jumping back > 1 h means the generator restarted: score the new run only
# The live benchmark and the API's memory cover a rolling window of fleet time, so a run of any length
# scores both detectors over the same period and the API's CPU and memory stay flat.
WINDOW_MS = 24 * 3_600_000
HARD_NEG_CAUSE = {
    "FIRM_BRAKER": "Firm but normal city-bus braking",
    "GPS_JITTER": "GPS jitter while parked",
    "IGNITION_FLICKER": "Ignition flicker while driving",
    "DEAD_ZONE": "Burst after a network dead zone",
}
DRIVERS = ["Ravi K.", "Suresh M.", "Anil P.", "Manoj R.", "Prakash S.", "Imran A.", "Venkat N.",
           "Karthik B.", "Joseph D.", "Ramesh G.", "Selvam T.", "Dinesh V.", "Arjun L.", "Farooq H.",
           "Lakshmi R.", "Meena S.", "Gopal K.", "Nisha P.", "Vijay A.", "Bhavana C."]


def _box(lat, lon, dlat, dlon):
    return [[lat - dlat, lon - dlon], [lat - dlat, lon + dlon], [lat + dlat, lon + dlon], [lat + dlat, lon - dlon]]


ZONES = [
    {"id": "Z-DEPOT-BLR", "name": "Bengaluru depot", "kind": "DEPOT", "polygon": _box(12.965, 77.585, 0.012, 0.014)},
    {"id": "Z-DEPOT-MAA", "name": "Chennai depot", "kind": "DEPOT", "polygon": _box(13.078, 80.262, 0.012, 0.014)},
    {"id": "Z-SPEED-HSR", "name": "Hosur town (40 km/h)", "kind": "SPEED_ZONE", "polygon": _box(12.7409, 77.8253, 0.03, 0.04), "speed_limit_kph": 40},
    {"id": "Z-SPEED-VLR", "name": "Vellore town (40 km/h)", "kind": "SPEED_ZONE", "polygon": _box(12.9165, 79.1325, 0.03, 0.04), "speed_limit_kph": 40},
    {"id": "Z-DEAD-KGI", "name": "No-network stretch (Krishnagiri ghat)", "kind": "DEAD_ZONE", "polygon": _box(12.535, 78.40, 0.06, 0.04)},
    {"id": "Z-DEAD-AMB", "name": "No-network stretch (Ambur)", "kind": "DEAD_ZONE", "polygon": _box(12.63, 78.72, 0.06, 0.03)},
    {"id": "Z-JITTER-YD", "name": "Parking yard under flyover (GPS jitter)", "kind": "JITTER_YARD", "polygon": _box(12.9180, 77.6730, 0.008, 0.01)},
]


def _dl_reason(reason: str) -> str:
    r = reason.lower()
    if r.startswith("missing"):
        return "schema_missing_field"
    if r.startswith("too_late"):
        return "too_late"
    if r.startswith("bad type") or r.startswith("bad packet") or r.startswith("not json"):
        return "bad_type"
    return "out_of_range"


class LiveState:
    def __init__(self, dead_zone_after_s: float = 8.0):
        self.lock = threading.Lock()
        self.dead_zone_after_s = dead_zone_after_s
        self.vehicles: dict[str, dict] = {}
        self.arrival: dict[str, float] = {}
        self.incidents: dict[str, dict] = {}
        self.status: dict[str, tuple[str, str | None]] = {}  # id -> (status, dispute_reason)
        self.weights: dict[str, float] = {}
        self.truths: list[dict] = []
        self.truth_idx: dict[str, list[dict]] = {}  # vehicle_id -> its truth events
        self._snap_cache = (0.0, None)
        self.static_alerts: deque = deque(maxlen=50_000)  # far more than 24 h of static alarms
        self.static_feed: deque = deque(maxlen=40)
        self.adaptive_count = 0
        self.dead_letters: deque = deque(maxlen=25)
        self.sanitize: dict = {}
        self.throughput: deque = deque(maxlen=30)
        self._last_tp = None
        self.min_ts = None
        self.max_ts = None
        self.runs = 1
        self._pruned_at = 0.0
        self.ingest_lat: deque = deque(maxlen=2000)  # ms from device send to clean record written
        self.fresh: dict[str, float] = {}           # topic -> wall time of newest message seen

    # ------------------------------------------------------------------ ingest
    def on_message(self, topic: str, value: dict, broker_ts_ms: int | None = None):
        with self.lock:
            self.fresh[topic] = time.time()
            if broker_ts_ms and topic.endswith("clean_telemetry") and isinstance(value.get("wall_ts"), int) and not value.get("late"):
                lat = broker_ts_ms - value["wall_ts"]
                if 0 <= lat < 120_000:
                    self.ingest_lat.append(lat)
            if topic.endswith("clean_telemetry"):
                self._on_clean(value)
            elif topic.endswith("events_detected"):
                self._on_detection(value)
            elif topic.endswith("incidents_ranked"):
                self._on_incident(value)
            elif topic.endswith("truth_events"):
                self.truths.append(value)
                self.truth_idx.setdefault(value.get("vehicle_id"), []).append(value)
            elif topic.endswith("dead_letter"):
                p = value.get("packet") or {}
                self.dead_letters.appendleft({"ts": p.get("sent_ts") or int(time.time() * 1000),
                                              "vehicle_id": p.get("vehicle_id") or "unknown",
                                              "reason": _dl_reason(value.get("reason", "")),
                                              "detail": value.get("reason", "")})
            elif topic.endswith("pipeline_stats") and value.get("stage") == "sanitize":
                self._on_sanitize_stats(value)

    def _on_clean(self, r):
        vid = r.get("vehicle_id")
        if not vid or "event" in r:
            return
        self.arrival[vid] = time.time()
        ts = r.get("ts")
        if isinstance(ts, int) and not r.get("late") and self.max_ts and ts < self.max_ts - SESSION_RESET_MS:
            self._new_run(ts)
        if isinstance(ts, int):
            self.min_ts = ts if self.min_ts is None else min(self.min_ts, ts)
            self.max_ts = ts if self.max_ts is None else max(self.max_ts, ts)
        v = self.vehicles.get(vid)
        if v is None:
            idx = len(self.vehicles)
            bus = r.get("vehicle_type") == "BUS"
            v = {"vehicle_id": vid, "vehicle_type": r.get("vehicle_type", "TRUCK"),
                 "driver_name": DRIVERS[idx % len(DRIVERS)],
                 "route": "Bengaluru city loop" if bus else "Bengaluru – Chennai (NH48)",
                 "uncalibrated": False}
            self.vehicles[vid] = v
        if r.get("late"):
            return  # buffered history must not move the live position backwards
        if r.get("lat") is not None:
            v["lat"], v["lon"] = r["lat"], r["lon"]
        v.update(speed_kph=r.get("speed_kph", 0), heading_deg=r.get("heading_deg", 0),
                 ignition=r.get("ignition", True), last_ts=ts or 0)

    def _new_run(self, ts):
        """The generator restarted with a fresh clock. Drop everything stamped by the previous run
        (it is ahead of the new clock) so the benchmark and "x min ago" describe the new run only."""
        keep = ts + SESSION_RESET_MS
        self.truths = [t for t in self.truths if t["start_ts"] <= keep]
        self.truth_idx = {}
        for t in self.truths:
            self.truth_idx.setdefault(t.get("vehicle_id"), []).append(t)
        self.incidents = {k: i for k, i in self.incidents.items() if i.get("first_ts", 0) <= keep}
        self.static_alerts = deque((a for a in self.static_alerts if a[2] <= keep), maxlen=self.static_alerts.maxlen)
        self.static_feed = deque((f for f in self.static_feed if f["ts"] <= keep), maxlen=self.static_feed.maxlen)
        self.min_ts, self.max_ts = ts, ts
        self.runs += 1

    def _truth_for(self, vid, typ, ts, real=True):
        for t in self.truth_idx.get(vid, ()):
            if t["start_ts"] <= ts <= t["end_ts"] + MATCH_GRACE_MS:
                if real and not t["is_hard_negative"] and t["type"] == typ:
                    return t
                if not real and t["is_hard_negative"]:
                    return t
        return None

    def _on_detection(self, d):
        if d.get("detector") == "ADAPTIVE":
            self.adaptive_count += 1
            return
        if d.get("detector") != "STATIC":
            return
        vid, typ, ts = d["vehicle_id"], d["type"], d["ts"]
        self.static_alerts.append((vid, typ, ts))
        real = self._truth_for(vid, typ, ts) is not None
        cause = "Real event"
        if not real:
            hn = self._truth_for(vid, typ, ts, real=False)
            cause = HARD_NEG_CAUSE.get(hn["type"], "No matching event") if hn else "No matching event"
        self.static_feed.appendleft({"id": d.get("det_id", f"{vid}-{ts}"), "ts": ts, "vehicle_id": vid, "type": typ,
                                     "reading": f"{d.get('value')}", "verdict": "real" if real else "false", "cause": cause})

    def _on_incident(self, inc):
        if inc.get("kind") == "dispute_weights":
            self.weights = dict(inc.get("weights") or {})
            return
        if "incident_id" in inc:
            self.incidents[inc["incident_id"]] = inc

    def _on_sanitize_stats(self, s):
        self.sanitize = s
        now = time.time()
        if self._last_tp:
            t0, n0 = self._last_tp
            if now > t0:
                self.throughput.append(int((s.get("packets_in", 0) - n0) / (now - t0) * 60))
        self._last_tp = (now, s.get("packets_in", 0))

    # ------------------------------------------------------------------ actions
    def set_status(self, incident_id, status, reason=None):
        with self.lock:
            prev_reason = self.status.get(incident_id, (None, None))[1]
            self.status[incident_id] = (status, reason or prev_reason)
            return self.incidents.get(incident_id)

    # ------------------------------------------------------------------ benchmark
    def _window_start(self):
        if self.min_ts is None or self.max_ts is None:
            return None
        return max(self.min_ts, self.max_ts - WINDOW_MS)

    def _prune(self, now_real: float):
        """Forget everything older than the rolling window (at most every 30 s)."""
        start = self._window_start()
        if start is None or start <= self.min_ts or now_real - self._pruned_at < 30:
            return
        self._pruned_at = now_real
        self.truths = [t for t in self.truths if t["end_ts"] + MATCH_GRACE_MS >= start]
        self.truth_idx = {}
        for t in self.truths:
            self.truth_idx.setdefault(t.get("vehicle_id"), []).append(t)
        self.static_alerts = deque((a for a in self.static_alerts if a[2] >= start), maxlen=self.static_alerts.maxlen)
        self.incidents = {k: i for k, i in self.incidents.items() if i.get("last_ts", 0) >= start}
        self.status = {k: v for k, v in self.status.items() if k in self.incidents}

    def _benchmark(self):
        start = self._window_start()
        real = [t for t in self.truths if not t["is_hard_negative"] and t["type"] in REAL_TYPES and t["start_ts"] >= (start or 0)]
        days = 0.0
        if start is not None and self.max_ts > start:
            days = (self.max_ts - start) / 86_400_000
        nveh = max(1, len(self.vehicles))

        by_key: dict[tuple, list[int]] = {}
        for i, t in enumerate(real):
            by_key.setdefault((t["vehicle_id"], t["type"]), []).append(i)

        def score(alerts):
            used, tp, ttd = set(), 0, []
            for vid, typ, ts in alerts:
                for i in by_key.get((vid, typ), ()):
                    t = real[i]
                    if t["start_ts"] <= ts <= t["end_ts"] + MATCH_GRACE_MS:
                        tp += 1
                        if i not in used:
                            ttd.append(max(0, ts - t["start_ts"]) / 1000)
                        used.add(i)
                        break
            n = len(alerts)
            # only count truth events old enough to have been detectable
            horizon = (self.max_ts or 0) - 2 * MATCH_GRACE_MS
            due = [i for i, t in enumerate(real) if t["end_ts"] <= horizon]
            recall = (len([i for i in due if i in used]) / len(due)) if due else 0.0
            ttd.sort()
            med = ttd[len(ttd) // 2] if ttd else 0
            p95 = ttd[min(len(ttd) - 1, int(len(ttd) * 0.95))] if ttd else 0
            return {"apvd": (n / nveh / days) if days else 0.0, "precision": (tp / n) if n else 0.0, "recall": recall,
                    "med": round(med), "p95": round(p95)}

        # every incident lands in the manager's inbox (notified ones also push); compare those with every static alarm
        incs = [(i["vehicle_id"], i["type"], i["first_ts"]) for i in self.incidents.values() if i["first_ts"] >= (start or 0)]
        s = score([a for a in self.static_alerts if a[2] >= (start or 0)])
        # an incident that groups several events covers each of them, but counts as one alert
        used, tp, ttd = set(), 0, []
        in_window = [i for i in self.incidents.values() if i["first_ts"] >= (start or 0)]
        for i in in_window:
            hit = False
            for ts in i.get("event_ts") or [i["first_ts"]]:
                for k in by_key.get((i["vehicle_id"], i["type"]), ()):
                    t = real[k]
                    if k not in used and t["start_ts"] <= ts <= t["end_ts"] + MATCH_GRACE_MS:
                        used.add(k)
                        ttd.append(max(0, ts - t["start_ts"]) / 1000)
                        hit = True
                        break
            tp += hit
        horizon = (self.max_ts or 0) - 2 * MATCH_GRACE_MS
        due = [k for k, t in enumerate(real) if t["end_ts"] <= horizon]
        ttd.sort()
        n = len(incs)
        a = {"apvd": (n / nveh / days) if days else 0.0, "precision": (tp / n) if n else 0.0,
             "recall": (len([k for k in due if k in used]) / len(due)) if due else 0.0,
             "med": round(ttd[len(ttd) // 2]) if ttd else 0, "p95": round(ttd[min(len(ttd) - 1, int(len(ttd) * 0.95))]) if ttd else 0}
        notified = incs
        hourly = {}
        for _, _, ts in self.static_alerts:
            h = int((ts - (self.min_ts or ts)) // 3_600_000)
            hourly.setdefault(h, [0, 0])[0] += 1
        for _, _, ts in notified:
            h = int((ts - (self.min_ts or ts)) // 3_600_000)
            hourly.setdefault(h, [0, 0])[1] += 1
        sim_h = days * 24
        return {
            "source": "measured",
            "seeds": (f"Live run on Condense · {'rolling ' if start and start > self.min_ts else ''}{sim_h:.1f} simulated hours · "
                      f"{len(real)} real events, {sum(1 for t in self.truths if t['is_hard_negative'] and t['start_ts'] >= (start or 0))} hard negatives"),
            "scores": [
                {"detector": "Static thresholds", "alerts_per_vehicle_day": round(s["apvd"], 1), "precision": s["precision"], "recall": s["recall"], "median_ttd_s": s["med"], "p95_ttd_s": s["p95"]},
                {"detector": "TrustStream", "alerts_per_vehicle_day": round(a["apvd"], 1), "precision": a["precision"], "recall": a["recall"], "median_ttd_s": a["med"], "p95_ttd_s": a["p95"]},
            ],
            "hourly": [{"hour": h, "static": v[0], "truststream": v[1]} for h, v in sorted(hourly.items())][-24:],
        }

    def _latency(self, now_real):
        lat = sorted(self.ingest_lat)
        pick = lambda q: lat[min(len(lat) - 1, int(len(lat) * q))] if lat else None  # noqa: E731
        return {"ingest_p50_ms": pick(0.5), "ingest_p95_ms": pick(0.95), "samples": len(lat),
                "freshness_s": {t.replace("truststream_", ""): round(now_real - w, 1) for t, w in sorted(self.fresh.items())}}

    # ------------------------------------------------------------------ snapshot
    def snapshot(self) -> dict:
        """Cached for 2 s: the dashboard polls every 2 s, and scoring is the expensive part."""
        now = time.time()
        if self._snap_cache[1] is not None and now - self._snap_cache[0] < 2.0:
            return self._snap_cache[1]
        snap = self._build_snapshot()
        self._snap_cache = (now, snap)
        return snap

    def _build_snapshot(self) -> dict:
        with self.lock:
            now_real = time.time()
            self._prune(now_real)
            vehicles = []
            for vid, v in sorted(self.vehicles.items()):
                vv = {"lat": None, "lon": None, "speed_kph": 0, "heading_deg": 0, "ignition": True, "last_ts": 0, **v}
                vv["in_dead_zone"] = now_real - self.arrival.get(vid, now_real) > self.dead_zone_after_s
                vehicles.append(vv)
            incidents = []
            for i in self.incidents.values():
                st, reason = self.status.get(i["incident_id"], ("OPEN", None))
                inc = {**i, "status": st}
                if reason:
                    inc["dispute_reason"] = reason
                inc["truth_match"] = self._truth_for(i["vehicle_id"], i["type"], i["first_ts"]) is not None
                incidents.append(inc)
            incidents.sort(key=lambda x: x["last_ts"], reverse=True)
            incidents = incidents[:300]
            s = self.sanitize
            open_n = sum(1 for i in incidents if i["status"] in ("OPEN", "DISPUTED"))
            bench = self._benchmark()
            horizon = (self.max_ts or 0) - 2 * MATCH_GRACE_MS
            notified = [i for i in self.incidents.values() if i.get("notified")]
            inc_by_key: dict[tuple, list[int]] = {}
            for n in self.incidents.values():
                inc_by_key.setdefault((n["vehicle_id"], n["type"]), []).extend(n.get("event_ts") or [n["first_ts"]])
            missed = sum(1 for t in self.truths if not t["is_hard_negative"] and t["type"] in REAL_TYPES and t["end_ts"] <= horizon
                         and not any(t["start_ts"] <= ts <= t["end_ts"] + MATCH_GRACE_MS
                                     for ts in inc_by_key.get((t["vehicle_id"], t["type"]), ())))
            return {
                "now": self.max_ts or int(now_real * 1000),
                "vehicles": vehicles,
                "incidents": incidents,
                "counters": {
                    "packets_in": s.get("packets_in", 0), "dupes_dropped": s.get("dupes_dropped", 0),
                    "history_accepted": s.get("history_accepted", 0), "jitter_suppressed": s.get("jitter_suppressed", 0),
                    "dead_letter": s.get("dead_letter", 0), "dead_zones": s.get("dead_zones", 0),
                    "incidents_open": open_n, "truth_missed": missed,
                },
                "throughput": list(self.throughput),
                "deadLetters": list(self.dead_letters),
                "benchmark": bench,
                "zones": ZONES,
                "dispute_weights": self.weights,
                "static_feed": list(self.static_feed),
                "last_burst": s.get("last_burst"),
                "latency": self._latency(now_real),
            }
