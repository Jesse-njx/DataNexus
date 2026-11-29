import { memo, useEffect, useMemo, useState } from "react";
import { C, alpha } from "../lib/theme";
import { Link, useNavigate, useParams } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Background, BaseEdge, Handle, Position, ReactFlow, getSmoothStepPath, type EdgeProps, type NodeProps } from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { ArrowRight, FastForward, RefreshCw, RotateCcw, Square } from "lucide-react";
import { api } from "../lib/api";
import { reduceEvents, type StageView } from "../lib/pipelineState";
import { STAGES, type JobEvent, type Stage } from "../lib/types";
import { useJobEvents } from "../lib/useJobEvents";
import { useSession } from "../lib/session";
import { DataModeBadge, ErrorBox, Stat, StatusPill, TitleBlock } from "../components/ui";
import { CountUp, InfoPopover } from "../components/motion";
import { WorkSummary, type WorkSummaryData } from "../components/WorkSummary";
import { coachEmit } from "../lib/coach";

const LABEL: Record<Stage, string> = {
  intake: "Intake",
  parse: "Parse",
  ocr: "OCR if needed",
  extract: "Evidence extraction",
  resolve: "Entity resolution",
  validate: "Validation",
  review: "Human review",
  export: "Export",
};

const STATUS_COLOR: Record<string, string> = {
  pending: C.rule,
  running: C.ink,
  succeeded: C.ready,
  partial: C.missing,
  error: C.conflict,
  skipped: C.inkFaint,
  waiting: C.inkDim,
  idle: C.inkFaint,
};
const DONE = new Set(["succeeded", "partial", "skipped", "waiting", "idle", "error"]);

/**
 * Stage progress strip. Each segment is one real pipeline stage: it fills when that stage has emitted its terminal
 * event, pulses while the stage is running, and stays empty while pending. The overall figure is the `progress` value
 * carried by the job events themselves (monotonic, written by the worker) — nothing is interpolated.
 */
function StageProgress({ views, progress, jobStatus }: { views: StageView[]; progress: number; jobStatus: string }) {
  const done = views.filter((v) => DONE.has(v.status)).length;
  const running = views.find((v) => v.status === "running");
  const waiting = views.find((v) => v.status === "waiting");
  return (
    <section className="panel mt-4 p-4" aria-label="Stage progress" data-testid="stage-progress">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div className="flex items-baseline gap-3">
          <span className="font-display text-3xl font-bold tabular-nums text-ink" data-testid="job-progress">{Math.round(progress * 100)}<span className="text-lg text-ink-faint">%</span></span>
          <span className="text-sm text-ink-dim">
            {running ? <>Running <b className="font-medium text-ink">{LABEL[running.stage]}</b></> : jobStatus === "succeeded" ? "Run complete" : jobStatus === "failed" ? "Run failed" : "Queued"}
            {waiting && !running ? <> · <span className="text-ink">{LABEL[waiting.stage]}</span> waits for a person</> : null}
          </span>
        </div>
        <span className="mono text-[11px] text-ink-faint">{done}/{views.length} stages reported</span>
      </div>
      <ol className="mt-3 grid grid-cols-8 gap-1.5">
        {views.map((v) => {
          const filled = DONE.has(v.status);
          const color = v.status === "error" ? "bg-danger" : v.status === "partial" ? "bg-amber" : v.status === "waiting" || v.status === "idle" ? "bg-ink-faint" : "bg-mint";
          return (
            <li key={v.stage} className="min-w-0" aria-label={`${LABEL[v.stage]}: ${v.status}`}>
              <div className="relative h-1.5 overflow-hidden rounded-full bg-steel">
                <div className={`bar-fill absolute inset-0 rounded-full ${color}`} style={{ transform: `scaleX(${filled ? 1 : 0})` }} />
                {v.status === "running" && <div className="stage-pulse absolute inset-0 rounded-full bg-ink" />}
              </div>
              <div className={`mono mt-1.5 truncate text-[10px] uppercase tracking-wider ${v.status === "running" ? "text-ink" : filled ? "text-ink-dim" : "text-ink-faint"}`}>{v.stage}</div>
            </li>
          );
        })}
      </ol>
    </section>
  );
}

type StageNodeData = { view: StageView; selected: boolean; onSelect: (s: Stage) => void };

