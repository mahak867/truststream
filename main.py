"""Detect app (Condense custom application): clean -> detections (static + adaptive)."""
from __future__ import annotations

import os
import sys
import time

sys.path.insert(0, os.path.dirname(__file__))

from detector import Detector  # noqa: E402
from kafka_io import Consumer, Producer, env, log, topic  # noqa: E402

SERVICE = "detect"


def main():
    clean_t = topic(env("TOPIC_CLEAN", "truststream_clean_telemetry"))
    out_t = topic(env("TOPIC_DETECTED", "truststream_events_detected"))
    stats_t = topic(env("TOPIC_STATS", "truststream_pipeline_stats"))
    d = Detector(out_t)
    prod = Producer(SERVICE)
    cons = Consumer(SERVICE, [clean_t], env("GROUP", "truststream_detect"))
    last = time.monotonic()
    log(SERVICE, "running", clean=clean_t, detected=out_t)
    for msg in cons.messages():
        if msg is not None:
            t, part, off, key, value = msg
            for out_topic, k, v in d.process(value, {"topic": t, "partition": part, "offset": off}):
                prod.send(out_topic, k, v)
        if time.monotonic() - last >= 10:
            last = time.monotonic()
            prod.send(stats_t, SERVICE, {"stage": SERVICE, "ts": int(time.time() * 1000), "static": d.counts["STATIC"], "adaptive": d.counts["ADAPTIVE"]})
            log(SERVICE, "stats", **d.counts)


if __name__ == "__main__":
    main()
