/**
 * A real 3D view of the product graph without WebGL or a new dependency: nodes get x/y/z positions from a
 * deterministic 3D force layout (repulsion + edge springs), are rotated and perspective-projected to SVG, and
 * are drawn back-to-front. The view is zoomed to fit its panel, labels are placed so they do not collide, and it
 * turns slowly on its own (pausing while you hover or drag) unless the user prefers reduced motion.
 *
 * Colour carries status only: red = conflict, amber = missing, green = reviewed, blue = evidence link. Node types are
 * told apart by size and the glyph inside, not by hue.
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { wobblyPath } from "../lib/wobble";
import { C } from "../lib/theme";
import { useReducedMotion } from "../lib/motion";

export interface G3Node { id: string; type: string; label: string; sublabel?: string | null; status?: string; ref?: string; field_path?: string; product_id?: string }
export interface G3Edge { id: string; source: string; target: string; type: string; field_path?: string; product_id?: string }

/** Status colours (the only saturated colours in the graph) plus the neutral greys used for node types. */
export const G3_COLORS: Record<string, string> = {
  product: C.linework,
  supplier: C.inkDim,
  source: C.inkDim,
  field: C.inkFaint,
  material: C.inkFaint,
  dimensions: C.inkFaint,
  origin: C.inkFaint,
  issue: C.conflict,
  conflict: C.conflict,
  missing: C.missing,
  reviewed: C.ready,
  evidence: C.evidence,
};
const RADIUS: Record<string, number> = { product: 18, supplier: 13, source: 13, issue: 12, evidence: 5 };
const FIELD = new Set(["field", "material", "dimensions", "origin"]);
/** entrance order by type: products first, then the manufacturer, fields, documents and finally issues */
const ENTER_DELAY: Record<string, number> = { product: 0, supplier: 70, source: 260, issue: 360 };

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

/** Lucide-style glyphs (24-unit box) drawn inside the larger nodes. */
const GLYPH: Record<string, string> = {
  product: "M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z M3.3 7 12 12l8.7-5 M12 22V12",
  source: "M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z M14 2v4a2 2 0 0 0 2 2h4 M16 13H8 M16 17H8",
  supplier: "M2 20a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V8l-7 5V8l-7 5V4a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2Z",
  issue: "M12 8v5 M12 16.5v.5",
};

function statusColor(n: G3Node): string | null {
  if (n.type === "issue") return n.status === "missing" ? G3_COLORS.missing : G3_COLORS.conflict;
  if (n.status === "conflict") return G3_COLORS.conflict;
  if (n.status === "missing") return G3_COLORS.missing;
  if (n.status === "reviewed") return G3_COLORS.reviewed;
  return null;
}

function middleEllipsis(s: string, max: number): string {
  if (s.length <= max) return s;
  const keep = max - 1;
  return s.slice(0, Math.ceil(keep / 2)) + "…" + s.slice(s.length - Math.floor(keep / 2));
}

const F = 1000, D = 900; // gentle perspective: depth still reads, but near nodes do not balloon and limit the fit
type Box = { x0: number; y0: number; x1: number; y1: number };
const overlaps = (a: Box, b: Box) => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;

/** Largest scale at which the graph fits the panel from every yaw angle, so it fills the view without clipping. */
function fitScale(points: V3[], W: number, H: number, pitch: number, padX: number, padTop: number, padBottom: number, yaws?: number[]): number {
  if (!points.length) return 1;
  const angles = yaws ?? Array.from({ length: 16 }, (_, i) => (i / 16) * Math.PI * 2);
  const fits = (k: number) => {
    for (const yaw of angles) {
      for (const p of points) {
        const r = rotate([p[0] * k, p[1] * k, p[2] * k], yaw, pitch);
        const sc = F / (D + r[2]);
        const x = r[0] * sc, y = r[1] * sc;
        if (Math.abs(x) > W / 2 - padX || y < -(H / 2 - padTop) || y > H / 2 - padBottom) return false;
      }
    }
    return true;
  };
  let lo = 0.2, hi = 3;
  for (let i = 0; i < 18; i++) {
    const mid = (lo + hi) / 2;
    if (fits(mid)) lo = mid;
    else hi = mid;
  }
  return lo;
}