const StageNode = memo(function StageNode({ data }: NodeProps) {
  const { view, selected, onSelect } = data as unknown as StageNodeData;
  const color = STATUS_COLOR[view.status] ?? C.rule;
  return (
    <button onClick={() => onSelect(view.stage)} aria-label={`${LABEL[view.stage]}: ${view.status}`}
      className={`relative w-[176px] rounded-[3px] border bg-graphite px-3 py-2.5 text-left transition-colors ${selected ? "border-ink-dim" : "border-line hover:border-ink-faint"}`}>
      {view.status === "running" && <span className="stage-pulse pointer-events-none absolute -inset-px rounded-[3px]" style={{ boxShadow: `0 0 0 1.5px ${color}` }} aria-hidden />}
      <Handle type="target" position={Position.Left} className="!h-2 !w-2 !border-0 !bg-line" />
      <div className="flex items-center justify-between">
        <span className="mono text-[10px] uppercase tracking-widest text-ink-faint">{String(STAGES.indexOf(view.stage) + 1).padStart(2, "0")}</span>
        <span className={`h-2 w-2 rounded-full ${view.status === "running" ? "pulse-soft" : ""}`} style={{ background: color }} aria-hidden />
      </div>
      <div className="mt-1 font-display text-[14px] font-semibold leading-tight">{LABEL[view.stage]}</div>
      <div className="mono mt-1.5 flex gap-2 text-[10.5px] text-ink-dim">
        <span>{view.status}</span>
        <span>·</span>
        <span>{view.records} rec</span>
        {view.errors > 0 && <span className="text-danger">{view.errors} err</span>}
      </div>
      <div className="mono text-[10.5px] text-ink-faint">{view.durationMs != null ? `${view.durationMs} ms` : "—"}</div>
      <Handle type="source" position={Position.Right} className="!h-2 !w-2 !border-0 !bg-line" />
    </button>
  );
});

function FlowEdge({ id, sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition, data }: EdgeProps) {
  const [path] = getSmoothStepPath({ sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition });
  const active = (data as any)?.active;
  const done = (data as any)?.done;
  return (
    <>
      <BaseEdge id={id} path={path} style={{ stroke: done ? alpha("mint", 0.6) : active ? C.ink : C.rule, strokeWidth: 2 }} />
      {active && (
        <>
          <circle r="4" fill={C.ink}><animateMotion dur="1.1s" repeatCount="indefinite" path={path} /></circle>
          <circle r="3" fill={C.inkDim}><animateMotion dur="1.1s" begin="0.55s" repeatCount="indefinite" path={path} /></circle>
        </>
      )}
    </>
  );
}

const nodeTypes = { stage: StageNode };
const edgeTypes = { flow: FlowEdge };

function Highlight({ text, start, end }: { text: string; start: number; end: number }) {
  return (
    <span>
      {text.slice(0, start)}
      <mark className="evidence-mark">{text.slice(start, end)}</mark>
      {text.slice(end)}
    </span>
  );
}

