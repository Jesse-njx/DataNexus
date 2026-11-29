import { useEffect, useMemo, useState } from "react";
import { PencilCircle, PencilNote, PencilStrike } from "../components/pencil";
import { Link, useParams, useSearchParams } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, ExternalLink, FileText, GitCompare, History, LogIn, PencilLine, ShieldCheck } from "lucide-react";
import { api, ApiError, fmtTime } from "../lib/api";
import { useSession } from "../lib/session";
import { coachEmit } from "../lib/coach";
import type { Candidate, FieldState, ProductDetail } from "../lib/types";
import { SourcePreview, type Focus } from "../components/SourcePreview";
import { DataModeBadge, ErrorBox, ReadinessBar, Spinner, StatusPill } from "../components/ui";
import { InfoPopover } from "../components/motion";

export function candDisplay(c: Candidate): string {
  const v = c.normalized_value;
  if (!v) return String(c.raw_value);
  if (Array.isArray(v.value)) return v.value.map((m: any) => `${m.name}${m.grade ? " " + m.grade : ""}`).join("; ");
  if (v.unit) return `${v.value} ${v.unit}`;
  return String(v.value);
}

function anchorLabel(c: Candidate): string {
  const a = c.evidence[0]?.anchor ?? c.anchor ?? {};
  if (a.page) return `page ${a.page}`;
  if (a.row != null) return `row ${a.row} · ${a.column}`;
  return "HTML element";
}

const GROUP_TAG = ["A", "B", "C", "D"];
const norm = (v: unknown) => String(v ?? "").trim().toLowerCase();

