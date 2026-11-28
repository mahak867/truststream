"""Safety dispatch: the emergency lane for crash and panic incidents.

Incidents decide *what* happened; this stage makes sure a person acts on it.
  1. A notified CRASH or PANIC incident pages the fleet manager at once (level 1).
  2. If no manager acknowledges it within ACK_TIMEOUT_S, it escalates (level 2) to the
     emergency contact with the location and a prompt to call 112, India's emergency number.
     After a crash the first hour decides survival, so minutes matter.
  3. A manager decision on the incident (Confirm on the dashboard) is the acknowledgement:
     it stops escalation and records the response time.

Timers run on wall-clock time, because a person's response time is real time even when the
synthetic fleet runs faster than real time.
"""
from __future__ import annotations

from collections import OrderedDict

SAFETY_TYPES = {"CRASH", "PANIC"}
ACK_TIMEOUT_S = 120
FORGET_AFTER_S = 3600  # stop tracking an unacknowledged incident after an hour
SEEN_MAX = 10_000

LABEL = {"CRASH": "Crash", "PANIC": "Panic button"}


def _maps(loc):
    if not loc or loc.get("lat") is None:
        return None
    return f"https://maps.google.com/?q={loc['lat']:.5f},{loc['lon']:.5f}"


class Dispatch:
    def __init__(self, out_topic: str, ack_timeout_s: float = ACK_TIMEOUT_S):
        self.out_topic = out_topic
        self.ack_timeout_s = ack_timeout_s
        self.pending: dict[str, dict] = {}
        self.seen: OrderedDict[str, None] = OrderedDict()
        self.counts = dict(paged=0, escalated=0, acknowledged=0)

    def _alert(self, p, kind, level, to, message, now, **extra):
        inc = p["incident"]
        return (self.out_topic, inc["vehicle_id"], {
            "kind": kind, "level": level, "to": to, "message": message,
            "incident_id": inc["incident_id"], "vehicle_id": inc["vehicle_id"], "type": inc["type"],
            "severity_score": inc.get("severity_score"), "location": inc.get("location"),
            "maps_url": _maps(inc.get("location")), "incident_ts": inc.get("first_ts"),
            "sent_at": int(now * 1000), **extra,
        })

    def on_incident(self, inc: dict, now: float):
        """Page once for each new notified crash or panic incident."""
        iid = inc.get("incident_id")
        if not iid or inc.get("type") not in SAFETY_TYPES or not inc.get("notified") or iid in self.seen:
            return []
        self.seen[iid] = None
        while len(self.seen) > SEEN_MAX:
            self.seen.popitem(last=False)
        p = self.pending[iid] = {"incident": inc, "paged_at": now, "escalated": False}
        self.counts["paged"] += 1
        where = _maps(inc.get("location")) or "last known position"
        late = " Arrived after a network dead zone, so it may be minutes old." if inc.get("detected_late") else ""
        return [self._alert(p, "page", 1, "Fleet manager (app push and SMS)",
                            f"{LABEL[inc['type']]} on {inc['vehicle_id']}. Call the driver now: {where}.{late}", now)]

    def on_control(self, msg: dict, now: float):
        """A manager decision on a pending safety incident acknowledges it."""
        iid = msg.get("incident_id")
        if "decision" not in msg or iid not in self.pending:
            return []  # demo commands and decisions on other incidents
        p = self.pending.pop(iid)
        self.counts["acknowledged"] += 1
        took = round(now - p["paged_at"], 1)
        return [self._alert(p, "ack", 0, "Fleet manager",
                            f"Acknowledged in {took:.0f} s" + (" after escalation." if p["escalated"] else "."), now,
                            decision=msg["decision"], response_s=took, escalated=p["escalated"])]

    def tick(self, now: float):
        """Escalate anything unacknowledged past the timeout; forget very old ones."""
        out = []
        for iid, p in list(self.pending.items()):
            age = now - p["paged_at"]
            if age > FORGET_AFTER_S:
                del self.pending[iid]
            elif not p["escalated"] and age >= self.ack_timeout_s:
                p["escalated"] = True
                self.counts["escalated"] += 1
                inc = p["incident"]
                where = _maps(inc.get("location")) or "the last known position"
                out.append(self._alert(p, "escalate", 2, "Emergency contact and nearest response team",
                                       f"No acknowledgement in {self.ack_timeout_s:.0f} s for {LABEL[inc['type']].lower()} on "
                                       f"{inc['vehicle_id']}. Call 112 and send the nearest team to {where}.", now))
        return out
