import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useLocation, useNavigate } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { Check, CheckCircle2, ChevronDown, ChevronUp, Crosshair, ListOrdered, Loader2, MapPin, MousePointerClick, RotateCcw, X } from "lucide-react";
import { api } from "../lib/api";
import { STEP_ORDER, useCoach, type CoachFacts, type StepId } from "../lib/coach";
import { useSession } from "../lib/session";

/** One thing to do on the page. The first item whose `done()` is false is the current one; its element gets outlined. */
interface Todo {
  /** What to do, written as "Click X in Y". */
  text: ReactNode;
  /** Short label for the floating "click here" tag next to the outlined element. */
  tag?: string;
  /** The element to outline. */
  find?: () => Element | null;
  /** True once this item is visibly done on the page (route reached, option picked, text typed). */
  done?: () => boolean;
  /** Not required to move on. */
  optional?: boolean;
}

interface StepView {
  title: string;
  /** The page you should be on for this step. */
  page: string;
  /** Facts from the real run, shown above the list. */
  note?: ReactNode;
  todos: Todo[];
  /** What you will see after the last click. */
  result: ReactNode;
  actions?: { label: string; primary?: boolean; onClick: () => void; testId?: string }[];
  /** What the coach waits for, said plainly. */
  waitsFor: string;
}

/** Short names for the step list. */
const STEP_NAMES: Record<StepId, string> = {
  signin: "Sign in as Analyst",
  clean: "Start from a clean workspace",
  load: "Load the demo dataset",
  pipeline: "Watch the pipeline run",
  graph: "Open the product graph",
  conflict: "Open the P-100 materials conflict",
  source: "Show where each value came from",
  reviewer: "Sign in as Reviewer",
  review: "Pick a value and confirm it",
  report: "Open the readiness report",
  export: "Generate the export",
  done: "Done",
};

const secs = (s: number | null | undefined) => (s == null ? "—" : `${s.toFixed(1)} s`);

/** First matching element that is actually laid out (the nav renders twice: desktop and mobile). */
function visible(sel: string): Element | null {
  for (const el of Array.from(document.querySelectorAll(sel))) {
    const r = el.getBoundingClientRect();
    if (r.width > 0 && r.height > 0) return el;
  }
  return null;
}
const pdfCandidate = () => Array.from(document.querySelectorAll('[data-testid="candidate"]')).find((el) => /\.pdf/i.test(el.textContent ?? "")) ?? null;
const csvCandidate = () => Array.from(document.querySelectorAll('[data-testid="candidate"]')).find((el) => /\.(csv|xlsx?)/i.test(el.textContent ?? "")) ?? null;

const B = ({ children }: { children: ReactNode }) => <b className="font-semibold text-ink">{children}</b>;

