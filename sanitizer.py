"""Sanitize: raw device packets -> clean, trustworthy records.

Pure logic; main.py wires it to Kafka. For each packet it:
  1. drops retransmits (same msg_id seen in the last 30 minutes)
  2. validates the schema; bad packets go to dead-letter with a reason
  3. applies event-time lateness by packet type:
       live (L): may be up to 30 s behind the vehicle's newest event, else too_late
       history (H, buffered in a dead zone): accepted up to 30 min late, tagged late
  4. cleans GPS: no fix / few satellites -> position null; parked -> freeze small
     jumps (< 300 m); implied speed > 150 km/h -> drop the position
  5. reports dead-zone recoveries (gap + burst timing) and running counters
Every clean record carries `_src` (topic, partition, offset) for the proof trail.
"""
from __future__ import annotations

import math
from collections import OrderedDict

REQUIRED = {
    "msg_id": str, "vehicle_id": str, "ts": int, "sent_ts": int, "packet_status": str,
    "speed_kph": (int, float), "accel_long_g": (int, float), "ignition": bool,
}
LIVE_LATENESS_MS = 30_000
HISTORY_LATENESS_MS = 30 * 60_000
DEDUPE_WINDOW_MS = 30 * 60_000
# A live packet more than an hour behind the vehicle's newest one cannot be late data (history is
# capped at 30 min): the device clock or the source restarted. Start a new session for that vehicle
# instead of rejecting everything it sends from now on.
SESSION_RESET_MS = 60 * 60_000
JITTER_FREEZE_M = 300
MAX_IMPLIED_KPH = 150
MIN_SATS = 5


def _dist_m(a, b):
    r = 6_371_000
    p1, p2 = math.radians(a[0]), math.radians(b[0])
    dp, dl = p2 - p1, math.radians(b[1] - a[1])
    h = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * r * math.asin(math.sqrt(h))


def validate(p: dict) -> str | None:
    for k, typ in REQUIRED.items():
        if k not in p or p[k] is None:
            return f"missing field: {k}"
        if not isinstance(p[k], typ) or (typ is int and isinstance(p[k], bool)):
            return f"bad type: {k}={p[k]!r}"
    if p["packet_status"] not in ("L", "H"):
        return f"bad packet_status: {p['packet_status']!r}"
    if not 0 <= p["speed_kph"] <= 160:
        return f"out of range: speed_kph={p['speed_kph']}"
    if abs(p["accel_long_g"]) > 4:
        return f"out of range: accel_long_g={p['accel_long_g']}"
    lat, lon = p.get("lat"), p.get("lon")
    if lat is not None and lon is not None and not (6 <= lat <= 37 and 68 <= lon <= 98):
        return f"out of range: lat={lat}, lon={lon} (outside India bounds)"
    return None


class VehicleState:
    __slots__ = ("seen", "max_live_ts", "last_fix", "last_sent_ts", "history_run")

    def __init__(self):
        self.seen: OrderedDict[str, int] = OrderedDict()
        self.max_live_ts = 0
        self.last_fix = None  # (lat, lon, ts)
        self.last_sent_ts = 0
        self.history_run: list[tuple[int, int]] | None = None  # (event_ts, sent_ts) of current burst


