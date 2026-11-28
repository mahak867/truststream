import L from "leaflet";
import "leaflet/dist/leaflet.css";
import { useEffect, useMemo, useState } from "react";
import { MapContainer, Marker, Polygon, Polyline, Popup, TileLayer, Tooltip, useMap } from "react-leaflet";
import { useSnapshot } from "../data";
import { HIGHWAY } from "../data/geo";
import type { Incident, Vehicle, Zone } from "../data/types";
import { Icon } from "../components/ui";
import { TYPE_LABEL, ago, needsAttention } from "../lib/format";

type VState = "alert" | "dead" | "idle" | "moving";

function stateOf(v: Vehicle, open: Incident[]): VState {
  if (open.some((i) => i.vehicle_id === v.vehicle_id && i.notified)) return "alert";
  if (v.in_dead_zone) return "dead";
  if (v.speed_kph < 3) return "idle";
  return "moving";
}

const STATE_STYLE: Record<VState, { color: string; label: string }> = {
  moving: { color: "var(--series-1)", label: "Moving" },
  idle: { color: "var(--text-tertiary)", label: "Stopped" },
  dead: { color: "var(--surface-3)", label: "In dead zone (buffering)" },
  alert: { color: "var(--critical)", label: "Open incident" },
};

const ZONE_STYLE: Record<Zone["kind"], { color: string; label: string }> = {
  DEPOT: { color: "#008a17", label: "Depot" },
  SPEED_ZONE: { color: "#f2a600", label: "Speed zone" },
  DEAD_ZONE: { color: "#6a4ce2", label: "No-network stretch" },
  JITTER_YARD: { color: "#ee7fac", label: "GPS-jitter yard" },
};

function vehicleIcon(state: VState, type: Vehicle["vehicle_type"]) {
  const ring = state === "dead" ? "border-style:dashed;border-color:var(--text-secondary);" : "";
  const shape = type === "BUS" ? "border-radius:4px;" : "";
  return L.divIcon({
    className: "vehicle-icon",
    html: `<span class="vehicle-dot" style="background:${STATE_STYLE[state].color};${ring}${shape}"></span>`,
    iconSize: [18, 18],
    iconAnchor: [9, 9],
  });
}

function FitCorridor() {
  const map = useMap();
  useEffect(() => {
    map.fitBounds(L.latLngBounds(HIGHWAY.map(([a, o]) => L.latLng(a, o))), { padding: [30, 30] });
  }, [map]);
  return null;
}

function FlyTo({ v }: { v?: Vehicle }) {
  const map = useMap();
  useEffect(() => {
    if (v?.lat != null && v.lon != null) map.flyTo([v.lat, v.lon], Math.max(map.getZoom(), 11), { duration: 0.6 });
  }, [v?.vehicle_id]); // eslint-disable-line react-hooks/exhaustive-deps
  return null;
}

export function FleetMap() {
  const snap = useSnapshot();
  const [selectedId, setSelectedId] = useState<string | undefined>();
  const dark = useMemo(() => {
    const attr = document.documentElement.dataset.theme;
    return attr ? attr === "dark" : window.matchMedia("(prefers-color-scheme: dark)").matches;
  }, [snap.now]);
  // Only incidents from the last 15 min of fleet time colour a truck red; older ones stay in the Incidents list.
  const open = needsAttention(snap.incidents, snap.now, 15 * 60_000);
  const selected = snap.vehicles.find((v) => v.vehicle_id === selectedId);
  // OpenStreetMap standard tiles need no key; dark mode inverts them in CSS (.tiles-dark).
  const tiles = "https://tile.openstreetmap.org/{z}/{x}/{y}.png";

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Live fleet map</h1>
          <p className="muted">14 trucks on the Bengaluru–Chennai corridor and 6 city buses. Synthetic positions.</p>
        </div>
        <div className="map-legend" aria-label="Legend">
          {(Object.keys(STATE_STYLE) as VState[]).map((s) => (
            <span key={s}><i className="vehicle-dot" style={{ background: STATE_STYLE[s].color, width: 12, height: 12, display: "inline-block", borderStyle: s === "dead" ? "dashed" : undefined }} />{STATE_STYLE[s].label}</span>
          ))}
          {(Object.keys(ZONE_STYLE) as Zone["kind"][]).map((k) => (
            <span key={k}><i className="swatch" style={{ background: ZONE_STYLE[k].color, opacity: 0.45 }} />{ZONE_STYLE[k].label}</span>
          ))}
        </div>
      </div>

      <div className="split" style={{ gridTemplateColumns: "1fr 320px" }}>
        <div className="map">
          <MapContainer center={[12.85, 78.9]} zoom={8} style={{ height: "100%", width: "100%" }} scrollWheelZoom>
            <TileLayer
              key={dark ? "dark" : "light"}
              url={tiles}
              className={dark ? "tiles-dark" : undefined}
              maxZoom={19}
              attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
            />
            <Polyline positions={HIGHWAY} pathOptions={{ color: "#8a8a8a", weight: 3, opacity: 0.6 }} />
            {snap.zones.map((z) => (
              <Polygon key={z.id} positions={z.polygon} pathOptions={{ color: ZONE_STYLE[z.kind].color, weight: 1, fillOpacity: 0.18 }}>
                <Tooltip sticky>{z.name}</Tooltip>
              </Polygon>
            ))}
            {snap.vehicles.map((v) => {
              if (v.lat == null || v.lon == null) return null;
              const state = stateOf(v, open);
              const inc = open.find((i) => i.vehicle_id === v.vehicle_id);
              return (
                <Marker key={v.vehicle_id} position={[v.lat, v.lon]} icon={vehicleIcon(state, v.vehicle_type)} eventHandlers={{ click: () => setSelectedId(v.vehicle_id) }}>
                  <Popup>
                    <strong>{v.vehicle_id}</strong> · {v.driver_name}<br />
                    {STATE_STYLE[state].label} · {Math.round(v.speed_kph)} km/h<br />
                    {inc && <a href={`#/incidents/${inc.incident_id}`}>{TYPE_LABEL[inc.type]} – view evidence</a>}
                  </Popup>
                </Marker>
              );
            })}
            <FitCorridor />
            <FlyTo v={selected} />
          </MapContainer>
        </div>

        <section className="card vehicle-list" aria-label="Vehicles">
          <div className="card-head" style={{ paddingBottom: 10 }}><h2>Vehicles</h2></div>
          {snap.vehicles.map((v) => {
            const state = stateOf(v, open);
            return (
              <button key={v.vehicle_id} className="vehicle-row" aria-selected={v.vehicle_id === selectedId} onClick={() => setSelectedId(v.vehicle_id)}>
                <span style={{ display: "flex", gap: 8, alignItems: "center", fontWeight: 600 }}>
                  <Icon name={v.vehicle_type === "BUS" ? "bus" : "truck"} size={14} />{v.vehicle_id}
                </span>
                <span className="tiny tabular">{v.in_dead_zone ? "—" : `${Math.round(v.speed_kph)} km/h`}</span>
                <span className="tiny muted" style={{ display: "flex", gap: 6, alignItems: "center" }}>
                  <i className="vehicle-dot" style={{ background: STATE_STYLE[state].color, width: 9, height: 9, display: "inline-block", borderWidth: 1 }} />
                  {STATE_STYLE[state].label}{v.uncalibrated ? " · uncalibrated" : ""}
                </span>
                <span className="tiny muted">{ago(v.last_ts, snap.now)}</span>
              </button>
            );
          })}
        </section>
      </div>
    </>
  );
}
