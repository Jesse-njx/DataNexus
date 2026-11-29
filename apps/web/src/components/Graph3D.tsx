/**
 * A real 3D view of the product graph without WebGL or a new dependency: nodes get x/y/z positions from a
 * deterministic 3D force layout (repulsion + edge springs), are rotated and perspective-projected to SVG, and
 * are drawn back-to-front. Drag to rotate; it turns slowly on its own unless the user prefers reduced motion.
 */
import { useEffect, useMemo, useRef, useState } from "react";

export interface G3Node { id: string; type: string; label: string; sublabel?: string | null; status?: string; ref?: string; field_path?: string; product_id?: string }
export interface G3Edge { id: string; source: string; target: string; type: string; field_path?: string; product_id?: string }

export const G3_COLORS: Record<string, string> = {
  product: "#22D3EE",
  source: "#94A3B8",
  supplier: "#8B5CF6",
  material: "#A78BFA",
  dimensions: "#34D399",
  origin: "#F59E0B",
  field: "#64748B",
  issue: "#F05252",
  evidence: "#3B82F6",
};
const RADIUS: Record<string, number> = { product: 11, supplier: 9, source: 8, issue: 7, evidence: 4 };
const FIELD = new Set(["field", "material", "dimensions", "origin"]);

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

export function Graph3D({ nodes, edges, onOpen, height = 420, compact = false }: {
  nodes: G3Node[]; edges: G3Edge[]; onOpen: (n: G3Node) => void; height?: number; compact?: boolean;
}) {
  const pos = useMemo(() => layout3d(nodes, edges), [nodes, edges]);
  const [angle, setAngle] = useState({ yaw: 0.6, pitch: -0.35 });
  const [hover, setHover] = useState<string | null>(null);
  const drag = useRef<{ x: number; y: number; yaw: number; pitch: number; moved: boolean } | null>(null);
  const [paused, setPaused] = useState(false);
  const reduce = typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

  useEffect(() => {
    if (reduce || paused) return;
    let raf = 0;
    let last = performance.now();
    const tick = (t: number) => {
      const dt = Math.min(64, t - last);
      last = t;
      if (!drag.current) setAngle((a) => ({ ...a, yaw: a.yaw + dt * 0.00012 }));
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [reduce, paused]);

  const W = 800, H = 520, F = 620, D = 520;
  const projected = nodes.map((n) => {
    const r = rotate(pos.get(n.id) ?? [0, 0, 0], angle.yaw, angle.pitch);
    const s = F / (D + r[2]);
    return { n, x: W / 2 + r[0] * s, y: H / 2 + r[1] * s, z: r[2], s };
  });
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

  const onDown = (e: React.PointerEvent) => {
    drag.current = { x: e.clientX, y: e.clientY, yaw: angle.yaw, pitch: angle.pitch, moved: false };
  };
  const onMove = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    const dx = e.clientX - d.x, dy = e.clientY - d.y;
    if (Math.abs(dx) + Math.abs(dy) > 4) {
      d.moved = true;
      (e.currentTarget as Element).setPointerCapture?.(e.pointerId);
    }
    setAngle({ yaw: d.yaw + dx * 0.008, pitch: Math.max(-1.3, Math.min(1.3, d.pitch + dy * 0.008)) });
  };
  const onUp = () => {
    setTimeout(() => (drag.current = null), 0);
  };

  return (
    <div className="relative select-none" style={{ height }}>
      <svg viewBox={`0 0 ${W} ${H}`} className="h-full w-full touch-none" role="group" aria-label="3D product graph: drag to rotate, select a node to open it"
        onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerLeave={onUp} data-testid="graph-3d">
        <defs>
          <radialGradient id="g3-floor" cx="50%" cy="55%" r="55%">
            <stop offset="0%" stopColor="#22D3EE" stopOpacity="0.07" />
            <stop offset="100%" stopColor="#22D3EE" stopOpacity="0" />
          </radialGradient>
        </defs>
        <ellipse cx={W / 2} cy={H / 2 + 40} rx={W * 0.42} ry={H * 0.36} fill="url(#g3-floor)" />
        {edges.map((e) => {
          const a = byId.get(e.source), b = byId.get(e.target);
          if (!a || !b) return null;
          const lit = hover && (e.source === hover || e.target === hover);
          const conflict = e.type === "contradicts";
          const dd = (depth(a.z) + depth(b.z)) / 2;
          return (
            <line key={e.id} x1={a.x} y1={a.y} x2={b.x} y2={b.y}
              stroke={conflict ? "#F05252" : e.type === "extracted_from" ? "#3B82F6" : "#475569"}
              strokeWidth={conflict ? 2.4 : lit ? 1.6 : 1}
              strokeDasharray={conflict ? "6 4" : undefined}
              opacity={hover ? (lit ? 0.95 : 0.08) : conflict ? 0.95 : 0.18 + dd * 0.4} />
          );
        })}
        {order.map(({ n, x, y, z, s }) => {
          const c = G3_COLORS[n.type] ?? "#64748B";
          const dd = depth(z);
          const r = (RADIUS[n.type] ?? (FIELD.has(n.type) ? 5 : 5)) * s;
          const conflict = n.status === "conflict";
          const missing = n.status === "missing";
          const dim = focus && hover !== n.id && !focus.has(n.id);
          const showLabel = hover === n.id || n.type === "product" || n.type === "issue" || (!compact && n.type === "source" && dd > 0.45);
          const can = clickable(n);
          return (
            <g key={n.id} transform={`translate(${x},${y})`} opacity={dim ? 0.15 : 0.35 + dd * 0.65}
              role={can ? "button" : undefined} tabIndex={can ? 0 : undefined}
              aria-label={can ? `${n.type} ${labelOf(n)}${n.status ? `, ${n.status}` : ""}: open` : undefined}
              style={{ cursor: can ? "pointer" : "default" }}
              onPointerEnter={() => { setHover(n.id); setPaused(true); }}
              onPointerLeave={() => { setHover(null); setPaused(false); }}
              onClick={() => { if (!drag.current?.moved && can) onOpen(n); }}
              onKeyDown={(e) => { if ((e.key === "Enter" || e.key === " ") && can) { e.preventDefault(); onOpen(n); } }}
              data-node-type={n.type} data-node-label={n.label}>
              {(conflict || n.type === "issue") && <circle r={r + 5 * s} fill="none" stroke="#F05252" strokeWidth={1.2} className="pulse-soft" />}
              <circle r={r} fill={n.type === "product" ? "#0F2A33" : "#141B24"} stroke={conflict || n.type === "issue" ? "#F05252" : missing ? "#F59E0B" : c} strokeWidth={n.type === "product" ? 2.4 : 1.6} />
              <circle r={Math.max(1.5, r * 0.38)} fill={conflict ? "#F05252" : c} />
              {showLabel && (
                <text y={-r - 5} textAnchor="middle" fontSize={Math.max(9, Math.min(13, 10.5 * s))} fill={n.type === "issue" ? "#F87171" : "#E6EDF5"}
                  fontFamily="IBM Plex Mono, monospace" style={{ paintOrder: "stroke", stroke: "#0B0E14", strokeWidth: 3 }}>
                  {labelOf(n).length > 30 ? labelOf(n).slice(0, 29) + "…" : labelOf(n)}
                </text>
              )}
            </g>
          );
        })}
      </svg>
      {hover && byId.get(hover) && (
        <div className="pointer-events-none absolute left-3 top-3 max-w-[260px] rounded-lg border border-line bg-obsidian/95 px-3 py-2 text-xs">
          <div className="mono uppercase text-ink-faint">{byId.get(hover)!.n.type}{byId.get(hover)!.n.status ? ` · ${byId.get(hover)!.n.status}` : ""}</div>
          <div className="text-ink">{byId.get(hover)!.n.label}</div>
          {byId.get(hover)!.n.sublabel && <div className="text-ink-dim">{byId.get(hover)!.n.sublabel}</div>}
          {clickable(byId.get(hover)!.n) && <div className="mt-1 text-cyan">Click to open</div>}
        </div>
      )}
    </div>
  );
}

/** Route for a node's real detail page (documents open the stored source file). */
export function nodeTarget(n: G3Node): { route?: string; href?: string } {
  if (n.type === "product" && n.ref) return { route: `/products/${n.ref}` };
  if ((FIELD.has(n.type) || n.type === "issue") && n.ref) return { route: `/products/${n.ref}${n.field_path ? `?field=${n.field_path}` : ""}` };
  if (n.type === "source" && n.ref) return { href: `/api/v1/documents/${n.ref}/file` };
  return {};
}
