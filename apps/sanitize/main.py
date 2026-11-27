"""Sanitize app (Condense custom application): raw -> clean + dead-letter."""
from __future__ import annotations

import os
import sys
import time

sys.path.insert(0, os.path.dirname(__file__))

from kafka_io import Consumer, Producer, env, log, topic  # noqa: E402
from sanitizer import Sanitizer  # noqa: E402

SERVICE = "sanitize"


def main():
    raw_t = topic(env("TOPIC_RAW", "truststream_raw_telemetry"))
    clean_t = topic(env("TOPIC_CLEAN", "truststream_clean_telemetry"))
    dead_t = topic(env("TOPIC_DEAD", "truststream_dead_letter"))
    stats_t = topic(env("TOPIC_STATS", "truststream_pipeline_stats"))
    group = env("GROUP", "truststream_sanitize")

    s = Sanitizer(clean_t, dead_t)
    prod = Producer(SERVICE)
    cons = Consumer(SERVICE, [raw_t], group)
    last_stats = time.monotonic()
    log(SERVICE, "running", raw=raw_t, clean=clean_t, dead=dead_t)
    for msg in cons.messages():
        if msg is not None:
            t, part, off, key, value = msg
            for out_t, k, v in s.process(value, {"topic": t, "partition": part, "offset": off}):
                prod.send(out_t, k, v)
        if time.monotonic() - last_stats >= 10:
            last_stats = time.monotonic()
            stats = {"stage": SERVICE, "ts": int(time.time() * 1000), **s.counters, "last_burst": s.last_burst}
            prod.send(stats_t, SERVICE, stats)
            log(SERVICE, "stats", **s.counters)


if __name__ == "__main__":
    main()
