import { useMemo, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { Background, Controls, Position, ReactFlow, type Edge, type Node } from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { Search } from "lucide-react";
import { api } from "../lib/api";
import type { ProductSummary } from "../lib/types";
import { Empty, ErrorBox, Spinner, StatusPill } from "../components/ui";
import { Graph3D, nodeTarget, type G3Edge, type G3Node } from "../components/Graph3D";

interface GNode { id: string; type: string; label: string; sublabel?: string | null; status?: string; ref?: string; field_path?: string; product_id?: string }
interface GEdge { id: string; source: string; target: string; type: string; field_path?: string; product_id?: string }

export const NODE_COLORS: Record<string, string> = {
  product: "#22D3EE",
  source: "#94A3B8",
  evidence: "#3B82F6",
  material: "#A78BFA",
  dimensions: "#34D399",
  origin: "#F59E0B",
  supplier: "#8B5CF6",
  tariff: "#F472B6",
  issue: "#F05252",
  field: "#64748B",
};
const EDGE_STYLE: Record<string, { stroke: string; dash?: string; width: number }> = {
  extracted_from: { stroke: "#475569", width: 1.2 },
  supports: { stroke: "#3B82F6", width: 1.4 },
  contradicts: { stroke: "#F05252", dash: "6 4", width: 2.4 },
  belongs_to: { stroke: "#8B5CF6", width: 1.2 },
  suggested_by: { stroke: "#F472B6", dash: "2 3", width: 1.2 },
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
    const c = NODE_COLORS[n.type] ?? "#64748B";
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
        background: n.type === "product" ? "#0F2A33" : "#141B24",
        border: `1px solid ${conflict ? "#F05252" : sel?.id === n.id ? "#22D3EE" : n.type === "product" ? c : "#263241"}`,
        borderRadius: 10,
        padding: "6px 9px",
        opacity: match ? 1 : 0.25,
        color: "#E6EDF5",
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
      labelStyle: { fill: "#F05252", fontSize: 10, fontFamily: "IBM Plex Mono" },
      labelBgStyle: { fill: "#0B0E14" },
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

      <div className="mt-4 flex flex-wrap gap-2" role="tablist" aria-label="Graph view">
        <button role="tab" aria-selected={!view3d} className={`rounded-md px-3 py-1 text-sm ${!view3d ? "bg-steel text-ink" : "text-ink-dim hover:text-ink"}`} onClick={() => setParams(productId ? { product: productId } : {})}>2D review graph</button>
        <button role="tab" aria-selected={view3d} className={`rounded-md px-3 py-1 text-sm ${view3d ? "bg-steel text-ink" : "text-ink-dim hover:text-ink"}`} onClick={() => setParams({ view: "3d" })} data-testid="graph-3d-tab">3D overview</button>
      </div>
      {view3d ? (
        <section className="panel mt-4 overflow-hidden" aria-label="3D graph canvas">
          <div className="panel-head">
            <div className="text-xs text-ink-dim">All products with their fields and source documents. Blue lines are evidence links (field → document holding the quote); red dashed lines and red rings are conflicts; amber rings are missing required fields. Drag to rotate. Click a product or field to open its review page, or a document to open the stored file.</div>
          </div>
          {fullQ.isLoading && <div className="p-6"><Spinner /></div>}
          {fullQ.error && <div className="p-6"><ErrorBox error={fullQ.error} onRetry={() => fullQ.refetch()} /></div>}
          {fullQ.data && fullQ.data.nodes.length === 0 && <div className="p-6"><Empty title="No products yet">Load the demo dataset on the Ingest page and run the pipeline.</Empty></div>}
          {fullQ.data && fullQ.data.nodes.length > 0 && (
            <Graph3D nodes={fullQ.data.nodes} edges={fullQ.data.edges} height={620}
              onOpen={(n) => { const t = nodeTarget(n); if (t.route) nav(t.route); else if (t.href) window.open(t.href, "_blank", "noopener"); }} />
          )}
          <p className="border-t border-line px-4 py-2 text-[11px] text-ink-faint">Rendered in SVG with a 3D force layout and perspective projection (no WebGL). The 2D graph remains the review interface.</p>
        </section>
      ) : (<>
      <div className="mt-4 flex flex-wrap gap-2" role="tablist" aria-label="Focus product">
        <button role="tab" aria-selected={!productId} className={`rounded-full border px-3 py-1 text-sm ${!productId ? "border-cyan bg-cyan/10" : "border-line text-ink-dim hover:text-ink"}`} onClick={() => { setParams({}); setSel(null); }}>All products</button>
        {(prodsQ.data?.items ?? []).map((p) => (
          <button key={p.id} role="tab" aria-selected={productId === p.id} onClick={() => { setParams({ product: p.id }); setSel(null); }}
            className={`flex items-center gap-2 rounded-full border px-3 py-1 text-sm ${productId === p.id ? "border-cyan bg-cyan/10" : "border-line text-ink-dim hover:text-ink"}`}>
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
              <Background color="#1C2530" gap={24} />
              <Controls showInteractive={false} />
            </ReactFlow>
          )}
          <div className="pointer-events-none absolute bottom-3 left-3 flex flex-wrap gap-2 rounded-lg border border-line bg-obsidian/90 px-3 py-2">
            {Object.entries(NODE_COLORS).map(([k, c]) => (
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