export default function Product() {
  const { id } = useParams();
  const [params, setParams] = useSearchParams();
  const qc = useQueryClient();
  const { can, me, login } = useSession();
  const [switching, setSwitching] = useState(false);
  const q = useQuery({ queryKey: ["product", id], queryFn: () => api<ProductDetail>(`/api/v1/products/${id}`) });
  const p = q.data;
  const fieldPath = params.get("field") || p?.fields.find((f) => f.status === "conflict")?.field_path || "materials";
  const field: FieldState | undefined = p?.fields.find((f) => f.field_path === fieldPath);
  const [candId, setCandId] = useState<string | null>(null);
  const [reason, setReason] = useState("");
  const [manual, setManual] = useState("");
  const [mode, setMode] = useState<"candidate" | "manual">("candidate");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<ApiError | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    setCandId(null);
    setReason("");
    setManual("");
    setErr(null);
    setMode(field?.status === "missing" ? "manual" : "candidate");
  }, [fieldPath, field?.status]);

  const focusCand = useMemo(() => field?.candidates.find((c) => c.id === candId) ?? field?.candidates[0], [field, candId]);
  const focus: Focus | null = focusCand
    ? { documentId: focusCand.document_id, chunkId: focusCand.chunk_id, anchor: { ...(focusCand.anchor ?? {}), ...(focusCand.evidence[0]?.anchor ?? {}) }, quote: focusCand.evidence[0]?.quote }
    : null;
  const groupOf = (cid: string) => field?.candidate_groups.findIndex((g) => g.includes(cid)) ?? -1;

  const submit = async () => {
    if (!p || !field) return;
    setBusy(true);
    setErr(null);
    try {
      const body = mode === "candidate" ? { selected_candidate_id: candId, reason, expected_version: p.version } : { value: manual, reason, expected_version: p.version };
      const r = await api<any>(`/api/v1/products/${p.id}/fields/${field.field_path}`, { method: "PATCH", json: body, headers: { "If-Match": `W/"${p.version}"` } });
      setNotice(`Saved revision v${r.version}. Readiness now ${r.readiness.passed_required}/${r.readiness.applicable_required} required rules.`);
      coachEmit("review-saved", { productId: p.id, review: { version: r.version, field: field.field_path, before: `${p.readiness.passed_required}/${p.readiness.applicable_required}`,
        after: `${r.readiness.passed_required}/${r.readiness.applicable_required}` } });
      await qc.invalidateQueries({ queryKey: ["product", id] });
      qc.invalidateQueries({ queryKey: ["products"] });
      qc.invalidateQueries({ queryKey: ["graph"] });
    } catch (e) {
      setErr(e as ApiError);
    } finally {
      setBusy(false);
    }
  };

  const markReady = async () => {
    if (!p) return;
    setErr(null);
    try {
      await api(`/api/v1/products/${p.id}/status`, { method: "POST", json: { status: "ready", expected_version: p.version } });
      setNotice("Product marked ready by reviewer.");
      await qc.invalidateQueries({ queryKey: ["product", id] });
      qc.invalidateQueries({ queryKey: ["products"] });
    } catch (e) {
      setErr(e as ApiError);
    }
  };

  if (q.isLoading) return <div className="p-8"><Spinner label="Loading product" /></div>;
  if (q.error || !p) return <div className="mx-auto max-w-3xl p-6"><ErrorBox error={q.error ?? "Not found"} onRetry={() => q.refetch()} /></div>;
  const canReview = can("review");
  const r = p.readiness;
  const required = p.fields.filter((f) => f.required || f.status !== "missing"); // optional missing fields are hidden (still null in the record)

  return (
    <div className="mx-auto max-w-[1680px] px-4 py-6">
      {/* entity card */}
      <section className="panel flex flex-col gap-4 p-4 md:flex-row md:items-center">
        {p.image_url ? (
          <img src={p.image_url} alt={`${p.sku} illustrative render`} className="render-print h-24 w-36 shrink-0 rounded-[3px] border border-line object-cover" />
        ) : (
          <div className="flex h-24 w-36 shrink-0 items-center justify-center rounded-lg border border-dashed border-line text-xs text-ink-faint">No image source</div>
        )}
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="mono rounded bg-steel px-2 py-0.5 text-ink">{p.sku}</span>
            <StatusPill status={p.status} />
            <span className="mono text-ink-faint">version {p.version}</span>
            <DataModeBadge mode="Sample dataset" />
          </div>
          <h1 className="h-display mt-1 truncate text-2xl sm:text-3xl">{p.name ?? "Unnamed product"}</h1>
          <div className="text-sm text-ink-dim">{p.manufacturer?.name}{p.manufacturer?.synthetic ? " (synthetic manufacturer)" : ""} · {p.documents.length} source documents</div>
        </div>
        <div className="w-full shrink-0 md:w-72">
          <div className="flex items-baseline justify-between">
            <span className="eyebrow flex items-center gap-1">Readiness <InfoPopover label="How product readiness is computed" align="left">Required rules passed ÷ required rules that apply (illustrative demo schema). It measures data completeness for review; it is not a compliance probability.</InfoPopover></span>
            <span key={`${r.passed_required}/${r.applicable_required}`} className="fade-in font-display text-3xl font-bold tabular-nums" data-testid="readiness">{r.passed_required}<span className="text-ink-faint">/{r.applicable_required}</span></span>
          </div>
          <ReadinessBar passed={r.passed_required} total={r.applicable_required} />
          <Link to={`/products/${p.id}/report`} className="btn-ghost mt-2 w-full" data-testid="open-report"><FileText className="h-4 w-4" /> Readiness report</Link>
          {can("mark_ready") && (
            <button className="btn-ghost mt-2 w-full" onClick={markReady} disabled={p.status === "ready"}>
              <ShieldCheck className="h-4 w-4" /> {p.status === "ready" ? "Marked ready" : "Mark ready (requires all rules)"}
            </button>
          )}
        </div>
      </section>
      {notice && <div role="status" key={notice} className="view-enter mt-3 rounded-lg border border-mint/40 bg-mint/10 px-3 py-2 text-sm">{notice}</div>}
      {err && (
        <div className="mt-3">
          {err.status === 409 && err.code === "version_conflict" ? (
            <ErrorBox error="This product was changed by someone else since you opened it. Refresh to load the latest version, then review again." onRetry={() => { setErr(null); q.refetch(); }} />
          ) : err.code === "not_ready" ? (
            <ErrorBox error={`Cannot mark ready: failing rules ${(err.body.failed_rules ?? []).join(", ")}`} />
          ) : (
            <ErrorBox error={err} />
          )}
        </div>
      )}

      <div className="mt-4 grid gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(0,1.05fr)_minmax(0,0.9fr)]">
        {/* source preview */}
        <section className="panel min-w-0 xl:order-1" aria-label="Source preview">
          <div className="panel-head">
            <h2 className="font-display font-semibold">Source</h2>
            <span className="eyebrow text-evidence">evidence highlighted</span>
          </div>
          <SourcePreview focus={focus} />
        </section>

        {/* field matrix */}
        <section className="panel min-w-0 xl:order-2" aria-label="Field matrix">
          <div className="panel-head">
            <h2 className="font-display font-semibold">Fields</h2>
            <span className="mono text-ink-faint">{p.field_counts.conflict} conflict · {p.field_counts.missing} missing · {p.field_counts.reviewed} reviewed</span>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-[13px]">
              <thead>
                <tr className="eyebrow border-b border-line text-left">
                  <th className="px-3 py-2 font-normal">Field</th>
                  <th className="px-2 py-2 font-normal">Value</th>
                  <th className="px-2 py-2 font-normal">Status</th>
                  <th className="px-3 py-2 text-right font-normal">Src</th>
                </tr>
              </thead>
              <tbody>
                {required.map((f) => (
                  <tr key={f.field_path} onClick={() => setParams({ field: f.field_path })} aria-selected={f.field_path === fieldPath}
                    className={`cursor-pointer border-b border-line/60 ${f.field_path === fieldPath ? "bg-ink/5 shadow-[inset_2px_0_0_rgb(var(--dn-linework))]" : "hover:bg-steel/50"}`} data-testid={`field-${f.field_path}`}>
                    <td className="px-3 py-2">
                      <button className="mono text-left text-[12px] text-ink" onClick={() => setParams({ field: f.field_path })}>{f.field_path}</button>
                      {f.required && <span className="ml-1 text-[10px] text-ink-faint">req</span>}
                    </td>
                    <td className="max-w-[150px] truncate px-2 py-2" title={f.display || undefined}>
                      {f.status === "conflict" ? <PencilCircle><span className="text-danger">{f.candidate_groups.length} differing values</span></PencilCircle> : f.status === "missing" ? <span className="mono text-ink-faint">null</span> : f.display}
                    </td>
                    <td className="px-2 py-2"><StatusPill status={f.status} /></td>
                    <td className="mono px-3 py-2 text-right text-ink-faint">{f.source_count}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <details className="border-t border-line px-4 py-3">
            <summary className="cursor-pointer text-sm text-ink-dim">Validation rules ({p.validation.length}) · ruleset demo-ca-export@1.0.0</summary>
            <ul className="mt-2 space-y-1.5 text-[12.5px]">
              {p.validation.map((v) => (
                <li key={v.rule_id} className="flex items-start gap-2">
                  <StatusPill status={v.status} />
                  <span className="mono w-32 shrink-0 text-ink-dim">{v.rule_id}</span>
                  <span className="text-ink-faint">{v.requirement} · {v.details?.message ?? v.details?.explain}{v.status === "fail" && v.details?.unreviewed_fields ? ` (${v.details.unreviewed_fields.join(", ")})` : ""}{v.status === "fail" && v.details?.conflicting_fields ? ` (${v.details.conflicting_fields.join(", ")})` : ""}</span>
                </li>
              ))}
            </ul>
          </details>
        </section>

        {/* evidence drawer */}
        <aside className="panel min-w-0 xl:order-3" aria-label="Evidence drawer">
          <div className="panel-head">
            <div>
              <h2 className="font-display font-semibold">Evidence · <span className="mono text-[13px] text-ink">{fieldPath}</span></h2>
              {field && <div className="mt-0.5"><StatusPill status={field.status} /></div>}
            </div>
            {field?.status === "conflict" && <GitCompare className="h-5 w-5 text-danger" aria-label="conflict" />}
          </div>
          {!field ? (
            <div className="p-4 text-sm text-ink-faint">Unknown field.</div>
          ) : (
            <div className="space-y-3 p-4">
              {field.status === "reviewed" && (
                <div className="rounded-[3px] border border-line bg-graphite p-3 text-sm" data-testid="reviewed-box">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-mint"><CheckCircle2 className="h-4 w-4" /> Reviewed value:{" "}
                    {field.had_conflict ? <PencilCircle key={field.revision?.version}><b className="text-ink">{field.display}</b></PencilCircle> : <b className="text-ink">{field.display}</b>}
                  </div>
                  {field.had_conflict ? (
                    <PencilNote>REV v{field.revision?.version} · “{field.revision?.reason}” · {fmtTime(field.revision?.created_at)}</PencilNote>
                  ) : (
                    <div className="mt-1 text-xs text-ink-dim">“{field.revision?.reason}” · v{field.revision?.version} · {fmtTime(field.revision?.created_at)}</div>
                  )}
                  {field.had_conflict && <div className="mt-1 text-xs text-ink-faint">Original conflicting candidates are preserved below; the rejected reading is struck through.</div>}
                </div>
              )}
              {field.status === "missing" && (
                <div className="rounded-lg border border-amber/40 bg-amber/5 p-3 text-sm">No source contains this field. The value stays <span className="mono">null</span> — it is never filled in by a model. A reviewer can enter a verified value with a reason.</div>
              )}
              <div className={field.status === "conflict" ? "grid gap-2 sm:grid-cols-2 xl:grid-cols-1 2xl:grid-cols-2" : "space-y-2"}>
                {field.candidates.map((c) => {
                  const g = groupOf(c.id);
                  const active = (candId ?? field.candidates[0]?.id) === c.id;
                  // after a conflict is resolved, mark the candidates like a checked print: accepted circled, rejected struck
                  const resolved = field.status === "reviewed" && field.had_conflict;
                  const accepted = resolved && norm(candDisplay(c)) === norm(field.display);
                  return (
                    <div key={c.id} className={`rounded-[3px] border p-3 ${active ? "border-evidence bg-evidence/5" : "border-line bg-obsidian/40"}`} data-testid="candidate">
                      <div className="flex items-center justify-between gap-2">
                        {field.had_conflict && <span className="mono rounded bg-steel px-1.5 text-[10px] text-ink-dim">Source {GROUP_TAG[g] ?? "?"}</span>}
                        <span className="min-w-0 flex-1 font-medium" data-verdict={resolved ? (accepted ? "accepted" : "rejected") : undefined}>
                          {!resolved ? candDisplay(c) : accepted ? <PencilCircle delay={150}>{candDisplay(c)}</PencilCircle> : <PencilStrike delay={300}>{candDisplay(c)}</PencilStrike>}
                        </span>
                        {resolved && !accepted && <span className="mono shrink-0 text-[10px] uppercase tracking-wider text-danger">rejected</span>}
                      </div>
                      <button className="mt-1.5 block w-full rounded bg-obsidian/70 p-2 text-left font-mono text-[12px] text-ink-dim hover:text-ink" onClick={() => { setCandId(c.id); coachEmit("source-shown"); }} aria-label={`Show source for candidate from ${c.document_name}`}>
                        “{c.evidence[0]?.quote ?? c.raw_value}”
                      </button>
                      <dl className="mono mt-2 grid grid-cols-[auto_1fr] gap-x-2 gap-y-0.5 text-[10.5px] text-ink-faint">
                        <dt>source</dt><dd className="truncate text-ink-dim">{c.document_name}</dd>
                        <dt>anchor</dt><dd>{anchorLabel(c)}</dd>
                        <dt>method</dt><dd className="truncate">{c.method}</dd>
                        {c.normalized_value?.method && <><dt>normalize</dt><dd className="truncate">{c.normalized_value.method}</dd></>}
                        <dt>extracted</dt><dd>{fmtTime(c.extracted_at)}</dd>
                      </dl>
                      {canReview && field.status !== "missing" && (
                        <label className="mt-2 flex items-center gap-2 text-xs">
                          <input type="radio" name="cand" className="accent-violet" checked={mode === "candidate" && candId === c.id} onChange={() => { setMode("candidate"); setCandId(c.id); }} />
                          Use this value
                        </label>
                      )}
                    </div>
                  );
                })}
              </div>

              {canReview ? (
                <div className="rounded-lg border border-line p-3">
                  <div className="flex gap-2 text-xs">
                    <button className={`rounded px-2 py-1 ${mode === "candidate" ? "bg-steel text-ink" : "text-ink-faint"}`} onClick={() => setMode("candidate")} disabled={!field.candidates.length}>Select source value</button>
                    <button className={`rounded px-2 py-1 ${mode === "manual" ? "bg-steel text-ink" : "text-ink-faint"}`} onClick={() => setMode("manual")}><PencilLine className="mr-1 inline h-3 w-3" />Enter corrected value</button>
                  </div>
                  {mode === "manual" && (
                    <input className="input mt-2" value={manual} onChange={(e) => setManual(e.target.value)} placeholder={fieldPath === "country_of_origin" ? "e.g. Canada or CA" : fieldPath.startsWith("dimensions") ? "e.g. 140 mm" : fieldPath === "mass" ? "e.g. 2.4 kg" : "value"} aria-label="Corrected value" maxLength={500} />
                  )}
                  <label className="mt-2 block text-xs text-ink-dim" htmlFor="reason">Reason (required, kept in the audit trail)</label>
                  <textarea id="reason" className="input mt-1 h-16" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. PDF data sheet is the controlled document; CSV export is outdated" maxLength={1000} />
                  <button className="btn-primary mt-2 w-full" disabled={busy || reason.trim().length < 5 || (mode === "candidate" ? !candId : !manual.trim())} onClick={submit} data-testid="confirm-review">
                    {busy ? "Saving…" : `Confirm ${fieldPath} as reviewed`}
                  </button>
                  {!busy && (mode === "candidate" ? !candId : !manual.trim()) && <p className="mt-1 text-[11px] text-amber">{mode === "candidate" ? "Pick a source value above (or enter a corrected value)." : "Enter the corrected value."}</p>}
                  {!busy && (mode === "candidate" ? !!candId : !!manual.trim()) && reason.trim().length < 5 && <p className="mt-1 text-[11px] text-amber">Write a reason (at least 5 characters) to confirm.</p>}
                  <p className="mt-1 text-[11px] text-ink-faint">Creates revision v{p.version + 1}; original candidates and evidence are never modified.</p>
                </div>
              ) : (
                <div className="rounded-lg border border-line bg-steel p-3 text-xs text-ink-dim" data-testid="needs-reviewer">
                  <div>Confirming a value needs the Reviewer role. As <b className="text-ink">{me?.role}</b>, the API refuses this action (403); hiding the form is only a convenience.</div>
                  <button className="btn-violet mt-2 w-full !py-1.5 text-xs" disabled={switching} data-testid="switch-reviewer"
                    onClick={async () => { setSwitching(true); try { await login("reviewer"); } finally { setSwitching(false); } }}>
                    <LogIn className="h-3.5 w-3.5" /> {switching ? "Signing in as Reviewer…" : "Sign in as Reviewer (Rosa) to confirm"}
                  </button>
                  <div className="mt-1 text-[10.5px] text-ink-faint">A real demo sign-in; you stay on this field.</div>
                </div>
              )}

              {field.history.length > 0 && (
                <div>
                  <div className="eyebrow flex items-center gap-1"><History className="h-3 w-3" /> Revision history</div>
                  <ol className="mt-1 space-y-1 text-[12px] text-ink-dim">
                    {field.history.map((h: any) => <li key={h.id} className="mono">v{h.version} · {fmtTime(h.created_at)} · “{h.reason}”</li>)}
                  </ol>
                </div>
              )}
            </div>
          )}
        </aside>
      </div>

      <div className="mt-2 flex justify-end"><span className="title-block !static border">DWG. NO. DN-03R · SHEET 1/1</span></div>
      <div className="mt-4 flex flex-wrap items-center justify-between gap-3 text-sm">
        <Link to={`/graph?product=${p.id}`} className="text-ink hover:underline">View this product in the graph</Link>
        <a href={p.tariff_reference_url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-ink-dim hover:text-ink">CBSA Customs Tariff (official reference) <ExternalLink className="h-3.5 w-3.5" /></a>
        <Link to="/compliance" className="btn-ghost">Readiness &amp; export →</Link>
      </div>
    </div>
  );
}
