# Detect (Condense custom application)

Reads `truststream_clean_telemetry` and writes `truststream_events_detected`. Two detectors run on the same stream:

| Rule | STATIC (typical device alarm, one alert per crossing) | ADAPTIVE (TrustStream, one per episode) |
|---|---|---|
| Harsh braking | below -0.35 g | below -0.45 g always. Between -0.30 and -0.45 g only if unusual for this vehicle (below its own braking-peak mean minus 2σ over the last 50 peaks). Warm-up (fewer than 5 peaks): severe only |
| Overspeed in town | over the limit | over limit + 5 km/h for at least 10 s, on cleaned positions |
| Long idle | 3 min | 5 min, outside depots |
| Left route | raw GPS outside the corridor (jitter included) | cleaned GPS outside for at least 30 s |
| Crash / panic | both detectors, never suppressed | |

Each detection carries a template `why` sentence, the baseline used, and `src_raw` / `src_clean` offsets for the proof trail.
