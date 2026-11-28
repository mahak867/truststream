# TrustStream

**Fewer telematics alerts, each one proven.** A real-time pipeline on [Condense](https://www.condense.io) that turns raw vehicle telemetry into a few ranked, evidence-backed incidents for Indian commercial fleets, and measures its own accuracy.

Built for Configure 2026 (Condense × Bosch Mobility Platforms & Solutions).

> Work in progress. The pipeline is built during the 48-hour window (28–29 Nov 2026). This README is completed at submission.

## Repository layout
| Folder | What it is |
|---|---|
| `dashboard/` | Fleet-manager and driver web app (React + Vite). **Prepared before the build window with mock data and disclosed as such**; see `dashboard/README.md` |
| `generator/` | Synthetic fleet generator, a Condense custom input connector (Python) |
| `apps/` | Condense custom applications: `sanitize/`, `detect/`, `incident/` and `api/` (done) |
| `tests/` | Offline tests: `python3 tests/test_pipeline.py` |
| `api/` | *(build window)* Read API serving the dashboard from MongoDB |

![Architecture](dashboard/docs/architecture.png)

## Deploying on Condense
Condense builds each application from the root of a branch, so every service is also published as its own branch by `scripts/sync-app-branches.sh`:

| Branch | Service | Publish in Condense as |
|---|---|---|
| `app/generator` | Fleet generator | Custom **Input Connector** |
| `app/sanitize` | Sanitize | Custom **Transform** |
| `app/detect` | Detect | Custom **Transform** |
| `app/incident` | Incident | Custom **Transform** |
| `app/api` | API and live benchmark | Custom **Transform** with HTTPS server exposed |

The MongoDB output uses Condense's prebuilt connector. Kafka credentials are set as Condense ENVs and are never stored in the repo.

## Disclosures
- The dashboard frontend was prepared before the build window (allowed by the rules when disclosed).
- AI tools used: Claude (planning, code and writing help) and Condense's Vapr assistant. The team reviewed and tested everything submitted.
- All data is synthetic.
- Each service vendors the `confluent-kafka` 2.6.1 wheel (Apache 2.0, unmodified) in `wheels/`, so Docker builds work without reaching PyPI.

## License
MIT. See `LICENSE`.
