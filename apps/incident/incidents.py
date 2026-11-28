"""Incident: adaptive detections -> a few ranked incidents with evidence and lineage.

  - groups detections of one type per vehicle within 5 minutes into one incident
  - severity_score = min(100, base + 10*(n_events-1) + 15*excess) * dispute_weight
  - the manager is notified at 50+; crash and panic always notify, weight fixed 1.0
  - manager decisions arrive on the disputes topic: a DISMISSED decision lowers that
    vehicle+type weight by 0.15 (floor 0.5); CONFIRMED leaves it unchanged
  - each update is re-emitted with the same incident_id (downstream upserts)
"""
from __future__ import annotations

BASE = {"CRASH": 100, "PANIC": 100, "HARSH_BRAKE": 40, "OVERSPEED_ZONE": 35, "GEOFENCE_EXIT": 30, "LONG_IDLE": 15}
GROUP_MS = 5 * 60_000
NOTIFY_AT = 50
SESSION_RESET_MS = 60 * 60_000  # a detection > 1 h older than the open incident belongs to a restarted source
LOCKED = {"CRASH", "PANIC"}
UNIT = {"accel": ("Longitudinal acceleration", "g"), "speed": ("Speed", "km/h")}


def _excess(det):
    v, m, s, thr = det.get("value"), det.get("baseline_mean"), det.get("baseline_std"), det.get("threshold")
    try:
        if m is not None and s:
            return max(0.0, min(3.0, abs(v - m) / s - 3))
        if thr not in (None, 0):
            return max(0.0, min(3.0, abs(v - thr) / max(abs(thr) * 0.25, 0.05)))
    except TypeError:
        pass
    return 0.0


class Incidents:
    def __init__(self, out_topic: str):
        self.out_topic = out_topic
        self.open: dict[tuple[str, str], dict] = {}
        self.weights: dict[str, float] = {}
        self.seq = 0

    def weight(self, vid, typ):
        return 1.0 if typ in LOCKED else self.weights.get(f"{vid}|{typ}", 1.0)

    def on_decision(self, msg: dict):
        """Manager decision: {"incident_id", "vehicle_id", "type", "decision": CONFIRMED|DISMISSED}."""
        if "decision" not in msg:
            return []  # other control messages (e.g. demo commands for the generator)
        if msg.get("decision") == "DISMISSED" and msg.get("type") not in LOCKED:
            key = f"{msg['vehicle_id']}|{msg['type']}"
            self.weights[key] = max(0.5, round(self.weights.get(key, 1.0) - 0.15, 2))
        return [(self.out_topic, "weights", {"kind": "dispute_weights", "weights": self.weights})]

    def on_detection(self, det: dict, det_src: dict | None = None):
        if det.get("detector") != "ADAPTIVE":
            return []
        vid, typ = det["vehicle_id"], det["type"]
        key = (vid, typ)
        inc = self.open.get(key)
        if (inc is None or det["ts"] - inc["last_ts"] > GROUP_MS or det["ts"] < inc["last_ts"] - SESSION_RESET_MS
                or typ in LOCKED):
            self.seq += 1
            inc = {
                "incident_id": f"INC-{det['ts'] // 1000}-{self.seq:04d}",
                "vehicle_id": vid, "vehicle_type": det.get("vehicle_type"), "type": typ,
                "first_ts": det["ts"], "last_ts": det["ts"], "n_events": 0,
                "detected_late": False, "status": "OPEN", "truth_match": None,
                "_peak": det["value"], "_excess": 0.0, "lineage": [],
            }
            self.open[key] = inc
        inc["n_events"] += 1
        inc["last_ts"] = det["ts"]
        inc.setdefault("event_ts", []).append(det["ts"])
        inc["event_ts"] = inc["event_ts"][-20:]
        inc["detected_late"] = inc["detected_late"] or bool(det.get("late"))
        more_extreme = abs((det["value"] or 0)) > abs(inc["_peak"] or 0)
        if more_extreme or inc["n_events"] == 1:
            inc["_peak"] = det["value"]
            label, unit = UNIT.get(det.get("signal"), ("Signal", ""))
            inc["evidence"] = {
                "signal": label, "unit": unit, "timeline": det.get("timeline") or [],
                "baseline_mean": det.get("baseline_mean") or 0, "baseline_std": det.get("baseline_std") or 0,
                "threshold": det.get("threshold"), "peak_value": det["value"], "why": det.get("why", ""),
            }
        inc["evidence"]["why"] = det.get("why", "") + (f" {inc['n_events']} events grouped." if inc["n_events"] > 1 else "")
        inc["_excess"] = max(inc["_excess"], _excess(det))
        raw = det.get("src_raw") or {}
        clean = det.get("src_clean") or {}
        inc["lineage"] = [
            {"stage": "raw", "app": "Fleet generator", "topic": raw.get("topic"), "partition": raw.get("partition"), "offset": raw.get("offset"), "records": 1, "ts": det["ts"], "note": "Buffered (H) packet, arrived after a dead zone" if det.get("late") else "Live (L) device packet"},
            {"stage": "clean", "app": "Sanitize", "topic": clean.get("topic"), "partition": clean.get("partition"), "offset": clean.get("offset"), "records": 1, "ts": det["ts"], "note": "Deduplicated, validated, GPS-cleaned"},
            {"stage": "detected", "app": "Detect", "topic": (det_src or {}).get("topic"), "partition": (det_src or {}).get("partition"), "offset": (det_src or {}).get("offset"), "records": inc["n_events"], "ts": det["ts"], "note": f"{inc['n_events']} ADAPTIVE detection(s)"},
            {"stage": "incident", "app": "Incident", "topic": self.out_topic, "partition": None, "offset": None, "records": 1, "ts": det["ts"], "note": "Grouped and scored; served by the TrustStream API"},
        ]
        base = BASE[typ]
        if typ == "HARSH_BRAKE" and isinstance(inc["_peak"], (int, float)) and inc["_peak"] <= -0.45:
            base = 55  # severe braking is a safety event: always reaches the manager
        raw_score = base + 10 * (inc["n_events"] - 1) + 15 * inc["_excess"]
        inc["severity_score"] = round(min(100, raw_score) * self.weight(vid, typ))
        inc["notified"] = inc["severity_score"] >= NOTIFY_AT or typ in LOCKED
        inc["location"] = {"lat": det["lat"], "lon": det["lon"]} if det.get("lat") is not None else None
        public = {k: v for k, v in inc.items() if not k.startswith("_")}
        return [(self.out_topic, inc["incident_id"], public)]
