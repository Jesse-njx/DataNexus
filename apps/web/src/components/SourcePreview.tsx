import { useEffect, useRef, useState } from "react";
import { C, alpha } from "../lib/theme";
import { useQuery } from "@tanstack/react-query";
import { api } from "../lib/api";
import { withBase } from "../lib/basePath";
import type { Anchor } from "../lib/types";
import { ErrorBox, Spinner } from "./ui";

export interface Focus {
  documentId: string;
  chunkId?: string;
  anchor?: Anchor | null;
  quote?: string;
}

/** PDF.js page render with the evidence line's bbox highlighted (coordinates come from pdfplumber, top-left origin). */
function PdfView({ url, page, bbox, pageCount }: { url: string; page: number; bbox?: number[] | null; pageCount: number }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(1);
  const [size, setSize] = useState<{ w: number; h: number } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [current, setCurrent] = useState(page);
  useEffect(() => setCurrent(page), [page]);

  useEffect(() => {
    let cancelled = false;
    let task: any = null;
    let doc: any = null;
    (async () => {
      try {
        const pdfjs = await import("pdfjs-dist");
        const workerUrl = (await import("pdfjs-dist/build/pdf.worker.min.mjs?url")).default;
        pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;
        // PDF.js fetches from its worker, which the base-path fetch patch does not reach: pass an absolute, prefixed URL.
        doc = await pdfjs.getDocument({ url: new URL(withBase(url), window.location.href).href, isEvalSupported: false, enableXfa: false }).promise;
        const p = await doc.getPage(current);
        const base = p.getViewport({ scale: 1 });
        const width = wrapRef.current?.clientWidth ?? 600;
        const s = Math.min(2, width / base.width);
        const vp = p.getViewport({ scale: s });
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        const c = canvasRef.current;
        if (!c || cancelled) return;
        c.width = Math.floor(vp.width * dpr);
        c.height = Math.floor(vp.height * dpr);
        c.style.width = `${vp.width}px`;
        c.style.height = `${vp.height}px`;
        const ctx = c.getContext("2d")!;
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        task = p.render({ canvasContext: ctx, viewport: vp });
        await task.promise;
        if (!cancelled) {
          setScale(s);
          setSize({ w: vp.width, h: vp.height });
        }
      } catch (e: any) {
        if (!cancelled && e?.name !== "RenderingCancelledException") setErr("PDF could not be rendered.");
      }
    })();
    return () => {
      cancelled = true;
      task?.cancel?.();
      doc?.destroy?.();
    };
  }, [url, current]);

  return (
    <div>
      <div className="mb-2 flex items-center justify-between text-xs text-ink-faint">
        <span className="mono">PDF.js · page {current} / {pageCount}</span>
        <span className="flex gap-1">
          {Array.from({ length: pageCount }, (_, i) => i + 1).map((n) => (
            <button key={n} className={`mono rounded px-2 py-0.5 ${n === current ? "bg-steel text-ink" : "hover:bg-steel"}`} onClick={() => setCurrent(n)} aria-label={`Show page ${n}`}>{n}</button>
          ))}
        </span>
      </div>
      {err && <ErrorBox error={err} />}
      <div ref={wrapRef} className="relative overflow-hidden rounded-lg border border-line bg-white">
        <canvas ref={canvasRef} aria-label={`PDF page ${current}`} />
        {bbox && size && current === page && (
          <div className="pointer-events-none absolute rounded-sm" data-testid="pdf-highlight"
            style={{ left: bbox[0] * scale - 3, top: bbox[1] * scale - 3, width: (bbox[2] - bbox[0]) * scale + 6, height: (bbox[3] - bbox[1]) * scale + 6, background: alpha("evidence", 0.2), boxShadow: `0 0 0 2px ${C.evidence}` }} />
        )}
      </div>
    </div>
  );
}

function ImageView({ url, filename, chunks, focusChunk, ocr }: { url: string; filename: string; chunks: any[]; focusChunk?: string | null; ocr: string }) {
  const [nat, setNat] = useState<{ w: number; h: number; cw: number } | null>(null);
  const lines = chunks.filter((c) => c.column === "ocr");
  const s = nat ? nat.cw / nat.w : 1;
  return (
    <div>
      <div className="relative">
        <img src={url} alt={filename} className="w-full rounded-lg border border-line"
          onLoad={(e) => { const im = e.currentTarget; setNat({ w: im.naturalWidth, h: im.naturalHeight, cw: im.clientWidth }); }} />
        {nat && lines.map((c) => c.bbox && (
          <div key={c.id} className="pointer-events-none absolute rounded-sm" data-testid={c.id === focusChunk ? "image-ocr-highlight" : undefined}
            style={{ left: c.bbox[0] * s - 2, top: c.bbox[1] * s - 2, width: (c.bbox[2] - c.bbox[0]) * s + 4, height: (c.bbox[3] - c.bbox[1]) * s + 4,
              boxShadow: c.id === focusChunk ? `0 0 0 2px ${C.evidence}` : `0 0 0 1px ${alpha("linework", 0.5)}`, background: c.id === focusChunk ? alpha("evidence", 0.2) : undefined }} />
        ))}
      </div>
      {lines.length > 0 ? (
        <div className="mt-2 space-y-1 text-xs">
          <div className="eyebrow">Text read by local OCR ({lines.length} line{lines.length === 1 ? "" : "s"})</div>
          {lines.map((c) => (
            <div key={c.id} className={`mono rounded px-1.5 py-0.5 ${c.id === focusChunk ? "evidence-mark" : "text-ink-dim"}`}>{c.text}</div>
          ))}
        </div>
      ) : (
        <p className="mt-2 text-xs text-ink-faint">{ocr === "not run" ? "OCR has not run on this image yet (run the pipeline); it is linked to its product by filename." : "No text found in this image."}</p>
      )}
    </div>
  );
}

