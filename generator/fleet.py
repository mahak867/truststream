"""Synthetic fleet simulation for TrustStream.

Pure logic, no Kafka: `Fleet.step()` advances one simulated second and returns
the packets the devices *transmit* in that second, plus any ground-truth events
that started. Everything is seeded, so a seed reproduces the same day exactly.

Realistic device behaviour modelled here (see 01_DESIGN.md, section 7):
  - network dead zones: packets are buffered and sent later as history (H)
  - retransmits: the same msg_id sent twice
  - GPS jitter: position jumps while parked under a flyover, few satellites
  - ignition flicker: ignition reads false for a few seconds while moving
  - malformed packets: missing or garbage fields

Ground truth: every injected real event *and* every hard negative is logged to
the truth topic, which only the benchmark scorer reads.
"""
from __future__ import annotations

import math
import random
import uuid
from dataclasses import dataclass, field

# --------------------------------------------------------------------------- geography
HIGHWAY = [
    (12.9716, 77.5946), (12.9180, 77.6730), (12.8450, 77.7400), (12.7409, 77.8253),
    (12.6400, 77.9900), (12.5186, 78.2137), (12.5600, 78.5600), (12.6900, 78.8800),
    (12.9165, 79.1325), (12.9300, 79.4200), (12.9700, 79.7800), (13.0300, 80.0500),
    (13.0827, 80.2707),
]
BUS_LOOP = [
    (12.9716, 77.5946), (12.9784, 77.6408), (12.9592, 77.6974), (12.9279, 77.6271),
    (12.9166, 77.6101), (12.9352, 77.5700), (12.9716, 77.5946),
]


def _box(lat, lon, dlat, dlon):
    return (lat - dlat, lat + dlat, lon - dlon, lon + dlon)


# ~8 km and ~6 km of highway: a truck is silent for roughly 5-8 minutes
DEAD_ZONES = [_box(12.535, 78.40, 0.06, 0.04), _box(12.63, 78.72, 0.06, 0.03)]
SPEED_ZONES = [(_box(12.7409, 77.8253, 0.03, 0.04), 40), (_box(12.9165, 79.1325, 0.03, 0.04), 40)]
JITTER_YARD = (12.9180, 77.6730)
DEPOTS = [_box(12.965, 77.585, 0.012, 0.014), _box(13.078, 80.262, 0.012, 0.014)]


def in_box(lat, lon, b):
    return b[0] <= lat <= b[1] and b[2] <= lon <= b[3]


def haversine_m(a, b):
    r = 6_371_000
    p1, p2 = math.radians(a[0]), math.radians(b[0])
    dp, dl = p2 - p1, math.radians(b[1] - a[1])
    h = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * r * math.asin(math.sqrt(h))


class Path:
    def __init__(self, points, loop=False):
        self.points = points
        self.loop = loop
        self.seg = [haversine_m(points[i], points[i + 1]) for i in range(len(points) - 1)]
        self.length = sum(self.seg)

    def at(self, d):
        d = d % self.length if self.loop else max(0.0, min(d, self.length - 1e-6))
        for i, s in enumerate(self.seg):
            if d <= s:
                u = d / s if s else 0
                (a0, o0), (a1, o1) = self.points[i], self.points[i + 1]
                heading = (math.degrees(math.atan2(o1 - o0, a1 - a0)) + 360) % 360
                return a0 + (a1 - a0) * u, o0 + (o1 - o0) * u, heading
            d -= s
        a, o = self.points[-1]
        return a, o, 0.0


# --------------------------------------------------------------------------- vehicles
PERSONAS = ["normal"] * 11 + ["aggressive"] * 3 + ["firm_bus"] * 3 + ["idler", "panic", "crash"]


@dataclass
class Vehicle:
    vehicle_id: str
    vehicle_type: str
    persona: str
    path: Path
    dist: float
    speed: float = 0.0  # kph
    cruise: float = 60.0
    ignition: bool = True
    # scripted episode currently running: (kind, remaining_seconds, data)
    episode: tuple | None = None
    buffered: list = field(default_factory=list)
    in_dead: bool = False
    flicker_left: int = 0
    parked_left: int = 0
    seq: int = 0


