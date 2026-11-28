import { useEffect, useState, type ReactNode } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, ChevronDown, ChevronUp, Loader2, RotateCcw, X } from "lucide-react";
import { api } from "../lib/api";
import { STEP_ORDER, useCoach, type CoachFacts, type StepId } from "../lib/coach";
import { useSession } from "../lib/session";

interface StepView {
  title: string;
  body: ReactNode;
  /** CSS selector of the element to click next; it gets a pulsing outline. */
  target?: string;
  actions?: { label: string; primary?: boolean; onClick: () => void; testId?: string }[];
  /** What the coach waits for, said plainly. */
  waitsFor: string;
}

const secs = (s: number | null | undefined) => (s == null ? "—" : `${s.toFixed(1)} s`);

export function CoachPanel() {
  const c = useCoach();
  const { me, login } = useSession();
  const nav = useNavigate();
  const loc = useLocation();
  const qc = useQueryClient();
  const [side, setSide] = useState<"right" | "left">("right");

  const view = c.active ? describe(c.step, c.facts) : null;

  // outline the next thing to click
  useEffect(() => {
    if (!view?.target || c.minimized) return;
    let el: Element | null = null;
    const mark = () => {
      const found = document.querySelector(view.target!);
      if (found) {
        // never sit on top of the thing we ask the presenter to click: dock on the other side
        const r = found.getBoundingClientRect();
        setSide(r.left + r.width / 2 > window.innerWidth / 2 ? "left" : "right");
      }
      if (found === el) return;
      el?.removeAttribute("data-coach-target");
      el = found;
      if (el) {
        el.setAttribute("data-coach-target", "");
        const r = el.getBoundingClientRect();
        const coachTop = window.innerWidth < 640 ? window.innerHeight - 260 : window.innerHeight;
        if (r.top < 64 || r.bottom > coachTop) el.scrollIntoView({ block: "center", behavior: "smooth" });
      }
    };
    mark();
    const t = setInterval(mark, 400);
    return () => {
      clearInterval(t);
      el?.removeAttribute("data-coach-target");
    };
  }, [view?.target, c.minimized, loc.pathname]);

  if (!c.active || !view) return null;
  const idx = STEP_ORDER.indexOf(c.step);
  const total = STEP_ORDER.length - 1;

  function describe(step: StepId, f: CoachFacts): StepView {
    const product = f.productId ? `/products/${f.productId}` : null;
    switch (step) {
      case "signin":
        return { title: "Sign in as Analyst", body: "The demo starts with the Analyst role (Arjun), who loads source files and runs pipelines.", waitsFor: "a signed-in session",
          actions: [{ label: "Sign in as Analyst", primary: true, onClick: () => c.run("Signing in…", async () => { await login("analyst"); nav("/home"); }) }] };
      case "clean":
        return {
          title: "Start from a clean workspace",
          body: <>This workspace already holds data from an earlier run, so the conflicts may already be resolved. <b className="text-ink">Reset</b> deletes this demo workspace&apos;s documents, products, reviews and exports. Only an Owner may reset, so the coach signs in as Owner, resets, then signs back in as Analyst.</>,
          waitsFor: "an empty workspace",
          actions: [
            { label: "Reset demo workspace", primary: true, testId: "coach-reset", onClick: () => c.run("Resetting as Owner…", async () => {
              await login("owner");
              await api("/api/v1/demo/reset", { method: "POST" });
              await login("analyst");
              qc.invalidateQueries();
              nav("/home");
            }) },
            { label: "Keep existing data", onClick: c.next },
          ],
        };
      case "load":
        return {
          title: "Load the sample manufacturer",
          body: <>{f.cleanNote && <span className="block text-mint">{f.cleanNote}</span>}On Ingest, click <b className="text-ink">Load demo dataset &amp; run pipeline</b>. Seven synthetic files (web page, PDF spec sheet, spreadsheet, a scanned inspection record, two photos, an unrelated newsletter) go through the normal upload checks.</>,
          target: '[data-testid="load-demo"]',
          waitsFor: "the server to accept the files and start a pipeline job",
          actions: loc.pathname !== "/ingest" ? [{ label: "Open Ingest", primary: true, onClick: () => nav("/ingest") }] : undefined,
        };
      case "pipeline":
        return { title: "The pipeline is running on the server", body: "Each stage lights up from a real job event streamed over SSE: parsing, local OCR of the scan, extraction, entity resolution and rule checks. Nothing here is animated on a timer.",
          waitsFor: "the job's terminal event", target: '[data-testid="skip-to-end"]' };
      case "graph": {
        const s = f.summary;
        return {
          title: "Pipeline finished",
          body: s ? <>Done in <b className="text-ink">{secs(s.elapsed_seconds)}</b> (job timestamps): {s.documents_parsed}/{s.documents_total} documents parsed, <b className="text-ink">{s.fields_with_evidence}</b> fields extracted with a source quote, <b className="text-danger">{s.conflicts}</b> in conflict, <b className="text-amber">{s.missing}</b> required field missing. Click <b className="text-ink">Continue to product graph</b>.</> : "Click Continue to product graph.",
          target: '[data-testid="to-graph"]', waitsFor: "you to open the graph",
        };
      }
      case "conflict":
        return { title: "Find the contradiction", body: <>Red dashed <span className="text-danger">contradicts</span> edges are fields where sources disagree. In the list on the right, click <b className="text-ink">Review →</b> next to <b className="text-ink">P-100 materials</b>.</>,
          target: '[data-testid="review-materials"]', waitsFor: "the P-100 materials field to open" };
      case "source":
        return { title: "Two sources, two answers", body: <>The PDF spec sheet says stainless steel 316, the spreadsheet says cast iron. Both are kept. Click <b className="text-ink">a quote</b> on a candidate to see the exact PDF line or spreadsheet row it came from.</>,
          target: '[data-testid="candidate"] button', waitsFor: "you to open a source", actions: [{ label: "Skip", onClick: c.next }] };
      case "reviewer":
        return {
          title: "Sign in as Reviewer to confirm",
          body: <>Confirming a value needs the Reviewer role. As {me?.role === "analyst" ? "Analyst" : me?.role}, the API answers 403. This is a real sign-in as Rosa (Reviewer); you stay on this field.</>,
          waitsFor: "a Reviewer session",
          actions: [{ label: "Sign in as Reviewer", primary: true, testId: "coach-reviewer", onClick: () => c.run("Signing in as Reviewer…", async () => {
            const back = loc.pathname + loc.search;
            await login("reviewer");
            nav(back, { replace: true });
          }) }],
        };
      case "review":
        return { title: "Decide, and say why", body: <>Choose <b className="text-ink">Use this value</b> on the PDF candidate, type a reason (for example &ldquo;PDF data sheet is the controlled document&rdquo;), then click <b className="text-ink">Confirm materials as reviewed</b>.</>,
          target: '[data-testid="confirm-review"]', waitsFor: "the server to save a new revision" };
      case "report": {
        const r = f.review;
        return {
          title: "Saved, with an audit trail",
          body: <>{r ? <>Revision v{r.version} saved for <span className="mono">{r.field}</span>. Required rules passed moved from <b className="text-ink">{r.before}</b> to <b className="text-ink">{r.after}</b>. Both candidates are still kept. </> : null}Next, open the one-page readiness report for this product.</>,
          target: '[data-testid="open-report"]', waitsFor: "you to open the report",
          actions: product ? [{ label: "Open readiness report", primary: true, onClick: () => nav(`${product}/report`) }] : undefined,
        };
      }
      case "export":
        return { title: "Hand it to someone", body: <>Every row of the report comes from the database and it prints to one page. Last step: on <b className="text-ink">Readiness &amp; export</b>, click <b className="text-ink">Preview export</b>, then <b className="text-ink">Confirm &amp; generate</b>.</>,
          target: loc.pathname === "/compliance" ? '[data-testid="export-preview"], [data-testid="export-generate"]' : undefined, waitsFor: "the export job to finish",
          actions: loc.pathname !== "/compliance" ? [{ label: "Open Readiness & export", primary: true, onClick: () => nav("/compliance") }] : undefined };
      case "done":
        return {
          title: "Demo complete",
          body: <>The file <span className="mono break-all text-ink">{f.exportFile}</span> carries its sources, review status and a DRAFT warning. SHA-256 <span className="mono break-all">{f.exportSha?.slice(0, 16)}…</span>. Download it and open it. The home screen now shows the reviewed field.</>,
          target: '[data-testid="export-download"]', waitsFor: "nothing — you are done",
          actions: [{ label: "Back to home", primary: true, onClick: () => nav("/home") }, { label: "Restart demo", onClick: () => c.restart() }],
        };
    }
  }

  return (
    <>
    {/* on phones the coach docks over the bottom of the page: add room so the last buttons can scroll above it */}
    {!c.minimized && <div className="h-80 sm:hidden" aria-hidden />}
    <aside aria-label="Live demo coach" data-testid="coach"
      className={`no-print fixed inset-x-2 bottom-2 z-40 rounded-xl border border-cyan/50 bg-graphite/95 shadow-2xl backdrop-blur sm:inset-x-auto sm:bottom-4 sm:w-[360px] ${side === "left" ? "sm:left-4" : "sm:right-4"}`}>
      <div className="flex items-center gap-2 border-b border-line px-3 py-2">
        <span className="h-2 w-2 rounded-full bg-cyan pulse-soft" aria-hidden />
        <span className="eyebrow !text-cyan">Live demo · step {Math.min(idx + 1, total)} of {total}</span>
        <div className="ml-auto flex items-center gap-0.5">
          <button className="rounded p-1 text-ink-faint hover:text-ink" onClick={() => c.restart()} aria-label="Restart demo" title="Restart demo"><RotateCcw className="h-3.5 w-3.5" /></button>
          <button className="rounded p-1 text-ink-faint hover:text-ink" onClick={() => c.setMinimized(!c.minimized)} aria-label={c.minimized ? "Expand coach" : "Minimise coach"}>
            {c.minimized ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
          </button>
          <button className="rounded p-1 text-ink-faint hover:text-ink" onClick={c.stop} aria-label="Close live demo"><X className="h-4 w-4" /></button>
        </div>
      </div>
      <div className="h-1 bg-steel" aria-hidden><div className="h-full bg-cyan transition-all duration-500" style={{ width: `${(Math.min(idx, total) / total) * 100}%` }} /></div>
      {!c.minimized && (
        <div className="space-y-2 px-3 py-3" aria-live="polite">
          <div className="flex items-start gap-2">
            {c.step === "done" ? <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-mint" /> : null}
            <h2 className="font-display text-[15px] font-semibold leading-snug" data-testid="coach-title">{view.title}</h2>
          </div>
          <p className="text-[13px] leading-relaxed text-ink-dim">{view.body}</p>
          {c.busy ? (
            <div className="flex items-center gap-2 text-xs text-cyan"><Loader2 className="h-3.5 w-3.5 animate-spin" /> {c.busy}</div>
          ) : (
            <div className="mono text-[10.5px] text-ink-faint">Waiting for {view.waitsFor}.</div>
          )}
          {c.error && <div role="alert" className="rounded border border-danger/40 bg-danger/10 px-2 py-1 text-xs text-danger">{c.error}</div>}
          {view.actions && (
            <div className="flex flex-wrap gap-2 pt-1">
              {view.actions.map((a) => (
                <button key={a.label} className={a.primary ? "btn-primary !py-1.5 text-xs" : "btn-ghost !py-1.5 text-xs"} disabled={!!c.busy} onClick={a.onClick} data-testid={a.testId}>{a.label}</button>
              ))}
            </div>
          )}
        </div>
      )}
    </aside>
    </>
  );
}