export function SourcePreview({ focus }: { focus: Focus | null }) {
  const q = useQuery({ queryKey: ["preview", focus?.documentId], queryFn: () => api<any>(`/api/v1/documents/${focus!.documentId}/preview`), enabled: !!focus?.documentId });
  const activeRef = useRef<HTMLElement | null>(null);
  useEffect(() => {
    // scroll only the nearest scrollable container, never the window (keeps the page header in place)
    const el = activeRef.current;
    if (!el) return;
    let box: HTMLElement | null = el.parentElement;
    while (box && !(box.scrollHeight > box.clientHeight && /(auto|scroll)/.test(getComputedStyle(box).overflowY))) box = box.parentElement;
    if (!box) return;
    const top = el.getBoundingClientRect().top - box.getBoundingClientRect().top + box.scrollTop - box.clientHeight / 2 + el.clientHeight / 2;
    box.scrollTo({ top: Math.max(0, top), behavior: "smooth" });
  }, [focus?.chunkId, q.data]);

  if (!focus) return <div className="p-6 text-sm text-ink-faint">Select a field to see its source.</div>;
  if (q.isLoading) return <div className="p-6"><Spinner label="Loading source" /></div>;
  if (q.error) return <div className="p-4"><ErrorBox error={q.error} onRetry={() => q.refetch()} /></div>;
  const d = q.data;
  const a = focus.anchor ?? {};

  return (
    <div className="p-3">
      <div className="mb-2 flex flex-wrap items-center gap-2 text-xs">
        <span className="font-medium text-ink">{d.filename}</span>
        <span className="mono text-ink-faint">{d.kind.toUpperCase()} · sha256 {d.sha256.slice(0, 10)}…</span>
      </div>
      {d.type === "pdf" && <PdfView url={d.file_url} page={a.page ?? 1} bbox={a.bbox} pageCount={d.page_count ?? 1} />}
      {d.type === "table" && (
        <div className="max-h-[520px] overflow-auto rounded-lg border border-line">
          <table className="w-full border-collapse text-[12.5px]">
            <thead className="sticky top-0 bg-steel">
              <tr>
                <th className="mono px-2 py-1.5 text-left text-ink-faint">row</th>
                {d.columns.map((c: string) => (
                  <th key={c} className={`mono px-2 py-1.5 text-left ${c === a.column ? "text-evidence" : "text-ink-dim"}`}>{c}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {d.rows.map((r: any) => {
                const active = r.row === a.row;
                return (
                  <tr key={r.row} ref={active ? (el) => { activeRef.current = el; } : undefined} className={active ? "bg-evidence/15" : "odd:bg-obsidian/40"} data-testid={active ? "csv-active-row" : undefined}>
                    <td className="mono px-2 py-1.5 text-ink-faint">{r.row}</td>
                    {d.columns.map((c: string) => {
                      const cell = r.cells[c];
                      const hit = cell && cell.chunk_id === focus.chunkId;
                      return <td key={c} className={`px-2 py-1.5 ${hit ? "evidence-mark" : ""}`}>{cell?.text ?? <span className="text-ink-faint">∅</span>}</td>;
                    })}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {d.type === "text" && (
        <div className="max-h-[560px] space-y-1 overflow-auto rounded-lg border border-line bg-obsidian/60 p-3 text-[13px]">
          <div className="mono mb-2 text-[10.5px] text-ink-faint">Sanitised text rendering (scripts and hidden elements removed; raw HTML is never executed)</div>
          {d.chunks.map((c: any) => {
            const hit = c.id === focus.chunkId;
            const big = c.column && /^h[1-3]$/.test(c.column);
            return (
              <div key={c.id} ref={hit ? (el) => { activeRef.current = el; } : undefined} className={`rounded px-1.5 py-0.5 ${big ? "mt-2 font-display text-[15px] text-ink" : "text-ink-dim"} ${hit ? "evidence-mark" : ""}`} data-testid={hit ? "html-active-chunk" : undefined}>
                {c.column === "dt" ? <span className="mono text-[11px] uppercase text-ink-faint">{c.text}</span> : c.text}
              </div>
            );
          })}
        </div>
      )}
      {d.type === "image" && <ImageView url={d.file_url} filename={d.filename} chunks={d.chunks} focusChunk={focus.chunkId} ocr={d.ocr} />}
      {a.column === "ocr" && (
        <p className="mt-2 text-xs text-amber" data-testid="ocr-note">Read by local OCR (rapidocr-onnxruntime) from a scanned image — compare the highlighted line with the scan before confirming.</p>
      )}
      {a && (a.selector || a.row != null || a.page) && (
        <div className="mono mt-2 break-all text-[10.5px] text-ink-faint">anchor: {a.page ? `page ${a.page} · ` : ""}{a.row != null ? `row ${a.row} · column ${a.column} · ` : ""}{a.selector}</div>
      )}
    </div>
  );
}
