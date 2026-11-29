"""Component tests for every TrustStream stage, plus the API's live scorer.

Run: python3 tests/test_components.py   (or: python3 -m pytest tests)
No Kafka needed; each test feeds the same functions the Condense apps run.
"""
import os
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
for p in ("generator", "apps/sanitize", "apps/detect", "apps/incident", "apps/api", "apps/safety"):
    sys.path.insert(0, os.path.join(ROOT, p))
os.environ.setdefault("DRY_RUN", "1")

from fleet import Fleet, DEAD_ZONES, in_box  # noqa: E402
from sanitizer import Sanitizer  # noqa: E402
from detector import Detector  # noqa: E402
from incidents import Incidents  # noqa: E402
from state import LiveState  # noqa: E402
from dispatch import Dispatch  # noqa: E402

T0 = 1_800_000_000_000


def pkt(i=0, **kw):
    """A clean live packet from vehicle V1 on the Bengaluru–Chennai highway, i seconds after T0."""
    p = {"msg_id": f"m{i}", "vehicle_id": "V1", "vehicle_type": "TRUCK", "ts": T0 + i * 1000, "sent_ts": T0 + i * 1000,
         "packet_status": "L", "speed_kph": 60.0, "accel_long_g": 0.0, "ignition": True,
         "lat": 12.9716, "lon": 77.5946, "gps_fix": True, "sats": 10, "panic": False}
    p.update(kw)
    return p


def clean(p, s=None):
    s = s or Sanitizer("c", "d")
    out = s.process(p)
    return out[-1][2] if out and out[-1][0] == "c" else None


# ---------------------------------------------------------------- sanitize
def test_sanitize_rejects_bad_types_and_status():
    s = Sanitizer("c", "d")
    assert s.process(pkt(0, speed_kph="60"))[0][2]["reason"].startswith("bad type")
    assert s.process(pkt(1, packet_status="X"))[0][2]["reason"].startswith("bad packet_status")
    assert s.process("not a dict")[0][0] == "d"
    assert s.counters["dead_letter"] == 3 and s.counters["clean_out"] == 0


def test_sanitize_live_lateness_boundary():
    s = Sanitizer("c", "d")
    s.process(pkt(100))
    assert s.process(pkt(71))[0][0] == "c"  # 29 s behind: accepted
    out = s.process(pkt(69))  # 31 s behind: too late for a live packet
    assert out[0][0] == "d" and out[0][2]["reason"].startswith("too_late")


def test_sanitize_history_window_and_burst_marker():
    s = Sanitizer("c", "d")
    s.process(pkt(0))
    sent = T0 + 400_000
    for i in range(1, 6):  # five buffered packets delivered together after a dead zone
        out = s.process(pkt(i, packet_status="H", sent_ts=sent))
        assert out[-1][0] == "c" and out[-1][2]["late"] is True
    old = s.process(pkt(6, packet_status="H", ts=sent - 31 * 60_000, sent_ts=sent))
    assert old[0][0] == "d" and "older than 30 min" in old[0][2]["reason"]
    out = s.process(pkt(401))  # coverage back: the next live packet closes the burst
    marker = out[0][2]
    assert marker["event"] == "DEAD_ZONE_RECOVERED" and marker["buffered"] == 5
    assert s.counters["dead_zones"] == 1 and s.counters["history_accepted"] == 5
    assert s.last_burst["vehicle_id"] == "V1" and len(s.last_burst["points"]) == 5


def test_sanitize_no_fix_keeps_raw_position_as_evidence():
    r = clean(pkt(0, sats=3))
    assert r["lat"] is None and r["pos_quality"] == "no_fix"
    assert (r["raw_lat"], r["raw_lon"]) == (12.9716, 77.5946)


def test_sanitize_retransmit_after_dead_zone_is_deduped():
    s = Sanitizer("c", "d")
    s.process(pkt(0))
    s.process(pkt(1, packet_status="H", sent_ts=T0 + 60_000))
    assert s.process(pkt(1, packet_status="H", sent_ts=T0 + 61_000)) == []
    assert s.counters["dupes_dropped"] == 1