export function Graph3D({ nodes, edges, onOpen, height = 420, compact = false }: {
  nodes: G3Node[]; edges: G3Edge[]; onOpen: (n: G3Node) => void; height?: number; compact?: boolean;
}) {
  // Display-only radial spread: the force layout packs most nodes into a dense core with a few outliers, which reads
  // as a dot cluster at demo distance. r' = rmax·(r/rmax)^0.55 keeps the order of distances but opens the core up.
  const wrap = useRef<HTMLDivElement>(null);
  const [W, setW] = useState(800);
  const H = height;
  const padX = compact ? 64 : 84;
  // How far the layout is flattened vertically so that its outline has the proportions of the frame (wide panels get a
  // flatter graph). 0.31 is the height the depth axis already adds at the resting pitch.
  const squash = Math.max(0.24, Math.min(0.6, ((H - 56) / Math.max(1, W - 2 * padX) - 0.31) / 0.95));
  const pos = useMemo(() => {
    const raw = layout3d(nodes, edges);
    const rmax = Math.max(1, ...[...raw.values()].map((p) => Math.hypot(...p)));
    const out = new Map<string, V3>();
    raw.forEach((p, id) => {
      const r = Math.hypot(...p);
      const k = r > 0 ? (rmax * Math.pow(r / rmax, 0.55)) / r : 0;
      out.set(id, [p[0] * k, p[1] * k * squash, p[2] * k]); // y squashed: panels are wide, and yaw keeps y unchanged
    });
    return out;
  }, [nodes, edges, squash]);
  const [angle, setAngle] = useState({ yaw: 0.6, pitch: -0.32 });
  const [hover, setHover] = useState<string | null>(null);
  const drag = useRef<{ x: number; y: number; yaw: number; pitch: number; moved: boolean } | null>(null);
  const [dragging, setDragging] = useState(false);
  const resumeAt = useRef(0);
  const reduce = useReducedMotion();
  const lastSlot = useRef(new Map<string, number>());

  // the viewBox follows the panel's real size, so there is no letterboxing and no empty void around the graph
  useLayoutEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const on = () => setW(Math.max(280, Math.round(el.clientWidth)));
    on();
    const ro = new ResizeObserver(on);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const points = useMemo(() => [...pos.values()], [pos]);
  // safe fit: fits from every yaw angle. The camera then zooms smoothly towards the fit for the current angle, so the
  // graph fills the panel as it turns (a slow "breathing" camera) without ever clipping a node.
  const safeFit = useMemo(() => fitScale(points, W, H, -0.32, padX, 34, 22), [points, W, H, padX]);
  const target = Math.min(safeFit * 2.4, fitScale(points, W, H, angle.pitch, padX, 34, 22, [angle.yaw]));
  const fitRef = useRef<number | null>(null);
  const fit = fitRef.current == null || reduce || dragging ? target : Math.min(target, fitRef.current + (target - fitRef.current) * 0.05);
  useEffect(() => {
    fitRef.current = fit;
  });

  // slow idle rotation; pauses while hovering a node or dragging, and resumes 1.5 s after the interaction ends
  const paused = !!hover || dragging;
  useEffect(() => {
    if (reduce || paused) return;
    let raf = 0;
    let last = performance.now();
    const tick = (t: number) => {
      const dt = Math.min(64, t - last);
      last = t;
      if (!drag.current && t >= resumeAt.current) setAngle((a) => ({ ...a, yaw: a.yaw + dt * 0.00011 }));
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [reduce, paused]);

  const raw2d = nodes.map((n) => {
    const p = pos.get(n.id) ?? [0, 0, 0];
    const r = rotate([p[0] * fit, p[1] * fit, p[2] * fit], angle.yaw, angle.pitch);
    const s = F / (D + r[2]);
    return { n, x: W / 2 + r[0] * s, y: H / 2 + r[1] * s, z: r[2], s };
  });
  // Zoom to fit: the projected outline is stretched (at most 2x per axis) onto the padded frame, so the drawing fills
  // its sheet at every angle instead of floating in the middle. The outline changes smoothly as the graph turns.
  const projected = (() => {
    if (raw2d.length < 2) return raw2d;
    const xs = raw2d.map((p) => p.x), ys = raw2d.map((p) => p.y);
    const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
    const fx0 = padX, fx1 = W - padX, fy0 = 46, fy1 = H - 40;
    const kx = Math.max(1, Math.min(2, (fx1 - fx0) / Math.max(1, x1 - x0)));
    const ky = Math.max(1, Math.min(2, (fy1 - fy0) / Math.max(1, y1 - y0)));
    return raw2d.map((p) => ({ ...p, x: (fx0 + fx1) / 2 + (p.x - (x0 + x1) / 2) * kx, y: (fy0 + fy1) / 2 + (p.y - (y0 + y1) / 2) * ky }));
  })();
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
  const fullLabel = (n: G3Node) =>
    n.type === "issue" && skuOf.get(n.ref) ? `${skuOf.get(n.ref)} · ${n.label}` : n.type === "product" && n.sublabel ? `${n.label} · ${n.sublabel}` : n.label;
  const clickable = (n: G3Node) => n.type !== "supplier" && !!n.ref;
  const radius = (n: G3Node, s: number) => (RADIUS[n.type] ?? 7) * Math.max(0.8, Math.min(1.25, s));

  // collision-aware labels: important nodes (products, conflicts/missing, the hovered node) always get a full label;
  // documents get an abbreviated one only where it fits; everything else is labelled on hover.
  const labels = (() => {
    const placed: Box[] = [];
    const out: { id: string; text: string; x: number; y: number; size: number; important: boolean; color: string }[] = [];
    // node discs are obstacles too, so labels do not sit on top of other nodes
    const discs: Box[] = projected.map((p) => {
      const r = radius(p.n, p.s);
      return { x0: p.x - r, y0: p.y - r, x1: p.x + r, y1: p.y + r };
    });
    const rank = (p: (typeof projected)[number]) => (p.n.id === hover ? 0 : p.n.type === "issue" ? 1 : p.n.type === "product" ? 2 : p.n.type === "source" ? 3 : 9);
    const want = projected.filter((p) => rank(p) < 3 || (rank(p) === 3 && !compact)).sort((a, b) => rank(a) - rank(b) || a.z - b.z);
    for (const p of want) {
      const important = rank(p) < 3;
      const size = p.n.type === "product" ? 13 : 11.5;
      const text = important ? fullLabel(p.n) : middleEllipsis(p.n.label, 22);
      const w = text.length * size * 0.6 + 8, h = size + 5;
      const r = radius(p.n, p.s);
      const slots = [
        [0, -r - 6], [0, r + h + 2], [r + 6 + w / 2, h / 2 - 2], [-(r + 6 + w / 2), h / 2 - 2], [0, -r - 6 - h], [0, r + 2 * h + 4],
      ];
      const prev = lastSlot.current.get(p.n.id);
      const tryOrder = prev != null ? [prev, ...slots.keys()].filter((v, i, a) => a.indexOf(v) === i) : [...slots.keys()];
      let chosen = -1, box: Box | null = null;
      for (const i of tryOrder) {
        const [dx, dy] = slots[i];
        const cx = Math.max(w / 2 + 4, Math.min(W - w / 2 - 4, p.x + dx));
        const b = { x0: cx - w / 2, y0: p.y + dy - h + 3, x1: cx + w / 2, y1: p.y + dy + 3 };
        const hitsLabel = placed.some((o) => overlaps(o, b));
        const hitsNode = discs.some((o, j) => projected[j].n.id !== p.n.id && overlaps(o, b));
        if (!hitsLabel && !hitsNode) { chosen = i; box = b; break; }
        if (!hitsLabel && chosen < 0 && important) { chosen = i; box = b; } // fall back to a slot that only touches a node
      }
      if (chosen < 0 || !box) {
        if (!important) continue;
        const cx = Math.max(w / 2 + 4, Math.min(W - w / 2 - 4, p.x));
        chosen = 0;
        box = { x0: cx - w / 2, y0: p.y - r - 6 - h + 3, x1: cx + w / 2, y1: p.y - r - 3 };
      }
      lastSlot.current.set(p.n.id, chosen);
      placed.push(box);
      const sc = statusColor(p.n);
      out.push({ id: p.n.id, text, x: (box.x0 + box.x1) / 2, y: box.y1 - 4, size, important, color: p.n.type === "issue" && sc ? sc : C.ink });
    }
    return out;
  })();

  const onDown = (e: React.PointerEvent) => {
    drag.current = { x: e.clientX, y: e.clientY, yaw: angle.yaw, pitch: angle.pitch, moved: false };
  };
  const onMove = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    const dx = e.clientX - d.x, dy = e.clientY - d.y;
    if (!d.moved && Math.abs(dx) + Math.abs(dy) > 4) {
      d.moved = true;
      setDragging(true);
      (e.currentTarget as Element).setPointerCapture?.(e.pointerId);
    }
    if (d.moved) setAngle({ yaw: d.yaw + dx * 0.008, pitch: Math.max(-1.3, Math.min(1.3, d.pitch + dy * 0.008)) });
  };
  const onUp = () => {
    if (drag.current?.moved) resumeAt.current = performance.now() + 1500;
    setDragging(false);
    setTimeout(() => (drag.current = null), 0);
  };
  const hovered = hover ? byId.get(hover) : undefined;

  return (
    <div ref={wrap} className="relative select-none" style={{ height }} data-rotating={!reduce && !paused ? "true" : "false"}>
      <svg viewBox={`0 0 ${W} ${H}`} width="100%" height="100%" className="block touch-none" role="group" aria-label="3D product graph: drag to rotate, select a node to open it"
        onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerLeave={onUp} data-testid="graph-3d" style={{ cursor: dragging ? "grabbing" : "grab" }}>
        <defs>
          <radialGradient id="g3-floor" cx="50%" cy="55%" r="55%">
            <stop offset="0%" stopColor={C.linework} stopOpacity="0.06" />
            <stop offset="100%" stopColor={C.linework} stopOpacity="0" />
          </radialGradient>
        </defs>
        <ellipse cx={W / 2} cy={H / 2 + H * 0.06} rx={W * 0.46} ry={H * 0.42} fill="url(#g3-floor)" />
        <g className="fade-in" style={{ "--d": "180ms" } as CSSProperties}>
          {edges.map((e) => {
            const a = byId.get(e.source), b = byId.get(e.target);
            if (!a || !b) return null;
            const lit = hover && (e.source === hover || e.target === hover);
            const conflict = e.type === "contradicts";
            const evidence = e.type === "extracted_from" || e.type === "supports";
            const dd = (depth(a.z) + depth(b.z)) / 2;
            const paint = {
              stroke: conflict ? G3_COLORS.conflict : evidence ? G3_COLORS.evidence : C.inkFaint,
              strokeWidth: conflict ? 2.6 : lit ? 1.8 : evidence ? 1.2 : 1,
              opacity: hover ? (lit ? 0.95 : 0.07) : conflict ? 0.95 : (evidence ? 0.22 : 0.16) + dd * 0.4,
            };
            // conflicts are pencilled in by hand: red, dashed, slightly unsteady
            if (conflict) return <path key={e.id} d={wobblyPath(a.x, a.y, b.x, b.y, 2.2)} fill="none" strokeDasharray="7 5" strokeLinecap="round" className={hover ? undefined : "g3-conflict-edge"} data-edge="contradicts" {...paint} />;
            return <line key={e.id} x1={a.x} y1={a.y} x2={b.x} y2={b.y} {...paint} />;
          })}
        </g>
        {order.map(({ n, x, y, z, s }) => {
          const dd = depth(z);
          const r = radius(n, s);
          const sc = statusColor(n);
          const neutral = G3_COLORS[n.type] ?? C.inkFaint;
          const dim = focus && hover !== n.id && !focus.has(n.id);
          const can = clickable(n);
          const big = n.type in GLYPH;
          const delay = ENTER_DELAY[n.type] ?? 160;
          return (
            <g key={n.id} transform={`translate(${x},${y})`} opacity={dim ? 0.14 : 0.4 + dd * 0.6}
              role={can ? "button" : undefined} tabIndex={can ? 0 : undefined}
              aria-label={can ? `${n.type} ${fullLabel(n)}${n.status ? `, ${n.status}` : ""}: open` : undefined}
              style={{ cursor: can ? "pointer" : "default" }}
              onPointerEnter={() => setHover(n.id)}
              onPointerLeave={() => { setHover(null); resumeAt.current = performance.now() + 1500; }}
              onClick={() => { if (!drag.current?.moved && can) onOpen(n); }}
              onKeyDown={(e) => { if ((e.key === "Enter" || e.key === " ") && can) { e.preventDefault(); onOpen(n); } }}
              data-node-type={n.type} data-node-label={n.label}>
              <g className="g3-node-in" style={{ "--d": `${delay}ms` } as CSSProperties}>
                {sc && (n.type === "issue" || n.status === "conflict") && <circle r={r + 5} fill="none" stroke={sc} strokeWidth={1.4} className="pulse-soft" />}
                <circle r={r} fill={n.type === "product" ? C.wash : C.panel} stroke={sc ?? neutral} strokeWidth={n.type === "product" ? 2.4 : big ? 1.6 : 1.4} />
                {big ? (
                  <g transform={`translate(${-r * 0.55},${-r * 0.55}) scale(${(r * 1.1) / 24})`}>
                    <path d={GLYPH[n.type]} fill="none" stroke={sc ?? neutral} strokeWidth={n.type === "issue" ? 3 : 1.8} strokeLinecap="round" strokeLinejoin="round" />
                  </g>
                ) : (
                  <circle r={Math.max(1.8, r * 0.38)} fill={sc ?? neutral} />
                )}
              </g>
            </g>
          );
        })}
        <g className="fade-in" style={{ "--d": "380ms" } as CSSProperties} pointerEvents="none">
          {labels.map((l) => (
            <text key={l.id} x={l.x} y={l.y} textAnchor="middle" fontSize={l.size} fill={l.color} fontWeight={l.important ? 500 : 400}
              fontFamily="IBM Plex Mono, monospace" opacity={hover && hover !== l.id && !focus?.has(l.id) ? 0.25 : l.important ? 1 : 0.75}
              style={{ paintOrder: "stroke", stroke: C.paper, strokeWidth: 4, strokeLinejoin: "round" }} data-label-for={l.id}>
              {l.text}
            </text>
          ))}
        </g>
      </svg>
      {hovered && (
        <div className="scale-in pointer-events-none absolute left-3 top-3 max-w-[300px] rounded-[3px] border border-line bg-graphite px-3 py-2 text-xs shadow-2xl">
          <div className="mono uppercase text-ink-faint">{hovered.n.type === "source" ? "document" : hovered.n.type}{hovered.n.status ? ` · ${hovered.n.status}` : ""}</div>
          <div className="break-words text-ink">{fullLabel(hovered.n)}</div>
          {hovered.n.sublabel && hovered.n.type !== "product" && <div className="text-ink-dim">{hovered.n.sublabel}</div>}
          {clickable(hovered.n) && <div className="mt-1 text-ink-dim">Click to open</div>}
        </div>
      )}
    </div>
  );
}

/** Legend: node types by shape, status by colour. */
export function G3Legend({ className = "" }: { className?: string }) {
  const item = (swatch: React.ReactNode, label: string) => (
    <span key={label} className="mono flex items-center gap-1.5 text-[10.5px] text-ink-dim">{swatch}{label}</span>
  );
  const ring = (c: string, size = 10) => <span className="inline-block rounded-full border-2" style={{ width: size, height: size, borderColor: c }} />;
  return (
    <div className={`flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-line px-4 py-2 ${className}`}>
      {item(ring(C.ink, 12), "product")}
      {item(ring(C.inkFaint, 8), "field")}
      {item(ring(C.inkDim, 10), "document")}
      <span className="h-3 w-px bg-line" aria-hidden />
      {item(<span className="inline-block h-0.5 w-4 bg-evidence" />, "evidence link")}
      {item(<span className="inline-block w-4 border-t-2 border-dashed border-danger" />, "conflict")}
      {item(ring(G3_COLORS.missing), "missing")}
      {item(ring(G3_COLORS.reviewed), "reviewed")}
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
