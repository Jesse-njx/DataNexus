/**
 * The drawing language of the CYANOTYPE identity: counting numbers, the draftsman's readiness gauge,
 * the reviewer's red pencil (strike, circle, margin note) and evidence leader lines.
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import gsap from "gsap";

const reduced = () => typeof window !== "undefined" && !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

/** Counts from the previously shown value to the new one; digits never snap. */
export function CountUp({ value, suffix = "", decimals = 0 }: { value: number; suffix?: string; decimals?: number }) {
  const ref = useRef<HTMLSpanElement>(null);
  const shown = useRef(0);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (reduced()) {
      shown.current = value;
      el.textContent = value.toFixed(decimals) + suffix;
      return;
    }
    const o = { v: shown.current };
    const tw = gsap.to(o, { v: value, duration: 0.9, ease: "power2.out", onUpdate: () => { shown.current = o.v; el.textContent = o.v.toFixed(decimals) + suffix; } });
    return () => { tw.kill(); };
  }, [value, suffix, decimals]);
  return <span ref={ref} className="tabular-nums">{value.toFixed(decimals)}{suffix}</span>;
}

/** One hand-drawn wobble filter shared by every red-pencil stroke on the page. */
export function PencilDefs() {
  return (
    <svg width="0" height="0" className="absolute" aria-hidden>
      <defs>
        <filter id="dn-pencil" x="-5%" y="-30%" width="110%" height="160%">
          <feTurbulence type="fractalNoise" baseFrequency="0.035" numOctaves="2" seed="7" result="n" />
          <feDisplacementMap in="SourceGraphic" in2="n" scale="3.2" />
        </filter>
      </defs>
    </svg>
  );
}

/** Struck through by the reviewer's pencil. */
export function Struck({ children, on }: { children: ReactNode; on: boolean }) {
  return (
    <span className="relative inline-block max-w-full">
      <span className={on ? "opacity-60" : undefined}>{children}</span>
      {on && (
        <svg className="pointer-events-none absolute -inset-x-1 inset-y-0 h-full w-[calc(100%+8px)] overflow-visible" viewBox="0 0 100 20" preserveAspectRatio="none" aria-hidden data-testid="pencil-strike">
          <path className="pencil-stroke" pathLength={1} d="M1 12 C 20 8, 45 13, 99 8" vectorEffect="non-scaling-stroke" />
          <path className="pencil-stroke" pathLength={1} d="M3 15 C 30 11, 60 16, 97 11" vectorEffect="non-scaling-stroke" style={{ animationDelay: "0.25s" }} />
        </svg>
      )}
    </span>
  );
}

/** Circled by the reviewer's pencil. */
export function Circled({ children, on, className = "" }: { children: ReactNode; on: boolean; className?: string }) {
  return (
    <span className={`relative inline-block max-w-full ${className}`}>
      {children}
      {on && (
        <svg className="pointer-events-none absolute -inset-x-3 -inset-y-1.5 h-[calc(100%+12px)] w-[calc(100%+24px)] overflow-visible" viewBox="0 0 100 40" preserveAspectRatio="none" aria-hidden data-testid="pencil-circle">
          <path className="pencil-stroke" pathLength={1} style={{ animationDelay: "0.45s", animationDuration: "0.8s" }} vectorEffect="non-scaling-stroke"
            d="M12 8 C 40 -2, 92 0, 97 18 C 100 36, 52 42, 20 37 C -4 33, -2 12, 22 5 C 34 2, 48 2, 60 4" />
        </svg>
      )}
    </span>
  );
}

const GAUGE_KEY = "dn-gauge-last";

/**
 * Draftsman's readiness gauge. The needle sweeps to passed ÷ total (the same numbers shown as digits);
 * the outer arc bands are the product counts: ready, in review, blocked by a conflict or a missing field.
 */
