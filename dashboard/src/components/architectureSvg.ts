/**
 * Architecture diagram as a self-contained SVG string, shared by the in-app
 * "How it works" page and docs/architecture.svg (scripts/export-diagram.mjs).
 * Strokes and text use currentColor so it themes with the page; ACCENT marks
 * the code we write during the build.
 */
const ACCENT = "#257de0";

const box = (x: number, y: number, w: number, h: number, title: string, sub: string, ours: boolean) => `
  <rect x="${x}" y="${y}" width="${w}" height="${h}" rx="8" fill="none" stroke="${ours ? ACCENT : "currentColor"}" stroke-width="${ours ? 2 : 1.25}"/>
  <text x="${x + w / 2}" y="${y + h / 2 - 5}" text-anchor="middle" font-size="14" font-weight="600" fill="currentColor">${title}</text>
  <text x="${x + w / 2}" y="${y + h / 2 + 13}" text-anchor="middle" font-size="11.5" fill="currentColor" opacity="0.72">${sub}</text>`;

const label = (x: number, y: number, text: string, anchor = "middle") =>
  `<text x="${x}" y="${y}" text-anchor="${anchor}" font-size="11" font-family="ui-monospace, Menlo, Consolas, monospace" fill="currentColor" opacity="0.85">${text}</text>`;

export const ARCHITECTURE_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1260 450" role="img" aria-label="TrustStream architecture: a custom generator connector feeds raw device packets into Condense, where three custom apps (Sanitize, Detect, Incident) turn them into clean, curated incidents with lineage; the MongoDB output connector stores them, a read API serves the dashboard, and driver disputes flow back to adjust incident weights. A benchmark scorer compares incidents with the generator's truth topic." font-family="system-ui, -apple-system, Segoe UI, sans-serif" style="color: currentColor">
  <defs>
    <marker id="ts-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
      <path d="M0,0 L10,5 L0,10 z" fill="currentColor"/>
    </marker>
    <marker id="ts-arrow-accent" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
      <path d="M0,0 L10,5 L0,10 z" fill="${ACCENT}"/>
    </marker>
  </defs>

  <!-- Condense boundary -->
  <rect x="10" y="100" width="1240" height="222" rx="12" fill="none" stroke="currentColor" stroke-dasharray="6 5" opacity="0.55"/>
  <text x="26" y="124" font-size="12.5" font-weight="600" fill="currentColor">Runs on Condense</text>
  <text x="150" y="124" font-size="12" fill="currentColor" opacity="0.7">shared Kafka · every topic keyed by vehicle_id · prefix truststream_</text>

  ${box(20, 140, 150, 70, "Fleet generator", "custom input connector", true)}
  ${box(290, 140, 150, 70, "Sanitize", "dedupe · lateness · jitter", true)}
  ${box(560, 140, 150, 70, "Detect", "static + adaptive · zones", true)}
  ${box(830, 140, 150, 70, "Incident", "group · score · lineage", true)}
  ${box(1100, 140, 150, 70, "MongoDB", "output connector", false)}

  <!-- main flow: each arrow is a topic -->
  <line x1="170" y1="175" x2="286" y2="175" stroke="currentColor" stroke-width="1.5" marker-end="url(#ts-arrow)"/>
  ${label(230, 166, "raw_telemetry")}
  <line x1="440" y1="175" x2="556" y2="175" stroke="currentColor" stroke-width="1.5" marker-end="url(#ts-arrow)"/>
  ${label(500, 166, "clean_telemetry")}
  <line x1="710" y1="175" x2="826" y2="175" stroke="currentColor" stroke-width="1.5" marker-end="url(#ts-arrow)"/>
  ${label(770, 166, "events_detected")}
  <line x1="980" y1="175" x2="1096" y2="175" stroke="currentColor" stroke-width="1.5" marker-end="url(#ts-arrow)"/>
  ${label(1040, 166, "incidents_ranked")}

  <!-- dead letter -->
  <line x1="365" y1="210" x2="365" y2="254" stroke="currentColor" stroke-width="1.5" marker-end="url(#ts-arrow)"/>
  ${label(373, 237, "rejects + reason", "start")}
  <rect x="305" y="258" width="120" height="32" rx="16" fill="none" stroke="currentColor"/>
  <text x="365" y="278" text-anchor="middle" font-size="11" font-family="ui-monospace, Menlo, Consolas, monospace" fill="currentColor">dead_letter</text>

  <!-- outside Condense -->
  ${box(1100, 365, 150, 60, "Read API", "snapshot · disputes", true)}
  ${box(830, 365, 150, 60, "Dashboard", "manager · driver", false)}
  ${box(560, 365, 150, 60, "Benchmark scorer", "seeds 6–10", true)}

  <line x1="1175" y1="210" x2="1175" y2="361" stroke="currentColor" stroke-width="1.5" marker-end="url(#ts-arrow)"/>
  ${label(1167, 346, "reads incidents", "end")}
  <line x1="1100" y1="395" x2="984" y2="395" stroke="currentColor" stroke-width="1.5" marker-end="url(#ts-arrow)"/>
  ${label(1042, 386, "every 2 s")}
  <line x1="710" y1="395" x2="826" y2="395" stroke="currentColor" stroke-width="1.5" marker-end="url(#ts-arrow)"/>
  ${label(768, 386, "metrics")}

  <!-- feedback: disputes adjust weights -->
  <line x1="905" y1="365" x2="905" y2="214" stroke="${ACCENT}" stroke-width="2" marker-end="url(#ts-arrow-accent)"/>
  <text x="913" y="262" font-size="11.5" fill="${ACCENT}" font-weight="600">manager decisions</text>
  <text x="913" y="277" font-size="11.5" fill="${ACCENT}" font-weight="600">→ dispute weights</text>

  <!-- truth path: never read by detectors -->
  <polyline points="95,210 95,412 556,412" fill="none" stroke="currentColor" stroke-width="1.5" stroke-dasharray="4 4" marker-end="url(#ts-arrow)"/>
  ${label(105, 403, "truth_events (scorer only, never read by detectors)", "start")}

  <!-- title -->
  <text x="630" y="40" text-anchor="middle" font-size="15" font-weight="600" fill="currentColor">Raw → Clean → Curated, all inside Condense</text>
  <text x="630" y="62" text-anchor="middle" font-size="12" fill="currentColor" opacity="0.72">Blue = written by our team in the build window · grey = Condense prebuilt, or frontend prepared earlier (disclosed)</text>
</svg>`;