class Fleet:
    def __init__(self, seed: int = 6, start_ms: int = 1_764_288_000_000, chaos: bool = True):
        self.rng = random.Random(seed)
        self.seed = seed
        self.t = start_ms
        self.chaos = chaos
        # trucks shuttle Bengaluru -> Chennai -> Bengaluru instead of parking at the end
        self.highway = Path(HIGHWAY + HIGHWAY[-2::-1], loop=True)
        self.loop = Path(BUS_LOOP, loop=True)
        self.vehicles: list[Vehicle] = []
        personas = PERSONAS[:]
        self.rng.shuffle(personas)
        # firm_bus personas must be buses; others are spread over trucks and buses
        trucks = [p for p in personas if p != "firm_bus"][:14]
        buses = ["firm_bus"] * 3 + [p for p in personas if p != "firm_bus"][14:]
        for i, persona in enumerate(trucks):
            v = Vehicle(f"KA01-T{i + 1:03d}", "TRUCK", persona, self.highway,
                        self.rng.uniform(0, self.highway.length * 0.9))
            v.cruise = self.rng.uniform(58, 72) + (8 if persona == "aggressive" else 0)
            v.speed = v.cruise
            self.vehicles.append(v)
        for i, persona in enumerate(buses):
            v = Vehicle(f"KA57-B{i + 1:03d}", "BUS", persona, self.loop,
                        self.rng.uniform(0, self.loop.length))
            v.cruise = self.rng.uniform(18, 28)
            v.speed = v.cruise
            self.vehicles.append(v)
        # one-off scripted events at fixed sim offsets (seconds), so demos are repeatable
        self.scheduled = {}
        for v in self.vehicles:
            if v.persona == "panic":
                self.scheduled.setdefault(self.rng.randint(300, 900), []).append((v, "panic"))
            if v.persona == "crash":
                self.scheduled.setdefault(self.rng.randint(600, 1200), []).append((v, "crash"))
        self.elapsed = 0

    # ------------------------------------------------------------------ control
    def force(self, vehicle_id: str, kind: str):
        """Demo control: kind in dead_zone | panic | crash."""
        for v in self.vehicles:
            if v.vehicle_id == vehicle_id:
                v.episode = ("forced_dead", 12, None) if kind == "dead_zone" else (kind, 1, None)

    # ------------------------------------------------------------------ simulation
    def step(self):
        """Advance one simulated second. Returns (packets, truths); packets are
        (vehicle_id, dict) in transmit order, truths are dicts."""
        self.t += 1000
        self.elapsed += 1
        packets, truths = [], []
        for v, kind in self.scheduled.pop(self.elapsed, []):
            v.episode = (kind, 1, None)
        for v in self.vehicles:
            p, tr = self._step_vehicle(v)
            packets.extend(p)
            truths.extend(tr)
        return packets, truths

    def _truth(self, v, kind, start, end, severity=2, hard_negative=False):
        return {
            "truth_id": str(uuid.UUID(int=self.rng.getrandbits(128))),
            "vehicle_id": v.vehicle_id, "type": kind, "start_ts": start, "end_ts": end,
            "severity": severity, "is_hard_negative": hard_negative, "seed": self.seed,
        }

    def _step_vehicle(self, v: Vehicle):
        rng = self.rng
        truths = []
        prev_speed = v.speed
        panic = False
        lat, lon, heading = v.path.at(v.dist)
        zone_limit = next((lim for b, lim in SPEED_ZONES if in_box(lat, lon, b)), None)

        # ---- start new episodes by persona
        if v.episode is None:
            r = rng.random()
            if v.persona == "aggressive" and r < 1 / 1500:
                v.episode = ("harsh_brake", 2, None)
            elif v.persona == "firm_bus" and r < 1 / 300:
                v.episode = ("firm_brake", 2, None)  # hard negative
            elif v.persona == "normal" and r < 1 / 5400:
                v.episode = ("harsh_brake", 2, None)  # rare genuine event for anyone
            elif v.persona == "idler" and r < 1 / 1800 and not any(in_box(lat, lon, b) for b in DEPOTS):
                v.episode = ("long_idle", rng.randint(400, 700), None)
            elif v.vehicle_type == "BUS" and r < 1 / 2400 and v.persona != "firm_bus":
                v.episode = ("park_yard", rng.randint(240, 480), None)
            if v.episode:
                kind, dur, _ = v.episode
                truth_type = {"harsh_brake": "HARSH_BRAKE", "firm_brake": "FIRM_BRAKER",
                              "long_idle": "LONG_IDLE", "park_yard": "GPS_JITTER"}[kind]
                truths.append(self._truth(v, truth_type, self.t, self.t + dur * 1000,
                                          hard_negative=kind in ("firm_brake", "park_yard")))
        if v.episode and v.episode[0] in ("panic", "crash") and v.episode[1] == 1 and v.episode[2] is None:
            kind = v.episode[0]
            truths.append(self._truth(v, kind.upper(), self.t, self.t + 30_000, severity=3))
            v.episode = (kind, 31 if kind == "crash" else 1, "started")
        if v.episode and v.episode[0] == "forced_dead" and v.episode[2] is None:
            v.episode = ("forced_dead", v.episode[1], "started")

        # ---- speed model
        kind = v.episode[0] if v.episode else None
        target = v.cruise
        if zone_limit:
            target = zone_limit - 5 if v.persona != "aggressive" else zone_limit + 15
        if kind == "harsh_brake":
            v.speed = max(0.0, v.speed - rng.uniform(18, 24))  # ≈ -0.5..-0.7 g
        elif kind == "firm_brake":
            v.speed = max(0.0, v.speed - rng.uniform(12.5, 14))  # ≈ -0.36..-0.40 g
        elif kind in ("long_idle", "park_yard"):
            v.speed = max(0.0, v.speed - 7)  # pull over gently (≈ -0.2 g), then stand still
        elif kind == "crash":
            v.speed = max(0.0, v.speed - 40) if v.episode[1] > 29 else 0.0
        else:
            rate = 0.2 if zone_limit and v.persona != "aggressive" else 0.08  # careful drivers slow promptly in towns
            v.speed += (target - v.speed) * rate + rng.gauss(0, 0.8)
            v.speed = max(0.0, min(v.speed, 110))
        if kind == "panic":
            panic = True

        # overspeed truth: aggressive drivers entering a zone over the limit + 5 for 10 s
        if zone_limit and v.persona == "aggressive" and v.speed > zone_limit and not getattr(v, "_os", False):
            v._os = True
            truths.append(self._truth(v, "OVERSPEED_ZONE", self.t, self.t + 60_000))
        if not zone_limit:
            v._os = False

        v.dist += v.speed / 3.6
        accel = ((v.speed - prev_speed) / 3.6) / 9.81
        if kind == "crash" and v.episode[1] in (31, 30):
            accel = -rng.uniform(2.6, 3.4)

        # ignition: idle keeps ignition on; parked yard turns it off; flicker is a hard negative
        ignition = kind != "park_yard"
        if self.chaos and v.flicker_left == 0 and v.speed > 20 and rng.random() < 1 / 3600:
            v.flicker_left = rng.randint(5, 15)
            truths.append(self._truth(v, "IGNITION_FLICKER", self.t, self.t + v.flicker_left * 1000, hard_negative=True))
        if v.flicker_left:
            v.flicker_left -= 1
            ignition = False

        # position (+ jitter while parked in the yard under the flyover)
        lat, lon, heading = v.path.at(v.dist)
        sats, fix = rng.randint(9, 14), True
        if kind == "park_yard":
            lat, lon = JITTER_YARD
            if rng.random() < 0.15:
                ang = rng.uniform(0, 2 * math.pi)
                jump = rng.uniform(100, 300) / 111_000
                lat, lon = lat + jump * math.cos(ang), lon + jump * math.sin(ang)
                sats = rng.randint(2, 4)

        # episode countdown
        if v.episode:
            k, left, data = v.episode
            v.episode = (k, left - 1, data) if left > 1 else None

        v.seq += 1
        pkt = {
            "msg_id": f"{v.vehicle_id}-{self.seed}-{v.seq}",
            "vehicle_id": v.vehicle_id,
            "vehicle_type": v.vehicle_type,
            "ts": self.t,
            "sent_ts": self.t,
            "packet_status": "L",
            "lat": round(lat, 6), "lon": round(lon, 6),
            "gps_fix": fix, "sats": sats,
            "speed_kph": round(v.speed, 1),
            "heading_deg": round(heading, 1),
            "accel_long_g": round(accel + rng.gauss(0, 0.02), 3),
            "accel_lat_g": round(rng.gauss(0, 0.05), 3),
            "ignition": ignition,
            "panic": panic,
        }

        # ---- network: dead zones buffer, then flush as history
        dead = any(in_box(lat, lon, b) for b in DEAD_ZONES) or (kind == "forced_dead")
        out = []
        if dead:
            if not v.in_dead:
                truths.append(self._truth(v, "DEAD_ZONE", self.t, self.t, severity=1, hard_negative=True))
            v.in_dead = True
            v.buffered.append(pkt)
            return out, truths
        if v.in_dead and v.buffered:
            for b in v.buffered:
                out.append((v.vehicle_id, {**b, "packet_status": "H", "sent_ts": self.t}))
            v.buffered = []
        v.in_dead = False

        if self.chaos and rng.random() < 0.005:
            bad = dict(pkt)
            if rng.random() < 0.5:
                bad.pop("speed_kph")
            else:
                bad["accel_long_g"] = -7.8
            out.append((v.vehicle_id, bad))
        else:
            out.append((v.vehicle_id, pkt))
        if self.chaos and rng.random() < 0.05:
            out.append((v.vehicle_id, dict(out[-1][1])))  # retransmit, same msg_id
        return out, truths
