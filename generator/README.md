# Fleet generator (Condense custom input connector)

Synthetic fleet: 14 trucks on the Bengaluru–Chennai corridor and 6 city buses, one packet per vehicle per simulated second.
It reproduces real device behaviour:
- network dead zones (packets buffered, then sent late as `H`)
- retransmits
- GPS jitter in a parking yard
- ignition flicker
- malformed packets

Every injected event and hard negative is written to the truth topic, which only the benchmark scorer reads.

| Env var | Default | Meaning |
|---|---|---|
| `KAFKA_BOOTSTRAP_SERVERS` | required | Shared cluster bootstrap |
| `KAFKA_USERNAME` / `KAFKA_PASSWORD` | required | SCRAM credentials (set in Condense; never commit) |
| `KAFKA_SECURITY_PROTOCOL` | `SASL_PLAINTEXT` | |
| `KAFKA_SASL_MECHANISM` | `SCRAM-SHA-512` | |
| `TOPIC_RAW` | `truststream_raw_telemetry` | Device packets |
| `TOPIC_TRUTH` | `truststream_truth_events` | Ground truth (scorer only) |
| `TOPIC_CONTROL` | `truststream_generator_control` | Shared control topic. The generator acts on demo commands `{"action":"dead_zone|panic|crash","vehicle_id":"…"}` and ignores manager decisions |
| `SEED` | `6` | Same seed, same day |
| `TIME_SCALE` | `1` | Simulated seconds per real second (`10` = a day in 2.4 h) |
| `CHAOS` | `1` | `0` turns off retransmits, malformed packets and ignition flicker |
| `DRY_RUN` | unset | `1` prints messages instead of producing |

Local check without Kafka:
```bash
DRY_RUN=1 TIME_SCALE=0 MAX_SIM_SECONDS=60 python3 main.py | head
```
