# TrustStream

[![CI](https://github.com/mahak867/truststream/actions/workflows/ci.yml/badge.svg)](https://github.com/mahak867/truststream/actions/workflows/ci.yml)

**Fewer telematics alerts, each one proven.** TrustStream is a real-time pipeline on [Condense](https://www.condense.io). It turns raw telemetry from Indian commercial fleets into a few ranked, evidence-backed incidents, and it measures its own accuracy while it runs.

Built for Configure 2026 (Condense × Bosch Mobility Platforms & Solutions).

| | |
|---|---|
| **Live dashboard** | https://truststream-sand.vercel.app (reads the live Condense pipeline; no login) |
| **Live API on Condense** | https://app.condense.io/54c46be3-9421-42ec-b995-b59f62802620/health |
| **Demo video** | https://youtu.be/Gv4XTAA3gvo (3:08) |

![TrustStream overview](dashboard/docs/overview.png)

## In 3 minutes
| What to look at | Where |
|---|---|
| **The core claim, measured:** 7.8× fewer alerts, precision 14% → 97%, recall 92% → 97% on held-out seeds | [Results](#results), or run `python3 scripts/replay_benchmark.py` |
| **Six custom apps live on Condense:** input connector, 4 transforms and an output connector over HTTPS, chained by 9 Kafka topics | [Architecture](#architecture) and the pipeline canvas screenshot |
| **The same live stream, two systems side by side:** each device alarm is checked against ground truth as it arrives | Dashboard → *Overview* |
| **Evidence for every alert:** the vehicle's own baseline, the signal, and a proof trail to Kafka offsets. One click exports a printable **evidence pack** for an insurer, a claim or a dispute, with a SHA-256 fingerprint so any copy can be checked | Dashboard → *Incidents* → Evidence pack |
| **Messy Indian networks handled:** dead-zone bursts up to 30 min late, retransmits, GPS jitter, malformed packets | Dashboard → *Pipeline*; tests in `tests/` |
| **Safety always gets through:** panic and crash alerts bypass filtering and can't be dismissed. A safety lane pages the manager and escalates to an emergency contact (call 112) if nobody acknowledges within 2 minutes | Dashboard → *Pipeline* → Panic button |
| **Verify it yourself, live:** pipeline health, every topic's freshness, live scores, and panic-to-manager time | `python3 scripts/e2e_check.py --panic` |
| **Engineering:** 43 automated tests, and CI runs the tests, the held-out benchmark and the dashboard build | [CI](https://github.com/mahak867/truststream/actions/workflows/ci.yml) |

## The problem
A fleet manager with 20 trucks gets alerts from every device that crosses a fixed threshold: harsh braking at −0.35 g, any overspeed, any position outside a fence. On Indian roads most of these alerts are noise:
- a city bus braking firmly but normally at a signal
- GPS drifting while a truck is parked under a flyover
- a burst of stale packets arriving after a truck leaves a network dead zone on the Krishnagiri ghat
- ignition sensors flickering on a rough road

Managers stop reading alerts, drivers stop trusting the data, and the one real crash gets lost in the queue.

**Who it is for:**
- **Fleet manager:** a short inbox of incidents, each with the evidence behind it.
- **Driver:** can see why something was flagged and dispute it.

## Results
**Held-out benchmark.** Seeds 6–10, 6 simulated hours each, 20 vehicles. Thresholds were tuned only on seeds 1–5. Values are mean [min–max].

| Detector | Alerts / vehicle-day | Precision | Recall | Median time to detect |
|---|---|---|---|---|
| Static device thresholds | 150.2 [108.4–193.4] | 14% [8–18%] | 92% [87–96%] | 0 s |
| **TrustStream** | **19.3** [16.6–22.8] | **97%** [94–99%] | **97%** [96–98%] | **2 s** |

That is **7.8× fewer alerts**, and **97 of every 100 alerts are real** instead of 14. Recall rises as well, because adaptive baselines catch moderate braking that is unusual for that particular vehicle.

The p95 time to detect is about 5 minutes. That comes entirely from long-idle events, which by definition need 5 minutes of idling before they are true. Harsh braking, crashes and panic alerts are detected within about 2 s.

**Live on Condense.** The API scores the live stream against the generator's truth topic as it runs, over a rolling 24 simulated hours. Here is the final snapshot from `scripts/e2e_check.py` on 29 Nov 2026: 389 real events and 1,508 hard negatives, after more than 20 million packets.

| Live pipeline (rolling 24 simulated hours) | Alerts / vehicle-day | Precision | Recall |
|---|---|---|---|
| Static device thresholds | 183.2 | 10% | 91% |
| **TrustStream** | **18.3** | **98%** | **98%** |

That is **10× fewer alerts**, and 98 of every 100 are real instead of 10.

Other live measurements:
- A demo **panic button press reached the manager's screen in 1.6 s**, end to end through Condense. That is the dashboard's own timer on the *Pipeline* page; `e2e_check.py` measured 2.5 s, including the API's 2 s snapshot cache.
- **Safety lane, live:** that panic paged the fleet manager, and the Confirm click on the dashboard was logged as the acknowledgement after 85.3 s. That was inside the 2-minute window, so no escalation was needed.
- Of 204,788 packets, 9,137 duplicates were dropped and 8,356 buffered dead-zone packets were recovered.
- Only 0.4% of packets were dead-lettered.

The *Overview* page of the [dashboard](https://truststream-sand.vercel.app) shows the current numbers, and a side-by-side feed of static alarms (each marked real or false, with the cause) next to TrustStream incidents.

Reproduce the held-out table in about 2 minutes. It runs the same code as the Condense apps, in one process, scored by the API's own scorer:
```bash
python3 scripts/replay_benchmark.py
```

## Architecture
![Architecture](dashboard/docs/architecture.png)

The pipeline as deployed in our Condense workspace:

![Condense pipeline canvas](dashboard/docs/condense-pipeline.png)

| Stage | Condense type | Reads | Writes |
|---|---|---|---|
| `fleet-generator` | Custom **Input Connector** | `generator_control` | `raw_telemetry`, `truth_events` |
| `sanitize` | Custom **Transform** | `raw_telemetry` | `clean_telemetry`, `dead_letter`, `pipeline_stats` |
| `detect` | Custom **Transform** | `clean_telemetry` | `events_detected` (static and adaptive, side by side) |
| `incident` | Custom **Transform** | `events_detected`, `generator_control` | `incidents_ranked` |
| `safety` | Custom **Transform**: the safety lane | `incidents_ranked`, `generator_control` | `safety_alerts` (page, escalation, acknowledgement) |
| `api` | Custom **Output Connector**, HTTPS exposed through Condense | 6 topics | REST API for the dashboard; writes decisions and demo commands to `generator_control` |

All topics are prefixed `truststream_` and run on the event's shared Kafka (SASL/SCRAM). The pipeline uses 9 topics (the event allows 10).

Condense tooling used:
- **Kafka Portal:** topics, consumer groups and live message inspection.
- **The in-browser IDE:** to build and publish each app.
- **Pipeline canvas:** wiring and observability (CPU, logs).
- **Vapr, the Condense AI assistant:** publish and deploy steps, the environment-variable schema, and diagnosing build logs.

## How it works
**Sanitize**
- Drops duplicate packets by message ID.
- Validates the schema, value ranges and India bounds, and sends bad records to `dead_letter` with a reason.
- Accepts live packets up to 30 s late.
- Accepts buffered "history" packets from network dead zones up to 30 min late. They are marked `late` and never trigger real-time alerts twice.
- Cleans GPS: freezes jitter while parked and drops impossible jumps. The raw position is kept beside the cleaned one as evidence.

**Detect.** Runs two detectors on the same stream, so the comparison is fair:
- **Static:** edge-triggered device thresholds, which is what most telematics boxes do today.
- **Adaptive:**
  - Severe braking (≤ −0.45 g) always alerts.
  - Moderate braking alerts only if it is unusual *for this vehicle*: below the mean minus 2σ of its last 50 braking peaks.
  - Overspeed must be sustained for 10 s over the zone limit, using cleaned positions.
  - Idle means 5 min outside a depot.
  - Geofence exit must last 30 s on cleaned GPS.
  - Crash means a drop of ≥ 30 km/h with ≥ 2.5 g impact, followed by 10 s stationary.
  - Panic always alerts.

  Every detection carries a `why`, the vehicle's baseline, the raw and cleaned values, and the last 60 s of signal.

**Incident**
- Groups related detections within 5 minutes into one incident.
- Scores severity from the event type, repetition and how far the value exceeds the threshold.
- Notifies only at a score of 50 or more.
- Attaches a proof trail back to the Kafka topic, partition and offset of every source packet.

**Evidence pack.** Every incident exports a printable report from the dashboard. It contains:
- the summary and the "why" sentence
- the signal chart with the vehicle's own normal range
- the raw readings
- the proof trail to Kafka offsets
- the dispute status
- a SHA-256 fingerprint of the incident record

It is built for the people who need proof after the fact: insurers, claims handlers, and a driver disputing an alert.

**Safety lane**
- Every crash or panic incident pages the fleet manager immediately, with a map link. It arrives as a **real phone push** through ntfy.sh: subscribe to the `truststream-alerts-x7m2q9` topic in the free ntfy app. Tapping it opens the location.
- If nobody acknowledges within 2 minutes, it escalates to the emergency contact and nearest response team, with the location and a prompt to call 112. After a crash, the first hour decides survival.
- Confirming the incident on the dashboard is the acknowledgement. It stops escalation and records the response time.
- Timers run on wall-clock time, because people respond in real time.

**Disputes**
- A driver can dispute an incident and a manager decides.
- Each dismissal lowers that vehicle-and-type weight by 0.15, down to a floor of 0.5.
- Crash and panic weights are locked and can never be suppressed.

**Restarts.** If the generator restarts with a fresh clock, every stage notices that a vehicle's live data jumped back more than an hour, which late data can never do. Each stage then starts a new session for that vehicle instead of rejecting its packets as late. The API scores only the new run. Tests cover this in every stage.

**Long runs.** The live benchmark and the API's memory cover a rolling 24 simulated hours, so both detectors are always scored over the same period, and refreshes stay at about 16 ms however long the fleet runs.

**API and live benchmark.** Keeps live state, serves `/snapshot`, and continuously matches every static alarm and every incident against ground truth, using the rule below. It also reports ingest latency and per-topic freshness.

## Benchmark method
- The generator emits ground truth for every real event, plus **hard negatives**: firm-braking buses, GPS jitter, ignition flicker and dead-zone bursts. These look like events but are not.
- **Match rule:** an alert is correct if the vehicle and type match a real truth event and the alert time is within [start, end + 60 s]. Each truth event counts once.
- An incident that groups several events counts as **one** alert but covers each event it contains.
- Recall counts only truth events old enough to have been detectable.
- Thresholds were tuned on seeds 1–5 and are reported on seeds 6–10.

## Try the live demo
On the dashboard:
1. **Overview:** static alarms (left) next to TrustStream incidents (right) on the same stream, with the measured benchmark.
2. **Incidents:** open one to see the evidence chart, the vehicle's own baseline, and the proof trail to Kafka offsets. Confirm or dismiss it.
3. **Fleet map:** live positions, speed zones and no-network stretches. Trucks in a dead zone show as buffering.
4. **Pipeline:** live throughput, dead-letter reasons, the last dead-zone burst recovered, and latency.
5. **Driver view:** what the driver sees, and the dispute flow.
6. **Guided demo:** the button in the top bar walks through the story in 9 steps. It triggers a network dead zone and a panic button on a live truck. The **Pipeline** page also has dead-zone, panic and crash buttons. Each command travels through the Condense pipeline like real device data.

## Run it yourself
The tests and the offline benchmark need only Python 3.10+, with no Kafka and no packages to install. The 43 tests cover every stage, including the safety lane: validation, dedupe, lateness, dead-zone bursts, GPS cleaning, per-vehicle braking baselines, crash and panic rules, incident grouping, disputes, the API's routing and live scorer, and an end-to-end run on a held-out seed.
```bash
python3 tests/test_pipeline.py
```
```bash
python3 tests/test_components.py
```

Check the live deployment on Condense. This is read-only by default; `--panic` presses a demo panic button and times it end to end:
```bash
python3 scripts/e2e_check.py --panic
```
```bash
python3 scripts/replay_benchmark.py --seeds 6 --hours 24
```

Dashboard. Without `VITE_API_URL` it runs on built-in mock data:
```bash
cd dashboard && npm install && VITE_API_URL=https://app.condense.io/54c46be3-9421-42ec-b995-b59f62802620 npm run dev
```

### Deploying on Condense
Condense builds each application from the root of a branch, so `scripts/sync-app-branches.sh` publishes every service as its own branch:

| Branch | Service | Publish as |
|---|---|---|
| `app/generator` | Fleet generator | Custom Input Connector |
| `app/sanitize` | Sanitize | Custom Transform |
| `app/detect` | Detect | Custom Transform |
| `app/incident` | Incident | Custom Transform |
| `app/safety` | Safety dispatch | Custom Transform |
| `app/api` | API and live benchmark | Custom Output Connector, "Expose HTTPs Server" on |

Each service is configured only through environment variables, set in Condense. **No secrets are stored in this repo.**

| Variable | Used by | Default |
|---|---|---|
| `KAFKA_BOOTSTRAP_SERVERS`, `KAFKA_USERNAME`, `KAFKA_PASSWORD` (masked) | all | – |
| `KAFKA_SECURITY_PROTOCOL`, `KAFKA_SASL_MECHANISM` | all | `SASL_PLAINTEXT`, `SCRAM-SHA-512` |
| `TOPIC_RAW`, `TOPIC_TRUTH`, `TOPIC_CLEAN`, `TOPIC_DEAD`, `TOPIC_DETECTED`, `TOPIC_INCIDENTS`, `TOPIC_STATS`, `TOPIC_CONTROL` | per stage | `truststream_*` |
| `GROUP` | consumers | `truststream_<service>` |
| `SEED`, `TIME_SCALE`, `CHAOS`, `MAX_SIM_SECONDS` | generator | `6`, `1`, `1`, `0` (run forever) |
| `portNumber` / `PORT`, `AUTO_OFFSET_RESET` | api | set by Condense / `8080`, `earliest` |

## Limits
- **Synthetic data only.** The results show the method works; they are not a claim of real-world accuracy.
- **We wrote both the generator and the detectors.** Held-out seeds and hard negatives reduce that bias but do not remove it.
- **Thresholds are tuned for this fleet mix.** A real deployment would calibrate them per fleet. The adaptive baselines do part of that automatically.
- **The API keeps state in memory.** After a restart it rebuilds from Kafka's 30-minute retention. A production version would persist incidents to a database.

## What's next
- Real devices over MQTT through Condense's input connectors.
- Persisting incidents and dispute history to a database.
- Per-fleet calibration.
- Exporting incident evidence packs for insurers and accident claims.

## Disclosures
- **Dashboard prepared early:** the dashboard frontend (React + Vite) was prepared before the build window with mock data, as the rules allow when disclosed. The backend, all Condense apps and the live wiring were built during the window. See `dashboard/README.md`.
- **AI tools:** Claude, for planning, code and writing help, and Condense's Vapr assistant. The team reviewed, ran and tested everything submitted.
- **Open-source libraries:** React, Vite, Leaflet and React-Leaflet (MIT). Map tiles © OpenStreetMap contributors. `confluent-kafka` 2.6.1 (Apache 2.0) is vendored unmodified in each service's `wheels/` so Docker builds work without PyPI.
- **Data:** all data is synthetic.

## License
MIT. See `LICENSE`.
