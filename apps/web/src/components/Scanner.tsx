/**
 * Document scanner: a camera photo (phone camera via <input capture>, or a desktop webcam via getUserMedia) is
 * resized in the browser, sent through the normal upload validation, then the real pipeline runs local OCR on it.
 * The result view draws every recognised line on the photo: kept lines, lines that produced a field, and the
 * low-confidence lines that were dropped (never used as evidence).
 */
import { useEffect, useRef, useState } from "react";
import { C, alpha } from "../lib/theme";
import { Link } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { Camera, ImageUp, RefreshCw, ScanLine, Video, X } from "lucide-react";
import { api, ApiError, idemKey, uploadFile } from "../lib/api";
import { ErrorBox, StatusPill } from "./ui";

interface OcrLine { chunk_id: string; text: string; bbox: number[] | null; confidence: number | null; fields: string[] }
interface Dropped { text: string; bbox: number[]; confidence: number; reason: string }
interface OcrResult {
  document: { id: string; filename: string; file_url: string; relevance: string | null };
  ocr_ran: boolean;
  min_confidence: number;
  kept: OcrLine[];
  dropped: Dropped[];
  extracted: { candidate_id: string; field_path: string; value: string; quote: string | null; chunk_id: string; product_id: string; sku: string | null }[];
  note: string;
}

type Phase = "idle" | "camera" | "ready" | "uploading" | "running" | "done" | "error";
const MAX_SIDE = 2000;

async function toJpeg(src: Blob | HTMLVideoElement): Promise<File> {
  let w: number, h: number, draw: (ctx: CanvasRenderingContext2D, w: number, h: number) => void;
  if (src instanceof HTMLVideoElement) {
    w = src.videoWidth;
    h = src.videoHeight;
    draw = (ctx, cw, ch) => ctx.drawImage(src, 0, 0, cw, ch);
  } else {
    const bmp = await createImageBitmap(src); // applies the photo's EXIF orientation
    w = bmp.width;
    h = bmp.height;
    draw = (ctx, cw, ch) => ctx.drawImage(bmp, 0, 0, cw, ch);
  }
  const k = Math.min(1, MAX_SIDE / Math.max(w, h));
  const c = document.createElement("canvas");
  c.width = Math.round(w * k);
  c.height = Math.round(h * k);
  const ctx = c.getContext("2d")!;
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, c.width, c.height);
  draw(ctx, c.width, c.height);
  const blob: Blob = await new Promise((res, rej) => c.toBlob((b) => (b ? res(b) : rej(new Error("Could not encode the photo"))), "image/jpeg", 0.9));
  const stamp = new Date().toISOString().replace(/[-:]/g, "").replace("T", "-").slice(0, 15);
  return new File([blob], `camera-scan-${stamp}.jpg`, { type: "image/jpeg" });
}

