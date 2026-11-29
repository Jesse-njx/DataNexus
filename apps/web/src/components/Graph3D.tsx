/**
 * A real 3D view of the product graph without WebGL: nodes get x/y/z positions from a deterministic 3D force
 * layout (repulsion + edge springs), are rotated and perspective-projected to SVG, and are drawn back-to-front
 * in blueprint linework. Nodes are drawing callouts, evidence links are white leader lines, conflicts are
 * red-pencil strokes. Drag to rotate; it turns slowly on its own and pauses on any interaction.
 */
import { forwardRef, useEffect, useImperativeHandle, useMemo, useRef, useState } from "react";

export interface G3Node { id: string; type: string; label: string; sublabel?: string | null; status?: string; ref?: string; field_path?: string; product_id?: string }
export interface G3Edge { id: string; source: string; target: string; type: string; field_path?: string; product_id?: string }
export interface Graph3DHandle {
  /** add to the view angle (gesture mode: palm movement) */
  rotateBy: (dyaw: number, dpitch: number) => void;
  /** point at the graph in 0..1 view coordinates; returns the nearest node that can be opened */
  pointAt: (nx: number, ny: number) => G3Node | null;
  /** open what pointAt last found */
  openPointed: () => G3Node | null;
  hold: (on: boolean) => void;
}

// Rationed colour: white and pale-cyan linework; red only for conflicts, amber only for missing fields.
export const G3_COLORS: Record<string, string> = {
  product: "#F1F7FF",
  source: "#B4CBE6",
  supplier: "#B4CBE6",
  material: "#A9E4FF",
  dimensions: "#A9E4FF",
  origin: "#A9E4FF",
  field: "#A9E4FF",
  issue: "#FF4D3D",
  evidence: "#CFEAFF",
  missing: "#F2B441",
};
const RADIUS: Record<string, number> = { product: 15, supplier: 11, source: 10, issue: 9, evidence: 5 };
const FIELD = new Set(["field", "material", "dimensions", "origin"]);
const PRIORITY: Record<string, number> = { product: 0, issue: 1, source: 2, supplier: 3 };

type V3 = [number, number, number];

function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return (h >>> 0) / 4294967295;
}

/** Deterministic 3D force layout: the same data always gives the same shape. */
export function layout3d(nodes: G3Node[], edges: G3Edge[], iterations = 260): Map<string, V3> {
  const pos = new Map<string, V3>();
  nodes.forEach((n) => {
    const a = hash(n.id) * Math.PI * 2;
    const b = Math.acos(2 * hash(n.id + "z") - 1);
    const r = n.type === "product" ? 40 : n.type === "source" ? 160 : 110;
    pos.set(n.id, [r * Math.sin(b) * Math.cos(a), r * Math.sin(b) * Math.sin(a), r * Math.cos(b)]);
  });
  const ids = nodes.map((n) => n.id);
  const links = edges.filter((e) => pos.has(e.source) && pos.has(e.target));
  for (let it = 0; it < iterations; it++) {
    const cool = 1 - it / iterations;
    const disp = new Map<string, V3>(ids.map((id) => [id, [0, 0, 0]]));
    for (let i = 0; i < ids.length; i++) {
      const pa = pos.get(ids[i])!;
      for (let j = i + 1; j < ids.length; j++) {
        const pb = pos.get(ids[j])!;
        const d: V3 = [pa[0] - pb[0], pa[1] - pb[1], pa[2] - pb[2]];
        const dist2 = Math.max(d[0] * d[0] + d[1] * d[1] + d[2] * d[2], 25);
        const f = 2600 / dist2;
        const da = disp.get(ids[i])!;
        const db = disp.get(ids[j])!;
        for (let k = 0; k < 3; k++) {
          da[k] += d[k] * f / Math.sqrt(dist2);
          db[k] -= d[k] * f / Math.sqrt(dist2);
        }
      }
    }
    for (const e of links) {
      const pa = pos.get(e.source)!;
      const pb = pos.get(e.target)!;
      const d: V3 = [pb[0] - pa[0], pb[1] - pa[1], pb[2] - pa[2]];
      const dist = Math.sqrt(d[0] * d[0] + d[1] * d[1] + d[2] * d[2]) || 1;
      const rest = e.type === "belongs_to" ? 48 : 80;
      const f = (dist - rest) * 0.06;
      const da = disp.get(e.source)!;
      const db = disp.get(e.target)!;
      for (let k = 0; k < 3; k++) {
        da[k] += (d[k] / dist) * f;
        db[k] -= (d[k] / dist) * f;
      }
    }
    for (const id of ids) {
      const p = pos.get(id)!;
      const d = disp.get(id)!;
      for (let k = 0; k < 3; k++) {
        p[k] += Math.max(-12, Math.min(12, d[k])) * cool - p[k] * 0.004; // capped step + gentle pull to the centre
      }
    }
  }
  // centre and scale so the graph fills the view whatever the node count
  const all = [...pos.values()];
  if (all.length) {
    const c = [0, 1, 2].map((k) => all.reduce((a, p) => a + p[k], 0) / all.length);
    const rmax = Math.max(1, ...all.map((p) => Math.hypot(p[0] - c[0], p[1] - c[1], p[2] - c[2])));
    const k = 230 / rmax;
    all.forEach((p) => {
      for (let i = 0; i < 3; i++) p[i] = (p[i] - c[i]) * k;
    });
  }
  return pos;
}