export function ReadinessGauge({ passed, total, bands, caption, testId }: {
  passed: number; total: number; bands: { ready: number; review: number; blocked: number }; caption?: string; testId?: string;
}) {
  const pct = total ? (passed / total) * 100 : 0;
  const needle = useRef<SVGGElement>(null);
  const digits = useRef<SVGTextElement>(null);
  const shown = useRef<number | null>(null);
  const CX = 180, CY = 178, R = 132;
  const pt = (deg: number, r: number) => {
    const a = ((180 - deg) * Math.PI) / 180; // 0..180 mapped left -> right over the top
    return [CX + Math.cos(a) * r, CY - Math.sin(a) * r] as const;
  };
  const arc = (a0: number, a1: number, r: number) => {
    const [x0, y0] = pt(a0, r), [x1, y1] = pt(a1, r);
    return `M${x0.toFixed(1)} ${y0.toFixed(1)} A${r} ${r} 0 0 1 ${x1.toFixed(1)} ${y1.toFixed(1)}`;
  };

  useLayoutEffect(() => {
    const apply = (v: number) => {
      needle.current?.setAttribute("transform", `rotate(${(v * 1.8 - 90).toFixed(2)} ${CX} ${CY})`);
      if (digits.current) digits.current.textContent = `${Math.round(v)}`;
    };
    let from = shown.current;
    if (from == null) {
      try { from = Number(sessionStorage.getItem(GAUGE_KEY) ?? 0) || 0; } catch { from = 0; }
    }
    try { sessionStorage.setItem(GAUGE_KEY, String(pct)); } catch { /* private mode */ }
    if (reduced()) { shown.current = pct; apply(pct); return; }
    const o = { v: from };
    apply(from);
    const tw = gsap.to(o, { v: pct, duration: 1.5, ease: "elastic.out(1, 0.75)", delay: 0.15, onUpdate: () => { shown.current = o.v; apply(o.v); } });
    return () => { tw.kill(); };
  }, [pct]);

  const n = Math.max(1, bands.ready + bands.review + bands.blocked);
  const a1 = (bands.ready / n) * 180, a2 = a1 + (bands.review / n) * 180;
  const gap = 1.2;
  return (
    <figure className="relative" data-testid={testId} aria-label={`Readiness ${Math.round(pct)} percent: ${passed} of ${total} required rules passed`}>
      <svg viewBox="0 0 360 214" className="w-full" role="img" aria-hidden>
        {/* product bands */}
        {bands.ready > 0 && <path d={arc(0, Math.max(0, a1 - gap), R + 14)} stroke="#F1F7FF" strokeWidth="3" fill="none" />}
        {bands.review > 0 && <path d={arc(a1 + (bands.ready ? gap : 0), Math.max(a1, a2 - gap), R + 14)} stroke="#B4CBE6" strokeWidth="3" strokeDasharray="2 4" fill="none" />}
        {bands.blocked > 0 && <path d={arc(a2 + gap, 180, R + 14)} stroke="#FF4D3D" strokeWidth="3" fill="none" />}
        <path d={arc(0, 180, R)} stroke="rgba(241,247,255,0.8)" strokeWidth="1" fill="none" />
        <path d={arc(0, 180, R - 34)} stroke="rgba(241,247,255,0.25)" strokeWidth="1" fill="none" strokeDasharray="1 5" />
        {Array.from({ length: 41 }, (_, i) => {
          const deg = i * 4.5, major = i % 10 === 0, mid = i % 5 === 0;
          const [x0, y0] = pt(deg, R), [x1, y1] = pt(deg, R - (major ? 18 : mid ? 12 : 6));
          return <line key={i} x1={x0} y1={y0} x2={x1} y2={y1} stroke="#F1F7FF" strokeWidth={major ? 1.6 : 0.8} opacity={major ? 1 : 0.6} />;
        })}
        {[0, 25, 50, 75, 100].map((v) => {
          const [x, y] = pt(v * 1.8, R - 30);
          return <text key={v} x={x} y={y + 3} textAnchor="middle" fontSize="9.5" fill="#B4CBE6" fontFamily="IBM Plex Mono, monospace">{v}</text>;
        })}
        <g ref={needle} transform={`rotate(${(pct * 1.8 - 90).toFixed(2)} ${CX} ${CY})`}>
          <line x1={CX} y1={CY + 14} x2={CX} y2={CY - R + 4} stroke="#F1F7FF" strokeWidth="1.4" />
          <path d={`M${CX - 4} ${CY - R + 16} L${CX} ${CY - R + 2} L${CX + 4} ${CY - R + 16}`} fill="#F1F7FF" />
        </g>
        <circle cx={CX} cy={CY} r="7" fill="#071E38" stroke="#F1F7FF" strokeWidth="1.4" />
        <circle cx={CX} cy={CY} r="1.8" fill="#F1F7FF" />
        <text x={CX} y={CY - 44} textAnchor="middle" fontFamily="Space Grotesk, sans-serif" fontWeight="700" fontSize="54" fill="#F1F7FF" style={{ fontVariantNumeric: "tabular-nums", paintOrder: "stroke", stroke: "#0B2D52", strokeWidth: 9, strokeLinejoin: "round" }}>
          <tspan ref={digits}>{Math.round(pct)}</tspan><tspan fontSize="22" dx="3" fill="#B4CBE6">%</tspan>
        </text>
        <text x={CX} y={CY - 26} textAnchor="middle" fontSize="9.5" letterSpacing="1.6" fill="#B4CBE6" fontFamily="IBM Plex Mono, monospace" style={{ paintOrder: "stroke", stroke: "#0B2D52", strokeWidth: 6 }}>{passed}/{total} REQUIRED RULES PASSED</text>
        <text x={CX - R - 14} y={CY + 16} textAnchor="start" fontSize="8.5" fill="#7FA0C6" fontFamily="IBM Plex Mono, monospace">0</text>
        <text x={CX + R + 14} y={CY + 16} textAnchor="end" fontSize="8.5" fill="#7FA0C6" fontFamily="IBM Plex Mono, monospace">100</text>
      </svg>
      <figcaption className="callout -mt-1 flex flex-wrap items-center justify-center gap-x-4 gap-y-1 text-[10px]">
        <span className="text-ink-faint">Outer band · products</span>
        <span className="flex items-center gap-1.5"><i className="h-[3px] w-4 bg-ink" />{bands.ready} ready</span>
        <span className="flex items-center gap-1.5"><i className="h-[3px] w-4 border-t-2 border-dashed border-ink-dim" />{bands.review} in review</span>
        <span className="flex items-center gap-1.5 text-pencil"><i className="h-[3px] w-4 bg-pencil" />{bands.blocked} blocked</span>
        {caption && <span className="w-full text-center normal-case tracking-normal text-ink-faint">{caption}</span>}
      </figcaption>
    </figure>
  );
}

