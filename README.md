# TrustStream API (Condense custom application, HTTPS server exposed)

Consumes the pipeline topics (clean telemetry, detections, incidents, truth, dead-letter, stats), keeps live state, and serves the dashboard. It also runs the **live benchmark**: every static alarm and every TrustStream incident is matched against the generator's truth topic as it happens.

| Endpoint | Purpose |
|---|---|
| `GET /snapshot` | Everything the dashboard shows |
| `GET /health` | Liveness |
| `POST /incidents/<id>/dispute` | Driver dispute `{"reason": "..."}` |
| `POST /incidents/<id>/decision` | Manager decision `{"decision": "CONFIRMED\|DISMISSED"}`, written to the control topic |
| `POST /demo/<dead-zone\|panic\|crash>` | Demo command `{"vehicle_id": "..."}`, written to the control topic |

Env vars: the usual `KAFKA_*`, plus `portNumber` (set by Condense when "Expose HTTPs Server" is on; falls back to `PORT`, default 8080), `GROUP` (default `truststream_api`), `TOPIC_CONTROL` and `AUTO_OFFSET_RESET` (default `earliest`, so it backfills the last 30 minutes of retention).

Offline run (6 simulated hours, seed 6, all apps chained in-process):

| | Alerts per vehicle-day | Precision | Recall | Median time to detect |
|---|---|---|---|---|
| Static thresholds | 193.4 | 8% | 87% | 0 s |
| TrustStream incidents | 16.6 | 94% | 96.5% | 2 s |