function rotate([x, y, z]: V3, yaw: number, pitch: number): V3 {
  const cy = Math.cos(yaw), sy = Math.sin(yaw), cp = Math.cos(pitch), sp = Math.sin(pitch);
  const x1 = x * cy + z * sy;
  const z1 = -x * sy + z * cy;
  const y1 = y * cp - z1 * sp;
  const z2 = y * sp + z1 * cp;
  return [x1, y1, z2];
}

export const Graph3D = forwardRef<Graph3DHandle, {
  nodes: G3Node[]; edges: G3Edge[]; onOpen: (n: G3Node) => void; height?: number; compact?: boolean;
}>(function Graph3D({ nodes, edges, onOpen, height = 420, compact = false }, ref) {
  const pos = useMemo(() => layout3d(nodes, edges), [nodes, edges]);
  const [angle, setAngle] = useState({ yaw: 0.6, pitch: -0.3 });
  const [hover, setHover] = useState<string | null>(null);
  const drag = useRef<{ x: number; y: number; yaw: number; pitch: number; moved: boolean } | null>(null);
  const [paused, setPaused] = useState(false);
  const [held, setHeld] = useState(false);
  const [cursor, setCursor] = useState<{ x: number; y: number } | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const [aspect, setAspect] = useState(1.6);
  const reduce = typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(() => { if (el.clientHeight) setAspect(Math.max(0.7, Math.min(2.6, el.clientWidth / el.clientHeight))); });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    if (reduce || paused || held) return;
    let raf = 0;
    let last = performance.now();
    const tick = (t: number) => {
      const dt = Math.min(64, t - last);
      last = t;
      if (!drag.current) setAngle((a) => ({ ...a, yaw: a.yaw + dt * 0.00009 }));
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [reduce, paused, held]);

  // zoom-to-fit: the view box follows the frame's aspect and the layout is stretched to fill it
  const H = 520, W = Math.round(H * aspect), F = 900, D = 900;
  const raw = nodes.map((n) => {
    const r = rotate(pos.get(n.id) ?? [0, 0, 0], angle.yaw, angle.pitch);
    const s = F / (D + r[2]);
    return { n, px: r[0] * s, py: r[1] * s, z: r[2], s };
  });
  const ext = (k: "px" | "py") => Math.max(40, ...raw.map((p) => Math.abs(p[k])));
  const sx = (W / 2 - (compact ? 60 : 150)) / ext("px"), sy = (H / 2 - 50) / ext("py");
  const projected = raw.map(({ n, px, py, z, s }) => ({ n, x: W / 2 + px * sx, y: H / 2 + py * sy, z, s }));
  const byId = new Map(projected.map((p) => [p.n.id, p]));
  const zs = projected.map((p) => p.z);
  const zMin = Math.min(...zs, 0), zMax = Math.max(...zs, 1);
  const depth = (z: number) => 1 - (z - zMin) / (zMax - zMin || 1); // 1 = nearest
  const order = [...projected].sort((a, b) => b.z - a.z);
  const neighbours = useMemo(() => {
    const m = new Map<string, Set<string>>();
    edges.forEach((e) => {
      m.set(e.source, (m.get(e.source) ?? new Set()).add(e.target));
      m.set(e.target, (m.get(e.target) ?? new Set()).add(e.source));
    });
    return m;
  }, [edges]);
  const focus = hover ? neighbours.get(hover) ?? new Set<string>() : null;
  const skuOf = useMemo(() => new Map(nodes.filter((n) => n.type === "product").map((n) => [n.ref, n.label])), [nodes]);
  const labelOf = (n: G3Node) => (n.type === "issue" && skuOf.get(n.ref) ? `${skuOf.get(n.ref)} · ${n.label}` : n.label);
  const clickable = (n: G3Node) => n.type !== "supplier" && !!n.ref;
  const radius = (n: G3Node, s: number) => (RADIUS[n.type] ?? 7) * s;

  // collision-free labels: place by priority (hovered, products, issues, near documents), skip any that would overlap
  const labels = new Map<string, { x: number; y: number; w: number; text: string; fs: number }>();
  {
    const placed: { x0: number; y0: number; x1: number; y1: number }[] = [];
    const cand = projected
      .filter(({ n, z }) => hover === n.id || n.type === "product" || n.type === "issue" || (!compact && (n.type === "source" || n.type === "supplier") && depth(z) > 0.3) || (!!focus && focus.has(n.id)))
      .sort((a, b) => (a.n.id === hover ? -1 : b.n.id === hover ? 1 : (PRIORITY[a.n.type] ?? 9) - (PRIORITY[b.n.type] ?? 9) || a.z - b.z));
    for (const { n, x, y, s } of cand) {
      const full = labelOf(n);
      const text = full.length > 30 ? full.slice(0, 29) + "…" : full;
      const fs = n.type === "product" ? 14 : 11.5;
      const w = text.length * fs * 0.62 + 6;
      const r = radius(n, s);
      for (const [dx, dy] of [[r + 14, -r - 8], [r + 14, r + 16], [-r - 14 - w, -r - 8], [-r - 14 - w, r + 16]]) {
        const lx = x + dx, ly = y + dy;
        const rect = { x0: lx - 3, y0: ly - fs - 2, x1: lx + w + 3, y1: ly + 5 };
        if (rect.x0 < 4 || rect.x1 > W - 4 || rect.y0 < 4 || rect.y1 > H - 4) continue;
        if (placed.some((p) => rect.x0 < p.x1 && rect.x1 > p.x0 && rect.y0 < p.y1 && rect.y1 > p.y0)) continue;
        placed.push(rect);
        labels.set(n.id, { x: lx, y: ly, w, text, fs });
        break;
      }
    }
  }

  const pointed = useRef<G3Node | null>(null);
  const latest = useRef({ projected, W, H });
  latest.current = { projected, W, H };
  useImperativeHandle(ref, () => ({
    rotateBy: (dyaw, dpitch) => setAngle((a) => ({ yaw: a.yaw + dyaw, pitch: Math.max(-1.3, Math.min(1.3, a.pitch + dpitch)) })),
    pointAt: (nx, ny) => {
      const { projected: pr, W: w, H: h } = latest.current;
      const x = nx * w, y = ny * h;
      setCursor({ x, y });
      let best: (typeof pr)[number] | null = null, bd = 90;
      for (const p of pr) {
        if (p.n.type === "supplier" || !p.n.ref) continue;
        const dd = Math.hypot(p.x - x, p.y - y);
        if (dd < bd) { bd = dd; best = p; }
      }
      pointed.current = best?.n ?? null;
      setHover(best?.n.id ?? null);
      return pointed.current;
    },
    openPointed: () => { if (pointed.current) onOpen(pointed.current); return pointed.current; },
    hold: (on) => { setHeld(on); if (!on) { setCursor(null); setHover(null); } },
  }), [onOpen]);

  const onDown = (e: React.PointerEvent) => {
    drag.current = { x: e.clientX, y: e.clientY, yaw: angle.yaw, pitch: angle.pitch, moved: false };
  };
  const onMove = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    const dx = e.clientX - d.x, dy = e.clientY - d.y;
    if (Math.abs(dx) + Math.abs(dy) > 4) {
      d.moved = true;
      try { (e.currentTarget as Element).setPointerCapture?.(e.pointerId); } catch { /* synthetic pointer */ }
    }
    setAngle({ yaw: d.yaw + dx * 0.008, pitch: Math.max(-1.3, Math.min(1.3, d.pitch + dy * 0.008)) });
  };
  const onUp = () => {
    setTimeout(() => (drag.current = null), 0);
  };
  // red pencil is drawn by hand: a conflict edge is a slightly wavering path, not a ruled line
  const wobble = (x1: number, y1: number, x2: number, y2: number, id: string) => {
    const len = Math.hypot(x2 - x1, y2 - y1) || 1, nx = -(y2 - y1) / len, ny = (x2 - x1) / len;
    const k = (hash(id) - 0.5) * 16, k2 = (hash(id + "b") - 0.5) * 16;
    return `M${x1} ${y1} C ${x1 + (x2 - x1) * 0.33 + nx * k} ${y1 + (y2 - y1) * 0.33 + ny * k}, ${x1 + (x2 - x1) * 0.66 + nx * k2} ${y1 + (y2 - y1) * 0.66 + ny * k2}, ${x2} ${y2}`;
  };

  return (
    <div ref={box} className="relative select-none" style={{ height }}>
      <svg viewBox={`0 0 ${W} ${H}`} className="h-full w-full touch-none" role="group" aria-label="3D product graph: drag to rotate, select a node to open it"
        onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerLeave={onUp} data-testid="graph-3d">
        {/* datum: centre lines of the drawing */}
        <g stroke="#F1F7FF" strokeWidth="0.6" opacity="0.22" strokeDasharray="18 4 3 4">
          <line x1={W / 2} y1="10" x2={W / 2} y2={H - 10} />
          <line x1="10" y1={H / 2} x2={W - 10} y2={H / 2} />
        </g>
        <ellipse cx={W / 2} cy={H / 2} rx={W * 0.44} ry={H * 0.42} fill="none" stroke="#F1F7FF" strokeWidth="0.6" opacity="0.14" />
        {edges.map((e) => {
          const a = byId.get(e.source), b = byId.get(e.target);
          if (!a || !b) return null;
          const lit = hover && (e.source === hover || e.target === hover);
          const conflict = e.type === "contradicts";
          const dd = (depth(a.z) + depth(b.z)) / 2;
          if (conflict) return <path key={e.id} d={wobble(a.x, a.y, b.x, b.y, e.id)} fill="none" stroke="#FF4D3D" strokeWidth={2.4} strokeDasharray="9 5" strokeLinecap="round" opacity={hover && !lit ? 0.25 : 0.95} />;
          return (
            <line key={e.id} x1={a.x} y1={a.y} x2={b.x} y2={b.y}
              stroke={e.type === "extracted_from" ? "#CFEAFF" : "#F1F7FF"}
              strokeWidth={lit ? 1.7 : e.type === "extracted_from" ? 1 : 0.8}
              opacity={hover ? (lit ? 0.95 : 0.07) : 0.16 + dd * 0.42} />
          );
        })}
        {order.map(({ n, x, y, z, s }) => {
          const c = G3_COLORS[n.type] ?? "#A9E4FF";
          const dd = depth(z);
          const r = radius(n, s);
          const conflict = n.status === "conflict" || n.type === "issue";
          const missing = n.status === "missing";
          const stroke = conflict ? "#FF4D3D" : missing ? "#F2B441" : c;
          const dim = focus && hover !== n.id && !focus.has(n.id);
          const can = clickable(n);
          const lab = labels.get(n.id);
          return (
            <g key={n.id} opacity={dim ? 0.15 : 0.4 + dd * 0.6}
              role={can ? "button" : undefined} tabIndex={can ? 0 : undefined}
              aria-label={can ? `${n.type} ${labelOf(n)}${n.status ? `, ${n.status}` : ""}: open` : undefined}
              style={{ cursor: can ? "pointer" : "default" }}
              onPointerEnter={() => { setHover(n.id); setPaused(true); }}
              onPointerLeave={() => { setHover(null); setPaused(false); }}
              onClick={() => { if (!drag.current?.moved && can) onOpen(n); }}
              onKeyDown={(e) => { if ((e.key === "Enter" || e.key === " ") && can) { e.preventDefault(); onOpen(n); } }}
              data-node-type={n.type} data-node-label={n.label}>
              <g transform={`translate(${x},${y})`}>
                <circle r={r + 8} fill="transparent" />
                {conflict && <circle r={r + 6 * s} fill="none" stroke="#FF4D3D" strokeWidth={1.4} strokeDasharray="5 3" className="pulse-soft" />}
                {n.type === "source" ? (
                  <path d={`M${-r * 0.8} ${-r} h${r * 1.1} l${r * 0.5} ${r * 0.5} v${r * 1.5} h${-r * 1.6} z M${r * 0.3} ${-r} v${r * 0.5} h${r * 0.5}`} fill="#0B2D52" stroke={stroke} strokeWidth={1.3} />
                ) : (
                  <circle r={r} fill={missing ? "url(#g3-hatch)" : "#0B2D52"} stroke={stroke} strokeWidth={n.type === "product" ? 2 : 1.4} />
                )}
                {n.type === "product" && (
                  <>
                    <circle r={r * 0.55} fill="none" stroke={stroke} strokeWidth={1} />
                    <path d={`M${-r - 6} 0 H${r + 6} M0 ${-r - 6} V${r + 6}`} stroke={stroke} strokeWidth={0.8} />
                  </>
                )}
                {n.type !== "product" && n.type !== "source" && <circle r={Math.max(1.6, r * 0.3)} fill={stroke} />}
              </g>
              {lab && (
                <g>
                  <polyline points={`${x + Math.sign(lab.x - x) * r * 0.75},${y + Math.sign(lab.y - y) * r * 0.75} ${lab.x < x ? lab.x + lab.w : lab.x},${lab.y + 3} ${lab.x < x ? lab.x : lab.x + lab.w},${lab.y + 3}`} fill="none" stroke={conflict ? "#FF4D3D" : "#F1F7FF"} strokeWidth="0.8" opacity="0.8" />
                  <text x={lab.x + 2} y={lab.y - 1} fontSize={lab.fs} fontWeight={n.type === "product" ? 600 : 400} fill={conflict ? "#FF4D3D" : "#F1F7FF"}
                    fontFamily="IBM Plex Mono, monospace" style={{ paintOrder: "stroke", stroke: "#082544", strokeWidth: 4 }}>
                    {lab.text}
                  </text>
                </g>
              )}
            </g>
          );
        })}
        <defs>
          <pattern id="g3-hatch" width="5" height="5" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
            <rect width="5" height="5" fill="#0B2D52" /><line x1="0" y1="0" x2="0" y2="5" stroke="#F2B441" strokeWidth="1.6" />
          </pattern>
        </defs>
        {cursor && (
          <g transform={`translate(${cursor.x},${cursor.y})`} stroke="#F1F7FF" strokeWidth="1.2" fill="none" pointerEvents="none">
            <circle r="13" /><path d="M-20 0 H-7 M7 0 H20 M0 -20 V-7 M0 7 V20" />
          </g>
        )}
      </svg>
      {hover && byId.get(hover) && (
        <div className="pointer-events-none absolute left-3 top-3 max-w-[260px] border border-ink/60 bg-obsidian/95 px-3 py-2 text-xs">
          <div className="mono uppercase text-ink-faint">{byId.get(hover)!.n.type}{byId.get(hover)!.n.status ? ` · ${byId.get(hover)!.n.status}` : ""}</div>
          <div className="text-ink">{byId.get(hover)!.n.label}</div>
          {byId.get(hover)!.n.sublabel && <div className="text-ink-dim">{byId.get(hover)!.n.sublabel}</div>}
          {clickable(byId.get(hover)!.n) && <div className="mono mt-1 text-evidence">{held ? "Pinch to open" : "Click to open"}</div>}
        </div>
      )}
    </div>
  );
});

/** Route for a node's real detail page (documents open the stored source file). */
export function nodeTarget(n: G3Node): { route?: string; href?: string } {
  if (n.type === "product" && n.ref) return { route: `/products/${n.ref}` };
  if ((FIELD.has(n.type) || n.type === "issue") && n.ref) return { route: `/products/${n.ref}${n.field_path ? `?field=${n.field_path}` : ""}` };
  if (n.type === "source" && n.ref) return { href: `/api/v1/documents/${n.ref}/file` };
  return {};
}