# ---------------------------------------------------------------- detect
def brake(d, start, peak, vid="V1", vtype="TRUCK"):
    """One braking episode: a single sample at `peak` g, then recovery. Returns ADAPTIVE brake detections."""
    out = []
    for i, g in enumerate((peak, 0.0)):
        rec = clean(pkt(start + i, vehicle_id=vid, vehicle_type=vtype, accel_long_g=g, msg_id=f"{vid}-{start + i}"))
        out += [x[2] for x in d.process(rec) if x[2]["detector"] == "ADAPTIVE" and x[2]["type"] == "HARSH_BRAKE"]
    return out


def test_detect_warmup_flags_only_severe_braking():
    d = Detector("e")
    assert brake(d, 0, -0.38) == []  # moderate, vehicle not yet calibrated
    assert len(brake(d, 100, -0.55)) == 1  # severe always alerts


def test_detect_moderate_braking_is_judged_per_vehicle():
    d = Detector("e")
    for k in range(8):  # a city bus that brakes firmly all day: peaks around -0.38 g
        brake(d, k * 100, -0.37 - 0.005 * (k % 3), vid="BUS1", vtype="BUS")
    for k in range(8):  # a truck that brakes gently: peaks around -0.22 g
        brake(d, k * 100, -0.22 - 0.005 * (k % 3), vid="TRK1")
    assert brake(d, 2000, -0.38, vid="BUS1", vtype="BUS") == []  # normal for this bus
    hit = brake(d, 2000, -0.38, vid="TRK1")
    assert len(hit) == 1 and "usual braking peak" in hit[0]["why"]  # unusual for this truck


def test_detect_static_is_edge_triggered():
    d = Detector("e")
    static = []
    for i in range(5):  # five consecutive samples below the device limit = one crossing
        rec = clean(pkt(i, accel_long_g=-0.40, msg_id=f"s{i}"))
        static += [x for x in d.process(rec) if x[2]["detector"] == "STATIC"]
    assert len(static) == 1


def test_detect_panic_from_both_detectors_and_never_rate_limited():
    d = Detector("e")
    got = []
    for i in range(2):
        got += [x[2] for x in d.process(clean(pkt(i, panic=True, msg_id=f"p{i}")))]
    assert sorted(x["detector"] for x in got) == ["ADAPTIVE", "ADAPTIVE", "STATIC", "STATIC"]
    assert all(x["type"] == "PANIC" for x in got)


def test_detect_crash_pattern_fires_once_after_10s_stationary():
    d, s = Detector("e"), Sanitizer("c", "d")
    speeds = [70, 70, 70, 30, 0] + [0] * 14
    gs = [0, 0, 0, -3.0, -1.0] + [0] * 14
    crashes = []
    for i, (sp, g) in enumerate(zip(speeds, gs)):
        rec = clean(pkt(i, speed_kph=float(sp), accel_long_g=g, msg_id=f"c{i}"), s)
        crashes += [x[2] for x in d.process(rec) if x[2]["type"] == "CRASH"]
    assert sorted(x["detector"] for x in crashes) == ["ADAPTIVE", "STATIC"]
    assert all(x["ts"] >= T0 + 14_000 for x in crashes)  # impact at 3 s (still 30 km/h), at rest from 4 s, + 10 s


def test_detect_hard_stop_that_drives_on_is_not_a_crash():
    d, s = Detector("e"), Sanitizer("c", "d")
    speeds = [70, 70, 70, 30, 0, 0, 20, 40] + [50] * 12
    gs = [0, 0, 0, -2.8, -0.5, 0, 0.5, 0.5] + [0] * 12
    out = []
    for i, (sp, g) in enumerate(zip(speeds, gs)):
        rec = clean(pkt(i, speed_kph=float(sp), accel_long_g=g, msg_id=f"h{i}"), s)
        out += [x[2] for x in d.process(rec) if x[2]["type"] == "CRASH"]
    assert out == []


def test_detect_overspeed_needs_10s_over_limit_plus_margin():
    d, s = Detector("e"), Sanitizer("c", "d")
    hosur = dict(lat=12.7409, lon=77.8253)
    adaptive = []
    for i in range(15):
        rec = clean(pkt(i, speed_kph=52.0, msg_id=f"o{i}", **hosur), s)  # 40 km/h zone
        adaptive += [x[2] for x in d.process(rec) if x[2]["type"] == "OVERSPEED_ZONE" and x[2]["detector"] == "ADAPTIVE"]
    assert len(adaptive) == 1 and adaptive[0]["ts"] - T0 >= 10_000


