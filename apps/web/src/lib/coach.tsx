/**
 * Guided "Start live demo" mode. A small coach panel tells the presenter what to click next and what just happened.
 * It advances only on real events: an API call that succeeded (pages emit them via `coachEmit`), a job that finished,
 * the server session's role, or the route the user is on. It never fakes a step and never runs on a timer.
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { api } from "./api";
import { useSession } from "./session";

export type CoachEvent = "demo-loaded" | "pipeline-finished" | "source-shown" | "review-saved" | "export-ready";

const bus = new EventTarget();
/** Called by pages right after a real server-side success. */
export function coachEmit(type: CoachEvent, detail: Record<string, unknown> = {}) {
  bus.dispatchEvent(new CustomEvent(type, { detail }));
}

export type StepId = "signin" | "clean" | "load" | "pipeline" | "graph" | "conflict" | "source" | "reviewer" | "review" | "report" | "export" | "done";
export const STEP_ORDER: StepId[] = ["signin", "clean", "load", "pipeline", "graph", "conflict", "source", "reviewer", "review", "report", "export", "done"];
const EVENT_STEP: Record<CoachEvent, StepId> = {
  "demo-loaded": "load",
  "pipeline-finished": "pipeline",
  "source-shown": "source",
  "review-saved": "review",
  "export-ready": "export",
};

export interface CoachFacts {
  jobId?: string;
  productId?: string;
  summary?: { elapsed_seconds: number | null; fields_with_evidence: number; conflicts: number; missing: number; documents_parsed: number; documents_total: number };
  review?: { version: number; before: string; after: string; field: string };
  exportSha?: string;
  exportFile?: string;
  cleanNote?: string;
}

interface CoachState {
  active: boolean;
  step: StepId;
  facts: CoachFacts;
  minimized: boolean;
}

interface CoachCtx extends CoachState {
  start: () => Promise<void>;
  stop: () => void;
  restart: () => Promise<void>;
  next: () => void;
  setMinimized: (v: boolean) => void;
  busy: string | null;
  error: string | null;
  run: (label: string, fn: () => Promise<void>) => Promise<void>;
}

const KEY = "dn-coach";
const INITIAL: CoachState = { active: false, step: "signin", facts: {}, minimized: false };

function load(): CoachState {
  try {
    const raw = sessionStorage.getItem(KEY);
    return raw ? { ...INITIAL, ...JSON.parse(raw) } : INITIAL;
  } catch {
    return INITIAL;
  }
}

const Ctx = createContext<CoachCtx | null>(null);

export function CoachProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<CoachState>(load);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { me, login, loading } = useSession();
  const loc = useLocation();
  const nav = useNavigate();
  const qc = useQueryClient();
  const stateRef = useRef(state);
  stateRef.current = state;

  useEffect(() => {
    try {
      sessionStorage.setItem(KEY, JSON.stringify(state));
    } catch {
      /* storage unavailable: the coach still works for this page view */
    }
  }, [state]);

  const goTo = useCallback((step: StepId, facts: CoachFacts = {}) => {
    setState((s) => ({ ...s, step, facts: { ...s.facts, ...facts }, minimized: false }));
  }, []);

  /** Move forward only (an event for an earlier step never moves the coach back). */
  const advancePast = useCallback((done: StepId, facts: CoachFacts = {}) => {
    const cur = STEP_ORDER.indexOf(stateRef.current.step);
    const idx = STEP_ORDER.indexOf(done);
    if (!stateRef.current.active || idx < cur) {
      if (Object.keys(facts).length) setState((s) => ({ ...s, facts: { ...s.facts, ...facts } }));
      return;
    }
    goTo(STEP_ORDER[Math.min(idx + 1, STEP_ORDER.length - 1)], facts);
  }, [goTo]);

  // real app events
  useEffect(() => {
    const handlers = (Object.keys(EVENT_STEP) as CoachEvent[]).map((t) => {
      const h = (e: Event) => {
        const d = (e as CustomEvent).detail ?? {};
        if (t === "demo-loaded") advancePast("load", { jobId: d.jobId as string });
        if (t === "pipeline-finished") {
          if (stateRef.current.facts.jobId && d.jobId !== stateRef.current.facts.jobId) return;
          advancePast("pipeline", { summary: d.summary as CoachFacts["summary"] });
        }
        if (t === "source-shown") advancePast("source");
        if (t === "review-saved") advancePast("review", { review: d.review as CoachFacts["review"], productId: d.productId as string });
        if (t === "export-ready") advancePast("export", { exportSha: d.sha as string, exportFile: d.filename as string });
      };
      bus.addEventListener(t, h);
      return [t, h] as const;
    });
    return () => handlers.forEach(([t, h]) => bus.removeEventListener(t, h));
  }, [advancePast]);

  // state predicates: the server session's role and the current route
  useEffect(() => {
    if (!state.active || loading) return;
    const s = state.step;
    if (s === "signin" && me) advancePast("signin");
    if (s === "graph" && loc.pathname === "/graph") advancePast("graph");
    if (s === "conflict" && loc.pathname.startsWith("/products/") && !loc.pathname.endsWith("/report") && new URLSearchParams(loc.search).get("field") === "materials") {
      advancePast("conflict", { productId: loc.pathname.split("/")[2] });
    }
    if (s === "reviewer" && me && (me.role === "reviewer" || me.role === "owner")) advancePast("reviewer");
    if (s === "report" && loc.pathname.endsWith("/report")) advancePast("report");
  }, [state.active, state.step, me, loading, loc.pathname, loc.search, advancePast]);

  // "clean" step: decided from the real workspace contents
  useEffect(() => {
    if (!state.active || state.step !== "clean" || !me) return;
    let cancelled = false;
    api<any>("/api/v1/dashboard")
      .then((d) => {
        if (!cancelled && d.kpis.products.value === 0 && d.funnel[0].value === 0) advancePast("clean", { cleanNote: "The workspace was empty, so the demo starts from a clean slate." });
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [state.active, state.step, me, advancePast]);

  const run = useCallback(async (label: string, fn: () => Promise<void>) => {
    setBusy(label);
    setError(null);
    try {
      await fn();
    } catch (e: any) {
      setError(e?.message ?? String(e));
    } finally {
      setBusy(null);
    }
  }, []);

  const start = useCallback(async () => {
    setState({ ...INITIAL, active: true });
    setError(null);
    await run("Signing in as Analyst…", async () => {
      if (!me || me.role !== "analyst") await login("analyst");
      nav("/home");
    });
  }, [login, me, nav, run]);

  const value: CoachCtx = useMemo(() => ({
    ...state,
    busy,
    error,
    run,
    start,
    restart: start,
    stop: () => setState((s) => ({ ...s, active: false })),
    next: () => {
      const i = STEP_ORDER.indexOf(stateRef.current.step);
      goTo(STEP_ORDER[Math.min(i + 1, STEP_ORDER.length - 1)]);
    },
    setMinimized: (v) => setState((s) => ({ ...s, minimized: v })),
  }), [state, busy, error, run, start, goTo]);

  // keep react-query caches honest after coach-driven role switches
  useEffect(() => {
    if (!busy) qc.invalidateQueries({ queryKey: ["dashboard"] });
  }, [busy, qc]);

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useCoach(): CoachCtx {
  const v = useContext(Ctx);
  if (!v) throw new Error("CoachProvider missing");
  return v;
}
