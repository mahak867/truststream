"""TrustStream API (Condense custom application with an HTTPS server exposed).

Reads the pipeline's topics, keeps live state with state.LiveState, and serves
the dashboard:
  GET  /snapshot                       full dashboard snapshot (JSON)
  GET  /health                         ok
  POST /incidents/<id>/dispute         {"reason": "..."}         driver dispute
  POST /incidents/<id>/decision        {"decision": "CONFIRMED|DISMISSED"}
  POST /demo/<dead-zone|panic|crash>   {"vehicle_id": "KA01-T004"}
Manager decisions and demo commands are written to the control topic, where
the Incident app (weights) and the generator (demo) act on them.
"""
from __future__ import annotations

import json
import os
import re
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

sys.path.insert(0, os.path.dirname(__file__))

from kafka_io import Consumer, Producer, env, log, topic  # noqa: E402
from state import LiveState  # noqa: E402

SERVICE = "api"
STATE = LiveState()
PRODUCER: Producer | None = None
CONTROL_T = topic(env("TOPIC_CONTROL", "truststream_generator_control"))
TOPICS = [topic(t) for t in env("TOPICS_IN", ",".join([
    "truststream_clean_telemetry", "truststream_events_detected", "truststream_incidents_ranked",
    "truststream_truth_events", "truststream_dead_letter", "truststream_pipeline_stats"])).split(",")]


def consume():
    while True:
        try:
            cons = Consumer(SERVICE, TOPICS, env("GROUP", "truststream_api"))
            n = 0
            for msg in cons.messages():
                if msg is None:
                    continue
                t, _, _, _, value = msg
                if isinstance(value, dict):
                    STATE.on_message(t, value, cons.last_ts_ms)
                n += 1
                if n % 20000 == 0:
                    log(SERVICE, "consumed", messages=n)
        except Exception as e:  # keep serving; reconnect after a pause
            log(SERVICE, "consumer restarting", error=e)
            time.sleep(5)


ROUTE = re.compile(r"(/health|/snapshot|/incidents/[^/]+/(?:dispute|decision)|/demo/[a-z-]+)/?$")


def route(raw_path: str) -> str:
    """Condense's ingress serves the app under /<uuid>/...; accept the route with or without that prefix."""
    path = raw_path.split("?")[0]
    m = ROUTE.search(path)
    return m.group(1) if m else path.rstrip("/")


class Handler(BaseHTTPRequestHandler):
    def _send(self, code, body):
        data = json.dumps(body, separators=(",", ":")).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(data)

    def log_message(self, *args):  # quiet access logs
        pass

    def do_OPTIONS(self):
        self._send(204, {})

    def do_GET(self):
        path = route(self.path)
        if path in ("", "/health") or re.fullmatch(r"/[0-9a-f-]{36}", path):
            return self._send(200, {"ok": True, "service": "truststream-api"})
        if path == "/snapshot":
            return self._send(200, STATE.snapshot())
        self._send(404, {"error": "not found"})

    def do_POST(self):
        length = int(self.headers.get("Content-Length") or 0)
        try:
            body = json.loads(self.rfile.read(length) or b"{}") if length else {}
        except ValueError:
            return self._send(400, {"error": "invalid JSON"})
        path = route(self.path)
        m = re.fullmatch(r"/incidents/([^/]+)/(dispute|decision)", path)
        if m:
            iid, kind = m.groups()
            if kind == "dispute":
                reason = str(body.get("reason", ""))[:280]
                if not reason.strip():
                    return self._send(400, {"error": "reason required"})
                inc = STATE.set_status(iid, "DISPUTED", reason)
            else:
                decision = body.get("decision")
                if decision not in ("CONFIRMED", "DISMISSED"):
                    return self._send(400, {"error": "decision must be CONFIRMED or DISMISSED"})
                inc = STATE.set_status(iid, decision)
                if inc and PRODUCER:
                    PRODUCER.send(CONTROL_T, inc["vehicle_id"], {"incident_id": iid, "vehicle_id": inc["vehicle_id"],
                                                                 "type": inc["type"], "decision": decision, "ts": int(time.time() * 1000)})
            return self._send(200, {"ok": True})
        m = re.fullmatch(r"/demo/(dead-zone|panic|crash)", path)
        if m:
            vid = body.get("vehicle_id")
            if not vid:
                return self._send(400, {"error": "vehicle_id required"})
            if PRODUCER:
                PRODUCER.send(CONTROL_T, vid, {"action": m.group(1).replace("-", "_"), "vehicle_id": vid})
            return self._send(200, {"ok": True})
        self._send(404, {"error": "not found"})


def main():
    global PRODUCER
    port = int(env("portNumber") or env("PORT", "8080"))
    if env("DRY_RUN") != "1":
        PRODUCER = Producer(SERVICE)
        threading.Thread(target=consume, daemon=True).start()
    log(SERVICE, "listening", port=port, topics=",".join(TOPICS))
    ThreadingHTTPServer(("0.0.0.0", port), Handler).serve_forever()


if __name__ == "__main__":
    main()
