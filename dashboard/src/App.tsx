import { needsAttention } from "./lib/format";
import { useEffect, useState } from "react";
import { useSnapshot, useSource } from "./data";
import { Icon } from "./components/ui";
import { Presenter } from "./components/Presenter";
import { Driver } from "./views/Driver";
import { FleetMap } from "./views/FleetMap";
import { Incidents } from "./views/Incidents";
import { Overview } from "./views/Overview";
import { Pipeline } from "./views/Pipeline";
import { HowItWorks } from "./views/HowItWorks";
import { clock } from "./lib/format";

type Route = { page: "overview" | "incidents" | "map" | "driver" | "pipeline" | "how"; id?: string };

function parse(hash: string): Route {
  const [, page, id] = hash.replace(/^#/, "").split("/");
  switch (page) {
    case "incidents": return { page: "incidents", id };
    case "map": return { page: "map" };
    case "driver": return { page: "driver" };
    case "pipeline": return { page: "pipeline" };
    case "how": return { page: "how" };
    default: return { page: "overview" };
  }
}

function useRoute(): Route {
  const [route, setRoute] = useState(() => parse(window.location.hash));
  useEffect(() => {
    const on = () => { setRoute(parse(window.location.hash)); window.scrollTo(0, 0); };
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);
  return route;
}

type Theme = "system" | "light" | "dark";

function useTheme(): [Theme, (t: Theme) => void] {
  const [theme, setTheme] = useState<Theme>(() => {
    try { return (localStorage.getItem("ts-theme") as Theme) || "system"; } catch { return "system"; }
  });
  useEffect(() => {
    const root = document.documentElement;
    if (theme === "system") root.removeAttribute("data-theme");
    else root.setAttribute("data-theme", theme);
    try { localStorage.setItem("ts-theme", theme); } catch { /* storage unavailable */ }
  }, [theme]);
  return [theme, setTheme];
}

const NAV: { page: Route["page"]; label: string; icon: Parameters<typeof Icon>[0]["name"] }[] = [
  { page: "overview", label: "Overview", icon: "overview" },
  { page: "incidents", label: "Incidents", icon: "inbox" },
  { page: "map", label: "Fleet map", icon: "map" },
  { page: "driver", label: "Driver view", icon: "driver" },
  { page: "pipeline", label: "Pipeline", icon: "pipeline" },
  { page: "how", label: "How it works", icon: "info" },
];

export function App() {
  const route = useRoute();
  const snap = useSnapshot();
  const src = useSource();
  const [theme, setTheme] = useTheme();
  const [presenting, setPresenting] = useState(() => new URLSearchParams(window.location.search).has("present"));
  const open = needsAttention(snap.incidents, snap.now).length;

  return (
    <div className="shell">
      <aside className="sidebar">
        <div className="brand">
          <div className="brand-mark" aria-hidden>
            <svg width="18" height="18" viewBox="0 0 32 32"><path d="M6 21c4.5-9 15.5-9 20 0" stroke="#fff" strokeWidth="3.5" fill="none" strokeLinecap="round" /><circle cx="16" cy="11" r="3.5" fill="#fff" /></svg>
          </div>
          <div>
            <div className="brand-name">TrustStream</div>
            <div className="brand-sub">Fewer alerts, each one proven</div>
          </div>
        </div>
        <nav className="nav" aria-label="Main">
          <div className="nav-label">Fleet manager</div>
          {NAV.filter((n) => n.page !== "driver").map((n) => (
            <a key={n.page} href={`#/${n.page === "overview" ? "" : n.page}`} aria-current={route.page === n.page ? "page" : undefined}>
              <Icon name={n.icon} />{n.label}
              {n.page === "incidents" && open > 0 && <span className="count">{open}</span>}
            </a>
          ))}
          <div className="nav-label">Driver</div>
          <a href="#/driver" aria-current={route.page === "driver" ? "page" : undefined}><Icon name="driver" />Driver view</a>
        </nav>
        <div className="sidebar-foot">
          <div className="seg" role="group" aria-label="Theme">
            {(["light", "system", "dark"] as Theme[]).map((t) => (
              <button key={t} aria-pressed={theme === t} onClick={() => setTheme(t)} title={`${t[0].toUpperCase()}${t.slice(1)} theme`}>
                {t === "light" ? <Icon name="sun" size={14} label="Light" /> : t === "dark" ? <Icon name="moon" size={14} label="Dark" /> : "Auto"}
              </button>
            ))}
          </div>
          <p className="tiny muted">Pipeline runs on Condense. All data is synthetic.</p>
        </div>
      </aside>

      <div className="main">
        <header className="topbar">
          <div className="topbar-meta">
            <span className="live-dot" aria-hidden />
            <span title={`Fleet clock ${clock(snap.now)} (the synthetic fleet can run faster than real time)`}>
              {src.mode === "mock" ? "Demo stream" : "Live stream"} · updated {clock(Date.now())}
            </span>
          </div>
          <div className="topbar-meta">
            <span>{snap.vehicles.length} vehicles</span>
            <span>·</span>
            <span>{open} need attention</span>
            {!presenting && (
              <button className="btn btn-primary btn-sm" onClick={() => setPresenting(true)} title="Step-by-step demo with narration (arrow keys to move)">
                Guided demo
              </button>
            )}
          </div>
        </header>
        <main className="content">
          {src.mode === "mock" && (
            <div className="demo-banner" role="note">
              <Icon name="info" />
              <div>
                <strong>Demo data.</strong> This build runs on a seeded mock fleet. Benchmark numbers are placeholders until the held-out seed runs from the live Condense pipeline replace them.
              </div>
            </div>
          )}
          {route.page === "overview" && <Overview />}
          {route.page === "incidents" && <Incidents selectedId={route.id} />}
          {route.page === "map" && <FleetMap />}
          {route.page === "driver" && <Driver />}
          {route.page === "pipeline" && <Pipeline />}
          {route.page === "how" && <HowItWorks />}
        </main>
      </div>
      {presenting && <Presenter onClose={() => setPresenting(false)} />}
    </div>
  );
}
