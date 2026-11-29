import { useEffect, useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, Download, ExternalLink, FileJson, FileSpreadsheet, FileArchive, Sparkles } from "lucide-react";
import { api, ApiError, fmtBytes, fmtTime, idemKey } from "../lib/api";
import { useSession } from "../lib/session";
import { coachEmit } from "../lib/coach";
import type { DocumentRow, ProductDetail, ProductSummary } from "../lib/types";
import { Empty, ErrorBox, ReadinessBar, Spinner, Stat, StatusPill } from "../components/ui";
import { Circled, CountUp, ReadinessGauge } from "../components/drafting";

const REQ = ["name", "materials", "mass", "country_of_origin"] as const;
const FORMATS = [
  { id: "csv", label: "CSV", icon: FileSpreadsheet, hint: "one row per product, formula-injection safe" },
  { id: "json", label: "JSON", icon: FileJson, hint: "fields, evidence, validation, revisions" },
  { id: "zip", label: "Audit ZIP", icon: FileArchive, hint: "JSON + CSV + evidence + manifest with SHA-256" },
] as const;

export default function Compliance() {
  const [params] = useSearchParams();
  const { can } = useSession();
  const qc = useQueryClient();
  const listQ = useQuery({ queryKey: ["products"], queryFn: () => api<{ items: ProductSummary[] }>("/api/v1/products?limit=100") });
  const docsQ = useQuery({ queryKey: ["documents"], queryFn: () => api<{ items: DocumentRow[] }>("/api/v1/documents") });
  const products = useMemo(() => listQ.data?.items ?? [], [listQ.data]);
  const details = useQueries({ queries: products.map((p) => ({ queryKey: ["product", p.id], queryFn: () => api<ProductDetail>(`/api/v1/products/${p.id}`) })) });
  const ds = details.map((d) => d.data).filter(Boolean) as ProductDetail[];

  const [selected, setSelected] = useState<Set<string> | null>(null);
  const sel = selected ?? new Set(products.map((p) => p.id));
  const [format, setFormat] = useState<"csv" | "json" | "zip">((params.get("export") as any) || "csv");
  const [draft, setDraft] = useState(params.get("draft") !== "0");
  const [preview, setPreview] = useState<any>(null);
  const [exp, setExp] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  const exportsQ = useQuery({ queryKey: ["exports"], queryFn: () => api<{ items: any[] }>("/api/v1/exports") });

  const doPreview = async () => {
    setErr(null);
    setExp(null);
    try {
      const versions = Object.fromEntries(products.filter((p) => sel.has(p.id)).map((p) => [p.id, p.version]));
      const r = await api<any>("/api/v1/exports/preview", { method: "POST", json: { product_ids: [...sel], format, draft, expected_versions: versions } });
      setPreview(r);
      if (r.requires_draft) setDraft(true);
    } catch (e) {
      setErr(e);
    }
  };
  useEffect(() => {
    if (params.get("export") && products.length && !preview) doPreview();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [products.length]);

  const generate = async () => {
    setBusy(true);
    setErr(null);
    try {
      const versions = Object.fromEntries(preview.records.map((r: any) => [r.product_id, r.version]));
      const r = await api<any>("/api/v1/exports", { method: "POST", headers: { "Idempotency-Key": idemKey() }, json: { product_ids: preview.records.map((x: any) => x.product_id), format, draft, expected_versions: versions } });
      let e = await api<any>(`/api/v1/exports/${r.export_id}`);
      for (let i = 0; i < 30 && e.status !== "succeeded" && e.status !== "failed"; i++) {
        await new Promise((res) => setTimeout(res, 500));
        e = await api<any>(`/api/v1/exports/${r.export_id}`);
      }
      setExp(e);
      if (e.status === "succeeded") coachEmit("export-ready", { sha: e.sha256, filename: e.filename });
      qc.invalidateQueries({ queryKey: ["exports"] });
      qc.invalidateQueries({ queryKey: ["dashboard"] });
    } catch (e) {
      setErr(e);
    } finally {
      setBusy(false);
    }
  };

  const propose = async (pid: string) => {
    await api(`/api/v1/products/${pid}/classification/propose`, { method: "POST" });
    qc.invalidateQueries({ queryKey: ["product", pid] });
    qc.invalidateQueries({ queryKey: ["products"] });
  };

  if (listQ.isLoading) return <div className="p-8"><Spinner /></div>;
  if (listQ.error) return <div className="mx-auto max-w-3xl p-6"><ErrorBox error={listQ.error} onRetry={() => listQ.refetch()} /></div>;
  if (!products.length) return <div className="mx-auto max-w-3xl p-6"><Empty title="No product records yet"><Link className="text-cyan" to="/ingest">Load the demo dataset</Link> to begin.</Empty></div>;

  const totPass = products.reduce((a, p) => a + p.readiness.passed_required, 0);
  const totApp = products.reduce((a, p) => a + p.readiness.applicable_required, 0);
  const ready = products.filter((p) => p.status === "ready").length;
  const issues = ds.flatMap((d) =>
    d.fields
      .filter((f) => f.status === "conflict" || (f.status === "missing" && (REQ as readonly string[]).includes(f.field_path)) || ((REQ as readonly string[]).includes(f.field_path) && f.status !== "reviewed" && f.status !== "missing"))
      .map((f) => ({ p: d, f, kind: f.status === "conflict" ? "conflict" : f.status === "missing" ? "missing" : "needs review" })),
  );
  const docs = docsQ.data?.items ?? [];
  const blocked = products.filter((p) => p.field_counts.conflict > 0 || p.field_counts.missing > 0).length;
  const populated = ds.flatMap((d) => d.fields.filter((f) => f.value != null || f.status === "conflict"));
  const withEvidence = populated.filter((f) => f.candidates.some((c) => c.evidence.length) || f.status === "reviewed");
  const unresolvedFilter = params.get("filter") === "unresolved";

  return (
    <div className="mx-auto max-w-[1680px] px-4 py-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <div className="eyebrow">Step 4 · Trade readiness &amp; export</div>
          <h1 className="h-display mt-1 text-3xl sm:text-4xl">Ready means reviewed.</h1>
        </div>
        <span className="callout cursor-help border border-ink/40 px-2 py-1" tabIndex={0} title="Readiness = required rules passed ÷ applicable required rules of the illustrative demo-ca-export@1.0.0 ruleset. It measures data completeness for review — it is not legal compliance and nothing here is submitted to customs.">Notes · how readiness is computed</span>
      </div>

      <div className="mt-5 grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)]">
        <section className="panel flex flex-col justify-center px-4 pb-2 pt-3" aria-label="Overall readiness">
          <span className="eyebrow">Fig. 01 — Readiness instrument</span>
          <div className="mx-auto w-full max-w-[460px]">
            <ReadinessGauge passed={totPass} total={totApp} testId="readiness-gauge" caption="demo-ca-export@1.0.0 · data completeness for review, not legal compliance"
              bands={{ ready, blocked: blocked, review: Math.max(0, products.length - ready - blocked) }} />
          </div>
        </section>
        <section className="grid grid-cols-2 gap-4">
          <div className="panel p-4"><Stat label="Required rules passed" value={<span data-testid="total-readiness">{totPass}<span className="text-ink-faint">/{totApp}</span></span>} sub="summed over all products" /></div>
          <div className="panel p-4"><Stat label="Products ready" value={`${ready}/${products.length}`} tone={ready === products.length ? "mint" : "ink"} sub="marked by a reviewer" /></div>
          <div className="panel p-4"><Stat label="Open issues" value={<CountUp value={issues.length} />} tone={issues.some((i) => i.kind === "conflict") ? "danger" : issues.length ? "amber" : "mint"} sub="conflict · missing · unreviewed" /></div>
          <div className="panel p-4"><Stat label="Evidence coverage" value={populated.length ? <CountUp value={Math.round((withEvidence.length / populated.length) * 100)} suffix="%" /> : "—"} tone="cyan" sub={`${withEvidence.length}/${populated.length} populated fields`} /></div>
        </section>
      </div>

      {/* before / after */}
      <section className="mt-4 grid gap-4 lg:grid-cols-2 [&>*]:min-w-0" aria-label="Before and after">
        <div className="panel">
          <div className="panel-head"><h2 className="font-display font-semibold">Before · raw files</h2><span className="mono text-ink-faint">{docs.length} documents</span></div>
          <ul className="divide-y divide-line text-sm">
            {docs.map((d) => (
              <li key={d.id} className="flex items-center gap-3 px-4 py-2">
                <span className="mono w-12 shrink-0 rounded bg-steel px-1 text-center text-[10px] uppercase text-ink-dim">{d.kind}</span>
                <span className="min-w-0 flex-1 truncate text-ink-dim">{d.filename}</span>
                <span className="mono text-[11px] text-ink-faint">{d.relevance ?? d.status}</span>
              </li>
            ))}
          </ul>
        </div>
        <div className="panel">
          <div className="panel-head"><h2 className="font-display font-semibold">After · standard fields</h2><span className="mono text-ink-faint">{ds.length} products</span></div>
          <div className="overflow-x-auto">
            <table className="w-full text-[13px]">
              <thead><tr className="eyebrow border-b border-line text-left"><th className="px-4 py-2 font-normal">Field</th>{ds.map((d) => <th key={d.id} className="px-3 py-2 font-normal">{d.sku}</th>)}</tr></thead>
              <tbody>
                {[...REQ, "dimensions.length", "dimensions.diameter"].map((fp) => (
                  <tr key={fp} className="border-b border-line/60">
                    <td className="mono px-4 py-2 text-[12px] text-ink-dim">{fp}</td>
                    {ds.map((d) => {
                      const f = d.fields.find((x) => x.field_path === fp)!;
                      // a cell a reviewer changed carries the red-pencil circle; an unresolved conflict is hatched in red, missing in amber
                      return (
                        <td key={d.id} className={`px-3 py-2 ${f.status === "missing" ? "hatch-missing" : ""}`}>
                          <Circled on={f.status === "reviewed" && f.had_conflict}><StatusPill status={f.status} label={f.status === "reviewed" ? "✓ reviewed" : undefined} /></Circled>
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </section>

      <div className="mt-4 grid gap-4 xl:grid-cols-[minmax(0,1fr)_420px] [&>*]:min-w-0">
        <div className="space-y-4">
          {/* per product readiness */}
          <section className="panel" aria-label="Product readiness">
            <div className="panel-head"><h2 className="font-display font-semibold">Field-level readiness</h2></div>
            <ul className="divide-y divide-line">
              {products.map((p) => {
                const d = ds.find((x) => x.id === p.id);
                return (
                  <li key={p.id} className="grid gap-3 px-4 py-3 md:grid-cols-[180px_minmax(0,1fr)_200px] md:items-center">
                    <div>
                      <Link to={`/products/${p.id}`} className="mono text-cyan hover:underline">{p.sku}</Link>
                      <div className="truncate text-sm text-ink-dim">{p.name}</div>
                      <div className="mt-1"><StatusPill status={p.status} /></div>
                    </div>
                    <div className="min-w-0">
                      <div className="flex items-baseline justify-between text-sm"><span className="text-ink-dim">Required rules</span><span className="font-display text-xl font-bold tabular-nums" data-testid={`readiness-${p.sku}`}>{p.readiness.passed_required}/{p.readiness.applicable_required}</span></div>
                      <ReadinessBar passed={p.readiness.passed_required} total={p.readiness.applicable_required} />
                      {d && (
                        <ul className="mt-2 space-y-0.5 text-[12px]">
                          {d.validation.filter((v) => v.status === "fail").map((v) => (
                            <li key={v.rule_id} className="flex gap-2"><span className={`mono w-28 shrink-0 ${v.requirement === "required" ? "text-danger" : "text-amber"}`}>{v.rule_id}</span><span className="text-ink-faint">{v.details?.message}</span></li>
                          ))}
                        </ul>
                      )}
                    </div>
                    <div className="space-y-1.5">
                      {d?.classification_candidates?.map((c: any) => (
                        <div key={c.id} className="border border-dashed border-ink/40 p-2 text-[11.5px]">
                          <div className="flex items-center justify-between gap-2"><span className="mono text-violet-soft">{c.code}</span><StatusPill status={c.status} /></div>
                          <div className="mt-0.5 text-ink-faint">{c.label}</div>
                        </div>
                      ))}
                      {can("classify") && !d?.classification_candidates?.length && (
                        <button className="btn-ghost w-full !py-1.5 text-xs" onClick={() => propose(p.id)}><Sparkles className="h-3.5 w-3.5" /> Propose demo-schema candidates</button>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
            <div className="flex flex-wrap items-center gap-2 border-t border-line px-4 py-2 text-[11.5px] text-ink-faint">
              <AlertTriangle className="h-3.5 w-3.5 text-amber" /> Classification candidates use made-up <span className="mono">DEMO-</span> IDs, not HS codes; they stay “proposed” until a reviewer acts. For real classification consult
              <a className="inline-flex items-center gap-1 text-cyan hover:underline" href="https://www.cbsa-asfc.gc.ca/trade-commerce/tariff-tarif/menu-eng.html" target="_blank" rel="noreferrer">the CBSA Customs Tariff <ExternalLink className="h-3 w-3" /></a>.
            </div>
          </section>

          <section className={`panel ${unresolvedFilter ? "ring-1 ring-amber" : ""}`} aria-label="Issues">
            <div className="panel-head"><h2 className="font-display font-semibold">Missing · conflict · needs review</h2><span className="mono text-ink-faint">{issues.length}</span></div>
            <ul className="divide-y divide-line text-sm">
              {issues.map(({ p, f, kind }) => (
                <li key={`${p.id}-${f.field_path}`} className="flex flex-wrap items-center gap-3 px-4 py-2">
                  <StatusPill status={kind === "conflict" ? "conflict" : kind === "missing" ? "missing" : "single_source"} label={kind} />
                  <span className="mono text-cyan">{p.sku}</span>
                  <span className="mono text-ink-dim">{f.field_path}</span>
                  {f.field_path === "country_of_origin" && <span className="text-xs text-amber">origin to be verified</span>}
                  <Link to={`/products/${p.id}?field=${f.field_path}`} className="ml-auto text-xs text-cyan hover:underline">Review →</Link>
                </li>
              ))}
              {issues.length === 0 && <li className="px-4 py-3 text-ink-faint">No open issues.</li>}
            </ul>
          </section>
        </div>

        {/* export */}
        <aside className="panel h-fit" aria-label="Export">
          <div className="panel-head"><h2 className="font-display font-semibold">Export</h2><span className="mono text-ink-faint">schema dn-export@1.0</span></div>
          <div className="space-y-3 p-4">
            <fieldset>
              <legend className="eyebrow mb-1">Products</legend>
              <div className="flex flex-wrap gap-2">
                {products.map((p) => (
                  <label key={p.id} className="flex items-center gap-1.5 rounded border border-line px-2 py-1 text-sm">
                    <input type="checkbox" className="accent-cyan" checked={sel.has(p.id)} onChange={(e) => { const n = new Set(sel); if (e.target.checked) n.add(p.id); else n.delete(p.id); setSelected(n); setPreview(null); }} />
                    <span className="mono">{p.sku}</span>
                  </label>
                ))}
              </div>
            </fieldset>
            <fieldset>
              <legend className="eyebrow mb-1">Format</legend>
              <div className="grid gap-2">
                {FORMATS.map((f) => (
                  <label key={f.id} className={`flex items-start gap-2 rounded-lg border px-3 py-2 text-sm ${format === f.id ? "border-cyan bg-cyan/5" : "border-line"}`}>
                    <input type="radio" name="fmt" className="mt-1 accent-cyan" checked={format === f.id} onChange={() => { setFormat(f.id); setPreview(null); }} />
                    <f.icon className="mt-0.5 h-4 w-4 text-cyan" aria-hidden />
                    <span><span className="block">{f.label}</span><span className="block text-xs text-ink-faint">{f.hint}</span></span>
                  </label>
                ))}
              </div>
            </fieldset>
            <label className="flex items-start gap-2 text-sm">
              <input type="checkbox" className="mt-1 accent-amber" checked={draft} onChange={(e) => { setDraft(e.target.checked); setPreview(null); }} />
              <span>Draft export <span className="block text-xs text-ink-faint">Required while any selected record is not marked ready. The file carries a prominent DRAFT warning.</span></span>
            </label>
            <button className="btn-ghost w-full" onClick={doPreview} disabled={!sel.size || !can("export")} data-testid="export-preview">Preview export</button>
            {!can("export") && <p className="text-xs text-ink-faint">Viewers cannot export.</p>}
            {can("export") && !sel.size && <p className="text-xs text-amber">Select at least one product to preview an export.</p>}
            {err != null && <ErrorBox error={err instanceof ApiError && err.code === "not_ready" ? `${err.message} (${(err.body.not_ready ?? []).join(", ")})` : err} />}
            {preview && (
              <div className="space-y-2">
                {preview.warning && <div className="rounded-lg border border-amber/50 bg-amber/10 p-3 text-xs text-amber"><b>DRAFT.</b> {preview.warning} Not ready: {preview.not_ready.join(", ")}.</div>}
                <table className="w-full text-[12px]">
                  <thead><tr className="eyebrow text-left"><th className="py-1 font-normal">SKU</th><th className="font-normal">Review</th><th className="font-normal">Rules</th><th className="font-normal">Refs</th></tr></thead>
                  <tbody>
                    {preview.records.map((r: any) => (
                      <tr key={r.product_id} className="border-t border-line/60"><td className="mono py-1">{r.sku} v{r.version}</td><td>{r.review_status}</td><td className="mono">{r.readiness.passed_required}/{r.readiness.applicable_required}</td><td className="mono">{r.source_ref_count}</td></tr>
                    ))}
                  </tbody>
                </table>
                {preview.requires_draft && !draft && <p className="text-xs text-amber">Some records are not marked ready: tick “Draft export” to generate a file with a DRAFT warning, or mark them ready first.</p>}
                <button className="btn-primary w-full" disabled={busy || (preview.requires_draft && !draft)} onClick={generate} data-testid="export-generate">
                  {busy ? "Generating…" : `Confirm & generate ${draft ? "draft " : ""}${format.toUpperCase()}`}
                </button>
              </div>
            )}
            {exp && exp.status === "succeeded" && (
              <div className="rounded-lg border border-mint/40 bg-mint/5 p-3 text-sm">
                <div className="font-medium">{exp.filename}</div>
                <div className="mono mt-1 break-all text-[10.5px] text-ink-faint">sha256 {exp.sha256} · {fmtBytes(exp.size)} · {exp.row_count} records</div>
                <a className="btn-primary mt-2 w-full" href={exp.download_url} download data-testid="export-download"><Download className="h-4 w-4" /> Download</a>
              </div>
            )}
            {exp && exp.status === "failed" && <ErrorBox error="Export failed (a product changed after the preview). Preview again." />}
          </div>
          <div className="border-t border-line px-4 py-3">
            <div className="eyebrow mb-1">Recent exports</div>
            <ul className="space-y-1 text-[12px]">
              {(exportsQ.data?.items ?? []).slice(0, 6).map((e) => (
                <li key={e.id} className="flex items-center gap-2">
                  {e.download_url ? <a className="mono truncate text-cyan hover:underline" href={e.download_url}>{e.filename}</a> : <span className="mono text-ink-faint">{e.status}</span>}
                  <span className="ml-auto shrink-0 text-ink-faint">{fmtTime(e.created_at)}</span>
                </li>
              ))}
              {!exportsQ.data?.items?.length && <li className="text-ink-faint">None yet.</li>}
            </ul>
          </div>
        </aside>
      </div>
    </div>
  );
}
