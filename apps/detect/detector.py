"""Detect: clean records -> detections from two detectors on the same stream.

STATIC   what a typical device alarm does: fires on every threshold crossing,
         on raw positions, with no idea what is normal for this vehicle.
ADAPTIVE TrustStream's rules: one detection per episode, de-jittered positions,
         minimum durations, and braking judged against the vehicle's own history.

Braking rule (ADAPTIVE), chosen so it can be explained to a driver:
  severe   accel <= -0.45 g                   -> always flagged
  moderate -0.45 < accel <= -0.30 g           -> flagged only if unusual for
           this vehicle (below its own braking-peak mean - 2 std, from its last
           50 braking peaks). A city bus that brakes firmly all day is normal;
           the same braking from a highway truck is not.
  Until a vehicle has 5 braking peaks it is in warm-up: only severe braking
  alerts, because moderate braking cannot yet be judged for that vehicle.
"""
from __future__ import annotations

import math
from collections import deque
from statistics import mean, pstdev

STATIC_BRAKE_G = -0.35
SEVERE_BRAKE_G = -0.45
MODERATE_BRAKE_G = -0.30
PEAK_START_G = -0.20
STATIC_IDLE_S, ADAPTIVE_IDLE_S = 180, 300
OVERSPEED_MARGIN_KPH, OVERSPEED_MIN_S = 5, 10
GEOFENCE_MIN_S = 30
REFRACTORY_MS = 60_000
SESSION_RESET_MS = 60 * 60_000  # live data jumping back > 1 h: the source restarted, start the vehicle afresh

HIGHWAY = [
    (12.9716, 77.5946), (12.9180, 77.6730), (12.8450, 77.7400), (12.7409, 77.8253),
    (12.6400, 77.9900), (12.5186, 78.2137), (12.5600, 78.5600), (12.6900, 78.8800),
    (12.9165, 79.1325), (12.9300, 79.4200), (12.9700, 79.7800), (13.0300, 80.0500),
    (13.0827, 80.2707),
]
BUS_LOOP = [
    (12.9716, 77.5946), (12.9784, 77.6408), (12.9592, 77.6974), (12.9279, 77.6271),
    (12.9166, 77.6101), (12.9352, 77.5700), (12.9716, 77.5946),
]
SPEED_ZONES = [((12.7109, 12.7709, 77.7853, 77.8653), 40, "Hosur town"),
               ((12.8865, 12.9465, 79.0925, 79.1725), 40, "Vellore town")]
DEPOTS = [(12.953, 12.977, 77.571, 77.599), (13.066, 13.090, 80.248, 80.276)]
YARD = (12.9180, 77.6730)
CORRIDOR_M = 300
YARD_STATIC_M, YARD_ADAPTIVE_M = 150, 500


def _in_box(lat, lon, b):
    return b[0] <= lat <= b[1] and b[2] <= lon <= b[3]


def _xy(lat, lon, lat0):
    return lon * 111_320 * math.cos(math.radians(lat0)), lat * 110_540


def dist_to_path_m(lat, lon, path):
    px, py = _xy(lat, lon, lat)
    best = float("inf")
    for (a0, o0), (a1, o1) in zip(path, path[1:]):
        ax, ay = _xy(a0, o0, lat)
        bx, by = _xy(a1, o1, lat)
        dx, dy = bx - ax, by - ay
        t = 0.0 if dx == dy == 0 else max(0.0, min(1.0, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy)))
        best = min(best, math.hypot(px - (ax + t * dx), py - (ay + t * dy)))
    return best


def outside_route(v_type, lat, lon, yard_radius):
    if v_type == "BUS":
        if dist_to_path_m(lat, lon, BUS_LOOP) <= CORRIDOR_M:
            return False
        ax, ay = _xy(YARD[0], YARD[1], lat)
        px, py = _xy(lat, lon, lat)
        return math.hypot(px - ax, py - ay) > yard_radius
    return dist_to_path_m(lat, lon, HIGHWAY) > CORRIDOR_M


class VState:
    def __init__(self):
        self.peaks: deque[float] = deque(maxlen=50)
        self.cur_peak: float | None = None
        self.idle_since: int | None = None
        self.idle_static_fired = self.idle_adaptive_fired = False
        self.over_since: int | None = None
        self.over_fired = False
        self.outside_since: int | None = None
        self.outside_fired = False
        self.last_fire: dict[str, int] = {}
        self.speed_hist: deque[tuple[int, float]] = deque(maxlen=4)
        self.impact_ts: int | None = None
        self.still_since: int | None = None
        self.crash_fired_ts = 0
        # static alarms are edge-triggered: one alert per crossing, like a real device
        self.static_on: dict[str, bool] = {}
        self.hist: deque[tuple[int, float, float]] = deque(maxlen=60)  # (ts, g, speed) for evidence


