# Safety dispatch (Condense custom transform)

The emergency lane. It reads `truststream_incidents_ranked` and `truststream_generator_control`, and writes `truststream_safety_alerts`.

- **Page:** every notified **crash** or **panic** incident pages the fleet manager immediately, with a map link (level 1).
- **Escalate:** with no acknowledgement within `ACK_TIMEOUT_S` (default 120 s), it escalates to the emergency contact and nearest response team, with the location and a prompt to call 112 (level 2).
- **Acknowledge:** a manager decision on the incident (Confirm on the dashboard) acknowledges it. Escalation stops and the response time is recorded.

| Env | Default |
|---|---|
| `KAFKA_*` | same as the other apps |
| `TOPIC_INCIDENTS` | `truststream_incidents_ranked` |
| `TOPIC_CONTROL` | `truststream_generator_control` |
| `TOPIC_SAFETY` | `truststream_safety_alerts` |
| `GROUP` | `truststream_safety` |
| `ACK_TIMEOUT_S` | `120` |
| `NOTIFY_URL` | `https://ntfy.sh/truststream-alerts-x7m2q9`. Pages, escalations and acknowledgements are also pushed to phones subscribed to this ntfy topic (synthetic data only). Set it to empty to turn pushes off. |
