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

export const ARCHITECTURE_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1260 470" role="img" aria-label="TrustStream architecture: a custom generator connector feeds raw device packets into Condense, where three custom transforms (Sanitize, Detect, Incident) turn them into clean, curated incidents with lineage. A fourth custom transform, Safety dispatch, pages the fleet manager for every crash or panic, escalates to an emergency contact if nobody acknowledges within 2 minutes, and records the response time. A custom output connector, the TrustStream API, serves them over Condense's HTTPS ingress and scores every alert live against the generator's truth topic. The dashboard reads the API every 2 seconds; manager decisions and demo commands flow back through a control topic." font-family="system-ui, -apple-system, Segoe UI, sans-serif" style="color: currentColor">
  <defs>
    <marker id="ts-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
      <path d="M0,0 L10,5 L0,10 z" fill="currentColor"/>
    </marker>
    <marker id="ts-arrow-accent" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
      <path d="M0,0 L10,5 L0,10 z" fill="${ACCENT}"/>
    </marker>
  </defs>

  <!-- Condense boundary -->
  <rect x="10" y="100" width="1240" height="250" rx="12" fill="none" stroke="currentColor" stroke-dasharray="6 5" opacity="0.55"/>
  <text x="26" y="124" font-size="12.5" font-weight="600" fill="currentColor">Runs on Condense</text>
  <text x="150" y="124" font-size="12" fill="currentColor" opacity="0.7">shared Kafka · every topic keyed by vehicle_id · prefix truststream_</text>

  ${box(20, 140, 150, 70, "Fleet generator", "custom input connector", true)}
  ${box(290, 140, 150, 70, "Sanitize", "dedupe · lateness · jitter", true)}
  ${box(560, 140, 150, 70, "Detect", "static + adaptive · zones", true)}
  ${box(830, 140, 150, 70, "Incident", "group · score · lineage", true)}
  ${box(1100, 140, 150, 70, "TrustStream API", "output connector · HTTPS", true)}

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

  <!-- safety lane: crash and panic incidents are paged, escalated after 2 min, acknowledged by a manager decision -->
  ${box(560, 226, 150, 60, "Safety dispatch", "page · escalate · ack", true)}
  <polyline points="850,210 850,256 714,256" fill="none" stroke="currentColor" stroke-width="1.5" marker-end="url(#ts-arrow)"/>
  ${label(782, 248, "crash · panic")}
  <line x1="560" y1="256" x2="549" y2="256" stroke="currentColor" stroke-width="1.5" marker-end="url(#ts-arrow)"/>
  <rect x="438" y="242" width="108" height="28" rx="14" fill="none" stroke="currentColor"/>
  <text x="492" y="260" text-anchor="middle" font-size="11" font-family="ui-monospace, Menlo, Consolas, monospace" fill="currentColor">safety_alerts</text>

  <!-- control topic: decisions -> Incident weights, demo commands -> generator -->
  <rect x="845" y="258" width="120" height="32" rx="16" fill="none" stroke="${ACCENT}"/>
  <text x="905" y="278" text-anchor="middle" font-size="11" font-family="ui-monospace, Menlo, Consolas, monospace" fill="${ACCENT}">generator_control</text>
  <polyline points="1130,210 1130,274 969,274" fill="none" stroke="${ACCENT}" stroke-width="2" marker-end="url(#ts-arrow-accent)"/>
  <line x1="905" y1="258" x2="905" y2="214" stroke="${ACCENT}" stroke-width="2" marker-end="url(#ts-arrow-accent)"/>
  <text x="913" y="240" font-size="11.5" fill="${ACCENT}" font-weight="600">manager decisions → dispute weights</text>
  <polyline points="845,284 825,306 130,306 130,214" fill="none" stroke="${ACCENT}" stroke-width="2" marker-end="url(#ts-arrow-accent)"/>
  <text x="560" y="300" text-anchor="middle" font-size="11.5" fill="${ACCENT}" font-weight="600">demo commands: dead zone · panic · crash</text>

  <!-- truth path: scorer only -->
  <polyline points="60,210 60,334 1215,334 1215,214" fill="none" stroke="currentColor" stroke-width="1.5" stroke-dasharray="4 4" marker-end="url(#ts-arrow)"/>
  ${label(640, 328, "truth_events → live benchmark scorer in the API (never read by the detectors)")}

  <!-- outside Condense -->
  ${box(1100, 390, 150, 60, "Dashboard", "manager · driver · Vercel", false)}
  <line x1="1160" y1="214" x2="1160" y2="386" stroke="currentColor" stroke-width="1.5" marker-end="url(#ts-arrow)" marker-start="url(#ts-arrow)"/>
  ${label(1152, 376, "HTTPS · snapshot every 2 s · disputes", "end")}

  <!-- title -->
  <text x="630" y="40" text-anchor="middle" font-size="15" font-weight="600" fill="currentColor">Raw → Clean → Curated, all inside Condense</text>
  <text x="630" y="62" text-anchor="middle" font-size="12" fill="currentColor" opacity="0.72">Blue = written by our team in the build window · grey = frontend prepared earlier (disclosed)</text>
</svg>`;