def test_detect_ignores_markers():
    assert Detector("e").process({"event": "DEAD_ZONE_RECOVERED", "vehicle_id": "V1"}) == []


# ---------------------------------------------------------------- incident
def det(ts, typ="HARSH_BRAKE", value=-0.55, vid="V1", threshold=-0.45):
    return {"detector": "ADAPTIVE", "vehicle_id": vid, "type": typ, "ts": ts, "value": value,
            "threshold": threshold, "baseline_mean": None, "baseline_std": None, "why": "x", "signal": "accel",
            "src_raw": {"topic": "truststream_raw_telemetry", "partition": 0, "offset": 7},
            "src_clean": {"topic": "truststream_clean_telemetry", "partition": 0, "offset": 9}}


def test_incident_groups_per_vehicle_and_type_only():
    inc = Incidents("i")
    a = inc.on_detection(det(0))[0][2]
    b = inc.on_detection(det(1000, vid="V2"))[0][2]
    c = inc.on_detection(det(2000, typ="OVERSPEED_ZONE", value=60, threshold=45))[0][2]
    assert len({a["incident_id"], b["incident_id"], c["incident_id"]}) == 3


def test_incident_severe_brake_is_notified_and_carries_event_times():
    inc = Incidents("i")
    inc.on_detection(det(0))
    x = inc.on_detection(det(60_000))[0][2]
    assert x["notified"] and x["n_events"] == 2 and x["event_ts"] == [0, 60_000]


def test_incident_lineage_reaches_back_to_raw_offsets():
    x = Incidents("i").on_detection(det(0), {"topic": "truststream_events_detected", "partition": 1, "offset": 3})[0][2]
    stages = [h["stage"] for h in x["lineage"]]
    assert stages == ["raw", "clean", "detected", "incident"]
    assert x["lineage"][0]["offset"] == 7 and x["lineage"][2]["offset"] == 3


def test_incident_confirm_does_not_lower_weight():
    inc = Incidents("i")
    inc.on_decision({"vehicle_id": "V1", "type": "HARSH_BRAKE", "decision": "CONFIRMED"})
    assert inc.weight("V1", "HARSH_BRAKE") == 1.0
    assert inc.on_decision({"action": "panic", "vehicle_id": "V1"}) == []  # demo commands are not decisions


# ---------------------------------------------------------------- API: routing and live scorer
def test_api_routes_with_and_without_condense_ingress_prefix():
    import server
    uid = "/1088ac84-e775-4fce-817d-ff8012f3d680"
    assert server.route(uid + "/snapshot") == "/snapshot"
    assert server.route("/snapshot?x=1") == "/snapshot"
    assert server.route(uid + "/incidents/INC-1-0001/dispute/") == "/incidents/INC-1-0001/dispute"
    assert server.route(uid + "/demo/dead-zone") == "/demo/dead-zone"
    assert server.route(uid + "/health") == "/health"


def _truth(vid, typ, start, end, hn=False):
    return {"truth_id": f"{vid}{typ}{start}", "vehicle_id": vid, "type": typ, "start_ts": start, "end_ts": end,
            "severity": 2, "is_hard_negative": hn, "seed": 0}


def test_api_scorer_counts_hard_negatives_as_false_and_grouped_incidents_once():
    st = LiveState()
    for i in range(0, 3_600_000, 60_000):  # one simulated hour of clean telemetry for V1
        st.on_message("truststream_clean_telemetry", {"vehicle_id": "V1", "ts": T0 + i, "lat": 12.9, "lon": 77.6})
    st.on_message("truststream_truth_events", _truth("V1", "HARSH_BRAKE", T0 + 100_000, T0 + 102_000))
    st.on_message("truststream_truth_events", _truth("V1", "HARSH_BRAKE", T0 + 200_000, T0 + 202_000))
    st.on_message("truststream_truth_events", _truth("V1", "FIRM_BRAKER", T0 + 500_000, T0 + 502_000, hn=True))
    for ts in (T0 + 100_500, T0 + 200_500, T0 + 500_500):  # the device alarms on all three
        st.on_message("truststream_events_detected", {"detector": "STATIC", "vehicle_id": "V1", "type": "HARSH_BRAKE", "ts": ts, "value": -0.4})
    # TrustStream: one incident grouping both real brakes, nothing on the firm-braking hard negative
    st.on_message("truststream_incidents_ranked", {"incident_id": "INC-1", "vehicle_id": "V1", "type": "HARSH_BRAKE",
                                                   "first_ts": T0 + 100_500, "last_ts": T0 + 200_500,
                                                   "event_ts": [T0 + 100_500, T0 + 200_500], "notified": True})
    s, t = (st._benchmark()["scores"][i] for i in (0, 1))
    assert abs(s["precision"] - 2 / 3) < 1e-9 and s["recall"] == 1.0
    assert t["precision"] == 1.0 and t["recall"] == 1.0
    assert t["alerts_per_vehicle_day"] < s["alerts_per_vehicle_day"] / 2
    feed = {x["ts"]: x for x in st.snapshot()["static_feed"]}
    assert feed[T0 + 500_500]["verdict"] == "false" and feed[T0 + 500_500]["cause"].startswith("Firm but normal")


