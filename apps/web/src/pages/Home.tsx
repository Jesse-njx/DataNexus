import { useMemo } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import type { CSSProperties } from "react";
import { Activity, AlertTriangle, ArrowRight, CheckCircle2, Database, GitCompare, PlayCircle, ShieldCheck } from "lucide-react";
import { api, fmtTime } from "../lib/api";
import { useSession } from "../lib/session";
import { useCoach } from "../lib/coach";
import { Graph3D, G3Legend, nodeTarget, type G3Edge, type G3Node } from "../components/Graph3D";
import { Bar, CountUp, InfoPopover, ReadinessRing, ringSegments } from "../components/motion";
import { WorkSummary } from "../components/WorkSummary";
import { DataModeBadge, Empty, ErrorBox, ReadinessBar, Spinner, StatusPill, TitleBlock } from "../components/ui";

const stagger = (i: number, base = 0) => ({ "--i": i, "--d": `${base}ms` }) as CSSProperties;

interface Dash {
  kpis: {
    products: { value: number; ready: number; how: string };
    evidence: { value: number; of: number; how: string };
    attention: { value: number; conflicts: number; missing: number; how: string };
    readiness: { passed_required: number; applicable_required: number; reviewed_fields: number; how: string };
  };
  funnel: { stage: string; value: number; how: string }[];
  products: { id: string; sku: string; name: string | null; status: string; readiness: { passed_required: number; applicable_required: number } }[];
  attention: { kind: "conflict" | "missing" | "needs_review"; product_id: string; sku: string; field_path: string; detail: string }[];
  latest_pipeline: { id: string; job_id: string; status: string; elapsed_seconds: number | null; created_at: string; documents: number } | null;
  latest_export: { id: string; filename: string; sha256: string; created_at: string; draft: boolean } | null;
  activity: { id: string; action: string; actor: string; ts: string; resource_type: string; resource_id: string | null }[];
}

const ACTION_LABEL: Record<string, string> = {
  "document.upload": "uploaded a document",
  "pipeline.start": "started a pipeline run",
  "product.field_review": "reviewed a field",
  "product.status": "changed a product status",
  "product.validate": "re-ran validation",
  "product.classification_propose": "proposed demo-schema candidates",
  "export.create": "generated an export",
  "export.download": "downloaded an export",
  "workspace.settings": "changed workspace settings",
  "demo.reset": "reset the demo workspace",
  "document.delete": "deleted a document",
  "job.cancel": "cancelled a job",
  "source.web": "imported a web page",
  "product.classification_review": "reviewed a classification candidate",
};

const PERM_LABEL: Record<string, string> = {
  upload: "Upload sources", run_pipeline: "Run pipelines", review: "Confirm and resolve fields", mark_ready: "Mark products ready",
  export: "Generate exports", settings: "Workspace settings", reset_demo: "Reset the demo",
};

/** Collapse runs of the same actor + action (e.g. seven uploads) into one row with a count. */
function groupActivity(items: Dash["activity"]) {
  const out: (Dash["activity"][number] & { count: number })[] = [];
  for (const a of items) {
    const last = out[out.length - 1];
    if (last && last.actor === a.actor && last.action === a.action) last.count += 1;
    else out.push({ ...a, count: 1 });
  }
  return out.slice(0, 7);
}

function greeting(): string {
  const h = new Date().getHours();
  return h < 12 ? "Good morning" : h < 18 ? "Good afternoon" : "Good evening";
}

function Kpi({ label, value, of, sub, how, tone = "ink", testId, index }: { label: string; value: number; of?: number; sub: React.ReactNode; how: string; tone?: string; testId?: string; index: number }) {
  const toneCls: Record<string, string> = { ink: "text-ink", danger: "text-danger", amber: "text-amber", mint: "text-mint" };
  return (
    <div className="panel rise-in p-4" style={stagger(index)} data-testid={testId}>
      <div className="flex items-center justify-between gap-2">
        <span className="eyebrow">{label}</span>
        <InfoPopover label={`How "${label}" is computed`}>{how}</InfoPopover>
      </div>
      <div className={`mt-2 font-display text-4xl font-bold leading-none ${toneCls[tone]}`}>
        <CountUp value={value} delay={index * 90} />
        {of != null && <span className="text-2xl text-ink-faint">/{of}</span>}
      </div>
      <div className="mt-1.5 text-xs text-ink-dim">{sub}</div>
    </div>
  );
}

