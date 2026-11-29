import { useCallback, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Camera, FileImage, FileSpreadsheet, FileText, FileType, Globe, Play, RefreshCw, Trash2, UploadCloud, X, Database } from "lucide-react";
import { api, ApiError, fmtBytes, fmtTime, idemKey, uploadFile } from "../lib/api";
import { useSession } from "../lib/session";
import type { DocumentRow } from "../lib/types";
import { DataModeBadge, ErrorBox, Spinner, StatusPill, TitleBlock } from "../components/ui";
import { coachEmit } from "../lib/coach";
import { Scanner } from "../components/Scanner";

const SOURCES = [
  { id: "scan", label: "Scan with camera", icon: Camera, accept: "", hint: "Photo of a label or record · local OCR shows every line it read" },
  { id: "web", label: "Website URL", icon: Globe, accept: "", hint: "Public, authorised pages only · single page" },
  { id: "pdf", label: "PDF", icon: FileText, accept: ".pdf", hint: "Spec sheets, data sheets" },
  { id: "table", label: "CSV / XLSX", icon: FileSpreadsheet, accept: ".csv,.xlsx", hint: "Price lists, item masters" },
  { id: "docx", label: "DOCX", icon: FileType, accept: ".docx", hint: "Word documents" },
  { id: "images", label: "Product images", icon: FileImage, accept: ".png,.jpg,.jpeg", hint: "PNG / JPEG · EXIF stripped · printed text read by local OCR" },
  { id: "html", label: "Saved HTML", icon: Globe, accept: ".html,.htm", hint: "Saved catalogue pages" },
] as const;
const ALL_ACCEPT = ".pdf,.csv,.xlsx,.docx,.png,.jpg,.jpeg,.html,.htm";

interface QueueItem {
  key: string;
  file: File;
  progress: number;
  state: "uploading" | "done" | "error" | "cancelled";
  error?: string;
  abort?: () => void;
}

function KindIcon({ d }: { d: DocumentRow }) {
  if (d.kind === "image") return <img src={`/api/v1/documents/${d.id}/file`} alt="" className="render-print h-12 w-12 rounded-[3px] border border-line object-cover" />;
  const I = d.kind === "pdf" ? FileText : d.kind === "csv" || d.kind === "xlsx" ? FileSpreadsheet : d.kind === "html" ? Globe : FileType;
  return (
    <div className="flex h-12 w-12 flex-col items-center justify-center rounded-md border border-line bg-steel">
      <I className="h-5 w-5 text-ink" aria-hidden />
      <span className="mono mt-0.5 text-[9px] uppercase text-ink-faint">{d.kind}</span>
    </div>
  );
}

