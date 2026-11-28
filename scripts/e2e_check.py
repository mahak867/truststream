"""Live end-to-end check of the TrustStream pipeline on Condense (Python 3.9+ standard library only).

    python3 scripts/e2e_check.py                       # read-only health check
    python3 scripts/e2e_check.py --panic               # also press a panic button and time it end to end

Checks that every stage is producing, that the fleet is reporting, and that the live
benchmark is being scored. With --panic it sends a demo panic through the Condense
control topic -> generator -> sanitize -> detect -> incident -> API, and measures how long
the incident takes to appear: the alert latency a fleet manager would see.
"""
from __future__ import annotations

import argparse
import json
import sys
import time
import urllib.request

DEFAULT_API = "https://app.condense.io/1088ac84-e775-4fce-817d-ff8012f3d680"
STAGES = ["clean_telemetry", "events_detected", "incidents_ranked", "truth_events", "pipeline_stats"]


def get(api, path, body=None, timeout=20):
    req = urllib.request.Request(api.rstrip("/") + path, method="POST" if body is not None else "GET",
                                 data=json.dumps(body).encode() if body is not None else None,
                                 headers={"Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return json.loads(r.read())


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--api", default=DEFAULT_API)
    ap.add_argument("--panic", action="store_true", help="trigger a demo panic and time it end to end")
    a = ap.parse_args()
    ok = True

    def check(name, cond, detail=""):
        nonlocal ok
        ok &= bool(cond)
        print(f"{'PASS' if cond else 'FAIL'}  {name}" + (f"  ({detail})" if detail else ""))

    t = time.time()
    try:
        health = get(a.api, "/health")
    except Exception as e:  # noqa: BLE001
        check("API reachable through Condense ingress", False, f"{type(e).__name__}: {e}")
        sys.exit(1)
    check("API reachable through Condense ingress", health.get("ok"), f"{(time.time() - t) * 1000:.0f} ms")
    snap = get(a.api, "/snapshot")
    fresh = (snap.get("latency") or {}).get("freshness_s") or {}
    for s in STAGES:
        age = fresh.get(s)
        check(f"topic truststream_{s} is live", age is not None and age < 60, "no data" if age is None else f"last message {age:.0f} s ago")
    v = snap.get("vehicles", [])
    check("fleet reporting", len(v) >= 20, f"{len(v)} vehicles, {sum(1 for x in v if x.get('in_dead_zone'))} in a dead zone")
    c = snap.get("counters", {})
    check("sanitize is cleaning", c.get("packets_in", 0) > 0,
          f"{c.get('packets_in', 0):,} packets in, {c.get('dupes_dropped', 0):,} duplicates dropped, "
          f"{c.get('history_accepted', 0):,} buffered packets recovered, {c.get('dead_letter', 0):,} dead-lettered")
    lat = snap.get("latency") or {}
    if lat.get("ingest_p50_ms") is not None:
        print(f"INFO  device -> clean record on Condense: p50 {lat['ingest_p50_ms']} ms, p95 {lat['ingest_p95_ms']} ms "
              f"({lat.get('samples', 0)} samples)")
    sc = {x["detector"]: x for x in (snap.get("benchmark") or {}).get("scores", [])}
    st, ts = sc.get("Static thresholds"), sc.get("TrustStream")
    check("live benchmark scored", st and ts and st["alerts_per_vehicle_day"] > 0, (snap.get("benchmark") or {}).get("seeds", ""))
    if st and ts:
        print(f"INFO  static: {st['alerts_per_vehicle_day']} alerts/vehicle-day, precision {st['precision']:.0%}, recall {st['recall']:.0%}")
        print(f"INFO  TrustStream: {ts['alerts_per_vehicle_day']} alerts/vehicle-day, precision {ts['precision']:.0%}, recall {ts['recall']:.0%}")

    if a.panic:
        cand = [x for x in v if not x.get("in_dead_zone") and x.get("speed_kph", 0) > 20] or v
        vid = cand[0]["vehicle_id"]
        before = {i["incident_id"] for i in snap.get("incidents", []) if i["type"] == "PANIC" and i["vehicle_id"] == vid}
        t0 = time.time()
        get(a.api, "/demo/panic", {"vehicle_id": vid})
        seen = None
        while time.time() - t0 < 60:
            time.sleep(1)
            s2 = get(a.api, "/snapshot")
            new = [i for i in s2.get("incidents", []) if i["type"] == "PANIC" and i["vehicle_id"] == vid and i["incident_id"] not in before]
            if new:
                seen = time.time() - t0
                break
        check(f"panic on {vid} reached the manager", seen is not None,
              f"{seen:.1f} s from button press to incident (includes the API's 2 s snapshot cache)" if seen else "not seen in 60 s")

    print("\nAll checks passed." if ok else "\nSome checks failed.")
    sys.exit(0 if ok else 1)


if __name__ == "__main__":
    main()
