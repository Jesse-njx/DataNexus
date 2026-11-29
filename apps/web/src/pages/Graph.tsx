import { useMemo, useState } from "react";
import { C } from "../lib/theme";
import { useNavigate, useSearchParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { Background, BaseEdge, Controls, Position, ReactFlow, type Edge, type EdgeProps, type Node } from "@xyflow/react";
import { wobblyPath } from "../lib/wobble";
import "@xyflow/react/dist/style.css";
import { Search } from "lucide-react";
import { api } from "../lib/api";
import type { ProductSummary } from "../lib/types";
import { Empty, ErrorBox, Spinner, StatusPill, TitleBlock } from "../components/ui";
import { Graph3D, G3Legend, nodeTarget, type G3Edge, type G3Node } from "../components/Graph3D";
import { InfoPopover } from "../components/motion";

interface GNode { id: string; type: string; label: string; sublabel?: string | null; status?: string; ref?: string; field_path?: string; product_id?: string }
interface GEdge { id: string; source: string; target: string; type: string; field_path?: string; product_id?: string }

/** Node types are neutral greys; saturated colour is reserved for status (issue = conflict/missing, evidence = blue). */
export const NODE_COLORS: Record<string, string> = {
  product: C.ink,
  source: C.inkDim,
  evidence: C.evidence,
  material: C.inkDim,
  dimensions: C.inkDim,
  origin: C.inkDim,
  supplier: C.inkDim,
  tariff: C.inkDim,
  issue: C.conflict,
  field: C.inkDim,
};
const EDGE_STYLE: Record<string, { stroke: string; dash?: string; width: number }> = {
  extracted_from: { stroke: C.evidence, width: 1.2 },
  supports: { stroke: C.evidence, width: 1.4 },
  contradicts: { stroke: C.conflict, dash: "6 4", width: 2.4 },
  belongs_to: { stroke: C.inkFaint, width: 1.2 },
  suggested_by: { stroke: C.inkFaint, dash: "2 3", width: 1.2 },
};

/** A "contradicts" edge, pencilled in by the reviewer: red, dashed, and not quite straight. */
function PencilEdge({ id, sourceX, sourceY, targetX, targetY, style, label, labelStyle, labelBgStyle, labelBgPadding }: EdgeProps) {
  return (
    <BaseEdge id={id} path={wobblyPath(sourceX, sourceY, targetX, targetY, 1.8)} style={{ ...style, strokeLinecap: "round" }} interactionWidth={18}
      label={label} labelX={(sourceX + targetX) / 2} labelY={(sourceY + targetY) / 2 - 11} labelStyle={labelStyle} labelBgStyle={labelBgStyle} labelBgPadding={labelBgPadding} />
  );
}
const edgeTypes = { pencil: PencilEdge };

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
/** The canvas frame is about 1.7 : 1. Rows are spaced so the laid-out graph has the same proportions and fills it. */
const FRAME_ASPECT = 1.7;
const NODE_W = 180, NODE_H = 56;

export function layout(nodes: GNode[], edges: GEdge[], focused: boolean) {
  const COL_W = focused ? 250 : 300;
  const colCount = new Map<number, number>();
  nodes.forEach((n) => colCount.set(column(n, focused), (colCount.get(column(n, focused)) ?? 0) + 1));
  const span = colCount.size ? Math.max(...colCount.keys()) - Math.min(...colCount.keys()) : 0;
  const tallest = Math.max(1, ...colCount.values());
  const width = span * COL_W + NODE_W;
  // row pitch that makes the bounding box match the frame; never tighter than the cards allow, never absurdly loose
  const ROW_H = tallest > 1 ? Math.max(NODE_H + 10, Math.min(150, (width / FRAME_ASPECT - NODE_H) / (tallest - 1))) : NODE_H + 10;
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
    const c = n.type === "issue" && n.status === "missing" ? C.missing : NODE_COLORS[n.type] ?? C.inkFaint;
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
        background: n.type === "product" ? C.wash : C.panel,
        border: `1px solid ${conflict ? C.conflict : sel?.id === n.id ? C.ink : n.type === "product" ? C.inkFaint : C.rule}`,
        borderRadius: 2,
        padding: "6px 9px",
        opacity: match ? 1 : 0.25,
        color: C.ink,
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
      type: e.type === "contradicts" ? "pencil" : same ? "default" : "smoothstep",
      label: e.type === "contradicts" ? "contradicts" : undefined,
      labelStyle: { fill: C.conflict, fontSize: 10, fontFamily: "IBM Plex Mono" },
      labelBgStyle: { fill: C.panel, fillOpacity: 1 },
      labelBgPadding: [5, 3] as [number, number],
      style: { stroke: st.stroke, strokeWidth: st.width, strokeDasharray: st.dash, cursor: e.type === "contradicts" ? "pointer" : undefined },
      animated: false,
      // evidence<->evidence contradictions sit in one column; they are listed in the side panel instead of looping on canvas
      hidden: same,
      data: { ...e },
    };
  });

  const nodeById = useMemo(() => new Map((data?.nodes ?? []).map((n) => [n.id, n])), [data]);
  const openConflict = (fp?: string, pid?: string) => pid && nav(`/products/${pid}?field=${fp ?? ""}`);
  const relRows = (data?.edges ?? []).filter((e) => e.type === "contradicts" || (sel && (e.source === sel.id || e.target === sel.id)));

  return (
    <div className="mx-auto max-w-[1680px] px-4 py-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <div className="eyebrow">Step 3 · Product intelligence graph</div>
          <h1 className="h-display mt-1 text-3xl sm:text-4xl">Every value, traced to its source.</h1>
          <p className="mt-1 flex items-center gap-1.5 text-sm text-ink-dim">Click a red <span className="text-danger">contradicts</span> edge to review the conflict.
            <InfoPopover label="How the graph is built" align="left">Built from database joins: products ⇄ candidates ⇄ evidence ⇄ documents. Nothing is drawn that is not a stored row.</InfoPopover>
          </p>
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

      {/* relative z-20 + the canvases below use `isolate`, so React Flow's internal z-indexes can never cover this toggle */}
      <div className="relative z-20 mt-4 inline-flex gap-1 rounded-lg border border-line bg-graphite p-1" role="tablist" aria-label="Graph view">
        <button role="tab" aria-selected={!view3d} className={`rounded-md px-3 py-1.5 text-sm transition-colors ${!view3d ? "bg-steel text-ink" : "text-ink-dim hover:text-ink"}`} onClick={() => setParams(productId ? { product: productId } : {})}>2D review graph</button>
        <button role="tab" aria-selected={view3d} className={`rounded-md px-3 py-1.5 text-sm transition-colors ${view3d ? "bg-steel text-ink" : "text-ink-dim hover:text-ink"}`} onClick={() => setParams({ view: "3d" })} data-testid="graph-3d-tab">3D overview</button>
      </div>
      {view3d ? (
        <section className="panel isolate relative mt-4 overflow-hidden" aria-label="3D graph canvas">
          <TitleBlock no="DN-03" sheet="2/2" />
          <div className="panel-head">
            <div className="flex items-center gap-2">
              <h2 className="font-display font-semibold">Evidence network · every product</h2>
              <InfoPopover label="How to read the 3D overview" align="left">
                All products with their fields and source documents. Blue lines are evidence links (field → document holding the quote); red dashed
                lines and red rings are conflicts; amber rings are missing required fields. It turns slowly on its own; drag to rotate. Click a product
                or field to open its review page, or a document to open the stored file. Rendered in SVG with a 3D force layout and perspective
                projection (no WebGL). The 2D graph remains the review interface.
              </InfoPopover>
            </div>
          </div>
          {fullQ.isLoading && <div className="p-6"><Spinner /></div>}
          {fullQ.error && <div className="p-6"><ErrorBox error={fullQ.error} onRetry={() => fullQ.refetch()} /></div>}
          {fullQ.data && fullQ.data.nodes.length === 0 && <div className="p-6"><Empty title="No products yet">Load the demo dataset on the Ingest page and run the pipeline.</Empty></div>}
          {fullQ.data && fullQ.data.nodes.length > 0 && (
            <Graph3D nodes={fullQ.data.nodes} edges={fullQ.data.edges} height={620}
              onOpen={(n) => { const t = nodeTarget(n); if (t.route) nav(t.route); else if (t.href) window.open(t.href, "_blank", "noopener"); }} />
          )}
          <G3Legend />
        </section>
      ) : (<>
      <div className="mt-4 flex flex-wrap gap-2" role="tablist" aria-label="Focus product">
        <button role="tab" aria-selected={!productId} className={`rounded-full border px-3 py-1 text-sm ${!productId ? "border-ink-dim bg-ink/10" : "border-line text-ink-dim hover:text-ink"}`} onClick={() => { setParams({}); setSel(null); }}>All products</button>
        {(prodsQ.data?.items ?? []).map((p) => (
          <button key={p.id} role="tab" aria-selected={productId === p.id} onClick={() => { setParams({ product: p.id }); setSel(null); }}
            className={`flex items-center gap-2 rounded-full border px-3 py-1 text-sm ${productId === p.id ? "border-ink-dim bg-ink/10" : "border-line text-ink-dim hover:text-ink"}`}>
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
        <section className="panel relative isolate h-[620px] overflow-hidden" aria-label="Graph canvas">
          {gQ.isLoading && <div className="p-6"><Spinner /></div>}
          {gQ.error && <div className="p-6"><ErrorBox error={gQ.error} onRetry={() => gQ.refetch()} /></div>}
          {data && data.nodes.length === 0 && <div className="p-6"><Empty title="No products yet">Load the demo dataset on the Ingest page and run the pipeline.</Empty></div>}
          {data && data.nodes.length > 0 && (
            <ReactFlow nodes={rfNodes} edges={rfEdges} edgeTypes={edgeTypes} fitView fitViewOptions={{ padding: 0.04 }} minZoom={0.2} proOptions={{ hideAttribution: true }}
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
              <Background color={C.rule} gap={20} />
              <Controls showInteractive={false} />
            </ReactFlow>
          )}
          <TitleBlock no="DN-03" />
          <div className="pointer-events-none absolute left-12 top-3 z-10 flex flex-wrap gap-x-3 gap-y-1 rounded-[3px] border border-line bg-graphite px-3 py-1.5">
            <span className="mono flex items-center gap-1.5 text-[10px] text-ink-dim"><span className="h-2 w-2 rounded-full bg-ink-dim" />node (type shown on card)</span>
            <span className="mono flex items-center gap-1.5 text-[10px] text-ink-dim"><span className="inline-block h-0.5 w-4 bg-evidence" />evidence</span>
            <span className="mono flex items-center gap-1.5 text-[10px] text-ink-dim"><span className="inline-block w-4 border-t-2 border-dashed border-danger" />contradicts</span>
            <span className="mono flex items-center gap-1.5 text-[10px] text-ink-dim"><span className="h-2 w-2 rounded-full bg-danger" />conflict</span>
            <span className="mono flex items-center gap-1.5 text-[10px] text-ink-dim"><span className="h-2 w-2 rounded-full bg-amber" />missing</span>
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
                      <button className="ml-2 text-xs text-ink hover:underline" onClick={() => openConflict(e.field_path, e.product_id ?? a?.ref)} data-testid={`review-${e.field_path}`}>Review →</button>
                    )}
                  </li>
                );
              })}
              {relRows.length === 0 && <li className="px-4 py-3 text-ink-faint">None.</li>}
            </ul>
          </section>
          {data?.truncated && <p className="text-xs text-amber">Showing the first products only; focus a product to load its subgraph.</p>}

        </aside>
      </div>
      </>)}
    </div>
  );
}