export function CoachPanel() {
  const c = useCoach();
  const { me, login } = useSession();
  const nav = useNavigate();
  const loc = useLocation();
  const qc = useQueryClient();
  const [side, setSide] = useState<"right" | "left">("right");
  const [showAll, setShowAll] = useState(false);
  /** Index of the current to-do and the outlined element's box, re-read from the page every tick. */
  const [cur, setCur] = useState(0);
  const [box, setBox] = useState<DOMRect | null>(null);
  const targetRef = useRef<Element | null>(null);
  /** The export link is a plain download: remember the click so the last step can tick it off. */
  const [downloaded, setDownloaded] = useState(false);
  useEffect(() => {
    setDownloaded(false);
    if (!c.active || c.step !== "done") return;
    const onClick = (e: MouseEvent) => {
      if ((e.target as Element | null)?.closest?.('[data-testid="export-download"]')) setDownloaded(true);
    };
    document.addEventListener("click", onClick, true);
    return () => document.removeEventListener("click", onClick, true);
  }, [c.active, c.step]);

  const view = c.active ? describe(c.step, c.facts) : null;
  const todos = view?.todos ?? [];

  // follow the page: which to-do is current, outline its element, and place the "click here" tag
  useEffect(() => {
    if (!c.active || c.minimized) {
      setBox(null);
      return;
    }
    let el: Element | null = null;
    let lastIdx = -1;
    const tick = () => {
      let idx = todos.findIndex((t) => !t.optional && !(t.done?.() ?? false));
      if (idx < 0) idx = todos.length - 1;
      if (idx !== lastIdx) {
        lastIdx = idx;
        setCur(idx);
      }
      const found = todos[idx]?.find?.() ?? null;
      if (found !== el) {
        el?.removeAttribute("data-coach-target");
        el = found;
        targetRef.current = el;
        if (el) {
          el.setAttribute("data-coach-target", "");
          const r = el.getBoundingClientRect();
          const coachTop = window.innerWidth < 640 ? window.innerHeight - 300 : window.innerHeight;
          if (r.top < 64 || r.bottom > coachTop) el.scrollIntoView({ block: "center", behavior: "smooth" });
        }
      }
      if (el) {
        const r = el.getBoundingClientRect();
        // never sit on top of the thing we ask the presenter to click: dock on the other side
        setSide(r.left + r.width / 2 > window.innerWidth / 2 ? "left" : "right");
        setBox((b) => (b && b.top === r.top && b.left === r.left && b.width === r.width ? b : r));
      } else {
        setBox(null);
      }
    };
    tick();
    const t = setInterval(tick, 250);
    const onMove = () => tick();
    window.addEventListener("scroll", onMove, true);
    window.addEventListener("resize", onMove);
    return () => {
      clearInterval(t);
      window.removeEventListener("scroll", onMove, true);
      window.removeEventListener("resize", onMove);
      el?.removeAttribute("data-coach-target");
      targetRef.current = null;
    };
    // `todos` is rebuilt every render; the step, route and facts are what change it
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [c.active, c.step, c.minimized, c.facts, loc.pathname, loc.search, me?.role, downloaded]);

  if (!c.active || !view) return null;
  const idx = STEP_ORDER.indexOf(c.step);
  const total = STEP_ORDER.length - 1;
  const current = todos[cur];

  function showMe() {
    const el = targetRef.current;
    if (!el) return;
    el.scrollIntoView({ block: "center", behavior: "smooth" });
    el.classList.remove("coach-flash");
    void (el as HTMLElement).offsetWidth;
    el.classList.add("coach-flash");
  }

  function describe(step: StepId, f: CoachFacts): StepView {
    const product = f.productId ? `/products/${f.productId}` : null;
    const onIngest = () => loc.pathname === "/ingest";
    const onCompliance = () => loc.pathname === "/compliance";
    switch (step) {
      case "signin":
        return {
          title: "Sign in as Analyst", page: "Any page",
          todos: [{ text: <>Click <B>Sign in as Analyst</B> at the bottom of this panel.</> }],
          result: "You land on Home as Arjun (Analyst), the role that loads files and runs pipelines.",
          waitsFor: "a signed-in session",
          actions: [{ label: "Sign in as Analyst", primary: true, onClick: () => c.run("Signing in…", async () => { await login("analyst"); nav("/home"); }) }],
        };
      case "clean":
        return {
          title: "Start from a clean workspace", page: "Home",
          note: "This workspace still holds data from an earlier run, so the conflicts may already be resolved.",
          todos: [
            { text: <>Click <B>Reset demo workspace</B> below (recommended). It deletes only this demo workspace&apos;s documents, products, reviews and exports; the coach signs in as Owner to do it, then back as Analyst.</> },
            { text: <>Or click <B>Keep existing data</B> to continue with what is there.</>, optional: true },
          ],
          result: "Home shows 0 products and the coach moves to the next step.",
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
          title: "Load the sample manufacturer", page: "Ingest",
          note: f.cleanNote ? <span className="text-mint">{f.cleanNote}</span> : undefined,
          todos: [
            { text: <>Click <B>Ingest</B> in the top bar (or <B>Open Ingest</B> below).</>, tag: "Ingest", find: () => visible('header a[href="/ingest"]'), done: onIngest },
            { text: <>Click the <B>Load demo dataset &amp; run pipeline</B> button at the top right of the Ingest page.</>, tag: "Load demo dataset", find: () => visible('[data-testid="load-demo"]') },
          ],
          result: "Seven synthetic files (web page, PDF spec sheet, spreadsheet, scanned inspection record, two photos, an unrelated newsletter) are uploaded and the Pipeline page opens.",
          waitsFor: "the server to accept the files and start a pipeline job",
          actions: loc.pathname !== "/ingest" ? [{ label: "Open Ingest", primary: true, onClick: () => nav("/ingest") }] : undefined,
        };
      case "pipeline":
        return {
          title: "The pipeline is running on the server", page: "Pipeline",
          todos: [
            { text: <>Nothing to click: watch the stages light up, about 10 seconds. Each one is a real job event (parse, OCR, extract, resolve, rule checks).</> },
            { text: <>In a hurry? Click <B>Skip to end</B> above the stage diagram to jump the replay.</>, tag: "Skip to end (optional)", find: () => visible('[data-testid="skip-to-end"]'), optional: true },
          ],
          result: "When the job finishes, the coach shows the elapsed time and the counts.",
          waitsFor: "the job's terminal event",
        };
      case "graph": {
        const s = f.summary;
        return {
          title: "Pipeline finished", page: "Pipeline",
          note: s ? <>Done in <B>{secs(s.elapsed_seconds)}</B> (job timestamps): {s.documents_parsed}/{s.documents_total} documents parsed, <B>{s.fields_with_evidence}</B> fields extracted with a source quote, <b className="text-danger">{s.conflicts}</b> in conflict, <b className="text-amber">{s.missing}</b> required field missing.</> : undefined,
          todos: [{ text: <>Click <B>Continue to product graph</B> under the stage diagram.</>, tag: "Continue to product graph", find: () => visible('[data-testid="to-graph"]') }],
          result: "The Graph page opens: 3 products, their source files and the supplier.",
          waitsFor: "you to open the graph",
        };
      }
      case "conflict":
        return {
          title: "Find the contradiction", page: "Graph",
          note: <>Red dashed <span className="text-danger">contradicts</span> lines in the graph are fields where two sources disagree.</>,
          todos: [{ text: <>In the <B>Conflicts</B> list on the right, find <B>P-100 · materials</B> and click its <B>Review →</B> link.</>, tag: "Review → P-100 materials", find: () => visible('[data-testid="review-materials"]') }],
          result: "The P-100 product page opens with the materials field selected.",
          waitsFor: "the P-100 materials field to open",
        };
      case "source":
        return {
          title: "Two sources, two answers", page: "Product P-100 · materials",
          note: "The PDF spec sheet says stainless steel 316; the spreadsheet says cast iron. Both readings are kept.",
          todos: [
            { text: <>On the <B>PDF</B> card (northbridge-spec-sheet.pdf), click the grey quote box with the text in quotation marks.</>, tag: "Click the quote", find: () => pdfCandidate()?.querySelector("button") ?? visible('[data-testid="candidate"] button') },
            { text: <>Click the quote on the <B>spreadsheet</B> card too, to see the exact row.</>, find: () => csvCandidate()?.querySelector("button") ?? null, optional: true },
          ],
          result: "The source preview jumps to the page line (PDF, boxed in blue) or the spreadsheet row the value came from.",
          waitsFor: "you to open a source",
          actions: [{ label: "Skip", onClick: c.next }],
        };
      case "reviewer":
        return {
          title: "Sign in as Reviewer to confirm", page: "Product P-100 · materials",
          note: <>Confirming a value needs the Reviewer role. As {me?.role === "analyst" ? "Analyst" : me?.role}, the API answers 403.</>,
          todos: [{ text: <>Click <B>Sign in as Reviewer</B> below, or the same button in the grey box on the page. This is a real sign-in as Rosa; you stay on this field.</>, tag: "Sign in as Reviewer", find: () => visible('[data-testid="switch-reviewer"]') }],
          result: "The header shows Rosa (Reviewer) and the review form appears under the candidates.",
          waitsFor: "a Reviewer session",
          actions: [{ label: "Sign in as Reviewer", primary: true, testId: "coach-reviewer", onClick: () => c.run("Signing in as Reviewer…", async () => {
            const back = loc.pathname + loc.search;
            await login("reviewer");
            nav(back, { replace: true });
          }) }],
        };
      case "review": {
        const radio = () => pdfCandidate()?.querySelector<HTMLInputElement>('input[type="radio"]') ?? null;
        const reason = () => document.querySelector<HTMLTextAreaElement>("textarea#reason");
        return {
          title: "Decide, and say why", page: "Product P-100 · materials",
          todos: [
            { text: <>On the <B>PDF</B> card, tick <B>Use this value</B> (the round button at the bottom of the card).</>, tag: "Use this value", find: () => radio()?.closest("label") ?? null, done: () => !!radio()?.checked },
            { text: <>In the <B>Reason</B> box below the cards, type why, e.g. &ldquo;PDF data sheet is the controlled document&rdquo; (at least 5 characters).</>, tag: "Type a reason", find: () => reason(), done: () => (reason()?.value.trim().length ?? 0) >= 5 },
            { text: <>Click <B>Confirm materials as reviewed</B>.</>, tag: "Confirm materials", find: () => visible('[data-testid="confirm-review"]') },
          ],
          result: "A new revision is saved with your reason; the field turns Reviewed and readiness goes up.",
          waitsFor: "the server to save a new revision",
        };
      }
      case "report": {
        const r = f.review;
        return {
          title: "Saved, with an audit trail", page: "Product P-100",
          note: r ? <>Revision v{r.version} saved for <span className="mono">{r.field}</span>. Required rules passed moved from <B>{r.before}</B> to <B>{r.after}</B>. Both candidates are still kept.</> : undefined,
          todos: [{ text: <>Click <B>Open readiness report</B> below, or <B>Readiness report</B> in the product&apos;s left column.</>, tag: "Readiness report", find: () => visible('[data-testid="open-report"]') }],
          result: "A one-page, printable report for P-100 opens; every row comes from the database.",
          waitsFor: "you to open the report",
          actions: product ? [{ label: "Open readiness report", primary: true, onClick: () => nav(`${product}/report`) }] : undefined,
        };
      }
      case "export":
        return {
          title: "Hand it to someone", page: onCompliance() ? "Readiness & Export" : "Readiness report → Readiness & Export",
          todos: [
            { text: <>On the report, click <B>Download HTML</B> (top right) to save it.</>, find: () => visible('[data-testid="report-download"]'), optional: true },
            { text: <>Click <B>Readiness &amp; Export</B> in the top bar (or <B>Open Readiness &amp; export</B> below).</>, tag: "Readiness & Export", find: () => visible('header a[href="/compliance"]'), done: onCompliance },
            { text: <>In the export box on the right, keep CSV and Draft selected, then click <B>Preview export</B>.</>, tag: "Preview export", find: () => visible('[data-testid="export-preview"]'), done: () => !!visible('[data-testid="export-generate"]') },
            { text: <>Check the preview, then click <B>Confirm &amp; generate draft CSV</B>.</>, tag: "Confirm & generate", find: () => visible('[data-testid="export-generate"]') },
          ],
          result: "The server writes the CSV and shows its file name and SHA-256.",
          waitsFor: "the export job to finish",
          actions: loc.pathname !== "/compliance" ? [{ label: "Open Readiness & export", primary: true, onClick: () => nav("/compliance") }] : undefined,
        };
      case "done":
        return {
          title: "Demo complete", page: "Readiness & Export",
          note: <>The file <span className="mono break-all text-ink">{f.exportFile}</span> carries its sources, review status and a DRAFT warning. SHA-256 <span className="mono break-all">{f.exportSha?.slice(0, 16)}…</span>.</>,
          todos: [
            { text: <>Click <B>Download</B> under the export to save the CSV, and open it.</>, tag: "Download", find: () => visible('[data-testid="export-download"]'), done: () => downloaded },
            { text: <>Click <B>Back to home</B> at the bottom of this panel: one conflict (V-200 mass) and one missing field remain, and the 3D graph shows them.</> },
          ],
          result: "That is the whole flow. Close this panel with ×, or click Restart demo to run it again.",
          waitsFor: "",
          actions: [{ label: "Back to home", primary: true, testId: "coach-home", onClick: () => nav("/home") }, { label: "Restart demo", onClick: () => c.restart() }],
        };
    }
  }

  const pointer = box && current?.tag && !c.minimized ? createPortal(
    <div className="no-print pointer-events-none fixed z-[45] flex items-center gap-1.5 rounded-full bg-ink px-2.5 py-1 text-[11.5px] font-semibold text-obsidian shadow-xl coach-tag"
      data-testid="coach-pointer"
      style={box.top > 46
        ? { top: box.top - 32, right: Math.max(8, window.innerWidth - box.right) }
        : { top: box.bottom + 8, right: Math.max(8, window.innerWidth - box.right) }}>
      <MousePointerClick className="h-3.5 w-3.5" aria-hidden />
      <span>{todos.filter((t) => !t.optional).length > 1 || current.optional ? `${cur + 1}. ` : ""}{current.tag}</span>
    </div>, document.body) : null;

  return (
    <>
    {pointer}
    {/* on phones the coach docks over the bottom of the page: add room so the last buttons can scroll above it */}
    {!c.minimized && <div className="h-96 sm:hidden" aria-hidden />}
    <aside aria-label="Live demo coach" data-testid="coach"
      className={`no-print fixed inset-x-2 bottom-2 z-40 flex max-h-[min(78vh,640px)] flex-col rounded-xl border border-ink-faint bg-graphite/95 shadow-2xl backdrop-blur sm:inset-x-auto sm:bottom-4 sm:w-[380px] ${side === "left" ? "sm:left-4" : "sm:right-4"}`}>
      <div className="flex items-center gap-2 border-b border-line px-3 py-2">
        <span className="h-2 w-2 rounded-full bg-ink pulse-soft" aria-hidden />
        <span className="eyebrow !text-ink">Live demo · step {Math.min(idx + 1, total)} of {total}</span>
        <div className="ml-auto flex items-center gap-0.5">
          <button className={`rounded p-1 hover:text-ink ${showAll ? "text-ink" : "text-ink-faint"}`} onClick={() => setShowAll((v) => !v)} aria-label="All steps" aria-expanded={showAll} title="All steps"><ListOrdered className="h-3.5 w-3.5" /></button>
          <button className="rounded p-1 text-ink-faint hover:text-ink" onClick={() => c.restart()} aria-label="Restart demo" title="Restart demo"><RotateCcw className="h-3.5 w-3.5" /></button>
          <button className="rounded p-1 text-ink-faint hover:text-ink" onClick={() => c.setMinimized(!c.minimized)} aria-label={c.minimized ? "Expand coach" : "Minimise coach"}>
            {c.minimized ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
          </button>
          <button className="rounded p-1 text-ink-faint hover:text-ink" onClick={c.stop} aria-label="Close live demo"><X className="h-4 w-4" /></button>
        </div>
      </div>
      <div className="h-1 shrink-0 bg-steel" aria-hidden><div className="h-full bg-ink transition-all duration-500" style={{ width: `${(Math.min(idx, total) / total) * 100}%` }} /></div>
      {!c.minimized && (
        <div className="min-h-0 space-y-2.5 overflow-y-auto px-3 py-3" aria-live="polite">
          {showAll && (
            <ol className="fade-in space-y-0.5 rounded-lg border border-line bg-obsidian/50 p-2 text-[12px]" data-testid="coach-steps">
              {STEP_ORDER.slice(0, total).map((s, i) => (
                <li key={s} className={`flex items-center gap-2 rounded px-1.5 py-0.5 ${i === idx ? "bg-steel text-ink" : i < idx ? "text-ink-faint" : "text-ink-dim"}`}>
                  <span className={`grid h-4 w-4 shrink-0 place-items-center rounded-full text-[9.5px] font-bold ${i < idx ? "bg-mint/20 text-mint" : i === idx ? "bg-ink text-obsidian" : "border border-line"}`}>{i < idx ? <Check className="h-2.5 w-2.5" /> : i + 1}</span>
                  <span className={i < idx ? "line-through decoration-ink-faint/60" : ""}>{STEP_NAMES[s]}</span>
                </li>
              ))}
            </ol>
          )}
          <div className="flex items-start gap-2">
            {c.step === "done" ? <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-mint" /> : null}
            <h2 className="font-display text-[15px] font-semibold leading-snug" data-testid="coach-title">{view.title}</h2>
          </div>
          <div className="mono flex items-center gap-1.5 text-[10.5px] uppercase tracking-wider text-ink-faint">
            <MapPin className="h-3 w-3" aria-hidden /> On: <span className="text-ink-dim">{view.page}</span>
          </div>
          {view.note && <p className="text-[12.5px] leading-relaxed text-ink-dim">{view.note}</p>}
          <ol className="space-y-1.5" data-testid="coach-todos">
            {todos.map((t, i) => {
              const isCur = i === cur;
              const isDone = !isCur && !t.optional && (t.done?.() ?? false);
              return (
                <li key={i} data-current={isCur || undefined}
                  className={`flex gap-2 rounded-lg px-2 py-1.5 text-[13px] leading-snug transition-colors ${isCur ? "bg-steel/80 text-ink-dim ring-1 ring-ink-faint/50" : isDone ? "text-ink-faint" : "text-ink-dim"}`}>
                  <span className={`mt-px grid h-5 w-5 shrink-0 place-items-center rounded-full text-[10.5px] font-bold ${isDone ? "bg-mint/20 text-mint" : isCur ? "bg-ink text-obsidian" : "border border-line text-ink-faint"}`}>
                    {isDone ? <Check className="h-3 w-3" /> : i + 1}
                  </span>
                  <span className={`min-w-0 ${isDone ? "line-through decoration-ink-faint/60" : ""}`}>
                    {t.optional && <span className="mono mr-1 rounded bg-steel px-1 text-[9.5px] uppercase text-ink-faint">optional</span>}
                    {t.text}
                    {isCur && t.find && (
                      <span className="mt-1 flex items-center gap-1 text-[11px] text-ink-faint">
                        <MousePointerClick className="h-3 w-3" aria-hidden />
                        {targetRef.current ? "Outlined on the page." : "Not on screen yet."}
                        {targetRef.current && <button className="ml-1 inline-flex items-center gap-0.5 underline-offset-2 hover:text-ink hover:underline" onClick={showMe} data-testid="coach-show-me"><Crosshair className="h-3 w-3" /> Show me</button>}
                      </span>
                    )}
                  </span>
                </li>
              );
            })}
          </ol>
          <p className="border-l-2 border-line pl-2 text-[12px] leading-snug text-ink-faint"><span className="text-ink-dim">Then:</span> {view.result}</p>
        </div>
      )}
      {!c.minimized && (
        <div className="shrink-0 space-y-2 border-t border-line px-3 py-2.5">
          {c.busy ? (
            <div className="flex items-center gap-2 text-xs text-ink"><Loader2 className="h-3.5 w-3.5 animate-spin" /> {c.busy}</div>
          ) : (
            <div className="mono text-[10.5px] text-ink-faint">{c.step === "done" ? "Last step: the demo ends here." : `Moves on by itself when it sees ${view.waitsFor}.`}</div>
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