def test_api_snapshot_has_every_field_the_dashboard_reads():
    st = LiveState()
    st.on_message("truststream_clean_telemetry", {"vehicle_id": "V1", "ts": T0, "lat": 12.9, "lon": 77.6, "speed_kph": 40})
    snap = st.snapshot()
    for k in ("now", "vehicles", "incidents", "counters", "throughput", "deadLetters", "benchmark", "zones",
              "dispute_weights", "static_feed", "last_burst", "latency"):
        assert k in snap, k
    assert snap["vehicles"][0]["vehicle_id"] == "V1" and snap["vehicles"][0]["driver_name"]


def test_api_dead_letter_reasons_are_categorised():
    st = LiveState()
    for reason in ("missing field: speed_kph", "too_late: buffered packet older than 30 min",
                   "bad type: speed_kph='x'", "out of range: accel_long_g=-7.8"):
        st.on_message("truststream_dead_letter", {"reason": reason, "packet": {"vehicle_id": "V1", "sent_ts": T0}})
    assert [d["reason"] for d in st.snapshot()["deadLetters"]][::-1] == \
        ["schema_missing_field", "too_late", "bad_type", "out_of_range"]


# ---------------------------------------------------------------- generator
def test_generator_demo_panic_reaches_the_stream_next_second():
    f = Fleet(seed=6)
    for _ in range(120):
        f.step()
    v = next(v for v in f.vehicles if not v.in_dead and not any(in_box(*v.path.at(v.dist)[:2], b) for b in DEAD_ZONES))
    f.force(v.vehicle_id, "panic")
    packets, truths = f.step()
    assert any(p["vehicle_id"] == v.vehicle_id and p["panic"] for _, p in packets)
    assert any(t["type"] == "PANIC" and t["vehicle_id"] == v.vehicle_id for t in truths)


def test_generator_chaos_is_caught_by_sanitize():
    f, s = Fleet(seed=8), Sanitizer("c", "d")
    sent = 0
    for _ in range(1800):
        packets, _ = f.step()
        for _, p in packets:
            sent += 1
            s.process(p)
    c = s.counters
    assert c["dupes_dropped"] > 0 and c["dead_letter"] > 0  # retransmits and malformed packets both injected
    assert c["clean_out"] + c["dupes_dropped"] + c["dead_letter"] == sent  # every packet accounted for


# ---------------------------------------------------------------- end to end on a held-out seed
def test_held_out_seed_beats_static_end_to_end():
    sys.path.insert(0, os.path.join(ROOT, "scripts"))
    from replay_benchmark import run
    r = run(seed=7, hours=2)
    s, t = r["Static thresholds"], r["TrustStream"]
    assert t["alerts_per_vehicle_day"] < s["alerts_per_vehicle_day"] / 4
    assert t["precision"] > 0.9 > s["precision"] + 0.5
    assert t["recall"] >= s["recall"] - 0.05


# ---------------------------------------------------------------- generator restart (clock jumps back)
AHEAD = 96 * 3_600_000  # a 10x-speed run that has been going for ~9.6 h is 96 h ahead of real time


