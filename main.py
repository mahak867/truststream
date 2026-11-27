"""Incident app (Condense custom application): detections + decisions -> ranked incidents."""
from __future__ import annotations

import os
import sys

sys.path.insert(0, os.path.dirname(__file__))

from incidents import Incidents  # noqa: E402
from kafka_io import Consumer, Producer, env, log, topic  # noqa: E402

SERVICE = "incident"


def main():
    det_t = topic(env("TOPIC_DETECTED", "truststream_events_detected"))
    disp_t = topic(env("TOPIC_DISPUTES", "truststream_generator_control"))
    out_t = topic(env("TOPIC_INCIDENTS", "truststream_incidents_ranked"))
    inc = Incidents(out_t)
    prod = Producer(SERVICE)
    cons = Consumer(SERVICE, [det_t, disp_t], env("GROUP", "truststream_incident"))
    log(SERVICE, "running", detected=det_t, disputes=disp_t, incidents=out_t)
    for msg in cons.messages():
        if msg is None:
            continue
        t, part, off, key, value = msg
        records = inc.on_decision(value) if t == disp_t else inc.on_detection(value, {"topic": t, "partition": part, "offset": off})
        for out_topic, k, v in records:
            prod.send(out_topic, k, v)
            if v.get("notified") and v.get("n_events") == 1:
                log(SERVICE, "notify", id=v["incident_id"], type=v["type"], vehicle=v["vehicle_id"], score=v["severity_score"])


if __name__ == "__main__":
    main()
