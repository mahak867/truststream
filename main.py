"""Fleet generator: a Condense custom input connector.

Streams synthetic device packets to TOPIC_RAW and ground-truth events to
TOPIC_TRUTH. TIME_SCALE simulated seconds pass per real second (1 = real time).
Listens on TOPIC_CONTROL for demo commands: {"action": "dead_zone|panic|crash",
"vehicle_id": "KA01-T004"}.
"""
from __future__ import annotations

import json
import os
import sys
import threading
import time

sys.path.insert(0, os.path.dirname(__file__))

from kafka_io import Producer, env, log, topic  # noqa: E402
from fleet import Fleet  # noqa: E402

SERVICE = "generator"


def control_listener(fleet: Fleet, control_topic: str):
    try:
        from kafka_io import Consumer
        c = Consumer(SERVICE, [control_topic], env("CONTROL_GROUP", "truststream_generator_ctl"))
        for msg in c.messages():
            if msg is None:
                continue
            _, _, _, _, value = msg
            action, vid = value.get("action"), value.get("vehicle_id")
            if action in ("dead_zone", "panic", "crash") and vid:
                fleet.force(vid, action)
                log(SERVICE, "control", action=action, vehicle=vid)
    except Exception as e:  # control is optional; never stop the data stream for it
        log(SERVICE, "control listener stopped", error=e)


def main():
    raw_t = topic(env("TOPIC_RAW", "truststream_raw_telemetry"))
    truth_t = topic(env("TOPIC_TRUTH", "truststream_truth_events"))
    control_t = env("TOPIC_CONTROL", "truststream_generator_control")
    seed = int(env("SEED", "6"))
    scale = float(env("TIME_SCALE", "1"))
    max_sim_s = int(env("MAX_SIM_SECONDS", "0"))  # 0 = run forever
    chaos = env("CHAOS", "1") == "1"

    fleet = Fleet(seed=seed, start_ms=int(time.time() * 1000), chaos=chaos)
    prod = Producer(SERVICE)
    if env("DRY_RUN") != "1" and control_t:
        threading.Thread(target=control_listener, args=(fleet, topic(control_t)), daemon=True).start()

    log(SERVICE, "starting", seed=seed, vehicles=len(fleet.vehicles), time_scale=scale, raw=raw_t, truth=truth_t)
    tick = 1.0 / scale if scale > 0 else 0
    next_t = time.monotonic()
    while True:
        packets, truths = fleet.step()
        wall = int(time.time() * 1000)
        for vid, pkt in packets:
            pkt["wall_ts"] = wall  # real send time, used only to measure pipeline latency
            prod.send(raw_t, vid, pkt)
        for tr in truths:
            prod.send(truth_t, tr["vehicle_id"], tr)
        if fleet.elapsed % 60 == 0:
            log(SERVICE, "progress", sim_seconds=fleet.elapsed, sent=prod.count, delivered=prod.delivered, failed=prod.failed)
        if max_sim_s and fleet.elapsed >= max_sim_s:
            break
        if tick:
            next_t += tick
            time.sleep(max(0.0, next_t - time.monotonic()))
    pending = prod.flush()
    log(SERVICE, "done", sent=prod.count, delivered=prod.delivered, failed=prod.failed, undelivered=pending)


if __name__ == "__main__":
    main()