class Sanitizer:
    def __init__(self, clean_topic: str, dead_topic: str):
        self.clean_topic = clean_topic
        self.dead_topic = dead_topic
        self.state: dict[str, VehicleState] = {}
        self.counters = dict(packets_in=0, clean_out=0, dupes_dropped=0, dead_letter=0,
                             history_accepted=0, jitter_suppressed=0, dead_zones=0, too_late=0, session_resets=0)
        self.last_burst = None

    def _dead(self, p, reason, src):
        self.counters["dead_letter"] += 1
        return [(self.dead_topic, p.get("vehicle_id") or "unknown",
                 {"reason": reason, "packet": p, "_src": src})]

    def process(self, p: dict, src: dict | None = None) -> list[tuple[str, str, dict]]:
        """Returns (topic, key, value) records to produce for one input packet."""
        self.counters["packets_in"] += 1
        src = src or {}
        out = []
        if not isinstance(p, dict) or "_raw" in p:
            return self._dead(p if isinstance(p, dict) else {"_raw": str(p)}, "not JSON", src)

        # 1. dedupe first, so a retransmitted bad packet is quarantined only once
        vid = p.get("vehicle_id")
        st = self.state.setdefault(vid, VehicleState()) if isinstance(vid, str) else None
        if (st is not None and st.max_live_ts and p.get("packet_status") == "L" and isinstance(p.get("ts"), int)
                and not isinstance(p.get("ts"), bool) and p["ts"] < st.max_live_ts - SESSION_RESET_MS):
            self.state[vid] = st = VehicleState()
            self.counters["session_resets"] += 1
        mid = p.get("msg_id")
        if st is not None and isinstance(mid, str):
            if mid in st.seen:
                self.counters["dupes_dropped"] += 1
                return []
            now = p.get("sent_ts") if isinstance(p.get("sent_ts"), int) else st.max_live_ts
            st.seen[mid] = now or 0
            while st.seen and next(iter(st.seen.values())) < (now or 0) - DEDUPE_WINDOW_MS:
                st.seen.popitem(last=False)

        reason = validate(p)
        if reason:
            return self._dead(p, reason, src)

        # 2. lateness by packet type
        late = False
        if p["packet_status"] == "L":
            if st.max_live_ts and p["ts"] < st.max_live_ts - LIVE_LATENESS_MS:
                self.counters["too_late"] += 1
                return self._dead(p, f"too_late: live packet {(st.max_live_ts - p['ts']) // 1000} s behind (limit 30 s)", src)
            st.max_live_ts = max(st.max_live_ts, p["ts"])
            if st.history_run:
                out.extend(self._close_burst(vid, st))
        else:
            if p["sent_ts"] - p["ts"] > HISTORY_LATENESS_MS:
                self.counters["too_late"] += 1
                return self._dead(p, "too_late: buffered packet older than 30 min", src)
            late = True
            self.counters["history_accepted"] += 1
            if st.history_run is None:
                st.history_run = []
                self.counters["dead_zones"] += 1
            st.history_run.append((p["ts"], p["sent_ts"]))

        # 3. GPS cleaning
        clean = dict(p)
        quality = "ok"
        lat, lon = p.get("lat"), p.get("lon")
        if lat is None or lon is None or not p.get("gps_fix", True) or p.get("sats", 99) < MIN_SATS:
            clean["lat"] = clean["lon"] = None
            quality = "no_fix"
            self.counters["jitter_suppressed"] += 1
        elif st.last_fix:
            d = _dist_m(st.last_fix[:2], (lat, lon))
            dt_h = max(1.0, (p["ts"] - st.last_fix[2]) / 1000) / 3600
            parked = (not p["ignition"]) or p["speed_kph"] < 3
            if parked and d < JITTER_FREEZE_M:
                clean["lat"], clean["lon"] = st.last_fix[0], st.last_fix[1]
                quality = "frozen" if d > 1 else "ok"
                if d > 1:
                    self.counters["jitter_suppressed"] += 1
            elif (d / 1000) / dt_h > MAX_IMPLIED_KPH:
                clean["lat"] = clean["lon"] = None
                quality = "jump_dropped"
                self.counters["jitter_suppressed"] += 1
        if clean["lat"] is not None and quality in ("ok",):
            if not st.last_fix or p["ts"] >= st.last_fix[2]:
                st.last_fix = (clean["lat"], clean["lon"], p["ts"])

        clean["raw_lat"], clean["raw_lon"] = lat, lon  # static detector judges raw positions
        clean["late"] = late
        clean["pos_quality"] = quality
        clean["_src"] = src
        self.counters["clean_out"] += 1
        out.append((self.clean_topic, vid, clean))
        return out

    def _close_burst(self, vid, st):
        run = st.history_run or []
        st.history_run = None
        if not run:
            return []
        gap_s = round((run[-1][0] - run[0][0]) / 1000) + 1
        self.last_burst = {
            "vehicle_id": vid, "gap_s": gap_s, "recovered_at": run[-1][1],
            "points": [{"event_ts": e, "arrival_ts": s, "status": "H"} for e, s in run],
        }
        marker = {"event": "DEAD_ZONE_RECOVERED", "vehicle_id": vid, "gap_s": gap_s,
                  "buffered": len(run), "first_ts": run[0][0], "last_ts": run[-1][0]}
        return [(self.clean_topic, vid, marker)]
