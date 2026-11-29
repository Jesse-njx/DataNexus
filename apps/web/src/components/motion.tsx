import { useEffect, useId, useRef, useState, type CSSProperties, type ReactNode } from "react";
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

export interface RingSegment { key: string; label: string; value: number; count: number; color: string }

/**
 * The hero readiness ring. The filled arc is Σ passed required rules ÷ Σ applicable required rules, so the centre
 * percentage is exactly the per-product fractions summed. Each product's passed rules are coloured by its state
 * (ready / in review / blocked by a conflict), so the segments add up to the filled arc.
 */
export function ReadinessRing({ passed, applicable, segments, size = 184, caption, testId }: {
  passed: number; applicable: number; segments: RingSegment[]; size?: number; caption?: ReactNode; testId?: string;
}) {
  const pct = applicable ? (passed / applicable) * 100 : 0;
  const sweep = useTween(applicable ? passed / applicable : 0, { duration: 900, delay: 120 });
  const centre = useTween(Math.round(pct), { duration: 800, delay: 120 });
  const R = 52, C = 2 * Math.PI * R, GAP = 1.2;
  let offset = 0;
  const filled = sweep * C;
  const arcs = segments.filter((s) => s.value > 0).map((s) => {
    const len = applicable ? (s.value / applicable) * C : 0;
    const start = offset;
    offset += len;
    const visible = Math.max(0, Math.min(len, filled - start));
    return { ...s, start, len: visible };
  });
  return (
    <div className="flex flex-wrap items-center gap-6" data-testid={testId}>
      <div className="relative shrink-0" style={{ width: size, height: size }}>
        <svg viewBox="0 0 120 120" className="h-full w-full -rotate-90" role="img"
          aria-label={`Overall readiness ${Math.round(pct)} percent: ${passed} of ${applicable} required rules passed`}>
          <circle cx="60" cy="60" r={R} fill="none" stroke="#1C2530" strokeWidth="10" />
          {arcs.map((a) => a.len > 0 && (
            <circle key={a.key} cx="60" cy="60" r={R} fill="none" stroke={a.color} strokeWidth="10" strokeLinecap="butt"
              strokeDasharray={`${Math.max(0, a.len - (a.len > GAP * 2 ? GAP : 0))} ${C}`} strokeDashoffset={-a.start} />
          ))}
        </svg>
        <div className="absolute inset-0 flex flex-col items-center justify-center">
          <div className="font-display font-bold leading-none tabular-nums text-ink" style={{ fontSize: size * 0.27 }} data-testid={testId ? `${testId}-pct` : undefined}>
            {Math.round(centre)}<span className="text-ink-faint" style={{ fontSize: size * 0.13 }}>%</span>
          </div>
          <div className="mono mt-1 text-[11px] text-ink-dim">{passed}/{applicable} rules</div>
        </div>
      </div>
      <div className="min-w-0 space-y-2">
        <div className="eyebrow">Overall readiness</div>
        <ul className="space-y-1.5">
          {segments.map((s) => (
            <li key={s.key} className="flex items-center gap-2 text-sm">
              <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: s.color }} aria-hidden />
              <span className="text-ink-dim">{s.label}</span>
              <span className="font-display font-bold tabular-nums text-ink">{s.count}</span>
              <span className="mono text-[11px] text-ink-faint">{s.count === 1 ? "product" : "products"}</span>
            </li>
          ))}
        </ul>
        {caption && <div className="text-[11.5px] text-ink-faint">{caption}</div>}
      </div>
    </div>
  );
}

export const RING_COLORS = { ready: "#34D399", review: "#CBD5E1", blocked: "#F05252" } as const;

/** Product → ring state. Ready wins; otherwise any open conflict blocks it; everything else is in review. */
export function ringSegments(products: { id: string; status: string; passed: number; hasConflict: boolean }[]): RingSegment[] {
  const groups = { ready: { v: 0, n: 0 }, review: { v: 0, n: 0 }, blocked: { v: 0, n: 0 } };
  for (const p of products) {
    const k = p.status === "ready" ? "ready" : p.hasConflict ? "blocked" : "review";
    groups[k].v += p.passed;
    groups[k].n += 1;
  }
  return [
    { key: "ready", label: "Ready", value: groups.ready.v, count: groups.ready.n, color: RING_COLORS.ready },
    { key: "review", label: "In review", value: groups.review.v, count: groups.review.n, color: RING_COLORS.review },
    { key: "blocked", label: "Blocked by conflict", value: groups.blocked.v, count: groups.blocked.n, color: RING_COLORS.blocked },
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
          className={`info-pop absolute top-6 z-30 block w-72 max-w-[80vw] rounded-lg border border-line bg-obsidian/95 p-3 text-left text-[12px] font-normal normal-case leading-snug tracking-normal text-ink-dim shadow-2xl backdrop-blur ${align === "right" ? "right-0" : "left-0 origin-top-left"}`}>
          {children}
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
      <div className="fade-in mt-2 space-y-1.5 rounded-lg border border-line bg-graphite/60 p-3 leading-snug text-ink-dim">{children}</div>
    </details>
  );
}
