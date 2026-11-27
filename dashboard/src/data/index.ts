import { createContext, useContext, useSyncExternalStore } from "react";
import { LiveSource } from "./liveSource";
import { MockSource } from "./mockSource";
import type { DataSource, Snapshot } from "./types";

/** VITE_API_URL set -> live API; otherwise the seeded mock fleet. */
export function createDataSource(): DataSource {
  const api = import.meta.env.VITE_API_URL as string | undefined;
  return api ? new LiveSource(api.replace(/\/$/, "")) : new MockSource();
}

export const DataContext = createContext<DataSource | null>(null);

export function useSource(): DataSource {
  const src = useContext(DataContext);
  if (!src) throw new Error("DataContext missing");
  return src;
}

export function useSnapshot(): Snapshot {
  const src = useSource();
  return useSyncExternalStore(src.subscribe, src.getSnapshot);
}