def test_sanitize_starts_a_new_session_when_the_source_restarts():
    s = Sanitizer("c", "d")
    for i in range(3):
        s.process(pkt(i, ts=T0 + AHEAD + i * 1000, sent_ts=T0 + AHEAD + i * 1000))
    out = s.process(pkt(0))  # restarted source: same msg_id m0, clock 96 h earlier
    assert out and out[-1][0] == "c", out  # accepted, not "too late" and not a duplicate
    assert s.process(pkt(1))[-1][0] == "c"
    assert s.counters["session_resets"] == 1 and s.counters["dead_letter"] == 0


def test_detect_recovers_after_the_source_restarts():
    d = Detector("e")
    for i in range(5):
        d.process(clean(pkt(i, ts=T0 + AHEAD + i * 1000, msg_id=f"a{i}")))
    for i in range(3):  # parked in a speed zone in the old run would leave timers set; new run must start clean
        d.process(clean(pkt(i, msg_id=f"b{i}")))
    hit = [x[2] for x in d.process(clean(pkt(3, panic=True, msg_id="b3")))]
    assert any(x["type"] == "PANIC" for x in hit)
    assert d.state["V1"].hist[0][0] == T0  # old run's history is gone from the evidence window


def test_incident_does_not_merge_across_a_restart():
    inc = Incidents("i")
    old = inc.on_detection(det(AHEAD))[0][2]
    new = inc.on_detection(det(0))[0][2]
    assert new["incident_id"] != old["incident_id"] and new["n_events"] == 1


def test_incident_still_groups_slightly_late_detections():
    inc = Incidents("i")
    a = inc.on_detection(det(10 * 60_000))[0][2]
    b = inc.on_detection(det(8 * 60_000))[0][2]  # buffered event from 2 min earlier, delivered after a dead zone
    assert a["incident_id"] == b["incident_id"] and b["n_events"] == 2


def test_api_scores_only_the_new_run_after_a_restart():
    st = LiveState()
    for base, tag in ((T0 + AHEAD, "old"), (T0, "new")):
        for i in range(0, 3_600_000, 60_000):
            st.on_message("truststream_clean_telemetry", {"vehicle_id": "V1", "ts": base + i, "lat": 12.9, "lon": 77.6})
        st.on_message("truststream_truth_events", _truth("V1", "HARSH_BRAKE", base + 100_000, base + 102_000))
        st.on_message("truststream_events_detected", {"detector": "STATIC", "vehicle_id": "V1", "type": "HARSH_BRAKE", "ts": base + 100_500, "value": -0.5})
        st.on_message("truststream_incidents_ranked", {"incident_id": f"INC-{tag}", "vehicle_id": "V1", "type": "HARSH_BRAKE",
                                                       "first_ts": base + 100_500, "last_ts": base + 100_500, "notified": True})
    snap = st.snapshot()
    assert st.runs == 2 and snap["now"] < T0 + 2 * 3_600_000
    assert [i["incident_id"] for i in snap["incidents"]] == ["INC-new"]
    assert len(st.truths) == 1 and len(st.static_alerts) == 1
    s, t = snap["benchmark"]["scores"]
    assert s["precision"] == 1.0 and t["precision"] == 1.0 and "1.0 simulated hours" in snap["benchmark"]["seeds"]


# ---------------------------------------------------------------- safety dispatch
def _safety_inc(iid="INC-1", typ="PANIC", notified=True, **kw):
    inc = {"incident_id": iid, "vehicle_id": "KA01-T004", "type": typ, "notified": notified, "severity_score": 100,
           "first_ts": T0, "location": {"lat": 12.91, "lon": 77.62}}
    inc.update(kw)
    return inc


def test_safety_pages_once_per_crash_or_panic_only():
    d = Dispatch("s")
    page = d.on_incident(_safety_inc(), 0)
    assert len(page) == 1 and page[0][2]["kind"] == "page" and page[0][2]["level"] == 1
    assert page[0][2]["maps_url"] == "https://maps.google.com/?q=12.91000,77.62000"
    assert d.on_incident(_safety_inc(), 1) == []  # re-emitted updates do not page twice
    assert d.on_incident(_safety_inc("INC-2", typ="HARSH_BRAKE"), 2) == []
    assert d.on_incident(_safety_inc("INC-3", notified=False), 3) == []
    assert d.on_incident({"kind": "dispute_weights", "weights": {}}, 4) == []


