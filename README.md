# Sanitize (Condense custom application)

Reads `truststream_raw_telemetry` and writes `truststream_clean_telemetry` plus `truststream_dead_letter`. Every 10 s it also publishes its counters to `truststream_pipeline_stats`.

Steps, in order:
1. **Dedupe** by `msg_id` (30-minute window). A retransmitted bad packet is quarantined only once.
2. **Schema check:** required fields, types and ranges (speed 0–160, |g| ≤ 4, India bounds). Failures go to dead-letter with a reason.
3. **Lateness by packet type:**
   - live `L` packets may be up to 30 s behind the vehicle's newest event
   - buffered `H` packets may be up to 30 min late, and are tagged `late: true`
4. **GPS:**
   - no fix or fewer than 5 satellites: position becomes null
   - parked jumps under 300 m: frozen to the last good fix
   - implied speed over 150 km/h: position dropped
5. **Dead-zone recovery:** when live packets resume after a burst, it emits a `DEAD_ZONE_RECOVERED` marker and records the burst timing for the late-data chart.

Each clean record carries `_src` (topic, partition, offset) for the proof trail.

Env vars: the same `KAFKA_*` variables as the generator, plus `TOPIC_RAW`, `TOPIC_CLEAN`, `TOPIC_DEAD`, `TOPIC_STATS` and `GROUP` (default `truststream_sanitize`).