export default function Ingest() {
  const { me, can } = useSession();
  const qc = useQueryClient();
  const nav = useNavigate();
  const [source, setSource] = useState<(typeof SOURCES)[number]["id"]>("pdf");
  const [queue, setQueue] = useState<QueueItem[]>([]);
  const [drag, setDrag] = useState(false);
  const [selected, setSelected] = useState<Set<string> | null>(null);
  const [url, setUrl] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);

  const docsQ = useQuery({ queryKey: ["documents"], queryFn: () => api<{ items: DocumentRow[] }>("/api/v1/documents") });
  const settingsQ = useQuery({ queryKey: ["ws-settings"], queryFn: () => api<any>("/api/v1/workspace/settings") });
  const webQ = useQuery({ queryKey: ["web-sources"], queryFn: () => api<{ items: any[] }>("/api/v1/sources/web"), refetchInterval: (q) => (q.state.data?.items?.some((w: any) => w.status === "queued") ? 1500 : false) });
  const docs = docsQ.data?.items ?? [];
  const sel = selected ?? new Set(docs.filter((d) => d.relevance !== "irrelevant").map((d) => d.id));
  const manufacturer = settingsQ.data?.manufacturers?.[0];

  const demoM = useMutation({
    mutationFn: () => api<any>("/api/v1/demo/load", { method: "POST" }),
    onSuccess: (r) => {
      qc.invalidateQueries();
      coachEmit("demo-loaded", { jobId: r.job_id });
      nav(`/pipeline/${r.job_id}`);
    },
  });
  const runM = useMutation({
    mutationFn: () => api<any>("/api/v1/pipelines", { method: "POST", headers: { "Idempotency-Key": idemKey() }, json: { document_ids: [...sel], manufacturer_id: manufacturer?.id } }),
    onSuccess: (r) => {
      qc.invalidateQueries({ queryKey: ["pipelines"] });
      nav(`/pipeline/${r.job_id}`);
    },
  });
  const delM = useMutation({
    mutationFn: (id: string) => api(`/api/v1/documents/${id}`, { method: "DELETE" }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["documents"] }),
  });
  const settingsM = useMutation({
    mutationFn: (s: any) => api("/api/v1/workspace/settings", { method: "PUT", json: s }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["ws-settings"] });
      qc.invalidateQueries({ queryKey: ["me"] });
    },
  });
  const webM = useMutation({
    mutationFn: () => api<any>("/api/v1/sources/web", { method: "POST", headers: { "Idempotency-Key": idemKey() }, json: { url, manufacturer_id: manufacturer?.id } }),
    onSuccess: () => {
      setUrl("");
      qc.invalidateQueries({ queryKey: ["web-sources"] });
      setTimeout(() => qc.invalidateQueries({ queryKey: ["documents"] }), 2500);
    },
  });

  const startUpload = useCallback((file: File, key: string = crypto.randomUUID()) => {
    const { promise, abort } = uploadFile(file, (p) => setQueue((q) => q.map((x) => (x.key === key ? { ...x, progress: p } : x))));
    setQueue((q) => [...q.filter((x) => x.key !== key), { key, file, progress: 0, state: "uploading", abort }]);
    promise
      .then(() => {
        setQueue((q) => q.map((x) => (x.key === key ? { ...x, state: "done", progress: 1 } : x)));
        qc.invalidateQueries({ queryKey: ["documents"] });
      })
      .catch((e: ApiError) => setQueue((q) => q.map((x) => (x.key === key ? { ...x, state: e.code === "aborted" ? "cancelled" : "error", error: e.message } : x))));
  }, [qc]);

  const addFiles = (files: FileList | File[]) => Array.from(files).slice(0, 20).forEach((f) => startUpload(f));
  const canUpload = can("upload");
  const settings = settingsQ.data?.settings ?? me?.workspace.settings ?? {};
  const anySample = docs.some((d) => d.is_sample);
  const active = SOURCES.find((s) => s.id === source)!;

  return (
    <div className="mx-auto max-w-[1680px] px-4 py-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <div className="eyebrow">Step 1 · Ingestion studio</div>
          <h1 className="h-display mt-1 text-3xl sm:text-4xl">Bring the raw material.</h1>
          <p className="mt-1 max-w-2xl text-sm text-ink-dim">Every file is size/type checked (extension + magic bytes), hashed with SHA-256, stored under a random key and parsed in an isolated worker.</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {anySample && <DataModeBadge mode="Sample dataset" />}
          <button className="btn-ghost !px-4 !py-2.5" onClick={() => setSource("scan")} data-testid="open-scanner"><Camera className="h-4 w-4" /> Scan with camera</button>
          <button className="btn-violet !px-4 !py-2.5" disabled={!canUpload || demoM.isPending} onClick={() => demoM.mutate()} data-testid="load-demo"
            title={canUpload ? "Uploads the bundled synthetic manufacturer files through the normal validation path and starts a pipeline" : "Requires Analyst or Owner"}>
            <Database className="h-4 w-4" /> {demoM.isPending ? "Loading sample manufacturer…" : "Load demo dataset & run pipeline"}
          </button>
        </div>
      </div>
      {!canUpload && <div className="mt-4 rounded-lg border border-amber/40 bg-amber/10 p-3 text-sm">Your role ({me?.role}) is read-only here. Switch to Analyst or Owner (top-right menu) to upload or run pipelines.</div>}
      {demoM.error && <div className="mt-4"><ErrorBox error={demoM.error} onRetry={() => demoM.mutate()} /></div>}

      <div className="mt-6 grid gap-4 lg:grid-cols-[230px_minmax(0,1fr)_300px]">
        {/* sources */}
        <nav aria-label="Source type" className="panel flex h-fit gap-1 overflow-x-auto p-2 lg:block">
          <div className="eyebrow hidden px-2 pb-2 pt-1 lg:block">Source</div>
          {SOURCES.map((s) => (
            <button key={s.id} onClick={() => setSource(s.id)} aria-pressed={source === s.id}
              className={`flex shrink-0 items-start gap-2.5 rounded-lg px-2.5 py-2 text-left lg:w-full ${source === s.id ? "bg-steel" : "hover:bg-steel/60"}`}>
              <s.icon className="mt-0.5 h-4 w-4 shrink-0 text-ink" aria-hidden />
              <span>
                <span className="block whitespace-nowrap text-sm lg:whitespace-normal">{s.label}</span>
                <span className="hidden text-[11px] leading-snug text-ink-faint lg:block">{s.hint}</span>
              </span>
            </button>
          ))}
        </nav>

        {/* center */}
        <section className="min-w-0 space-y-4">
          {source === "scan" ? (
            <Scanner manufacturerId={manufacturer?.id} canScan={canUpload && can("run_pipeline")} />
          ) : source === "web" ? (
            <div className="panel p-4">
              <form className="flex flex-col gap-2 sm:flex-row" onSubmit={(e) => { e.preventDefault(); webM.mutate(); }}>
                <label className="sr-only" htmlFor="url">Public product page URL</label>
                <input id="url" className="input" placeholder="https://www.example.com/products/valve" value={url} onChange={(e) => setUrl(e.target.value)} maxLength={2048} disabled={!can("web_import")} />
                <button className="btn-primary shrink-0" disabled={!url || webM.isPending || !can("web_import")}><Globe className="h-4 w-4" /> Fetch one page</button>
              </form>
              {!can("web_import") && <p className="mt-2 text-xs text-amber">Web import needs the Analyst or Owner role.</p>}
              <p className="mt-2 text-xs text-ink-faint">Only fetch pages you are authorised to use. http/https, ports 80/443, public IPs only (DNS checked and pinned, every redirect re-validated), HTML only, ≤ 2 MB, 10 s, robots.txt respected, no logins or paywalls. No crawling.</p>
              {webM.error && <div className="mt-2"><ErrorBox error={webM.error} /></div>}
              <div className="mt-3 space-y-2">
                {(webQ.data?.items ?? []).map((w) => (
                  <div key={w.id} className="flex flex-wrap items-center gap-2 rounded-lg border border-line bg-obsidian/50 px-3 py-2 text-sm">
                    <StatusPill status={w.status === "fetched" ? "pass" : w.status === "queued" ? "single_source" : "fail"} label={w.status} />
                    <span className="mono min-w-0 flex-1 truncate">{w.final_url ?? w.url}</span>
                    <span className="mono text-ink-faint">HTTP {w.http_status ?? "—"}</span>
                    <span className="text-xs text-ink-faint">{fmtTime(w.fetched_at ?? w.created_at)}</span>
                    {w.error && <span className="w-full text-xs text-danger">{w.error}</span>}
                  </div>
                ))}
              </div>
            </div>
          ) : (
            <div
              role="button"
              tabIndex={0}
              aria-label={`Upload files (${active.label}); press Enter to choose files`}
              aria-disabled={!canUpload}
              onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && canUpload && inputRef.current?.click()}
              onClick={() => canUpload && inputRef.current?.click()}
              onDragOver={(e) => { e.preventDefault(); setDrag(true); }}
              onDragLeave={() => setDrag(false)}
              onDrop={(e) => { e.preventDefault(); setDrag(false); if (canUpload) addFiles(e.dataTransfer.files); }}
              className={`grid-texture flex min-h-[200px] cursor-pointer flex-col items-center justify-center rounded-xl border-2 border-dashed p-6 text-center transition-colors ${drag ? "border-ink-dim bg-ink/5" : "border-line bg-graphite/50 hover:border-ink-faint"} ${canUpload ? "" : "cursor-not-allowed opacity-60"}`}>
              <UploadCloud className="h-9 w-9 text-ink" aria-hidden />
              <div className="mt-2 font-display text-lg">Drop {active.label} files here, or click to browse</div>
              <div className="mt-1 text-xs text-ink-faint">PDF, CSV, XLSX, DOCX, PNG/JPEG, HTML · up to 20 files · 15 MB each · macros, executables, encrypted and oversized archives are rejected</div>
              <input ref={inputRef} type="file" multiple className="hidden" accept={active.accept || ALL_ACCEPT} onChange={(e) => { if (e.target.files) addFiles(e.target.files); e.target.value = ""; }} />
            </div>
          )}

          {queue.length > 0 && (
            <div className="panel divide-y divide-line">
              {queue.map((q) => (
                <div key={q.key} className="flex items-center gap-3 px-4 py-2.5 text-sm">
                  <span className="min-w-0 flex-1 truncate">{q.file.name}</span>
                  <span className="mono text-ink-faint">{fmtBytes(q.file.size)}</span>
                  <div className="h-1.5 w-28 overflow-hidden rounded-full bg-steel" role="progressbar" aria-valuenow={Math.round(q.progress * 100)} aria-valuemin={0} aria-valuemax={100} aria-label={`Upload progress ${q.file.name}`}>
                    <div className={`h-full ${q.state === "error" ? "bg-danger" : q.state === "done" ? "bg-mint" : "bg-ink"}`} style={{ width: `${q.progress * 100}%` }} />
                  </div>
                  <span className={`w-20 text-xs ${q.state === "error" ? "text-danger" : "text-ink-dim"}`}>{q.state}</span>
                  {q.state === "uploading" && <button className="rounded p-1 hover:bg-steel" onClick={() => q.abort?.()} aria-label={`Cancel upload ${q.file.name}`}><X className="h-4 w-4" /></button>}
                  {(q.state === "error" || q.state === "cancelled") && <button className="rounded p-1 hover:bg-steel" onClick={() => startUpload(q.file, q.key)} aria-label={`Retry upload ${q.file.name}`}><RefreshCw className="h-4 w-4" /></button>}
                  {q.error && <span className="w-full text-xs text-danger">{q.error}</span>}
                </div>
              ))}
            </div>
          )}

          <div className="panel">
            <div className="panel-head">
              <div className="flex items-baseline gap-2">
                <h2 className="font-display font-semibold">Stored documents</h2>
                <span className="mono text-ink-faint">{docs.length} in workspace · {sel.size} selected</span>
              </div>
              <button className="btn-primary" disabled={!can("run_pipeline") || sel.size === 0 || !manufacturer || runM.isPending} onClick={() => runM.mutate()} data-testid="run-pipeline">
                <Play className="h-4 w-4" /> Run pipeline on selected
              </button>
            </div>
            {docs.length > 0 && (!can("run_pipeline") || sel.size === 0 || !manufacturer) && (
              <p className="px-4 pt-2 text-xs text-ink-faint" data-testid="run-disabled-reason">
                {!can("run_pipeline") ? "Running pipelines needs the Analyst or Owner role." : sel.size === 0 ? "Select at least one document to run the pipeline." : "Choose a manufacturer for these documents first."}
              </p>
            )}
            {docsQ.isLoading && <div className="p-4"><Spinner /></div>}
            {docsQ.error && <div className="p-4"><ErrorBox error={docsQ.error} onRetry={() => docsQ.refetch()} /></div>}
            {runM.error && <div className="p-4"><ErrorBox error={runM.error} /></div>}
            {docs.length === 0 && !docsQ.isLoading && <div className="p-6 text-sm text-ink-dim">No documents yet. Upload files or load the demo dataset.</div>}
            <ul className="divide-y divide-line">
              {docs.map((d) => (
                <li key={d.id} className="flex flex-wrap items-center gap-3 px-4 py-3">
                  <input type="checkbox" className="h-4 w-4 accent-violet" checked={sel.has(d.id)} aria-label={`Select ${d.filename}`}
                    onChange={(e) => { const n = new Set(sel); if (e.target.checked) n.add(d.id); else n.delete(d.id); setSelected(n); }} />
                  <KindIcon d={d} />
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="truncate font-medium">{d.filename}</span>
                      {d.is_sample && <span className="mono rounded bg-amber/10 px-1.5 text-[10px] text-amber">SAMPLE</span>}
                      {d.relevance === "irrelevant" && <StatusPill status="not_applicable" label="Irrelevant · no product data" />}
                      {d.status === "failed" && <StatusPill status="fail" label="Parse failed" />}
                    </div>
                    <div className="mono mt-0.5 flex flex-wrap gap-x-3 text-ink-faint">
                      <span>{d.kind.toUpperCase()}</span>
                      <span>{fmtBytes(d.size)}</span>
                      {d.page_count != null && <span>{d.page_count} page{d.page_count === 1 ? "" : "s"}</span>}
                      <span title={d.sha256}>sha256 {d.sha256.slice(0, 12)}…</span>
                      <span>{d.status}</span>
                      {d.source_url && <span className="truncate">from {d.source_url} · HTTP {d.http_status}</span>}
                    </div>
                    {d.error && <div className="text-xs text-danger">{d.error}</div>}
                  </div>
                  <a className="btn-ghost !py-1 text-xs" href={`/api/v1/documents/${d.id}/file`} target="_blank" rel="noreferrer">Open</a>
                  {can("delete_document") && (
                    <button className="rounded p-1.5 text-ink-faint hover:bg-steel hover:text-danger" onClick={() => delM.mutate(d.id)} aria-label={`Delete ${d.filename}`}>
                      <Trash2 className="h-4 w-4" />
                    </button>
                  )}
                </li>
              ))}
            </ul>
            <TitleBlock no="DN-01" inline />
          </div>
        </section>

        {/* settings */}
        <aside className="panel h-fit p-4" aria-label="Ingestion settings">
          <h2 className="font-display font-semibold">Ingestion settings</h2>
          <dl className="mt-3 space-y-3 text-sm">
            <div>
              <dt className="eyebrow">Manufacturer</dt>
              <dd className="mt-1">{manufacturer?.name ?? "—"} {manufacturer?.synthetic && <span className="mono text-amber">synthetic</span>}</dd>
            </div>
            <div>
              <dt className="eyebrow">Field schema</dt>
              <dd className="mono mt-1">dn-product-schema@1.0 (demo)</dd>
            </div>
            <div>
              <dt className="eyebrow">Jurisdiction</dt>
              <dd className="mono mt-1">CA-demo (illustrative rules)</dd>
            </div>
            <div>
              <dt className="eyebrow">Language</dt>
              <dd className="mt-1">
                <select className="input" value={settings.language ?? "en"} disabled={!can("settings")} onChange={(e) => settingsM.mutate({ ...settings, language: e.target.value })} aria-label="Document language">
                  <option value="en">English</option>
                  <option value="fr">French</option>
                </select>
              </dd>
            </div>
            <div className="rounded-lg border border-line bg-obsidian/50 p-3">
              <label className="flex items-start gap-2">
                <input type="checkbox" className="mt-1 h-4 w-4 accent-violet" checked={!!settings.allow_external_model} disabled={!can("settings") || settingsM.isPending}
                  onChange={(e) => settingsM.mutate({ language: settings.language ?? "en", allow_external_model: e.target.checked })} data-testid="allow-llm" />
                <span>
                  <span className="block font-medium">Allow external model to read documents</span>
                  <span className="block text-xs text-ink-faint">Off by default. When on, short prose excerpts (not whole files) are sent to the configured LLM for hard cases; every answer must quote the source verbatim or it is rejected. Owner only; enforced by the API.</span>
                </span>
              </label>
            </div>
          </dl>
        </aside>
      </div>
    </div>
  );
}