class Detector:
    def __init__(self, out_topic: str):
        self.out_topic = out_topic
        self.state: dict[str, VState] = {}
        self.counts = {"STATIC": 0, "ADAPTIVE": 0}

    def _emit(self, rec, st, detector, typ, value, threshold, why, mean_=None, std_=None, uncalibrated=False, refractory=True):
        if refractory and detector == "ADAPTIVE":
            last = st.last_fire.get(typ, -10**15)
            if rec["ts"] - last < REFRACTORY_MS:
                return None
            st.last_fire[typ] = rec["ts"]
        self.counts[detector] += 1
        signal = "accel" if typ == "HARSH_BRAKE" else "speed"
        timeline = [{"ts": t, "value": round(gg if signal == "accel" else sp, 3)} for t, gg, sp in st.hist] if detector == "ADAPTIVE" else []
        det = {
            "det_id": f"{rec['msg_id']}:{detector[0]}:{typ}",
            "vehicle_id": rec["vehicle_id"], "vehicle_type": rec.get("vehicle_type"),
            "type": typ, "ts": rec["ts"], "detector": detector,
            "value": value, "threshold": threshold,
            "baseline_mean": mean_, "baseline_std": std_,
            "uncalibrated": uncalibrated, "late": bool(rec.get("late")),
            "why": why, "lat": rec.get("lat"), "lon": rec.get("lon"),
            "src_raw": rec.get("_src"), "src_clean": rec.get("_clean_src"),
            "signal": signal, "timeline": timeline,
        }
        return (self.out_topic, rec["vehicle_id"], det)

    def _static(self, rec, st, typ, cond, value, threshold, why):
        was = st.static_on.get(typ, False)
        st.static_on[typ] = cond
        if cond and not was:
            return self._emit(rec, st, "STATIC", typ, value, threshold, why)
        return None

    def process(self, rec: dict, clean_src: dict | None = None):
        if "event" in rec or "vehicle_id" not in rec:
            return []  # markers (e.g. DEAD_ZONE_RECOVERED) are not detections
        rec = {**rec, "_clean_src": clean_src}
        st = self.state.setdefault(rec["vehicle_id"], VState())
        if st.hist and not rec.get("late") and rec["ts"] < st.hist[-1][0] - SESSION_RESET_MS:
            st = self.state[rec["vehicle_id"]] = VState()
        st.hist.append((rec["ts"], rec["accel_long_g"], rec["speed_kph"]))
        out = []
        add = lambda x: x and out.append(x)  # noqa: E731
        g, speed, ts = rec["accel_long_g"], rec["speed_kph"], rec["ts"]
        lat, lon = rec.get("lat"), rec.get("lon")

        # ---------------- panic and crash: both detectors, never suppressed
        if rec.get("panic"):
            for d in ("STATIC", "ADAPTIVE"):
                add(self._emit(rec, st, d, "PANIC", 1, None, "Panic button pressed.", refractory=False))
        st.speed_hist.append((ts, speed))
        if g <= -2.5 and len(st.speed_hist) >= 3 and st.speed_hist[0][1] - speed >= 30:
            st.impact_ts, st.still_since = ts, None
        if st.impact_ts:
            # a 1 Hz device may still report some speed in the impact sample, so allow 3 s to come to rest
            if speed <= 1:
                st.still_since = st.still_since or ts
            elif ts - st.impact_ts > 3_000:
                st.impact_ts = st.still_since = None  # moving again: a pothole or hard stop, not a crash
            else:
                st.still_since = None
        if st.impact_ts and st.still_since and ts - st.still_since >= 10_000 and ts - st.crash_fired_ts > 120_000:
            st.crash_fired_ts = ts
            why = "Speed fell by more than 30 km/h within 2 s with an impact above 2.5 g, then no movement for 10 s."
            for d in ("STATIC", "ADAPTIVE"):
                add(self._emit(rec, st, d, "CRASH", g, -2.5, why, refractory=False))
            st.impact_ts = None

        # ---------------- braking
        add(self._static(rec, st, "HARSH_BRAKE", g < STATIC_BRAKE_G, g, STATIC_BRAKE_G, f"Braked at {g:.2f} g (device limit {STATIC_BRAKE_G} g)."))
        if g < PEAK_START_G and speed >= 0:
            st.cur_peak = g if st.cur_peak is None else min(st.cur_peak, g)
        elif st.cur_peak is not None:
            peak = st.cur_peak
            st.cur_peak = None
            # judge the finished braking episode, then learn from it
            peaks = list(st.peaks)
            calibrated = len(peaks) >= 5
            m = mean(peaks) if peaks else None
            s = pstdev(peaks) if len(peaks) >= 2 else None
            vtype = "bus" if rec.get("vehicle_type") == "BUS" else "truck"
            if peak <= -2.5:
                pass  # an impact, handled by the crash rule, not a braking style issue
            elif peak <= SEVERE_BRAKE_G:
                why = f"Braked at {peak:.2f} g, beyond the {SEVERE_BRAKE_G} g severe limit that applies to every vehicle."
                if calibrated:
                    why += f" This {vtype}'s usual braking peak is {m:.2f} ± {s:.2f} g."
                add(self._emit(rec, st, "ADAPTIVE", "HARSH_BRAKE", peak, SEVERE_BRAKE_G, why, m, s))
            elif peak <= MODERATE_BRAKE_G:
                if not calibrated:
                    pass  # warm-up: until we know this vehicle, only unambiguous (severe) braking alerts
                elif peak < m - 2 * max(s, 0.02):
                    z = (peak - m) / max(s, 0.02)
                    add(self._emit(rec, st, "ADAPTIVE", "HARSH_BRAKE", peak, round(m - 2 * max(s, 0.02), 3),
                                   f"Braked at {peak:.2f} g; this {vtype}'s usual braking peak is {m:.2f} ± {s:.2f} g (z = {z:.1f}).", m, s))
            st.peaks.append(peak)

        # ---------------- overspeed in a town zone
        zone = next(((lim, name) for b, lim, name in SPEED_ZONES if lat is not None and _in_box(lat, lon, b)), None)
        if zone:
            lim, name = zone
            add(self._static(rec, st, "OVERSPEED_ZONE", speed > lim, speed, lim, f"{speed:.0f} km/h in {name} ({lim} km/h zone)."))
            if speed > lim + OVERSPEED_MARGIN_KPH:
                st.over_since = st.over_since or ts
                if not st.over_fired and ts - st.over_since >= OVERSPEED_MIN_S * 1000:
                    st.over_fired = True
                    add(self._emit(rec, st, "ADAPTIVE", "OVERSPEED_ZONE", speed, lim + OVERSPEED_MARGIN_KPH,
                                   f"{speed:.0f} km/h in {name} ({lim} km/h zone); above {lim + OVERSPEED_MARGIN_KPH} km/h for {(ts - st.over_since) // 1000} s (rule: {OVERSPEED_MIN_S} s). Positions de-jittered."))
            else:
                st.over_since = None
        else:
            st.over_since, st.over_fired = None, False
            st.static_on["OVERSPEED_ZONE"] = False

        # ---------------- long idle (ignition on, stopped, outside depots)
        in_depot = lat is not None and any(_in_box(lat, lon, b) for b in DEPOTS)
        if rec["ignition"] and speed < 1 and not in_depot:
            st.idle_since = st.idle_since or ts
            idle_s = (ts - st.idle_since) // 1000
            if idle_s >= STATIC_IDLE_S and not st.idle_static_fired:
                st.idle_static_fired = True
                add(self._emit(rec, st, "STATIC", "LONG_IDLE", idle_s / 60, STATIC_IDLE_S / 60, f"Idling for {idle_s // 60} min."))
            if idle_s >= ADAPTIVE_IDLE_S and not st.idle_adaptive_fired:
                st.idle_adaptive_fired = True
                add(self._emit(rec, st, "ADAPTIVE", "LONG_IDLE", idle_s / 60, ADAPTIVE_IDLE_S / 60,
                               f"Engine idling for {idle_s // 60} min outside a depot (rule: {ADAPTIVE_IDLE_S // 60} min)."))
        elif speed >= 1:
            st.idle_since, st.idle_static_fired, st.idle_adaptive_fired = None, False, False

        # ---------------- geofence: static on raw position, adaptive on clean + 30 s
        raw_pos = (rec.get("raw_lat", lat), rec.get("raw_lon", lon))
        if raw_pos[0] is not None:
            add(self._static(rec, st, "GEOFENCE_EXIT", outside_route(rec.get("vehicle_type"), raw_pos[0], raw_pos[1], YARD_STATIC_M),
                             1, 0, "Position outside the approved route."))
        if lat is not None and rec.get("pos_quality") == "ok" and outside_route(rec.get("vehicle_type"), lat, lon, YARD_ADAPTIVE_M):
            st.outside_since = st.outside_since or ts
            if not st.outside_fired and ts - st.outside_since >= GEOFENCE_MIN_S * 1000:
                st.outside_fired = True
                add(self._emit(rec, st, "ADAPTIVE", "GEOFENCE_EXIT", 1, 0,
                               f"Outside the approved route for {(ts - st.outside_since) // 1000} s (rule: {GEOFENCE_MIN_S} s), using GPS-cleaned positions."))
        elif lat is not None:
            st.outside_since, st.outside_fired = None, False
        return out