export function Scanner({ manufacturerId, canScan }: { manufacturerId?: string; canScan: boolean }) {
  const qc = useQueryClient();
  const [phase, setPhase] = useState<Phase>("idle");
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [err, setErr] = useState<unknown>(null);
  const [stage, setStage] = useState<string>("");
  const [res, setRes] = useState<OcrResult | null>(null);
  const [size, setSize] = useState<{ w: number; h: number } | null>(null);
  const [hover, setHover] = useState<string | null>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const hasWebcam = typeof navigator !== "undefined" && !!navigator.mediaDevices?.getUserMedia;

  const stopCamera = () => {
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
  };
  useEffect(() => () => stopCamera(), []);
  useEffect(() => () => { if (preview) URL.revokeObjectURL(preview); }, [preview]);

  const accept = async (f: File) => {
    setErr(null);
    setRes(null);
    try {
      const jpg = await toJpeg(f);
      setFile(jpg);
      setPreview(URL.createObjectURL(jpg));
      setPhase("ready");
    } catch (e) {
      setErr(e);
      setPhase("error");
    }
  };

  const openCamera = async () => {
    setErr(null);
    try {
      const s = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment", width: { ideal: 1920 } }, audio: false });
      streamRef.current = s;
      setPhase("camera");
      setTimeout(() => {
        if (videoRef.current) {
          videoRef.current.srcObject = s;
          videoRef.current.play().catch(() => undefined);
        }
      }, 0);
    } catch {
      setErr("Camera access was refused or no camera is available. Choose a photo file instead.");
      setPhase("idle");
    }
  };

  const snap = async () => {
    if (!videoRef.current) return;
    const f = await toJpeg(videoRef.current);
    stopCamera();
    setFile(f);
    setPreview(URL.createObjectURL(f));
    setPhase("ready");
  };

  const scan = async () => {
    if (!file || !manufacturerId) return;
    setErr(null);
    setPhase("uploading");
    setStage("Uploading through the normal validation (type, size, pixels, EXIF stripped)");
    try {
      const up = await uploadFile(file, () => undefined).promise;
      const doc = up.items[0];
      qc.invalidateQueries({ queryKey: ["documents"] });
      setPhase("running");
      setStage(doc.duplicate ? "Same photo already stored; running the pipeline on it again" : "Running the pipeline: parse → local OCR → extraction");
      const run = await api<any>("/api/v1/pipelines", { method: "POST", headers: { "Idempotency-Key": idemKey() }, json: { document_ids: [doc.id], manufacturer_id: manufacturerId } });
      let p = await api<any>(`/api/v1/pipelines/${run.job_id}`);
      for (let i = 0; i < 120 && !p.finished_at; i++) {
        await new Promise((r) => setTimeout(r, 1000));
        p = await api<any>(`/api/v1/pipelines/${run.job_id}`);
        const cur = (p.stages as any[]).find((s) => s.status === "running");
        if (cur) setStage(`Pipeline stage: ${cur.stage}`);
      }
      if (!p.finished_at) throw new Error("The pipeline did not finish within two minutes. Check the Pipeline page.");
      const o = await api<OcrResult>(`/api/v1/documents/${doc.id}/ocr`);
      setRes(o);
      setPhase("done");
      qc.invalidateQueries();
    } catch (e) {
      setErr(e instanceof ApiError || e instanceof Error ? e : String(e));
      setPhase("error");
    }
  };

  const reset = () => {
    stopCamera();
    setPhase("idle");
    setFile(null);
    setPreview(null);
    setRes(null);
    setErr(null);
    setSize(null);
  };

  const fieldsByChunk = new Map<string, string[]>((res?.kept ?? []).map((l) => [l.chunk_id, l.fields]));

  return (
    <div className="panel p-4" data-testid="scanner">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-2 font-display font-semibold"><ScanLine className="h-4 w-4 text-ink" /> Scan a document with your camera</h2>
          <p className="mt-1 max-w-2xl text-xs text-ink-faint">The photo is resized to at most {MAX_SIDE} px in your browser, uploaded through the same validation as any file, and read by local OCR (rapidocr, on this server, no external service). Printed text only; lines under {Math.round((res?.min_confidence ?? 0.6) * 100)}% confidence are dropped, never guessed.</p>
        </div>
        {phase !== "idle" && <button className="btn-ghost !py-1 text-xs" onClick={reset}><X className="h-3.5 w-3.5" /> Start over</button>}
      </div>

      {!canScan && <p className="mt-3 text-xs text-amber">Scanning uploads a document and runs a pipeline, which needs the Analyst or Owner role.</p>}

      {phase === "idle" && canScan && (
        <div className="mt-4 flex flex-wrap gap-2">
          <button className="btn-primary" onClick={() => inputRef.current?.click()} data-testid="scan-take-photo"><Camera className="h-4 w-4" /> Take or choose a photo</button>
          {hasWebcam && <button className="btn-ghost" onClick={openCamera} data-testid="scan-webcam"><Video className="h-4 w-4" /> Use this device&apos;s camera</button>}
          <input ref={inputRef} type="file" accept="image/png,image/jpeg" capture="environment" className="hidden" data-testid="scan-input"
            onChange={(e) => { const f = e.target.files?.[0]; if (f) accept(f); e.target.value = ""; }} />
        </div>
      )}

      {phase === "camera" && (
        <div className="mt-4">
          <video ref={videoRef} playsInline muted className="max-h-[360px] w-full rounded-lg border border-line bg-black object-contain" />
          <div className="mt-2 flex gap-2">
            <button className="btn-primary" onClick={snap}><Camera className="h-4 w-4" /> Capture</button>
            <button className="btn-ghost" onClick={reset}>Cancel</button>
          </div>
        </div>
      )}

      {(phase === "ready" || phase === "uploading" || phase === "running" || (phase === "error" && preview)) && preview && (
        <div className="mt-4 grid gap-3 md:grid-cols-[minmax(0,1fr)_220px]">
          <div className="relative overflow-hidden rounded-[3px] border border-line bg-white">
            <img src={preview} alt="Captured page, before OCR" className="max-h-[360px] w-full object-contain" />
            {/* while OCR runs, a blue light band sweeps the sheet */}
            {(phase === "uploading" || phase === "running") && <div className="scan-band" aria-hidden data-testid="scan-band" />}
          </div>
          <div className="space-y-2 text-sm">
            <div className="mono text-ink-faint">{file?.name} · {file ? Math.round(file.size / 1024) : 0} KB</div>
            {phase === "ready" && <button className="btn-primary w-full" onClick={scan} disabled={!manufacturerId} data-testid="scan-run"><ImageUp className="h-4 w-4" /> Read with local OCR</button>}
            {(phase === "uploading" || phase === "running") && <div className="flex items-center gap-2 text-ink" role="status"><RefreshCw className="h-4 w-4 animate-spin" /> {stage}</div>}
            {!manufacturerId && <p className="text-xs text-amber">No manufacturer in this workspace yet.</p>}
          </div>
        </div>
      )}

      {err != null && <div className="mt-3"><ErrorBox error={err} onRetry={file ? scan : undefined} /></div>}

      {phase === "done" && res && (
        <div className="mt-4 space-y-4" data-testid="scan-result">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <StatusPill status="pass" label={`${res.kept.length} lines kept`} />
            <StatusPill status={res.dropped.length ? "needs_review" : "not_applicable"} label={`${res.dropped.length} dropped (low confidence)`} />
            <StatusPill status="corroborated" label={`${res.extracted.length} field${res.extracted.length === 1 ? "" : "s"} extracted`} />
          </div>
          <div className="grid gap-4 lg:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)]">
            <figure className="overflow-hidden rounded-lg border border-line bg-white">
              <div className="relative">
              <img src={res.document.file_url} alt={`Scanned page ${res.document.filename} with recognised lines outlined`} className="block w-full"
                onLoad={(e) => setSize({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })} />
              {size && (
                <svg viewBox={`0 0 ${size.w} ${size.h}`} className="absolute inset-0 h-full w-full" aria-hidden>
                  {res.dropped.map((d, i) => (
                    <rect key={`d${i}`} x={d.bbox[0]} y={d.bbox[1]} width={d.bbox[2] - d.bbox[0]} height={d.bbox[3] - d.bbox[1]} fill={alpha("amber", 0.1)} stroke={C.missing} strokeWidth={Math.max(1.5, size.w / 500)} strokeDasharray="6 4" />
                  ))}
                  {res.kept.filter((l) => l.bbox).map((l) => {
                    const used = (fieldsByChunk.get(l.chunk_id) ?? []).length > 0;
                    const b = l.bbox!;
                    return (
                      <rect key={l.chunk_id} x={b[0]} y={b[1]} width={b[2] - b[0]} height={b[3] - b[1]}
                        fill={used ? alpha("mint", 0.16) : alpha("evidence", 0.08)} stroke={used ? C.ready : C.evidence}
                        strokeWidth={Math.max(hover === l.chunk_id ? 3 : 1.5, size.w / (hover === l.chunk_id ? 250 : 500))} />
                    );
                  })}
                </svg>
              )}
              </div>
              <figcaption className="flex flex-wrap gap-3 border-t border-slate-200 bg-slate-50 px-3 py-1.5 text-[11px] text-slate-600">
                <span><span className="mr-1 inline-block h-2 w-3 border border-emerald-500 bg-emerald-200" />line used for a field</span>
                <span><span className="mr-1 inline-block h-2 w-3 border border-slate-600 bg-slate-100" />line kept</span>
                <span><span className="mr-1 inline-block h-2 w-3 border border-dashed border-red-500" />dropped, low confidence</span>
              </figcaption>
            </figure>
            <div className="min-w-0 space-y-3">
              <section>
                <div className="eyebrow mb-1">Fields extracted</div>
                {res.extracted.length === 0 ? (
                  <p className="rounded-lg border border-amber/40 bg-amber/10 p-2 text-xs text-ink-dim">No field was extracted. Fields come only from &ldquo;Label: value&rdquo; lines, and only when a SKU (for example F-300) appears in the photo, so the value can be attached to a product. Nothing is guessed.</p>
                ) : (
                  <ul className="divide-y divide-line rounded-lg border border-line">
                    {res.extracted.map((x) => (
                      <li key={x.candidate_id} className="flex flex-wrap items-baseline gap-2 px-3 py-1.5 text-[12.5px]" onMouseEnter={() => setHover(x.chunk_id)} onMouseLeave={() => setHover(null)}>
                        <span className="mono text-ink">{x.sku}</span>
                        <span className="mono text-ink">{x.field_path}</span>
                        <span className="text-ink-dim">{x.value}</span>
                        <Link to={`/products/${x.product_id}?field=${x.field_path}`} className="ml-auto text-xs text-ink hover:underline">Review →</Link>
                      </li>
                    ))}
                  </ul>
                )}
              </section>
              <section>
                <div className="eyebrow mb-1">Recognised lines ({res.kept.length})</div>
                <ul className="max-h-48 space-y-0.5 overflow-y-auto text-[12px]">
                  {res.kept.map((l) => (
                    <li key={l.chunk_id} className="flex gap-2" onMouseEnter={() => setHover(l.chunk_id)} onMouseLeave={() => setHover(null)}>
                      <span className="mono w-10 shrink-0 text-right text-ink-faint">{l.confidence != null ? `${Math.round(l.confidence * 100)}%` : "—"}</span>
                      <span className={l.fields.length ? "text-mint" : "text-ink-dim"}>{l.text}</span>
                      {l.fields.length > 0 && <span className="mono text-[10.5px] text-mint">→ {l.fields.join(", ")}</span>}
                    </li>
                  ))}
                </ul>
              </section>
              {res.dropped.length > 0 && (
                <section>
                  <div className="eyebrow mb-1">Dropped ({res.dropped.length})</div>
                  <ul className="max-h-32 space-y-0.5 overflow-y-auto text-[12px]">
                    {res.dropped.map((d, i) => (
                      <li key={i} className="flex gap-2 text-ink-faint">
                        <span className="mono w-10 shrink-0 text-right text-amber">{Math.round(d.confidence * 100)}%</span>
                        <span className="line-through">{d.text || "(empty)"}</span>
                        <span className="mono text-[10.5px]">{d.reason}</span>
                      </li>
                    ))}
                  </ul>
                </section>
              )}
              <p className="text-[11px] text-ink-faint">{res.note} Extracted values join that product as new candidates with this photo as evidence; if they disagree with other sources, the field becomes a conflict for a reviewer.</p>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