def test_safety_escalates_without_acknowledgement():
    d = Dispatch("s", ack_timeout_s=120)
    d.on_incident(_safety_inc(typ="CRASH"), 1000)
    assert d.tick(1119) == []
    esc = d.tick(1120)
    assert len(esc) == 1 and esc[0][2]["kind"] == "escalate" and "Call 112" in esc[0][2]["message"]
    assert d.tick(1300) == []  # escalates once
    ack = d.on_control({"incident_id": "INC-1", "decision": "CONFIRMED"}, 1330)[0][2]
    assert ack["kind"] == "ack" and ack["escalated"] is True and ack["response_s"] == 330


def test_safety_acknowledgement_stops_escalation():
    d = Dispatch("s", ack_timeout_s=120)
    d.on_incident(_safety_inc(), 0)
    ack = d.on_control({"incident_id": "INC-1", "vehicle_id": "KA01-T004", "type": "PANIC", "decision": "CONFIRMED"}, 42)
    assert ack[0][2]["response_s"] == 42 and ack[0][2]["escalated"] is False
    assert d.tick(500) == []
    assert d.on_control({"action": "panic", "vehicle_id": "KA01-T004"}, 501) == []  # demo command, not a decision
    assert d.counts == {"paged": 1, "escalated": 0, "acknowledged": 1}


def test_safety_end_to_end_from_panic_button_to_page():
    f, s, dt, inc, sd = Fleet(seed=6), Sanitizer("c", "d"), Detector("e"), Incidents("i"), Dispatch("s")
    for _ in range(120):
        f.step()
    v = next(v for v in f.vehicles if not v.in_dead and not any(in_box(*v.path.at(v.dist)[:2], b) for b in DEAD_ZONES))
    f.force(v.vehicle_id, "panic")
    pages = []
    for _ in range(3):
        packets, _ = f.step()
        for _, p in packets:
            for t, _, c in s.process(p):
                if t == "c":
                    for _, _, x in dt.process(c):
                        for _, _, i in inc.on_detection(x):
                            pages += [r[2] for r in sd.on_incident(i, 0) if r[2]["vehicle_id"] == v.vehicle_id]
    assert len(pages) == 1 and pages[0]["type"] == "PANIC" and pages[0]["maps_url"]


def test_api_long_run_scores_a_rolling_window_and_stays_bounded():
    st = LiveState()
    H = 3_600_000
    for k in range(0, 72 * 6):  # 72 simulated hours, one sample every 10 min
        ts = T0 + k * 600_000
        st.on_message("truststream_clean_telemetry", {"vehicle_id": "V1", "ts": ts, "lat": 12.9, "lon": 77.6})
        st.on_message("truststream_truth_events", _truth("V1", "HARSH_BRAKE", ts, ts + 2_000))
        for d in (0, 300_000):  # the device alarms twice: once on the real event, once on nothing
            st.on_message("truststream_events_detected", {"detector": "STATIC", "vehicle_id": "V1", "type": "HARSH_BRAKE", "ts": ts + 500 + d, "value": -0.4})
        st.on_message("truststream_incidents_ranked", {"incident_id": f"I{k}", "vehicle_id": "V1", "type": "HARSH_BRAKE",
                                                       "first_ts": ts + 500, "last_ts": ts + 500, "notified": True})
        st._pruned_at = 0  # let the test prune on every snapshot
        snap = st._build_snapshot()
    s, t = snap["benchmark"]["scores"]
    assert abs(s["alerts_per_vehicle_day"] - 288) < 15 and abs(s["precision"] - 0.5) < 0.02 and s["recall"] > 0.95, s
    assert abs(t["alerts_per_vehicle_day"] - 144) < 10 and t["precision"] == 1.0 and t["recall"] > 0.95, t
    assert "rolling 24.0 simulated hours" in snap["benchmark"]["seeds"]
    assert len(st.truths) < 24 * 6 + 5 and len(st.incidents) < 24 * 6 + 5 and len(st.static_alerts) < 2 * 24 * 6 + 5


if __name__ == "__main__":
    failed = 0
    for name, fn in list(globals().items()):
        if name.startswith("test_"):
            try:
                fn()
                print("ok  ", name)
            except Exception as e:  # report every failure, then exit non-zero
                failed += 1
                print("FAIL", name, type(e).__name__, e)
    sys.exit(1 if failed else 0)
