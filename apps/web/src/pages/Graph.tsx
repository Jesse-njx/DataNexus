import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { Background, Controls, Position, ReactFlow, type Edge, type Node } from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { Hand, Search } from "lucide-react";
import { api } from "../lib/api";
import type { ProductSummary } from "../lib/types";
import { Empty, ErrorBox, Spinner, StatusPill } from "../components/ui";
import { Graph3D, nodeTarget, type G3Edge, type G3Node, type Graph3DHandle } from "../components/Graph3D";
import { gestureSupported, startGestures } from "../lib/gesture";
import { withBase } from "../lib/basePath";

interface GNode { id: string; type: string; label: string; sublabel?: string | null; status?: string; ref?: string; field_path?: string; product_id?: string }
interface GEdge { id: string; source: string; target: string; type: string; field_path?: string; product_id?: string }

// Blueprint linework: structure is white / pale cyan; red is the reviewer's pencil (conflicts), amber is missing.
export const NODE_COLORS: Record<string, string> = {
  product: "#F1F7FF",
  source: "#B4CBE6",
  evidence: "#CFEAFF",
  field: "#A9E4FF",
  supplier: "#B4CBE6",
  issue: "#FF4D3D",
};
const LEGEND: [string, string][] = [["product", "#F1F7FF"], ["field", "#A9E4FF"], ["evidence", "#CFEAFF"], ["document", "#B4CBE6"], ["conflict", "#FF4D3D"], ["missing", "#F2B441"]];
const EDGE_STYLE: Record<string, { stroke: string; dash?: string; width: number }> = {
  extracted_from: { stroke: "#B4CBE6", width: 1 },
  supports: { stroke: "#CFEAFF", width: 1.3 },
  contradicts: { stroke: "#FF4D3D", dash: "9 5", width: 2.4 },
  belongs_to: { stroke: "#F1F7FF", width: 1 },
  suggested_by: { stroke: "#B4CBE6", dash: "2 3", width: 1 },
};

const FIELD_TYPES = new Set(["field", "material", "dimensions", "origin"]);
function column(n: GNode, focused: boolean): number {
  if (n.type === "supplier" || n.type === "tariff") return 0;
  if (n.type === "product") return 1;
  if (!focused) return n.type === "issue" ? 2 : 3; // overview: supplier · product · issues · documents
  if (FIELD_TYPES.has(n.type)) return 2;
  if (n.type === "issue" || n.type === "evidence") return 3;
  return 4; // source documents
}

/** Deterministic column layout: columns by node type, rows ordered by the barycenter of neighbours in earlier columns. */
export function layout(nodes: GNode[], edges: GEdge[], focused: boolean) {
  const COL_W = focused ? 250 : 300;
  const ROW_H = focused ? 66 : 84;
  const nbrs = new Map<string, string[]>();
  edges.forEach((e) => {
    nbrs.set(e.source, [...(nbrs.get(e.source) ?? []), e.target]);
    nbrs.set(e.target, [...(nbrs.get(e.target) ?? []), e.source]);
  });
  const cols = new Map<number, GNode[]>();
  nodes.forEach((n) => {
    const c = column(n, focused);
    cols.set(c, [...(cols.get(c) ?? []), n]);
  });
  const y = new Map<string, number>();
  const order = [...cols.keys()].sort((a, b) => a - b);
  for (let pass = 0; pass < 2; pass++) {
    for (const c of order) {
      const list = cols.get(c)!;
      const bary = (n: GNode) => {
        const ys = (nbrs.get(n.id) ?? []).map((m) => y.get(m)).filter((v): v is number => v != null);
        return ys.length ? ys.reduce((a, b) => a + b, 0) / ys.length : 0;
      };
      const sorted = pass === 0 && c <= 1 ? list : [...list].map((n, i) => ({ n, k: bary(n), i })).sort((a, b) => a.k - b.k || a.i - b.i).map((x) => x.n);
      cols.set(c, sorted);
      sorted.forEach((n, i) => y.set(n.id, (i - (sorted.length - 1) / 2) * ROW_H));
    }
  }
  return nodes.map((n) => ({ ...n, x: column(n, focused) * COL_W, y: y.get(n.id) ?? 0 }));
}

