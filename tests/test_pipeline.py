"""Run: python3 tests/test_pipeline.py  (no Kafka needed)"""
import os
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "generator"))
sys.path.insert(0, os.path.join(ROOT, "apps", "sanitize"))

from fleet import Fleet  # noqa: E402
from sanitizer import Sanitizer, validate  # noqa: E402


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


if __name__ == "__main__":
    for name, fn in list(globals().items()):
        if name.startswith("test_"):
            fn()
            print("ok", name)
