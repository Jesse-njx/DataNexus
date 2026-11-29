import { useEffect, useId, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { C as T } from "../lib/theme";
import { Info } from "lucide-react";
import { useTween } from "../lib/motion";

/** A numeral that counts up to its real value (≈800 ms). Integers only render integers on the way. */
export function CountUp({ value, duration = 800, delay = 0, decimals = 0, className }: { value: number; duration?: number; delay?: number; decimals?: number; className?: string }) {
  const v = useTween(value, { duration, delay });
  const shown = decimals ? v.toFixed(decimals) : String(Math.round(v));
  // reserve the final width so the count-up never shifts neighbouring text (e.g. the "/36" suffix)
  const width = (decimals ? value.toFixed(decimals) : String(Math.round(value))).length;
  return <span className={`inline-block text-right tabular-nums ${className ?? ""}`} style={{ minWidth: `${width}ch` }}>{shown}</span>;
}

/**
 * A single-tone quantity bar. The fill grows from zero on mount and transitions when the value changes.
 * `tone` is neutral by default; pass a status tone only when the bar encodes a status.
 */
export function Bar({ value, max, tone = "neutral", delay = 0, height = "h-1.5", label }: {
  value: number; max: number; tone?: "neutral" | "ready" | "conflict" | "missing"; delay?: number; height?: string; label?: string;
}) {
  const pct = max > 0 ? Math.max(0, Math.min(1, value / max)) : 0;
  const fill = { neutral: "bg-ink-dim", ready: "bg-mint", conflict: "bg-danger", missing: "bg-amber" }[tone];
  return (
    <div className={`${height} w-full overflow-hidden rounded-full bg-steel`} role="progressbar" aria-valuenow={value} aria-valuemin={0} aria-valuemax={max} aria-label={label}>
      <div className={`bar-fill h-full w-full rounded-full ${fill}`} style={{ transform: `scaleX(${pct})`, "--d": `${delay}ms` } as CSSProperties} />
    </div>
  );
}

export interface RingSegment { key: string; label: string; value: number; count: number; color: string; passed: boolean; hatch?: boolean }

/**
 * The readiness dial, drawn as a draftsman's gauge. Everything on it is counted in required rules: the full circle is
 * every applicable required rule, the arcs are those rules split into passed and not passed, and the centre figure is
 * passed ÷ applicable. So the needle, the arcs, the legend and the percentage are one count and cannot disagree.
 * Red appears only for rules that fail on a product with an open conflict.
 */
export function ReadinessRing({ passed, applicable, segments, size = 184, caption, testId }: {
  passed: number; applicable: number; segments: RingSegment[]; size?: number; caption?: ReactNode; testId?: string;
}) {
  const pct = applicable ? (passed / applicable) * 100 : 0;
  const sweep = useTween(applicable ? passed / applicable : 0, { duration: 900, delay: 120 });
  const centre = useTween(Math.round(pct), { duration: 800, delay: 120 });
  const R = 44, C = 2 * Math.PI * R, GAP = 1;
  const hatchId = useId().replace(/:/g, "");
  let offset = 0;
  // passed arcs grow with the needle; the not-passed arcs are the remainder of the same circle
  const grow = applicable && passed ? sweep / (passed / applicable) : 1;
  const arcs = segments.filter((s) => s.value > 0).map((s) => {
    const len = applicable ? (s.value / applicable) * C : 0;
    const start = offset;
    offset += len;
    return { ...s, start, len: s.passed ? len * Math.min(1, grow) : len };
  });
  const needle = sweep * 360;
  return (
    <div className="flex flex-wrap items-center gap-6" data-testid={testId}>
      <div className="relative shrink-0" style={{ width: size, height: size }}>
        <svg viewBox="0 0 120 120" className="h-full w-full" role="img"
          aria-label={`Overall readiness ${Math.round(pct)} percent: ${passed} of ${applicable} required rules passed`}>
          <defs>
            <pattern id={hatchId} width="3" height="3" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
              <rect width="3" height="3" fill={T.panel} />
              <line x1="0" y1="0" x2="0" y2="3" stroke={T.missing} strokeWidth="1.3" />
            </pattern>
          </defs>
          {/* scale: a tick every 5 %, a longer one every 25 % */}
          {Array.from({ length: 20 }, (_, i) => {
            const major = i % 5 === 0;
            return <line key={i} x1="60" y1={major ? 2.5 : 5} x2="60" y2="8.5" stroke={T.linework} strokeWidth={major ? 1.1 : 0.6} transform={`rotate(${i * 18} 60 60)`} />;
          })}
          <g transform="rotate(-90 60 60)">
            <circle cx="60" cy="60" r={R} fill="none" stroke={T.wash} strokeWidth="9" />
            {arcs.map((a) => a.len > 0 && (
              <circle key={a.key} cx="60" cy="60" r={R} fill="none" stroke={a.hatch ? `url(#${hatchId})` : a.color} strokeWidth="9" strokeLinecap="butt"
                strokeDasharray={`${Math.max(0, a.len - (a.len > GAP * 2 ? GAP : 0))} ${C}`} strokeDashoffset={-a.start} data-segment={a.key} />
            ))}
            <circle cx="60" cy="60" r={R + 4.5} fill="none" stroke={T.linework} strokeWidth="0.5" />
            <circle cx="60" cy="60" r={R - 4.5} fill="none" stroke={T.linework} strokeWidth="0.5" />
          </g>
          {/* ink needle at passed ÷ applicable */}
          <g transform={`rotate(${needle} 60 60)`} data-needle>
            <line x1="60" y1="27" x2="60" y2="9" stroke={T.ink} strokeWidth="1.6" strokeLinecap="round" />
            <path d="M60 6.5 l2.6 4.6 h-5.2 z" fill={T.ink} />
          </g>
        </svg>
        <div className="absolute inset-0 flex flex-col items-center justify-center">
          <div className="font-display font-bold leading-none tabular-nums text-ink" style={{ fontSize: size * 0.24 }} data-testid={testId ? `${testId}-pct` : undefined}>
            {Math.round(centre)}<span className="text-ink-faint" style={{ fontSize: size * 0.12 }}>%</span>
          </div>
          <div className="mono mt-1 text-[11px] text-ink-dim">{passed}/{applicable} rules</div>
        </div>
      </div>
      <div className="min-w-0 space-y-2">
        <div className="eyebrow">Required rules · {applicable} apply</div>
        <ul className="space-y-1.5">
          {segments.map((s) => (
            <li key={s.key} className="flex items-baseline gap-2 text-sm">
              <span className={`h-2.5 w-2.5 shrink-0 self-center rounded-[1px] ${s.hatch ? "hatch-missing border border-amber" : ""}`} style={s.hatch ? undefined : { background: s.color }} aria-hidden />
              <span className="font-display font-bold tabular-nums text-ink">{s.value}</span>
              <span className="text-ink-dim">{s.label}</span>
              <span className="mono text-[11px] text-ink-faint">{s.count} {s.count === 1 ? "product" : "products"}</span>
            </li>
          ))}
        </ul>
        {caption && <div className="text-[11.5px] text-ink-faint">{caption}</div>}
      </div>
    </div>
  );
}

export const RING_COLORS = { ready: T.ready, review: T.linework, open: T.missing, blocked: T.conflict } as const;

/**
 * Splits every applicable required rule into four arcs that add up to the whole dial:
 * passed on a product marked ready, passed on a product still in review, not passed, and not passed on a product
 * that has an open conflict (the only red). The first two together are exactly the centre percentage.
 */
export function ringSegments(products: { id: string; status: string; passed: number; applicable: number; hasConflict: boolean }[]): RingSegment[] {
  const g = { ready: { v: 0, n: 0 }, review: { v: 0, n: 0 }, open: { v: 0, n: 0 }, blocked: { v: 0, n: 0 } };
  for (const p of products) {
    const pass = p.status === "ready" ? g.ready : g.review;
    pass.v += p.passed;
    if (p.passed > 0) pass.n += 1;
    const failed = Math.max(0, p.applicable - p.passed);
    const fail = p.hasConflict ? g.blocked : g.open;
    fail.v += failed;
    if (failed > 0) fail.n += 1;
  }
  return [
    { key: "ready", label: "passed · product ready", value: g.ready.v, count: g.ready.n, color: RING_COLORS.ready, passed: true },
    { key: "review", label: "passed · in review", value: g.review.v, count: g.review.n, color: RING_COLORS.review, passed: true },
    { key: "blocked", label: "not passed · blocked by conflict", value: g.blocked.v, count: g.blocked.n, color: RING_COLORS.blocked, passed: false },
    { key: "open", label: "not passed · missing or unreviewed", value: g.open.v, count: g.open.n, color: RING_COLORS.open, passed: false, hatch: true },
  ];
}

/** An (i) button that reveals methodology text in a small popover. Escape or a click outside closes it. */
export function InfoPopover({ label = "How this is computed", children, align = "right" }: { label?: string; children: ReactNode; align?: "left" | "right" }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);
  return (
    <span ref={ref} className="relative inline-flex">
      <button type="button" className="rounded p-0.5 text-ink-faint transition-colors hover:text-ink" aria-expanded={open} aria-controls={id} aria-label={label}
        onClick={(e) => { e.preventDefault(); e.stopPropagation(); setOpen((o) => !o); }}>
        <Info className="h-3.5 w-3.5" />
      </button>
      {open && (
        <span id={id} role="note"
          className={`info-pop absolute top-6 z-30 block w-72 max-w-[80vw] rounded-[3px] border border-violet/40 bg-graphite text-left text-[12px] font-normal normal-case leading-snug tracking-normal text-ink-dim shadow-2xl ${align === "right" ? "right-0" : "left-0 origin-top-left"}`}>
          {/* drawn like the notes block of a drawing sheet */}
          <span className="block border-b border-line px-3 py-1 font-mono text-[9.5px] uppercase tracking-[0.16em] text-violet">Notes</span>
          <span className="block px-3 py-2">{children}</span>
        </span>
      )}
    </span>
  );
}

/** One expandable "How … is computed" disclosure per page. */
export function HowComputed({ title = "How readiness is computed", children }: { title?: string; children: ReactNode }) {
  return (
    <details className="group mt-2 max-w-3xl text-[12px] text-ink-faint">
      <summary className="inline-flex cursor-pointer list-none items-center gap-1.5 hover:text-ink-dim [&::-webkit-details-marker]:hidden">
        <Info className="h-3.5 w-3.5" /> {title}
        <span className="transition-transform duration-200 group-open:rotate-90" aria-hidden>›</span>
      </summary>
      <div className="fade-in mt-2 space-y-1.5 rounded-[3px] border border-line bg-graphite p-3 leading-snug text-ink-dim">{children}</div>
    </details>
  );
}