interface Thread { x1: number; y1: number; x2: number; y2: number; label: string }

/**
 * Evidence thread: a leader line drawn from a value to its highlighted source line, with a dimension-style label.
 * `show(el, label)` on hover, `hide()` on leave. The target is whatever the source preview is highlighting right now.
 */
export function useEvidenceThread(targetSelector: string) {
  const [thread, setThread] = useState<Thread | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>();
  const src = useRef<{ from: HTMLElement; label: string } | null>(null);
  const measure = useCallback((): boolean => {
    const cur = src.current;
    if (!cur) return true;
    const to = document.querySelector<HTMLElement>(targetSelector);
    if (!to) return false;
    const a = cur.from.getBoundingClientRect(), b = to.getBoundingClientRect();
    if (b.width === 0 || b.bottom < 0 || b.top > innerHeight) { setThread(null); return true; }
    const leftward = b.left + b.width / 2 < a.left;
    setThread({ x1: leftward ? a.left - 4 : a.right + 4, y1: a.top + a.height / 2, x2: leftward ? Math.min(b.right + 6, a.left - 30) : b.left - 6, y2: b.top + b.height / 2, label: cur.label });
    return true;
  }, [targetSelector]);
  const hide = useCallback(() => { clearTimeout(timer.current); src.current = null; setThread(null); }, []);
  const show = useCallback((from: HTMLElement, label: string, delay = 0) => {
    clearTimeout(timer.current);
    src.current = { from, label };
    const draw = (tries: number) => {
      // the preview may still be loading the document this value came from
      if (!measure() && tries > 0) timer.current = setTimeout(() => draw(tries - 1), 160);
    };
    timer.current = setTimeout(() => draw(8), delay);
  }, [measure]);
  // the source panel scrolls its highlight into view: the leader line follows instead of going stale
  useEffect(() => {
    let raf = 0;
    const again = () => { cancelAnimationFrame(raf); raf = requestAnimationFrame(() => { measure(); }); };
    window.addEventListener("scroll", again, true);
    window.addEventListener("resize", again);
    return () => { cancelAnimationFrame(raf); window.removeEventListener("scroll", again, true); window.removeEventListener("resize", again); };
  }, [measure]);
  useEffect(() => () => clearTimeout(timer.current), []);

  const overlay = thread && (
    <svg className="pointer-events-none fixed inset-0 z-50 h-screen w-screen" aria-hidden data-testid="evidence-thread">
      <defs>
        <marker id="dn-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 0 L10 5 L0 10 z" fill="#CFEAFF" /></marker>
      </defs>
      <path key={thread.label} className="thread-path" pathLength={1} markerEnd="url(#dn-arrow)"
        d={`M${thread.x1} ${thread.y1} H${(thread.x1 + thread.x2) / 2} V${thread.y2} H${thread.x2}`} />
      <circle cx={thread.x1} cy={thread.y1} r="2.5" fill="#CFEAFF" />
      <g transform={`translate(${(thread.x1 + thread.x2) / 2}, ${Math.min(thread.y1, thread.y2) - 8})`}>
        <rect x={-(thread.label.length * 3.4 + 8)} y={-12} width={thread.label.length * 6.8 + 16} height={16} fill="#071E38" stroke="#CFEAFF" strokeWidth="0.75" />
        <text textAnchor="middle" y="0" fontSize="10.5" fill="#CFEAFF" fontFamily="IBM Plex Mono, monospace">{thread.label}</text>
      </g>
    </svg>
  );
  return { show, hide, overlay };
}
