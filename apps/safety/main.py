"""Safety dispatch app (Condense custom transform): crash and panic incidents -> pages and escalations."""
from __future__ import annotations

import os
import sys
import time

sys.path.insert(0, os.path.dirname(__file__))

from dispatch import Dispatch  # noqa: E402
from kafka_io import Consumer, Producer, env, log, topic  # noqa: E402

SERVICE = "safety"


def main():
    inc_t = topic(env("TOPIC_INCIDENTS", "truststream_incidents_ranked"))
    ctl_t = topic(env("TOPIC_CONTROL", "truststream_generator_control"))
    out_t = topic(env("TOPIC_SAFETY", "truststream_safety_alerts"))
    d = Dispatch(out_t, float(env("ACK_TIMEOUT_S", "120")))
    prod = Producer(SERVICE)
    cons = Consumer(SERVICE, [inc_t, ctl_t], env("GROUP", "truststream_safety"))
    log(SERVICE, "running", incidents=inc_t, control=ctl_t, safety=out_t, ack_timeout_s=d.ack_timeout_s)
    for msg in cons.messages():
        now = time.time()
        records = []
        if msg is not None:
            t, _, _, _, value = msg
            records = d.on_control(value, now) if t == ctl_t else d.on_incident(value, now)
        records += d.tick(now)
        for out_topic, k, v in records:
            prod.send(out_topic, k, v)
            log(SERVICE, v["kind"], level=v["level"], incident=v["incident_id"], type=v["type"], vehicle=v["vehicle_id"],
                to=v["to"], **({"response_s": v["response_s"]} if "response_s" in v else {}))


if __name__ == "__main__":
    main()
