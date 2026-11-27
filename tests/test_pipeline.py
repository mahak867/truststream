"""Run: python3 tests/test_pipeline.py  (no Kafka needed)"""
import os
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "generator"))
sys.path.insert(0, os.path.join(ROOT, "apps", "sanitize"))
sys.path.insert(0, os.path.join(ROOT, "apps", "detect"))
sys.path.insert(0, os.path.join(ROOT, "apps", "incident"))

from fleet import Fleet  # noqa: E402
from sanitizer import Sanitizer, validate  # noqa: E402
from detector import Detector  # noqa: E402
from incidents import Incidents  # noqa: E402


def base(**kw):
    p = {"msg_id": "m1", "vehicle_id": "V1", "ts": 1_000_000, "sent_ts": 1_000_000, "packet_status": "L",
         "speed_kph": 50.0, "accel_long_g": -0.1, "ignition": True, "lat": 12.9, "lon": 77.6, "gps_fix": True, "sats": 10}
    p.update(kw)
    return p


def test_validate():
    assert validate(base()) is None
    assert "missing field" in validate({k: v for k, v in base().items() if k != "speed_kph"})
    assert "out of range" in validate(base(accel_long_g=-7.8))
    assert "outside India" in validate(base(lat=0.0, lon=0.0))


def test_dedupe_and_dead_letter_once():
    s = Sanitizer("c", "d")
    assert len(s.process(base())) == 1
    assert s.process(base()) == []
    bad = base(msg_id="m2", accel_long_g=-9)
    assert s.process(bad)[0][0] == "d"
    assert s.process(bad) == []  # retransmitted bad packet quarantined only once
    assert s.counters["dupes_dropped"] == 2 and s.counters["dead_letter"] == 1


def test_lateness():
    s = Sanitizer("c", "d")
    s.process(base(msg_id="a", ts=2_000_000, sent_ts=2_000_000))
    out = s.process(base(msg_id="b", ts=1_900_000, sent_ts=2_000_500))  # live, 100 s behind
    assert out[0][0] == "d" and "too_late" in out[0][2]["reason"]
    out = s.process(base(msg_id="c", ts=1_500_000, sent_ts=2_001_000, packet_status="H"))  # buffered, 8 min
    assert out[0][0] == "c" and out[0][2]["late"] is True


def test_burst_closes_on_live():
    s = Sanitizer("c", "d")
    for i in range(5):
        s.process(base(msg_id=f"h{i}", ts=1_000_000 + i * 1000, sent_ts=1_010_000, packet_status="H"))
    out = s.process(base(msg_id="live", ts=1_011_000, sent_ts=1_011_000))
    assert any(v.get("event") == "DEAD_ZONE_RECOVERED" for _, _, v in out)
    assert s.last_burst["gap_s"] == 5 and s.counters["dead_zones"] == 1


def test_jitter_freeze_and_jump():
    s = Sanitizer("c", "d")
    s.process(base(msg_id="1", ts=1_000_000, speed_kph=0.0, ignition=False))
    out = s.process(base(msg_id="2", ts=1_001_000, speed_kph=0.0, ignition=False, lat=12.9015))  # ~170 m jump parked
    assert out[0][2]["pos_quality"] == "frozen" and out[0][2]["lat"] == 12.9
    out = s.process(base(msg_id="3", ts=1_002_000, lat=13.5))  # 66 km in 1 s
    assert out[0][2]["pos_quality"] == "jump_dropped" and out[0][2]["lat"] is None


def test_generator_end_to_end_hour():
    f = Fleet(seed=6)
    s = Sanitizer("c", "d")
    seen, injected = set(), 0
    truths = []
    for _ in range(3600):
        packets, tr = f.step()
        truths += tr
        for _, p in packets:
            if p["msg_id"] in seen:
                injected += 1
            seen.add(p["msg_id"])
            s.process(p)
    assert s.counters["dupes_dropped"] == injected  # every retransmit removed, nothing else
    assert s.counters["too_late"] == 0  # no buffered data lost
    assert {t["type"] for t in truths} >= {"HARSH_BRAKE", "FIRM_BRAKER", "PANIC", "CRASH"}


def test_seed_reproducible():
    a, b = Fleet(seed=7), Fleet(seed=7)
    for _ in range(300):
        pa, _ = a.step()
        pb, _ = b.step()
        assert pa == pb


def test_detect_beats_static_on_hard_negatives():
    f, s, d = Fleet(seed=3), Sanitizer("c", "d"), Detector("e")
    truths, dets = [], []
    for _ in range(4 * 3600):
        packets, tr = f.step()
        truths += tr
        for _, p in packets:
            for t, _, v in s.process(p):
                if t == "c":
                    dets += [x[2] for x in d.process(v)]
    real = [t for t in truths if not t["is_hard_negative"] and t["type"] in
            {"HARSH_BRAKE", "OVERSPEED_ZONE", "LONG_IDLE", "CRASH", "PANIC", "GEOFENCE_EXIT"}]

    def score(kind):
        ds = [x for x in dets if x["detector"] == kind]
        hit = [x for x in ds if any(t["vehicle_id"] == x["vehicle_id"] and t["type"] == x["type"]
                                    and t["start_ts"] <= x["ts"] <= t["end_ts"] + 60_000 for t in real)]
        return len(ds), len(hit) / max(1, len(ds))

    n_static, p_static = score("STATIC")
    n_adapt, p_adapt = score("ADAPTIVE")
    assert n_adapt < n_static / 3, (n_adapt, n_static)
    assert p_adapt > 0.85 and p_adapt > p_static + 0.4, (p_adapt, p_static)
    assert any(x["type"] == "PANIC" for x in dets) and any(x["type"] == "CRASH" for x in dets)


def _det(ts, typ="HARSH_BRAKE", value=-0.55, vid="V1"):
    return {"detector": "ADAPTIVE", "vehicle_id": vid, "type": typ, "ts": ts, "value": value,
            "threshold": -0.45, "baseline_mean": None, "baseline_std": None, "why": "x", "signal": "accel"}


def test_incident_grouping_and_disputes():
    inc = Incidents("i")
    a = inc.on_detection(_det(0))[0][2]
    b = inc.on_detection(_det(120_000))[0][2]
    assert a["incident_id"] == b["incident_id"] and b["n_events"] == 2  # grouped within 5 min
    c = inc.on_detection(_det(120_000 + 6 * 60_000))[0][2]
    assert c["incident_id"] != a["incident_id"]
    before = c["severity_score"]
    inc.on_decision({"vehicle_id": "V1", "type": "HARSH_BRAKE", "decision": "DISMISSED"})
    d = inc.on_detection(_det(10**9))[0][2]
    assert d["severity_score"] < before or before == 0
    for _ in range(10):
        inc.on_decision({"vehicle_id": "V1", "type": "HARSH_BRAKE", "decision": "DISMISSED"})
    assert inc.weight("V1", "HARSH_BRAKE") == 0.5  # floor
    inc.on_decision({"vehicle_id": "V1", "type": "PANIC", "decision": "DISMISSED"})
    p = inc.on_detection(_det(10**9 + 1, typ="PANIC", value=1))[0][2]
    assert p["notified"] and p["severity_score"] == 100  # safety alerts never down-weighted


if __name__ == "__main__":
    for name, fn in list(globals().items()):
        if name.startswith("test_"):
            fn()
            print("ok", name)
