"""Shared Kafka helpers for every TrustStream service.

Connection settings come from environment variables only; nothing secret is in
code. Defaults match the Configure 2026 shared cluster (SASL_PLAINTEXT with
SCRAM-SHA-512). Topic and consumer-group names must start with `truststream_`
to satisfy the cluster ACL.

  KAFKA_BOOTSTRAP_SERVERS   e.g. 20.219.168.118:9093
  KAFKA_USERNAME            truststream
  KAFKA_PASSWORD            (secret, set in Condense only)
  KAFKA_SECURITY_PROTOCOL   default SASL_PLAINTEXT
  KAFKA_SASL_MECHANISM      default SCRAM-SHA-512
  DRY_RUN=1                 print messages instead of producing (local testing)
"""
from __future__ import annotations

import json
import os
import sys
import time

PREFIX = "truststream_"


def env(name: str, default: str | None = None, required: bool = False) -> str | None:
    val = os.environ.get(name, default)
    if required and not val:
        sys.exit(f"[truststream] missing required environment variable {name}")
    return val


def topic(name: str) -> str:
    if not name.startswith(PREFIX):
        raise ValueError(f"topic {name!r} must start with {PREFIX!r} (cluster ACL)")
    return name


def _base_config() -> dict:
    return {
        "bootstrap.servers": env("KAFKA_BOOTSTRAP_SERVERS", required=True),
        "security.protocol": env("KAFKA_SECURITY_PROTOCOL", "SASL_PLAINTEXT"),
        "sasl.mechanism": env("KAFKA_SASL_MECHANISM", "SCRAM-SHA-512"),
        "sasl.username": env("KAFKA_USERNAME", required=True),
        "sasl.password": env("KAFKA_PASSWORD", required=True),
        "client.id": env("SERVICE_NAME", "truststream"),
    }


def log(service: str, msg: str, **fields):
    extra = " ".join(f"{k}={v}" for k, v in fields.items())
    print(f"{time.strftime('%H:%M:%S')} [{service}] {msg} {extra}".rstrip(), flush=True)


class Producer:
    def __init__(self, service: str):
        self.service = service
        self.dry = env("DRY_RUN") == "1"
        self.count = 0      # handed to the client
        self.delivered = 0  # acknowledged by Kafka
        self.failed = 0
        if not self.dry:
            from confluent_kafka import Producer as _P
            self._p = _P({**_base_config(), "linger.ms": 50, "acks": "all",
                          "enable.idempotence": False, "compression.type": "lz4"})

    def send(self, topic_name: str, key: str, value: dict):
        data = json.dumps(value, separators=(",", ":"))
        self.count += 1
        if self.dry:
            print(f"{topic_name} {key} {data}", flush=True)
            return
        while True:
            try:
                self._p.produce(topic_name, key=key.encode(), value=data.encode(), on_delivery=self._report)
                break
            except BufferError:
                self._p.poll(0.2)
        self._p.poll(0)

    def _report(self, err, msg):
        if err is None:
            self.delivered += 1
            return
        self.failed += 1
        if self.failed <= 5 or self.failed % 1000 == 0:
            log(self.service, "DELIVERY FAILED", topic=msg.topic(), error=err, failed_total=self.failed)

    def flush(self):
        """Waits for outstanding messages; returns how many were never delivered."""
        if self.dry:
            return 0
        left = self._p.flush(15)
        if left:
            log(self.service, "UNDELIVERED after flush", pending=left, delivered=self.delivered, failed=self.failed)
        return left


class Consumer:
    """Reads JSON messages; yields (topic, partition, offset, key, value_dict)."""

    def __init__(self, service: str, topics: list[str], group: str):
        if not group.startswith(PREFIX):
            raise ValueError(f"consumer group {group!r} must start with {PREFIX!r} (cluster ACL)")
        from confluent_kafka import Consumer as _C
        self.service = service
        self._c = _C({**_base_config(), "group.id": group,
                      "auto.offset.reset": env("AUTO_OFFSET_RESET", "latest"),
                      "enable.auto.commit": True})
        self._c.subscribe(topics)
        self.last_ts_ms = None  # broker timestamp (ms) of the last message yielded
        log(service, "subscribed", topics=",".join(topics), group=group)

    def messages(self, timeout: float = 1.0):
        while True:
            m = self._c.poll(timeout)
            if m is None:
                yield None
                continue
            if m.error():
                log(self.service, "consumer error", error=m.error())
                continue
            try:
                value = json.loads(m.value())
            except (ValueError, TypeError):
                value = {"_raw": (m.value() or b"").decode(errors="replace")}
            key = m.key().decode() if m.key() else None
            ts_type, ts_ms = m.timestamp()
            self.last_ts_ms = ts_ms if ts_type else None
            yield m.topic(), m.partition(), m.offset(), key, value
