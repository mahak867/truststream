/**
 * Synthetic geography for the demo fleet. Coordinates are approximate and used
 * only to place synthetic vehicles; no real vehicle or person data is involved.
 */
import type { Zone } from "./types";

/** Bengaluru -> Hosur -> Krishnagiri -> Vellore -> Chennai (NH48 corridor, approximate). */
export const HIGHWAY: [number, number][] = [
  [12.9716, 77.5946],
  [12.9180, 77.6730],
  [12.8450, 77.7400],
  [12.7409, 77.8253],
  [12.6400, 77.9900],
  [12.5186, 78.2137],
  [12.5600, 78.5600],
  [12.6900, 78.8800],
  [12.9165, 79.1325],
  [12.9300, 79.4200],
  [12.9700, 79.7800],
  [13.0300, 80.0500],
  [13.0827, 80.2707],
];

/** City bus loop inside Bengaluru (approximate). */
export const BUS_LOOP: [number, number][] = [
  [12.9716, 77.5946],
  [12.9784, 77.6408],
  [12.9592, 77.6974],
  [12.9279, 77.6271],
  [12.9166, 77.6101],
  [12.9352, 77.5700],
  [12.9716, 77.5946],
];

function box(lat: number, lon: number, dLat: number, dLon: number): [number, number][] {
  return [
    [lat - dLat, lon - dLon],
    [lat - dLat, lon + dLon],
    [lat + dLat, lon + dLon],
    [lat + dLat, lon - dLon],
  ];
}

export const ZONES: Zone[] = [
  { id: "Z-DEPOT-BLR", name: "Bengaluru depot", kind: "DEPOT", polygon: box(12.965, 77.585, 0.012, 0.014) },
  { id: "Z-DEPOT-MAA", name: "Chennai depot", kind: "DEPOT", polygon: box(13.078, 80.262, 0.012, 0.014) },
  { id: "Z-SPEED-HSR", name: "Hosur town (40 km/h)", kind: "SPEED_ZONE", polygon: box(12.7409, 77.8253, 0.03, 0.04), speed_limit_kph: 40 },
  { id: "Z-SPEED-VLR", name: "Vellore town (40 km/h)", kind: "SPEED_ZONE", polygon: box(12.9165, 79.1325, 0.03, 0.04), speed_limit_kph: 40 },
  { id: "Z-DEAD-KGI", name: "No-network stretch (Krishnagiri ghat)", kind: "DEAD_ZONE", polygon: box(12.535, 78.4, 0.06, 0.04) },
  { id: "Z-DEAD-AMB", name: "No-network stretch (Ambur)", kind: "DEAD_ZONE", polygon: box(12.63, 78.72, 0.06, 0.03) },
  { id: "Z-JITTER-YD", name: "Parking yard under flyover (GPS jitter)", kind: "JITTER_YARD", polygon: box(12.9180, 77.6730, 0.008, 0.01) },
];

/** Interpolate a position at fraction t (0..1) along a polyline. */
export function along(path: [number, number][], t: number): { lat: number; lon: number; heading: number } {
  const clamped = Math.min(Math.max(t, 0), 0.999999);
  const segs = path.length - 1;
  const f = clamped * segs;
  const i = Math.floor(f);
  const u = f - i;
  const [a0, o0] = path[i];
  const [a1, o1] = path[i + 1];
  const heading = (Math.atan2(o1 - o0, a1 - a0) * 180) / Math.PI;
  return { lat: a0 + (a1 - a0) * u, lon: o0 + (o1 - o0) * u, heading: (heading + 360) % 360 };
}

export function inPolygon(lat: number, lon: number, poly: [number, number][]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [yi, xi] = poly[i];
    const [yj, xj] = poly[j];
    if (yi > lat !== yj > lat && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}
