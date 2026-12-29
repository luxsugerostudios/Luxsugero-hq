import { useEffect, useState } from "react";
import type { User } from "firebase/auth";
import { PublicCockpit } from "./PublicCockpit";
import { SignInButton, useAuthUser } from "./publicAuth";
import { doc, onSnapshot } from "firebase/firestore";
import { isFirebaseConfigured } from "../firebaseConfig";
import { formatStamp } from "../lib/dates";
import { getServices } from "../lib/firebase";
import { loadSeed } from "../lib/map";
import { BRAND_COLOR } from "../lib/orbit";
import { buildPublicSnapshot, readPublicSnapshot, type PublicCount, type PublicSnapshot } from "../lib/publicSnapshot";


/* ---------------- page ---------------- */

export function PublicView() {
  const [snapshot, setSnapshot] = useState<PublicSnapshot | null>(null);
  const [phase, setPhase] = useState<"loading" | "ready" | "empty" | "error">("loading");
  const user = useAuthUser();

  useEffect(() => {
    if (!isFirebaseConfigured()) {
      setPhase("empty");
      return;
    }
    const services = getServices();
    if (!services) {
      setPhase("empty");
      return;
    }
    return onSnapshot(
      doc(services.db, "public", "snapshot"),
      (snap) => {
        if (!snap.exists()) {
          if (import.meta.env.DEV) {
            const seed = loadSeed();
            setSnapshot(buildPublicSnapshot({ ...seed, pipelines: [] }));
            setPhase("ready");
            return;
          }
          setSnapshot(null);
          setPhase("empty");
          return;
        }
        setSnapshot(readPublicSnapshot(snap.data() as PublicSnapshot));
        setPhase("ready");
      },
      () => {
        if (import.meta.env.DEV) {
          const seed = loadSeed();
          setSnapshot(buildPublicSnapshot({ ...seed, pipelines: [] }));
          setPhase("ready");
          return;
        }
        setPhase("error");
      },
    );
  }, []);

  return (
    <div className="app pv-app">
      <main id="main" className="pv-content">
        {phase === "loading" ? <p className="empty pv-pad">Loading…</p> : null}
        {phase === "empty" ? <p className="empty pv-pad">This view has not been published yet.</p> : null}
        {phase === "error" ? <p className="empty pv-pad">The public view could not be loaded.</p> : null}
        {phase === "ready" && snapshot ? <PublicBody snapshot={snapshot} user={user} /> : null}
      </main>
    </div>
  );
}

function PublicBody({ snapshot, user }: { snapshot: PublicSnapshot; user: User | null }) {
  return (
    <section className="pv" aria-label="Public view">
      <PublicCockpit snapshot={snapshot} user={user} />
      <div className="pv-below">
        <TodaySection today={snapshot.today} />
        <PublicBoard snapshot={snapshot} />
        <PipelineSection snapshot={snapshot} />
        <p className="pv-foot">
          View mode. <SignInButton user={user} className="cp-link" label={user ? "Open the full HQ" : "Sign in to work in HQ"} />
        </p>
      </div>
    </section>
  );
}

/* ---------------- today ---------------- */

