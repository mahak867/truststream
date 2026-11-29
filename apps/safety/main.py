"""Safety dispatch app (Condense custom transform): crash and panic incidents -> pages and escalations."""
from __future__ import annotations

import os
import sys
import threading
import time
import urllib.request

sys.path.insert(0, os.path.dirname(__file__))

from dispatch import Dispatch  # noqa: E402
from kafka_io import Consumer, Producer, env, log, topic  # noqa: E402

SERVICE = "safety"

# Phone push through ntfy.sh (free, no account): install the ntfy app and subscribe to this topic.
# The alerts carry only synthetic fleet data. Set NOTIFY_URL to "" to turn pushes off.
DEFAULT_NOTIFY_URL = "https://ntfy.sh/truststream-alerts-x7m2q9"
PUSH_STYLE = {"page": ("4", "rotating_light"), "escalate": ("5", "sos"), "ack": ("2", "white_check_mark")}


def push(url, v):
    """Best effort: a failed push never stops the safety lane (the Kafka record is the source of truth)."""
    prio, tag = PUSH_STYLE.get(v["kind"], ("3", "bell"))
    title = {"page": "TrustStream: {t} on {vid}", "escalate": "ESCALATED: {t} on {vid}",
             "ack": "Acknowledged: {t} on {vid}"}.get(v["kind"], "TrustStream alert").format(t=v["type"].title(), vid=v["vehicle_id"])
    headers = {"Title": title, "Priority": prio, "Tags": tag}
    if v.get("maps_url"):
        headers["Click"] = v["maps_url"]
    try:
        req = urllib.request.Request(url, data=v["message"].encode(), headers=headers, method="POST")
        with urllib.request.urlopen(req, timeout=8) as r:
            log(SERVICE, "pushed", kind=v["kind"], incident=v["incident_id"], status=r.status)
    except Exception as e:  # noqa: BLE001
        log(SERVICE, "push failed", kind=v["kind"], incident=v["incident_id"], error=e)


def main():
    inc_t = topic(env("TOPIC_INCIDENTS", "truststream_incidents_ranked"))
    ctl_t = topic(env("TOPIC_CONTROL", "truststream_generator_control"))
    out_t = topic(env("TOPIC_SAFETY", "truststream_safety_alerts"))
    d = Dispatch(out_t, float(env("ACK_TIMEOUT_S", "120")))
    notify_url = env("NOTIFY_URL", DEFAULT_NOTIFY_URL)
    prod = Producer(SERVICE)
    cons = Consumer(SERVICE, [inc_t, ctl_t], env("GROUP", "truststream_safety"))
    log(SERVICE, "running", incidents=inc_t, control=ctl_t, safety=out_t, ack_timeout_s=d.ack_timeout_s,
        phone_push=notify_url or "off")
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
            if notify_url:
                threading.Thread(target=push, args=(notify_url, v), daemon=True).start()


if __name__ == "__main__":
    main()
