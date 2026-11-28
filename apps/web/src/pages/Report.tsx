import { Link, useParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { ArrowLeft, Download, Printer } from "lucide-react";
import { api, fmtTime } from "../lib/api";
import { ErrorBox, Spinner } from "../components/ui";

interface ReportData {
  product: { id: string; sku: string; name: string | null; status: string; version: number; manufacturer: string | null; manufacturer_synthetic: boolean };
  ruleset: string;
  rules: { rule_id: string; requirement: string; status: "pass" | "fail" | "not_applicable"; message: string }[];
  rules_passed: number;
  rules_applicable: number;
  fields: {
    field_path: string; status: string; value: string | null; required: boolean; had_conflict: boolean;
    sources: { document: string; quote: string; anchor: string; value: string; method: string }[];
    more_sources: number;
    reviewer: { name: string | null; reason: string; version: number; at: string; manual: boolean } | null;
  }[];
  missing: string[];
  export: { filename: string; sha256: string; created_at: string; draft: boolean; product_version: number | null; current_version: number } | null;
  report_sha256: string;
  generated_at: string;
  disclaimer: string;
}

const STATUS: Record<string, { label: string; cls: string }> = {
  reviewed: { label: "Reviewed", cls: "text-emerald-700" },
  conflict: { label: "Conflict", cls: "text-red-700" },
  missing: { label: "Missing", cls: "text-amber-700" },
  corroborated: { label: "Corroborated, not reviewed", cls: "text-sky-800" },
  single_source: { label: "Single source, not reviewed", cls: "text-slate-600" },
};

/** One-page printable readiness report. Every value comes from GET /products/{id}/report (database only). */
export default function Report() {
  const { id } = useParams();
  const q = useQuery({ queryKey: ["report", id], queryFn: () => api<ReportData>(`/api/v1/products/${id}/report`) });
  if (q.isLoading) return <div className="p-8"><Spinner label="Building report" /></div>;
  if (q.error || !q.data) return <div className="mx-auto max-w-3xl p-6"><ErrorBox error={q.error ?? "Report unavailable"} onRetry={() => q.refetch()} /></div>;
  const r = q.data;
  const p = r.product;
  return (
    <div className="mx-auto max-w-[1100px] px-4 py-6">
      <div className="no-print mb-4 flex flex-wrap items-center justify-between gap-3">
        <Link to={`/products/${p.id}`} className="inline-flex items-center gap-1 text-sm text-ink-dim hover:text-ink"><ArrowLeft className="h-4 w-4" /> Back to {p.sku}</Link>
        <div className="flex flex-wrap gap-2">
          <button className="btn-ghost" onClick={() => window.print()} data-testid="report-print"><Printer className="h-4 w-4" /> Print / save as PDF</button>
          <a className="btn-primary" href={`/api/v1/products/${p.id}/report.html`} download data-testid="report-download"><Download className="h-4 w-4" /> Download HTML</a>
        </div>
      </div>
      <article className="paper rounded-xl border border-line p-5 text-[13px] leading-relaxed shadow-2xl sm:p-8" data-testid="report">
        <header className="flex flex-wrap items-start justify-between gap-4 border-b border-slate-300 pb-4">
          <div className="min-w-0">
            <div className="font-mono text-[11px] uppercase tracking-widest text-slate-500">DataNexus · readiness report</div>
            <h1 className="mt-1 font-display text-2xl font-bold text-slate-900">{p.sku} · {p.name ?? "Unnamed product"}</h1>
            <div className="text-slate-600">{p.manufacturer}{p.manufacturer_synthetic ? " (synthetic manufacturer)" : ""} · product version {p.version} · status {p.status.replace("_", " ")}</div>
            <div className="text-[11px] text-slate-500">Generated {fmtTime(r.generated_at)}</div>
          </div>
          <div className="text-right">
            <div className="font-mono text-[11px] uppercase tracking-widest text-slate-500">Required rules passed</div>
            <div className="font-display text-4xl font-bold tabular-nums text-slate-900" data-testid="report-rules">{r.rules_passed}<span className="text-slate-400">/{r.rules_applicable}</span></div>
            <div className="text-[11px] text-slate-500">that apply · {r.ruleset} (illustrative)</div>
          </div>
        </header>

        <section className="mt-4">
          <div className="rounded-lg border border-slate-300 bg-slate-50 px-3 py-2">
            <b>Missing:</b> {r.missing.length ? r.missing.map((m) => <code key={m} className="mx-1 rounded bg-amber-100 px-1 text-amber-900">{m}</code>) : "none"}
            {" · "}<b>Failing rules:</b> {r.rules.filter((x) => x.status === "fail" && x.requirement === "required").map((x) => x.rule_id).join(", ") || "none"}
          </div>
        </section>

        <h2 className="mt-5 font-mono text-[11px] uppercase tracking-widest text-slate-500">Fields</h2>
        <div className="overflow-x-auto">
          <table className="mt-1 w-full min-w-[640px] border-collapse">
            <thead>
              <tr className="text-left font-mono text-[10.5px] uppercase text-slate-500">
                <th className="py-1.5 pr-2 font-normal">Field</th><th className="pr-2 font-normal">Value</th><th className="pr-2 font-normal">Status</th>
                <th className="pr-2 font-normal">Source quote · location</th><th className="font-normal">Review</th>
              </tr>
            </thead>
            <tbody>
              {r.fields.map((f) => (
                <tr key={f.field_path} className="border-t border-slate-200 align-top" data-testid={`report-field-${f.field_path}`}>
                  <td className="py-2 pr-2"><code className="text-[12px] text-slate-900">{f.field_path}</code>{f.required && <span className="ml-1 text-[10px] text-slate-500">req</span>}</td>
                  <td className="py-2 pr-2 text-slate-900">{f.value ?? <span className="font-mono text-slate-400">null</span>}</td>
                  <td className={`py-2 pr-2 font-medium ${STATUS[f.status]?.cls ?? ""}`}>{STATUS[f.status]?.label ?? f.status}</td>
                  <td className="py-2 pr-2">
                    {f.sources.length === 0 && <span className="text-slate-400">no source</span>}
                    {f.sources.map((s, i) => (
                      <div key={i} className={i ? "mt-1.5" : ""}>
                        <div className="italic text-slate-800">&ldquo;{s.quote}&rdquo;</div>
                        <div className="text-[11px] text-slate-500">{s.document} · {s.anchor}{f.status === "conflict" ? ` · value ${s.value}` : ""}</div>
                      </div>
                    ))}
                    {f.more_sources > 0 && <div className="mt-0.5 text-[11px] text-slate-500">+ {f.more_sources} more source document{f.more_sources === 1 ? "" : "s"} agree</div>}
                  </td>
                  <td className="py-2">
                    {f.reviewer ? (
                      <>
                        <div className="text-slate-900">{f.reviewer.name ?? "reviewer"} · v{f.reviewer.version}</div>
                        <div className="text-[11px] text-slate-600">&ldquo;{f.reviewer.reason}&rdquo;{f.reviewer.manual ? " · value entered manually" : ""}</div>
                      </>
                    ) : <span className="text-slate-400">not reviewed</span>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <h2 className="mt-5 font-mono text-[11px] uppercase tracking-widest text-slate-500">Rules ({r.rules.length})</h2>
        <ul className="mt-1 grid gap-x-6 gap-y-0.5 sm:grid-cols-2">
          {r.rules.map((x) => (
            <li key={x.rule_id} className="flex gap-2 text-[12px]">
              <span className={`w-10 shrink-0 font-mono ${x.status === "pass" ? "text-emerald-700" : x.status === "fail" ? "text-red-700" : "text-slate-400"}`}>{x.status === "not_applicable" ? "n/a" : x.status}</span>
              <code className="w-28 shrink-0 text-slate-800">{x.rule_id}</code>
              <span className="text-slate-600">{x.requirement} · {x.message}</span>
            </li>
          ))}
        </ul>

        <h2 className="mt-5 font-mono text-[11px] uppercase tracking-widest text-slate-500">Export</h2>
        {r.export ? (
          <p className="mt-1">Latest export with this product: <code>{r.export.filename}</code>{r.export.draft ? " (DRAFT)" : ""}, made from product version {r.export.product_version}
            {r.export.product_version !== r.export.current_version ? <b className="text-amber-800"> (the product has changed since: current version {r.export.current_version})</b> : null}.
            <br /><span className="font-mono text-[11px] break-all">SHA-256 {r.export.sha256}</span></p>
        ) : <p className="mt-1 text-slate-600">No export containing this product has been generated yet.</p>}

        <footer className="mt-6 border-t border-slate-300 pt-3 text-[11px] text-slate-500">
          Report content SHA-256 <span className="font-mono break-all">{r.report_sha256}</span>. {r.disclaimer}
        </footer>
      </article>
    </div>
  );
}