function TodaySection({ today }: { today: PublicSnapshot["today"] }) {
  const columns = [
    { title: "Late", tone: "pink", count: today.late },
    { title: "Due today", tone: "orange", count: today.due },
    { title: "New today", tone: "lime", count: today.fresh },
  ];
  return (
    <section id="today" className="pv-section" aria-labelledby="today-h">
      <div className="pv-head">
        <h2 id="today-h">Today</h2>
      </div>
      <div className="pv-today">
        {columns.map((column) => (
          <div key={column.title} className={`pv-col tone-${column.tone}`}>
            <div className="pv-col-head">
              <h3>{column.title}</h3>
              <span className="pv-count">{column.count}</span>
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}

/* ---------------- board ---------------- */

function PublicBoard({ snapshot }: { snapshot: PublicSnapshot }) {
  const busy = (row: PublicCount) => row.open + row.done > 0;
  const rows = [
    ...snapshot.crew.map((row) => ({ ...row, ai: false })),
    ...snapshot.orbit.agents.map((row) => ({ ...row, ai: true })),
  ].filter(busy);
  return (
    <section id="team" className="pv-section" aria-labelledby="team-h">
      <div className="pv-head">
        <h2 id="team-h">Team and AI</h2>
        <p className="meta">{snapshot.open} open, {snapshot.orbit.unowned} with no owner</p>
      </div>
      <div className="pv-people">
        {rows.map((row) => (
          <article key={`${row.ai}-${row.name}`} className={`pv-person who-${row.ai ? "ai" : "person"}`}>
            <header>
              <h4>
                {row.ai ? <span className="pv-ai-tag">AI</span> : null}
                <span className={row.ai ? "" : "pv-name-hl"}>{row.name}</span>
              </h4>
              <div className="pv-counts">
                <span className="pv-c open">{row.open} open</span>
                {row.late ? <span className="pv-c late">{row.late} late</span> : null}
                {row.done ? <span className="pv-c">{row.done} done this week</span> : null}
              </div>
            </header>
          </article>
        ))}
      </div>
    </section>
  );
}

/* ---------------- pipeline ---------------- */

function PipelineSection({ snapshot }: { snapshot: PublicSnapshot }) {
  return (
    <section id="pipeline" className="pv-section" aria-labelledby="pipe-h">
      <div className="pv-head">
        <h2 id="pipe-h">Pipeline and brands</h2>
      </div>
      <div className="pv-brands">
        {snapshot.brands.map((brand) => (
          <div key={brand.name} className="pv-brand">
            <span className="orb" aria-hidden="true" style={{ ["--orb" as string]: brandColor(brand.name) }} />
            <div>
              <h4>{brand.name}</h4>
              <span className={`chip-status status-${brand.status}`}>{brand.status}</span>
            </div>
          </div>
        ))}
      </div>
      <div className="pv-funnels">
        {snapshot.pipeline.length === 0 ? <p className="meta">Waiting for Kraya sync.</p> : null}
        {snapshot.pipeline.map((board) => (
          <KrayaTile key={board.brand} board={board} />
        ))}
      </div>
    </section>
  );
}

function KrayaTile({ board }: { board: PublicSnapshot["pipeline"][number] }) {
  const [all, setAll] = useState(false);
  const live = board.stages.filter((stage) => stage.count > 0);
  const shown = all ? board.stages : live;
  const max = Math.max(1, ...board.stages.map((stage) => stage.count));
  const hidden = board.stages.length - live.length;
  return (
    <article className="pv-funnel-card">
      <div className="pv-tile-head">
        <h3>{board.brand}</h3>
        <span className="pv-total">{board.total} leads</span>
      </div>
      <p className="meta-dark">
        {board.stages.length === 0 ? "Waiting for Kraya sync" : board.syncedAt ? `Synced ${formatStamp(board.syncedAt)}` : "From Kraya"}
      </p>
      <div className="funnel-bars pv-funnel">
        {shown.map((stage) => (
          <div className={`fr${stage.count === 0 ? " zero" : ""}`} key={stage.name}>
            <span title={stage.name}>{stage.name}</span>
            <span className="fbar"><span style={{ width: `${(stage.count / max) * 100}%` }} /></span>
            <b>{stage.count}</b>
          </div>
        ))}
      </div>
      {hidden > 0 ? (
        <button type="button" className="pv-toggle" onClick={() => setAll((value) => !value)} aria-expanded={all}>
          {all ? "Hide empty stages" : `Show ${hidden} empty ${hidden === 1 ? "stage" : "stages"}`}
        </button>
      ) : null}
    </article>
  );
}

function brandColor(name: string): string {
  const key = name.toLowerCase();
  if (key.includes("sky")) return BRAND_COLOR.skybox;
  if (key.includes("stay")) return BRAND_COLOR.stays;
  if (key.includes("forest") || key.includes("hill")) return BRAND_COLOR.fh;
  if (key.includes("braj")) return BRAND_COLOR.braj;
  return BRAND_COLOR.skybox;
}