export default function Pipeline() {
  const { jobId } = useParams();
  const nav = useNavigate();
  const qc = useQueryClient();
  const { can } = useSession();
  const pipeQ = useQuery({ queryKey: ["pipeline", jobId], queryFn: () => api<any>(`/api/v1/pipelines/${jobId}`), refetchInterval: (q) => (q.state.data?.finished_at ? false : 1500) });
  const { events, transport, done } = useJobEvents(jobId);
  const [shown, setShown] = useState(0);
  const [instant, setInstant] = useState<boolean | null>(null);
  const [selStage, setSelStage] = useState<Stage>("extract");
  const [sampleIdx, setSampleIdx] = useState<number | null>(null);

  // Decide once: a run that finished a while ago is shown complete; a fresh run is played back event by event.
  useEffect(() => {
    if (instant !== null || !pipeQ.data) return;
    const fin = pipeQ.data.finished_at ? Date.now() - new Date(pipeQ.data.finished_at).getTime() : 0;
    setInstant(!!pipeQ.data.finished_at && fin > 8000);
  }, [pipeQ.data, instant]);

  useEffect(() => {
    if (instant) {
      setShown(events.length);
      return;
    }
    if (shown >= events.length) return;
    const t = setTimeout(() => setShown((s) => s + 1), 85);
    return () => clearTimeout(t);
  }, [events.length, shown, instant]);

  useEffect(() => {
    if (done) {
      qc.invalidateQueries({ queryKey: ["pipeline", jobId] });
      qc.invalidateQueries({ queryKey: ["pipelines"] });
      qc.invalidateQueries({ queryKey: ["products"] });
      qc.invalidateQueries({ queryKey: ["documents"] });
    }
  }, [done, jobId, qc]);

  const visible = useMemo(() => events.slice(0, shown), [events, shown]);
  const progress = useMemo(() => visible.reduce((m, e) => Math.max(m, typeof e.progress === "number" ? e.progress : 0), 0), [visible]);
  const view = useMemo(() => reduceEvents(visible), [visible]);
  const playbackDone = shown >= events.length && done;
  const finalStats = pipeQ.data?.stages as any[] | undefined;
  const stageViews = STAGES.map((s) => {
    const v = view.stages[s];
    // once playback has finished, show the authoritative server-side stats (durations measured in the worker)
    const fs = playbackDone ? finalStats?.find((x) => x.stage === s) : null;
    return fs && fs.status !== "pending" ? { ...v, status: fs.status, records: fs.records ?? v.records, errors: fs.errors ?? v.errors, durationMs: fs.duration_ms ?? v.durationMs } : v;
  });

  // tell the guided demo once the run has really finished and its playback is complete
  useEffect(() => {
    if (!playbackDone || !pipeQ.data?.finished_at || !jobId) return;
    let cancelled = false;
    api<WorkSummaryData>(`/api/v1/pipelines/${jobId}/summary`).then((sm) => {
      if (cancelled) return;
      coachEmit("pipeline-finished", { jobId, summary: { elapsed_seconds: sm.elapsed_seconds, fields_with_evidence: sm.current.fields_with_evidence, conflicts: sm.current.fields_in_conflict,
        missing: sm.current.fields_missing_required, documents_parsed: sm.documents_parsed, documents_total: sm.documents_total } });
    }).catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [playbackDone, pipeQ.data?.finished_at, jobId]);

  const activeIdx = stageViews.findIndex((s) => s.status === "running");
  const nodes = stageViews.map((v, i) => ({
    id: v.stage,
    type: "stage",
    position: { x: i * 150, y: i % 2 ? 96 : 0 },
    data: { view: v, selected: selStage === v.stage, onSelect: setSelStage },
    draggable: false,
    // React Flow 12 hides a node until it has dimensions. These nodes are rebuilt on every render (controlled, no
    // onNodesChange), which drops the measured size, so give it the card's known size up front.
    initialWidth: 176,
    initialHeight: 96,
  }));
  const edges = STAGES.slice(1).map((s, i) => ({
    id: `${STAGES[i]}-${s}`,
    source: STAGES[i],
    target: s,
    type: "flow",
    data: { active: activeIdx === i + 1 || (activeIdx === -1 && !playbackDone && stageViews[i].status !== "pending" && stageViews[i + 1].status === "pending"), done: !["pending", "idle"].includes(stageViews[i + 1].status) },
  }));

  const samples = view.samples;
  const sample: JobEvent | undefined = sampleIdx != null ? samples[sampleIdx] : samples[samples.length - 1];
  const q = view.quality;
  const partial = stageViews.some((s) => s.status === "partial" || s.errors > 0);
  const jobStatus = view.jobStatus;
  const products: string[] = pipeQ.data?.product_ids ?? [];
  const selView = stageViews.find((s) => s.stage === selStage)!;

  const retry = async () => {
    const r = await api<any>(`/api/v1/pipelines/${pipeQ.data.id}/retry`, { method: "POST" });
    nav(`/pipeline/${r.job_id}`);
  };
  const cancel = async () => {
    await api(`/api/v1/jobs/${jobId}/cancel`, { method: "POST" });
  };

  if (pipeQ.error) return <div className="mx-auto max-w-3xl p-6"><ErrorBox error={pipeQ.error} onRetry={() => pipeQ.refetch()} /></div>;

  return (
    <div className="mx-auto max-w-[1680px] px-4 py-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <div className="eyebrow">Step 2 · Live data pipeline</div>
          <h1 className="h-display mt-1 text-3xl sm:text-4xl">Watch the evidence form.</h1>
          <p className="mono mt-1 flex items-center gap-1.5 text-ink-faint">job {jobId?.slice(0, 8)} · {pipeQ.data?.pipeline_version ?? "…"} · events via {transport === "sse" ? "SSE" : transport}
            <InfoPopover label="Where these numbers come from" align="left">
              Every node, count and duration comes from persisted backend job events. A fresh run is replayed one event at a time (≈85 ms each)
              so it is legible; durations are the worker&apos;s own timestamps. The progress figure is the job&apos;s own <span className="mono">progress</span> field.
            </InfoPopover>
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <DataModeBadge mode="Sample dataset" />
          <StatusPill status={jobStatus === "succeeded" ? (partial ? "partial" : "pass") : jobStatus === "failed" ? "fail" : "single_source"} label={partial && jobStatus === "succeeded" ? "Partial result" : `job ${jobStatus}`} />
          {!playbackDone && !instant && events.length > 0 && (
            <button className="btn-ghost" onClick={() => setShown(events.length)} data-testid="skip-to-end"><FastForward className="h-4 w-4" /> Skip to end</button>
          )}
          {playbackDone && (
            <button className="btn-ghost" onClick={() => { setInstant(false); setShown(0); }}><RotateCcw className="h-4 w-4" /> Replay events</button>
          )}
          {!done && can("run_pipeline") && <button className="btn-ghost" onClick={cancel}><Square className="h-4 w-4" /> Cancel</button>}
          {(partial || jobStatus === "failed") && can("run_pipeline") && <button className="btn-ghost" onClick={retry}><RefreshCw className="h-4 w-4" /> Retry failed stages</button>}
          {playbackDone && products.length > 0 && (
            <Link to="/graph" className="btn-primary !px-4" data-testid="to-graph">Continue to product graph <ArrowRight className="h-4 w-4" /></Link>
          )}
        </div>
      </div>
      <StageProgress views={stageViews} progress={progress} jobStatus={jobStatus} />

      {playbackDone && pipeQ.data?.finished_at && (
        <section className="panel view-enter mt-4 p-4" aria-label="Work summary">
          <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
            <h2 className="font-display font-semibold">What this run did</h2>
            <span className="mono text-ink-faint">from the database · job timestamps</span>
          </div>
          <WorkSummary pipelineId={pipeQ.data.id} />
        </section>
      )}

      <div className="mt-4 grid gap-4 xl:grid-cols-[220px_minmax(0,1fr)]">
        {/* input cards */}
        <section className="panel p-3" aria-label="Input documents">
          <div className="eyebrow mb-2">Inputs ({view.docs.length})</div>
          <ul className="grid grid-cols-2 gap-2 sm:grid-cols-3 xl:grid-cols-1">
            {view.docs.map((d) => (
              <li key={d.id} className="row-in rounded-lg border border-line bg-obsidian/60 px-2.5 py-2">
                <div className="truncate text-[13px]" title={d.filename}>{d.filename}</div>
                <div className="mono mt-1 flex flex-wrap items-center gap-1.5 text-[10px] text-ink-faint">
                  <span className="rounded bg-steel px-1 uppercase">{d.kind}</span>
                  <span>→ {LABEL[d.reached]}</span>
                  {d.chunks != null && <span>{d.chunks} chunks</span>}
                  {d.ocrLines != null && <span className="text-ink-dim">+{d.ocrLines} OCR lines</span>}
                  {d.candidates != null && <span className="text-ink">{d.candidates} cand.</span>}
                  {d.relevance === "irrelevant" && <span className="text-amber">irrelevant</span>}
                  {d.error && <span className="text-danger">error</span>}
                </div>
              </li>
            ))}
            {view.docs.length === 0 && <li className="text-sm text-ink-faint">Waiting for intake events…</li>}
          </ul>
        </section>

        <div className="min-w-0 space-y-4">
          <section className="panel h-[260px] overflow-hidden" aria-label="Pipeline graph">
            <TitleBlock no="DN-02" />
            <ReactFlow nodes={nodes} edges={edges} nodeTypes={nodeTypes} edgeTypes={edgeTypes} fitView fitViewOptions={{ padding: 0.08, maxZoom: 1.1 }} nodesConnectable={false} elementsSelectable={false}
              panOnDrag zoomOnScroll={false} proOptions={{ hideAttribution: true }} minZoom={0.3}>
              <Background color={C.rule} gap={20} />
            </ReactFlow>
          </section>

          <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_280px]">
            {/* raw text -> JSON */}
            <section className="panel min-w-0" aria-label="Raw text to structured field">
              <div className="panel-head">
                <h2 className="font-display font-semibold">Raw source → structured field</h2>
                <span className="mono text-ink-faint">{samples.length} evidence samples</span>
              </div>
              {sample ? (
                <div key={sample.seq} className="fade-in grid gap-0 md:grid-cols-2">
                  <div className="border-b border-line p-4 md:border-b-0 md:border-r">
                    <div className="eyebrow">{sample.data.filename} · {sample.data.anchor?.page ? `page ${sample.data.anchor.page}` : sample.data.anchor?.row != null ? `row ${sample.data.anchor.row}, col “${sample.data.anchor.column}”` : "selector"}</div>
                    <p className="mt-2 rounded-lg bg-obsidian/70 p-3 font-mono text-[13px] leading-relaxed text-ink-dim">
                      <Highlight text={sample.data.chunk_text} start={sample.data.start} end={sample.data.end} />
                    </p>
                    {sample.data.anchor?.selector && <div className="mono mt-2 truncate text-[10.5px] text-ink-faint" title={sample.data.anchor.selector}>{sample.data.anchor.selector}</div>}
                  </div>
                  <pre className="overflow-x-auto p-4 font-mono text-[12px] leading-relaxed text-ink" aria-label="Extracted JSON">
{JSON.stringify({ sku: sample.data.sku, field_path: sample.data.field_path, value: sample.data.normalized?.value, unit: sample.data.normalized?.unit, raw: sample.data.normalized?.raw, method: sample.data.method }, null, 2)}
                  </pre>
                </div>
              ) : (
                <div className="p-6 text-sm text-ink-faint">Evidence samples appear here as the extraction stage emits them.</div>
              )}
              {samples.length > 0 && (
                <div className="flex max-h-[96px] flex-wrap gap-1 overflow-y-auto border-t border-line px-3 py-2" role="tablist" aria-label="Evidence samples">
                  {samples.map((s, i) => (
                    <button key={s.seq} role="tab" aria-selected={sample?.seq === s.seq} onClick={() => setSampleIdx(i)}
                      className={`mono shrink-0 rounded px-2 py-1 text-[10.5px] ${sample?.seq === s.seq ? "bg-evidence/30 text-ink" : "text-ink-faint hover:bg-steel"}`}>
                      {s.data.sku}·{s.data.field_path.replace("dimensions.", "dim.")}
                    </button>
                  ))}
                </div>
              )}
            </section>

            {/* quality */}
            <section className="panel p-4" aria-label="Live data quality">
              <div className="eyebrow">Live data quality</div>
              <div className="mt-3 grid grid-cols-3 gap-3 lg:grid-cols-1 lg:gap-5">
                <Stat label="Conflicts" value={q ? <CountUp value={q.conflict} duration={400} /> : "—"} tone={q?.conflict ? "danger" : "ink"} sub="candidates disagree" />
                <Stat label="Missing" value={q ? <CountUp value={q.missing} duration={400} /> : "—"} tone={q?.missing ? "amber" : "ink"} sub="required, kept null" />
                <Stat label="Reviewed" value={q ? <CountUp value={q.reviewed} duration={400} /> : "—"} tone="mint" sub="human-confirmed" />
              </div>
              {playbackDone && products.length > 0 && (
                <Link to="/compliance" className="btn-ghost mt-5 w-full">Open review queue</Link>
              )}
            </section>
          </div>

          <section className="panel" aria-label="Stage log">
            <div className="panel-head">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="font-display font-semibold">Stage log · {LABEL[selStage]}</h2>
                <StatusPill status={selView.status === "succeeded" ? "pass" : selView.status === "partial" || selView.errors ? "fail" : "single_source"} label={selView.status} />
              </div>
              <div className="flex flex-wrap gap-1">
                {STAGES.map((s) => (
                  <button key={s} onClick={() => setSelStage(s)} className={`mono rounded px-2 py-1 text-[10.5px] ${selStage === s ? "bg-steel text-ink" : "text-ink-faint hover:text-ink"}`}>{s}</button>
                ))}
              </div>
            </div>
            <ol className="max-h-64 overflow-y-auto px-4 py-2 font-mono text-[12px]">
              {selView.events.filter((e) => e.status !== "sample").map((e) => (
                <li key={e.seq} className="row-in flex gap-3 border-b border-line/50 py-1.5 last:border-0">
                  <span className="w-10 shrink-0 text-ink-faint">#{e.seq}</span>
                  <span className={`w-16 shrink-0 ${e.status === "error" ? "text-danger" : e.status === "skipped" ? "text-amber" : "text-ink-faint"}`}>{e.status}</span>
                  <span className="min-w-0 break-words text-ink-dim">{e.message}</span>
                </li>
              ))}
              {selView.events.length === 0 && <li className="py-2 text-ink-faint">No events for this stage yet.</li>}
            </ol>
          </section>
        </div>
      </div>
    </div>
  );
}
