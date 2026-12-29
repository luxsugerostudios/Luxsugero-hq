import { useEffect, useState } from "react";
import { canApprove, canApproveRoutine } from "../orchestrator/core/actions.mjs";
import { AgentsPanel } from "./components/AgentsPanel";
import { ApprovalsPanel } from "./components/ApprovalsPanel";
import { Header, bannerCopy } from "./components/Header";
import { InboxPanel } from "./components/InboxPanel";
import { OverviewPanel } from "./components/OverviewPanel";
import { InsightsPanel } from "./components/InsightsPanel";
import { PipelinePanel } from "./components/PipelinePanel";
import { AssignModal, TasksPanel } from "./components/TasksPanel";
import { visibleTasks } from "./lib/tasks";
import { PublicView } from "./components/PublicView";
import { StandupsPanel } from "./components/StandupsPanel";
import { UpdateBanner } from "./components/UpdateBanner";
import { ProofProvider } from "./components/ui/ProofDialog";
import { HqProvider, useHqContext } from "./lib/hq";

void import("./lib/orbitScene");

function isPublicRoute(): boolean {
  const hash = window.location.hash.replace(/^#\/?/, "");
  return hash === "public";
}

const NAV = [
  { id: "overview", label: "Overview" },
  { id: "mine", label: "My tasks" },
  { id: "board", label: "Team board" },
  { id: "inbox", label: "Main bucket" },
  { id: "standups", label: "Standups" },
  { id: "pipeline", label: "Pipeline" },
  { id: "insights", label: "Insights" },
  { id: "agents", label: "Agents" },
  { id: "approvals", label: "Approvals" },
] as const;

type NavId = (typeof NAV)[number]["id"];

function navFromHash(): NavId {
  const hash = window.location.hash.replace("#", "");
  return NAV.some((item) => item.id === hash) ? (hash as NavId) : "overview";
}

export function App() {
  const [pub, setPub] = useState(isPublicRoute);
  useEffect(() => {
    const onHash = () => setPub(isPublicRoute());
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);
  return (
    <>
      <UpdateBanner />
      {pub ? (
        <PublicView />
      ) : (
        <HqProvider>
          <ProofProvider>
            <Shell />
          </ProofProvider>
        </HqProvider>
      )}
    </>
  );
}

function SignInGate() {
  const { access, signIn, signOutUser } = useHqContext();
  const guest = access === "guest";
  return (
    <section className="gate" aria-labelledby="gate-h">
      <h2 id="gate-h">{guest ? "This account isn't on the team list" : "Sign in to open HQ"}</h2>
      <p>{guest ? "Ask Abhay or Hari Om to add your Google account, or use a different one." : "Tasks, requests and approvals are for the Luxsugero team."}</p>
      <div className="row">
        <button type="button" className="primary" onClick={() => void (guest ? signOutUser() : signIn())}>{guest ? "Sign out" : "Sign in with Google"}</button>
        <button type="button" className="ghost" onClick={() => { window.location.hash = "public"; }}>See the public page</button>
      </div>
    </section>
  );
}

function Shell() {
  const hq = useHqContext();
  const [nav, setNav] = useState<NavId>(navFromHash);
  const [theme, setTheme] = useState<"light" | "dark">(() =>
    document.documentElement.dataset.theme === "dark" ? "dark" : "light",
  );

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    try {
      localStorage.setItem("hq-theme", theme);
    } catch {
      /* ignore private-mode storage failures */
    }
  }, [theme]);

  useEffect(() => {
    const onHash = () => setNav(navFromHash());
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  const banner = bannerCopy(hq.phase);
  const team = hq.isAdmin || hq.isMember;
  // Tasks are private, so anyone outside the team sees a sign-in page instead of an empty HQ.
  const locked = hq.phase === "live" && hq.authReady && (hq.access === "signed-out" || hq.access === "guest");
  const loading = hq.configured && !locked && (hq.phase === "connecting" || (hq.phase === "live" && (!team || (Boolean(hq.user) && !hq.tasksReady))));
  const [assignOpen, setAssignOpen] = useState(false);
  const mineCount =
    hq.personId && hq.personId !== "founder" && hq.personId !== "admin"
      ? visibleTasks(hq.data.tasks).filter((task) => task.ownerId === hq.personId && task.status === "open").length
      : null;

  const toApprove = hq.data.actions.filter((item) => item.status === "proposed" && canApprove(hq.approver, item)).length
    + (canApproveRoutine(hq.approver) ? hq.data.routines.filter((item) => item.approvedVersion !== item.version).length : 0);
  const sections = NAV.filter((item) => item.id !== "approvals" || hq.isAdmin || hq.approver);

  function select(id: NavId) {
    setNav(id);
    history.replaceState(null, "", `#${id}`);
  }

  return (
    <div className="app">
      <a className="skip" href="#main">Skip to content</a>
      <header className="topbar">
        <p className="brand"><span>Luxsugero</span> HQ</p>
        <Header
          theme={theme}
          onToggleTheme={() => setTheme((current) => (current === "dark" ? "light" : "dark"))}
          showAssign={hq.isAdmin}
          onAssign={() => setAssignOpen(true)}
        />
      </header>
      <div className="frame">
        {locked ? null : <nav className="sidenav" aria-label="Sections">
          {sections.map((item) => (
            <button
              key={item.id}
              type="button"
              className={nav === item.id ? "is-on" : ""}
              aria-current={nav === item.id ? "page" : undefined}
              onClick={() => select(item.id)}
            >
              {item.label}
              {item.id === "mine" && mineCount != null ? <span className="pill">{mineCount}</span> : null}
              {item.id === "approvals" && toApprove > 0 ? <span className="pill">{toApprove}</span> : null}
            </button>
          ))}
        </nav>}
        <main id="main" className="content">
          {banner ? <p className="banner" role="status">{banner}</p> : null}
          {hq.actionError ? (
            <p className="banner error" role="alert">
              {hq.actionError}{" "}
              <button type="button" className="ghost" onClick={hq.clearActionError}>Dismiss</button>
            </p>
          ) : null}
          {locked ? <SignInGate /> : null}
          {loading ? <p className="empty">Loading…</p> : null}
          {!loading && !locked && nav === "overview" ? <OverviewPanel /> : null}
          {!loading && !locked && nav === "mine" ? <TasksPanel mode="mine" /> : null}
          {!loading && !locked && nav === "board" ? <TasksPanel mode="board" /> : null}
          {!loading && !locked && nav === "inbox" ? <InboxPanel /> : null}
          {!loading && !locked && nav === "standups" ? <StandupsPanel /> : null}
          {!loading && !locked && nav === "pipeline" ? <PipelinePanel /> : null}
          {!loading && !locked && nav === "insights" ? <InsightsPanel /> : null}
          {!loading && !locked && nav === "agents" ? <AgentsPanel /> : null}
          {!loading && !locked && nav === "approvals" ? <ApprovalsPanel /> : null}
          {hq.isAdmin && nav !== "board" && nav !== "mine" ? (
            <button type="button" className="primary assign-fab" onClick={() => setAssignOpen(true)}>
              + Assign task
            </button>
          ) : null}
          {assignOpen && hq.isAdmin ? <AssignModal onClose={() => setAssignOpen(false)} /> : null}
        </main>
      </div>
    </div>
  );
}