export default function Graph() {
  const [params, setParams] = useSearchParams();
  const productId = params.get("product");
  const view3d = params.get("view") === "3d";
  const nav = useNavigate();
  const [search, setSearch] = useState("");
  const [docFilter, setDocFilter] = useState("");
  const [sel, setSel] = useState<GNode | null>(null);
  const [allEvidence, setAllEvidence] = useState(false);
  const prodsQ = useQuery({ queryKey: ["products"], queryFn: () => api<{ items: ProductSummary[] }>("/api/v1/products?limit=100") });
  const gQ = useQuery({
    queryKey: ["graph", productId, docFilter, allEvidence],
    queryFn: () => api<{ nodes: GNode[]; edges: GEdge[]; truncated: boolean }>(productId ? `/api/v1/products/${productId}/graph${allEvidence ? "?expand=all" : ""}` : `/api/v1/graph${docFilter ? `?document_id=${docFilter}` : ""}`),
  });
  const fullQ = useQuery({ queryKey: ["graph-full"], queryFn: () => api<{ nodes: G3Node[]; edges: G3Edge[] }>("/api/v1/graph/full"), enabled: view3d });
  const data = gQ.data;
  const laid = useMemo(() => (data ? layout(data.nodes, data.edges, !!productId) : []), [data, productId]);
  const docs = (data?.nodes ?? []).filter((n) => n.type === "source");
  const term = search.trim().toLowerCase();

  const rfNodes: Node[] = laid.map((n) => {
    const c = n.status === "missing" ? "#F2B441" : NODE_COLORS[n.type] ?? "#A9E4FF";
    const match = !term || `${n.label} ${n.sublabel ?? ""}`.toLowerCase().includes(term);
    const conflict = n.status === "conflict";
    return {
      id: n.id,
      position: { x: n.x, y: n.y },
      sourcePosition: Position.Right,
      targetPosition: Position.Left,
      data: {
        label: (
          <div className="text-left">
            <div className="mono flex items-center gap-1.5 text-[9.5px] uppercase tracking-wider" style={{ color: c }}>
              <span className="inline-block h-1.5 w-1.5 rounded-full" style={{ background: c }} />{n.type}
            </div>
            <div className="truncate text-[12px] font-medium text-ink">{n.label}</div>
            {n.sublabel && <div className={`truncate text-[10.5px] ${conflict ? "text-danger" : "text-ink-faint"}`}>{n.sublabel}</div>}
          </div>
        ),
      },
      style: {
        width: n.type === "product" ? 190 : 170,
        background: n.type === "product" ? "#0E3764" : "#0A2A4D",
        border: `${n.type === "product" || sel?.id === n.id ? 1.5 : 1}px ${conflict ? "dashed" : "solid"} ${conflict ? "#FF4D3D" : sel?.id === n.id ? "#FFFFFF" : n.type === "product" ? c : "rgba(241,247,255,0.5)"}`,
        borderRadius: 0,
        padding: "6px 9px",
        opacity: match ? 1 : 0.25,
        color: "#F1F7FF",
      },
      draggable: true,
    };
  });
  const colOf = useMemo(() => new Map(laid.map((n) => [n.id, n.x])), [laid]);
  const rfEdges: Edge[] = (data?.edges ?? []).map((e) => {
    const st = EDGE_STYLE[e.type] ?? EDGE_STYLE.extracted_from;
    // draw every edge left -> right so lines never loop back; direction/meaning is in the type + relationships list
    const flip = (colOf.get(e.source) ?? 0) > (colOf.get(e.target) ?? 0);
    const same = (colOf.get(e.source) ?? 0) === (colOf.get(e.target) ?? 0);
    return {
      id: e.id,
      source: flip ? e.target : e.source,
      target: flip ? e.source : e.target,
      type: same ? "default" : "smoothstep",
      label: e.type === "contradicts" ? "contradicts" : undefined,
      labelStyle: { fill: "#FF4D3D", fontSize: 10, fontFamily: "IBM Plex Mono" },
      labelBgStyle: { fill: "#071E38" },
      labelBgPadding: [4, 2] as [number, number],
      style: { stroke: st.stroke, strokeWidth: st.width, strokeDasharray: st.dash, cursor: e.type === "contradicts" ? "pointer" : undefined },
      animated: false,
      // evidence<->evidence contradictions sit in one column; they are listed in the side panel instead of looping on canvas
      hidden: same,
      data: { ...e },
    };
  });

  // ---- gesture mode (opt-in): open palm orbits the graph, a pinch opens the node under the crosshair ----
  const g3 = useRef<Graph3DHandle>(null);
  const [gesture, setGesture] = useState(false);
  const [gestureErr, setGestureErr] = useState<string | null>(null);
  const session = useRef<{ stop: (reason?: string) => void } | null>(null);
  const open3d = useCallback((n: G3Node) => { const t = nodeTarget(n); if (t.route) nav(t.route); else if (t.href) window.open(t.href, "_blank", "noopener"); }, [nav]);
  const toggleGesture = async () => {
    if (session.current) { session.current.stop("button"); return; }
    setGestureErr(null);
    try {
      setGesture(true);
      g3.current?.hold(true);
      session.current = await startGestures({
        loadVision: () => import("@mediapipe/tasks-vision"),
        wasmUrl: withBase("/vendor/mediapipe/wasm"),
        modelUrl: withBase("/vendor/mediapipe/hand_landmarker.task"),
        privacy: "Camera processed locally — never uploaded.",
        legend: [["Open palm", "move to orbit the graph"], ["Pinch", "open the node under the crosshair"]],
        onFrame: (f) => {
          const h = f.hands[0];
          if (f.lost || !h) return; // hand lost: freeze, never jump
          if (h.open && !f.reacquired) g3.current?.rotateBy(h.dx * 3.2, h.dy * 2.2);
          g3.current?.pointAt(h.px, h.py);
          if (h.pinchStart) g3.current?.openPointed();
        },
        onStop: () => { session.current = null; setGesture(false); g3.current?.hold(false); },
      });
    } catch (e) {
      session.current = null;
      setGesture(false);
      g3.current?.hold(false);
      setGestureErr(e instanceof DOMException && e.name === "NotAllowedError" ? "Camera permission was declined; gesture mode stays off." : "Gesture mode could not start (no camera or model).");
    }
  };
  useEffect(() => () => session.current?.stop("leave"), []);
  useEffect(() => { if (!view3d) session.current?.stop("view"); }, [view3d]);

  const nodeById = useMemo(() => new Map((data?.nodes ?? []).map((n) => [n.id, n])), [data]);
  const openConflict = (fp?: string, pid?: string) => pid && nav(`/products/${pid}?field=${fp ?? ""}`);
  const relRows = (data?.edges ?? []).filter((e) => e.type === "contradicts" || (sel && (e.source === sel.id || e.target === sel.id)));

  return (
    <div className="mx-auto max-w-[1680px] px-4 py-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <div className="eyebrow">Step 3 · Product intelligence graph</div>
          <h1 className="h-display mt-1 text-3xl sm:text-4xl">Every value, traced to its source.</h1>
          <p className="mt-1 text-sm text-ink-dim">Built from database joins (products ⇄ candidates ⇄ evidence ⇄ documents). Click a red <span className="text-danger">contradicts</span> edge to review the conflict.</p>
        </div>
        <div className={`flex flex-wrap items-center gap-2 ${view3d ? "hidden" : ""}`}>
          <div className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-ink-faint" aria-hidden />
            <input className="input !pl-8" placeholder="Search nodes" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Search graph nodes" />
          </div>
          {!productId && (
            <select className="input !w-auto" value={docFilter} onChange={(e) => setDocFilter(e.target.value)} aria-label="Filter by document">
              <option value="">All documents</option>
              {docs.map((d) => <option key={d.id} value={d.ref}>{d.label}</option>)}
            </select>
          )}
        </div>
      </div>

      {/* the view toggle sits in its own row above everything it switches, so nothing can cover it */}
      <div className="relative z-10 mt-4 flex flex-wrap items-center gap-2">
        <div className="flex border border-ink/60" role="tablist" aria-label="Graph view">
          <button role="tab" aria-selected={!view3d} className={`px-4 py-1.5 font-mono text-[12px] uppercase tracking-wider ${!view3d ? "bg-ink text-obsidian" : "text-ink-dim hover:text-ink"}`} onClick={() => setParams(productId ? { product: productId } : {})}>2D review graph</button>
          <button role="tab" aria-selected={view3d} className={`border-l border-ink/60 px-4 py-1.5 font-mono text-[12px] uppercase tracking-wider ${view3d ? "bg-ink text-obsidian" : "text-ink-dim hover:text-ink"}`} onClick={() => setParams({ view: "3d" })} data-testid="graph-3d-tab">3D overview</button>
        </div>
        {view3d && gestureSupported() && (
          <button className={`btn !py-1.5 border ${gesture ? "border-ink bg-ink text-obsidian" : "border-ink/40 text-ink hover:border-ink"}`} onClick={toggleGesture} aria-pressed={gesture} data-testid="gesture-toggle" title="Opt-in: uses your camera in the browser only">
            <Hand className="h-4 w-4" /> {gesture ? "Gesture mode on · Esc to exit" : "Gesture mode"}
          </button>
        )}
        {gestureErr && <span className="text-xs text-amber">{gestureErr}</span>}
      </div>
      {view3d ? (
        <section className="panel mt-4 overflow-hidden" aria-label="3D graph canvas">
          <div className="panel-head">
            <h2 className="callout !text-ink">Fig. 03 — Product graph · isometric</h2>
            <span className="callout cursor-help border border-ink/40 px-1.5" tabIndex={0} title="All products with their fields and source documents. White leader lines are evidence links (field → document holding the quote); red dashed pencil strokes and rings are conflicts; amber hatching is a missing required field. Drag to rotate. Click a product or field to open its review page, or a document to open the stored file. Rendered in SVG with a 3D force layout and perspective projection (no WebGL needed).">Notes</span>
          </div>
          {fullQ.isLoading && <div className="p-6"><Spinner /></div>}
          {fullQ.error && <div className="p-6"><ErrorBox error={fullQ.error} onRetry={() => fullQ.refetch()} /></div>}
          {fullQ.data && fullQ.data.nodes.length === 0 && <div className="p-6"><Empty title="No products yet">Load the demo dataset on the Ingest page and run the pipeline.</Empty></div>}
          {fullQ.data && fullQ.data.nodes.length > 0 && (
            <Graph3D ref={g3} nodes={fullQ.data.nodes} edges={fullQ.data.edges} height={640} onOpen={open3d} />
          )}
        </section>
      ) : (<>
      <div className="mt-4 flex flex-wrap gap-2" role="tablist" aria-label="Focus product">
        <button role="tab" aria-selected={!productId} className={`border px-3 py-1 text-sm ${!productId ? "border-ink bg-ink/10" : "border-line text-ink-dim hover:text-ink"}`} onClick={() => { setParams({}); setSel(null); }}>All products</button>
        {(prodsQ.data?.items ?? []).map((p) => (
          <button key={p.id} role="tab" aria-selected={productId === p.id} onClick={() => { setParams({ product: p.id }); setSel(null); }}
            className={`flex items-center gap-2 border px-3 py-1 text-sm ${productId === p.id ? "border-ink bg-ink/10" : "border-line text-ink-dim hover:text-ink"}`}>
            <span className="mono">{p.sku}</span>
            {p.field_counts.conflict > 0 && <span className="h-1.5 w-1.5 rounded-full bg-danger" aria-label="has conflicts" />}
          </button>
        ))}
        {productId && (
          <label className="ml-auto flex items-center gap-2 self-center text-xs text-ink-dim">
            <input type="checkbox" checked={allEvidence} onChange={(e) => setAllEvidence(e.target.checked)} />
            Show evidence for every field (default: conflicting fields only)
          </label>
        )}
      </div>

      <div className="mt-4 grid gap-4 xl:grid-cols-[minmax(0,1fr)_340px]">
        <section className="panel relative h-[620px] overflow-hidden" aria-label="Graph canvas">
          {gQ.isLoading && <div className="p-6"><Spinner /></div>}
          {gQ.error && <div className="p-6"><ErrorBox error={gQ.error} onRetry={() => gQ.refetch()} /></div>}
          {data && data.nodes.length === 0 && <div className="p-6"><Empty title="No products yet">Load the demo dataset on the Ingest page and run the pipeline.</Empty></div>}
          {data && data.nodes.length > 0 && (
            <ReactFlow nodes={rfNodes} edges={rfEdges} fitView minZoom={0.2} proOptions={{ hideAttribution: true }}
              onNodeClick={(_, n) => {
                const g = nodeById.get(n.id) ?? null;
                setSel(g);
                if (g?.type === "issue") openConflict(g.field_path, g.ref);
              }}
              onEdgeClick={(_, e) => {
                const d = e.data as unknown as GEdge;
                if (d.type === "contradicts") {
                  const pid = d.product_id ?? nodeById.get(d.source)?.ref;
                  openConflict(d.field_path, pid);
                }
              }}>
              <Background color="#5E86B5" gap={25} />
              <Controls showInteractive={false} />
            </ReactFlow>
          )}
          <div className="pointer-events-none absolute bottom-3 left-14 flex flex-wrap gap-2 border border-ink/40 bg-obsidian/90 px-3 py-2">
            {LEGEND.map(([k, c]) => (
              <span key={k} className="mono flex items-center gap-1 text-[10px] text-ink-dim"><span className="h-2 w-2 rounded-full" style={{ background: c }} />{k}</span>
            ))}
          </div>
        </section>

        <aside className="space-y-4">
          <section className="panel p-4" aria-label="Selected node">
            <div className="eyebrow">Selected node</div>
            {sel ? (
              <div className="mt-2 space-y-2 text-sm">
                <div className="font-display text-lg">{sel.label}</div>
                <div className="mono text-ink-faint">{sel.type}{sel.field_path ? ` · ${sel.field_path}` : ""}</div>
                {sel.sublabel && <div className="text-ink-dim">{sel.sublabel}</div>}
                {sel.status && <StatusPill status={sel.status} />}
                {(sel.type === "product" || sel.field_path) && sel.ref && (
                  <button className="btn-primary mt-2 w-full" onClick={() => nav(`/products/${sel.type === "evidence" ? sel.product_id : sel.ref}${sel.field_path ? `?field=${sel.field_path}` : ""}`)}>Open evidence review</button>
                )}
              </div>
            ) : (
              <p className="mt-2 text-sm text-ink-faint">Select a node to see its context and relationships.</p>
            )}
          </section>
          <section className="panel" aria-label="Relationships list">
            <div className="panel-head"><h2 className="font-display text-sm font-semibold">{sel ? "Relationships" : "Conflicts (contradicts edges)"}</h2><span className="mono text-ink-faint">{relRows.length}</span></div>
            <ul className="max-h-[400px] divide-y divide-line overflow-y-auto text-[12.5px]">
              {relRows.map((e) => {
                const a = nodeById.get(e.source);
                const b = nodeById.get(e.target);
                return (
                  <li key={e.id} className="px-4 py-2">
                    <span className="text-ink-dim">{a?.label}</span>{" "}
                    <span className={`mono ${e.type === "contradicts" ? "text-danger" : "text-ink-faint"}`}>{e.type}</span>{" "}
                    <span className="text-ink-dim">{b?.label}</span>
                    {e.type === "contradicts" && (
                      <button className="ml-2 text-xs text-cyan hover:underline" onClick={() => openConflict(e.field_path, e.product_id ?? a?.ref)} data-testid={`review-${e.field_path}`}>Review →</button>
                    )}
                  </li>
                );
              })}
              {relRows.length === 0 && <li className="px-4 py-3 text-ink-faint">None.</li>}
            </ul>
          </section>
          {data?.truncated && <p className="text-xs text-amber">Showing the first products only; focus a product to load its subgraph.</p>}
          <p className="text-xs text-ink-faint">The 2D graph is the review interface. The 3D overview shows every product, field and document at once.</p>
        </aside>
      </div>
      </>)}
    </div>
  );
}
