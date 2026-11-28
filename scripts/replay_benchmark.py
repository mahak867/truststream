"""Offline cross-check of the live benchmark.

Runs the same code the Condense apps run (generator -> sanitize -> detect ->
incident) in one process, without Kafka, and scores the output with the API's
own LiveState scorer. The headline numbers in the README come from the live
pipeline on Condense; this script lets anyone reproduce them in a few seconds.

    python3 scripts/replay_benchmark.py                 # held-out seeds 6-10, 6 h each
    python3 scripts/replay_benchmark.py --seeds 6 --hours 24
"""
from __future__ import annotations

import argparse
import os
import statistics
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
for p in ("generator", "apps/sanitize", "apps/detect", "apps/incident", "apps/api"):
    sys.path.insert(0, os.path.join(ROOT, p))

from fleet import Fleet  # noqa: E402
from sanitizer import Sanitizer  # noqa: E402
from detector import Detector  # noqa: E402
from incidents import Incidents  # noqa: E402
from state import LiveState  # noqa: E402

T = {k: f"truststream_{k}" for k in ("raw_telemetry", "truth_events", "clean_telemetry", "dead_letter",
                                      "events_detected", "incidents_ranked")}


def run(seed: int, hours: float) -> dict:
    fleet = Fleet(seed=seed)
    san = Sanitizer(T["clean_telemetry"], T["dead_letter"])
    det = Detector(T["events_detected"])
    inc = Incidents(T["incidents_ranked"])
    st = LiveState()
    for _ in range(int(hours * 3600)):
        packets, truths = fleet.step()
        for tr in truths:
            st.on_message(T["truth_events"], tr)
        for _, pkt in packets:
            for t1, _, v1 in san.process(pkt, {}):
                st.on_message(t1, v1)
                if t1 != T["clean_telemetry"]:
                    continue
                for t2, _, v2 in det.process(v1, {}):
                    st.on_message(t2, v2)
                    for t3, _, v3 in inc.on_detection(v2, {}):
                        st.on_message(t3, v3)
    b = st._benchmark()
    return {s["detector"]: s for s in b["scores"]} | {"_seeds": b["seeds"].replace("Live run on Condense", "Offline replay"), "_counters": dict(san.counters) if hasattr(san, "counters") else {}}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--seeds", default="6,7,8,9,10", help="comma-separated; 1-5 were used for tuning")
    ap.add_argument("--hours", type=float, default=6.0, help="simulated hours per seed")
    a = ap.parse_args()
    seeds = [int(s) for s in a.seeds.split(",")]
    rows = {}
    for seed in seeds:
        r = run(seed, a.hours)
        print(f"seed {seed}: {r['_seeds']}")
        for name in ("Static thresholds", "TrustStream"):
            s = r[name]
            rows.setdefault(name, []).append(s)
            print(f"  {name:18} {s['alerts_per_vehicle_day']:7.1f} alerts/vehicle-day  precision {s['precision']:.0%}"
                  f"  recall {s['recall']:.0%}  median TTD {s['median_ttd_s']} s  p95 {s['p95_ttd_s']} s")

    def fmt(vals, f):
        return f"{f(statistics.mean(vals))} [{f(min(vals))}–{f(max(vals))}]"

    print(f"\nMean [min–max] over seeds {a.seeds}, {a.hours:g} simulated hours each\n")
    print("| Detector | Alerts / vehicle-day | Precision | Recall | Median TTD |")
    print("|---|---|---|---|---|")
    for name, ss in rows.items():
        print(f"| {name} | {fmt([s['alerts_per_vehicle_day'] for s in ss], lambda x: f'{x:.1f}')} "
              f"| {fmt([s['precision'] for s in ss], lambda x: f'{x:.0%}')} "
              f"| {fmt([s['recall'] for s in ss], lambda x: f'{x:.0%}')} "
              f"| {fmt([s['median_ttd_s'] for s in ss], lambda x: f'{x:.0f} s')} |")


if __name__ == "__main__":
    main()
