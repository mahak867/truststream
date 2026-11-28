# Incident (Condense custom application)

Reads `truststream_events_detected` (ADAPTIVE detections only) and `truststream_generator_control` (manager decisions; demo commands on the same topic are ignored). Writes `truststream_incidents_ranked`, keyed by `incident_id`, re-emitted on every update so the API always holds the latest version.

- **Grouping:** detections of one type per vehicle within 5 minutes become one incident.
- **Severity:** `min(100, base + 10×(events−1) + 15×excess) × dispute_weight`, with base values CRASH/PANIC 100, HARSH_BRAKE 40, OVERSPEED 35, GEOFENCE 30, IDLE 15.
- **Notification:** the manager is notified at 50 or above. Crash and panic always notify.
- **Disputes:** a manager's DISMISSED decision lowers that vehicle-and-type weight by 0.15, with a floor of 0.5. Crash and panic weights are fixed at 1.0.
- **Evidence and proof trail:** each incident carries the evidence (timeline, baseline, threshold, `why`) and a `lineage` listing the raw, clean and detected topic offsets.

Offline (6 simulated hours, seed 1): 99 incidents, of which 32 notified the manager, about 6.4 per vehicle-day. On the same stream the static alarms raised 191 per vehicle-day.