export default function Home() {
  const { me, can } = useSession();
  const coach = useCoach();
  const nav = useNavigate();
  const q = useQuery({ queryKey: ["dashboard"], queryFn: () => api<Dash>("/api/v1/dashboard"), refetchInterval: 10_000 });
  const gq = useQuery({ queryKey: ["graph-full"], queryFn: () => api<{ nodes: G3Node[]; edges: G3Edge[] }>("/api/v1/graph/full"), enabled: !!q.data?.kpis.products.value });
  const d = q.data;
  const first = (me?.user.display_name ?? "").split(" (")[0];
  const maxFunnel = useMemo(() => Math.max(1, ...(d?.funnel ?? []).map((f) => f.value)), [d]);
  const segments = useMemo(() => {
    const conflicted = new Set((d?.attention ?? []).filter((a) => a.kind === "conflict").map((a) => a.product_id));
    return ringSegments((d?.products ?? []).map((p) => ({ id: p.id, status: p.status, passed: p.readiness.passed_required, applicable: p.readiness.applicable_required, hasConflict: conflicted.has(p.id) })));
  }, [d]);
  const perms = (me?.permissions ?? []).filter((p) => PERM_LABEL[p]);

  if (q.isLoading) return <div className="p-8"><Spinner label="Loading console" /></div>;
  if (q.error || !d) return <div className="mx-auto max-w-3xl p-6"><ErrorBox error={q.error ?? "Could not load the console"} onRetry={() => q.refetch()} /></div>;
  const k = d.kpis;
  const empty = k.products.value === 0;

  return (
    <div className="mx-auto max-w-[1680px] px-4 py-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="min-w-0">
          <div className="eyebrow">Operator console · {me?.workspace.name}</div>
          <h1 className="h-display mt-1 text-3xl sm:text-4xl" data-testid="greeting">{greeting()}, {first}.</h1>
          <p className="mt-1 text-sm text-ink-dim">
            {empty ? "No product data yet. Start the live demo or load the sample manufacturer." :
              <>{k.products.value} product records · <span className={k.attention.value ? "text-amber" : "text-mint"}>{k.attention.value} need attention</span> · {k.readiness.reviewed_fields} field{k.readiness.reviewed_fields === 1 ? "" : "s"} reviewed by a person</>}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <DataModeBadge mode="Sample dataset" />
          <button className="btn-primary !px-4 !py-2.5" onClick={() => coach.start()} disabled={!!coach.busy} data-testid="home-start-demo">
            <PlayCircle className="h-4 w-4" /> {coach.active ? "Restart live demo" : "Start live demo"}
          </button>
          {can("upload") && <Link className="btn-ghost !py-2.5" to="/ingest"><Database className="h-4 w-4" /> Ingest sources</Link>}
        </div>
      </div>

      <div className="mt-5 grid gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(0,1.6fr)] [&>*]:min-w-0">
        <section className="panel rise-in flex items-center p-5" style={stagger(0)} aria-label="Overall readiness">
          <div className="w-full">
            <div className="mb-3 flex items-center justify-between gap-2">
              <h2 className="font-display font-semibold">Readiness across all products</h2>
              <InfoPopover label="How overall readiness is computed">
                Required rules passed ÷ required rules that apply, summed over every product ({k.readiness.passed_required}/{k.readiness.applicable_required}).
                The dial counts rules only: passed rules (green once the product is marked ready, blue while in review) and rules not yet passed (red where the product has an open conflict, amber hatch otherwise).
                Ruleset: illustrative <span className="mono">demo-ca-export@1.0.0</span>. It measures data completeness for review, not legal compliance.
              </InfoPopover>
            </div>
            <ReadinessRing passed={k.readiness.passed_required} applicable={k.readiness.applicable_required} segments={segments} testId="home-ring"
              caption="Rule-based demo ruleset · sources linked per field" />
          </div>
          <TitleBlock no="DN-00" />
        </section>
        <section className="grid grid-cols-1 gap-4 sm:grid-cols-2" aria-label="Key figures">
          <Kpi index={1} label="Products resolved" value={k.products.value} sub={`${k.products.ready} marked ready by a reviewer`} how={k.products.how} testId="kpi-products" />
          <Kpi index={2} label="Fields with evidence" value={k.evidence.value} of={k.evidence.of} sub="each value quotes its page, row or line" how={k.evidence.how} testId="kpi-evidence" />
          <Kpi index={3} label="Needs attention" value={k.attention.value} sub={<><span className="text-danger">{k.attention.conflicts} conflict{k.attention.conflicts === 1 ? "" : "s"}</span> · <span className="text-amber">{k.attention.missing} missing</span></>} how={k.attention.how} tone={k.attention.value ? "amber" : "mint"} testId="kpi-attention" />
          <Kpi index={4} label="Required rules passed" value={k.readiness.passed_required} of={k.readiness.applicable_required} sub={<ReadinessBar passed={k.readiness.passed_required} total={k.readiness.applicable_required} delay={360} />} how={k.readiness.how} testId="kpi-readiness" />
        </section>
      </div>

      {empty ? (
        <div className="mt-6"><Empty title="Nothing to review yet">
          Click <b className="text-ink">Start live demo</b> for a guided walk-through, or {can("upload") ? <Link className="text-ink hover:underline" to="/ingest">load the demo dataset</Link> : "ask an Analyst or Owner to load the demo dataset"}.
        </Empty></div>
      ) : (
        <div className="mt-4 grid gap-4 xl:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)] [&>*]:min-w-0">
          <section className="panel rise-in overflow-hidden" style={stagger(2)} aria-label="Product graph in 3D">
            <div className="panel-head">
              <div className="flex items-center gap-2">
                <h2 className="font-display font-semibold">Evidence network</h2>
                <InfoPopover label="About the evidence network" align="left">
                  Products, fields and source files from database joins. Blue lines are evidence links (field → the document holding the quote);
                  red dashed lines are conflicts. It turns slowly on its own; drag to rotate, click a node to open it.
                </InfoPopover>
              </div>
              <Link to="/graph" className="btn-ghost shrink-0 !py-1 text-xs">2D review graph</Link>
            </div>
            {(gq.isLoading || gq.isPending) && <div className="flex h-[440px] items-center justify-center"><Spinner label="Loading graph" /></div>} {/* same height as the graph: no layout shift */}
            {gq.error && <div className="p-4"><ErrorBox error={gq.error} onRetry={() => gq.refetch()} /></div>}
            {gq.data && (
              <Graph3D nodes={gq.data.nodes} edges={gq.data.edges} height={440} compact
                onOpen={(n) => { const t = nodeTarget(n); if (t.route) nav(t.route); else if (t.href) window.open(t.href, "_blank", "noopener"); }} />
            )}
            <G3Legend />
          </section>

          <div className="space-y-4">
            <section className="panel rise-in" style={stagger(3)} aria-label="From files to reviewed fields">
              <div className="panel-head">
                <h2 className="font-display font-semibold">From files to reviewed fields</h2>
                <InfoPopover label="How each stage is counted">
                  <span className="block space-y-1">{d.funnel.map((f) => <span key={f.stage} className="block"><b className="text-ink">{f.stage}:</b> {f.how}</span>)}</span>
                </InfoPopover>
              </div>
              <ul className="space-y-3 p-4">
                {d.funnel.map((f, i) => (
                  <li key={f.stage} title={f.how}>
                    <div className="flex items-baseline justify-between text-sm"><span className="text-ink-dim">{f.stage}</span><CountUp value={f.value} delay={100 + i * 90} className="font-display text-lg font-bold text-ink" /></div>
                    <div className="mt-1"><Bar value={Math.max(f.value, maxFunnel * 0.02)} max={maxFunnel} height="h-2" delay={100 + i * 90} label={f.stage} /></div>
                  </li>
                ))}
              </ul>
            </section>
            <section className="panel rise-in" style={stagger(4)} aria-label="Readiness per product">
              <div className="panel-head"><h2 className="font-display font-semibold">Readiness per product</h2><span className="mono text-ink-faint">rules passed / apply</span></div>
              <ul className="divide-y divide-line">
                {d.products.map((p, i) => (
                  <li key={p.id}>
                    <Link to={`/products/${p.id}`} className="grid grid-cols-[64px_minmax(0,1fr)_56px] items-center gap-3 px-4 py-2 hover:bg-steel/50">
                      <span className="mono text-ink">{p.sku}</span>
                      <ReadinessBar passed={p.readiness.passed_required} total={p.readiness.applicable_required} delay={300 + i * 90} />
                      <span className="text-right font-display font-bold tabular-nums">{p.readiness.passed_required}/{p.readiness.applicable_required}</span>
                    </Link>
                  </li>
                ))}
              </ul>
            </section>
          </div>
        </div>
      )}

      <div className="mt-4 grid gap-4 xl:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)] [&>*]:min-w-0">
        <section className="panel" aria-label="Needs attention">
          <div className="panel-head">
            <h2 className="font-display font-semibold">Needs attention</h2>
            <span className="mono text-ink-faint">{d.attention.length} · conflicts first</span>
          </div>
          <ul className="divide-y divide-line" data-testid="attention-list">
            {d.attention.map((a, i) => (
              <li key={`${a.product_id}-${a.field_path}-${a.kind}`} className="rise-in" style={stagger(Math.min(i, 6), 300)}>
                <Link to={`/products/${a.product_id}?field=${a.field_path}`} className="flex items-start gap-3 px-4 py-2.5 hover:bg-steel/50">
                  {a.kind === "conflict" ? <GitCompare className="mt-0.5 h-4 w-4 shrink-0 text-danger" /> : a.kind === "missing" ? <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber" /> : <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-ink-faint" />}
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="mono text-ink">{a.sku}</span>
                      <span className="mono text-ink">{a.kind === "needs_review" ? "required fields" : a.field_path}</span>
                      <StatusPill status={a.kind === "needs_review" ? "single_source" : a.kind} label={a.kind === "needs_review" ? "needs review" : undefined} />
                    </div>
                    <div className="mt-0.5 text-xs text-ink-dim">{a.detail}</div>
                  </div>
                  <ArrowRight className="mt-1 h-4 w-4 shrink-0 text-ink-faint" />
                </Link>
              </li>
            ))}
            {d.attention.length === 0 && <li className="flex items-center gap-2 px-4 py-4 text-sm text-mint"><CheckCircle2 className="h-4 w-4" /> {empty ? "Nothing yet." : "Nothing needs attention."}</li>}
          </ul>
        </section>

        <div className="space-y-4">
          {d.latest_pipeline && (
            <section className="panel" aria-label="Latest pipeline run">
              <div className="panel-head">
                <h2 className="font-display font-semibold">Latest pipeline run</h2>
                <Link to={`/pipeline/${d.latest_pipeline.job_id}`} className="text-xs text-ink hover:underline">Open →</Link>
              </div>
              <div className="p-4"><WorkSummary pipelineId={d.latest_pipeline.id} compact /></div>
            </section>
          )}
          <section className="panel" aria-label="Your role">
            <div className="panel-head"><h2 className="font-display font-semibold">Your role · {me?.role}</h2><InfoPopover label="About role permissions">Permissions are enforced by the API; the UI only hides what your role cannot do.</InfoPopover></div>
            <ul className="flex flex-wrap gap-1.5 p-4">
              {Object.entries(PERM_LABEL).map(([p, l]) => (
                <li key={p} className={`rounded-full border px-2 py-0.5 text-[11px] ${perms.includes(p) ? "border-mint/50 text-mint" : "border-line text-ink-faint line-through"}`}>{l}</li>
              ))}
            </ul>
          </section>
          <section className="panel" aria-label="Recent activity">
            <div className="panel-head"><h2 className="flex items-center gap-2 font-display font-semibold"><Activity className="h-4 w-4 text-ink-faint" /> Recent activity</h2><span className="mono text-ink-faint">audit log</span></div>
            <ul className="divide-y divide-line text-[12.5px]">
              {groupActivity(d.activity).map((a) => (
                <li key={a.id} className="flex gap-2 px-4 py-2">
                  <span className="min-w-0 flex-1"><span className="text-ink">{a.actor}</span> <span className="text-ink-dim">{ACTION_LABEL[a.action] ?? a.action}</span>{a.count > 1 && <span className="mono text-ink-faint"> ×{a.count}</span>}</span>
                  <span className="mono shrink-0 text-ink-faint">{fmtTime(a.ts).split(", ").slice(-1)[0]}</span>
                </li>
              ))}
              {d.activity.length === 0 && <li className="px-4 py-3 text-ink-faint">No activity yet.</li>}
            </ul>
            {d.latest_export && (
              <div className="border-t border-line px-4 py-2 text-[11.5px] text-ink-faint">
                Latest export <span className="mono text-ink-dim">{d.latest_export.filename}</span>{d.latest_export.draft ? " (draft)" : ""} · sha256 <span className="mono">{d.latest_export.sha256.slice(0, 12)}…</span>
              </div>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}
