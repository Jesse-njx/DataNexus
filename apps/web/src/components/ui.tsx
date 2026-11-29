import { useEffect, useRef, type ReactNode } from "react";
import { AlertTriangle, Loader2, X } from "lucide-react";
import type { FieldStatus } from "../lib/types";
import { Bar } from "./motion";

export function Spinner({ label = "Loading" }: { label?: string }) {
  return (
    <span className="inline-flex items-center gap-2 text-sm text-ink-dim" role="status">
      <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> {label}
    </span>
  );
}

export function ErrorBox({ error, onRetry }: { error: unknown; onRetry?: () => void }) {
  const msg = error instanceof Error ? error.message : String(error);
  return (
    <div role="alert" className="flex items-start gap-3 rounded-lg border border-danger/40 bg-danger/10 p-3 text-sm text-ink">
      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-danger" aria-hidden />
      <div className="flex-1">{msg}</div>
      {onRetry && (
        <button className="btn-ghost !py-1 text-xs" onClick={onRetry}>
          Try again
        </button>
      )}
    </div>
  );
}

export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="rounded-xl border border-dashed border-line p-8 text-center">
      <div className="font-display text-lg text-ink">{title}</div>
      {children && <div className="mt-2 text-sm text-ink-dim">{children}</div>}
    </div>
  );
}

const STATUS_STYLE: Record<string, { cls: string; label: string }> = {
  missing: { cls: "hatch-missing border-amber/60 bg-graphite text-amber", label: "Missing" },
  conflict: { cls: "border-danger/60 bg-danger/10 text-danger", label: "Conflict" },
  reviewed: { cls: "border-mint/50 bg-mint/10 text-mint", label: "Reviewed" },
  corroborated: { cls: "border-evidence/50 bg-evidence/10 text-evidence", label: "Corroborated" },
  single_source: { cls: "border-line bg-steel text-ink-dim", label: "Single source" },
  ready: { cls: "border-mint/50 bg-mint/10 text-mint", label: "Ready" },
  needs_review: { cls: "border-amber/50 bg-amber/10 text-amber", label: "Needs review" },
  pass: { cls: "border-mint/50 bg-mint/10 text-mint", label: "Pass" },
  fail: { cls: "border-danger/60 bg-danger/10 text-danger", label: "Fail" },
  not_applicable: { cls: "border-line bg-steel text-ink-faint", label: "N/A" },
  proposed: { cls: "border-line bg-steel text-ink-dim", label: "Proposed" },
};

export function StatusPill({ status, label }: { status: FieldStatus | string; label?: string }) {
  const s = STATUS_STYLE[status] ?? { cls: "border-line bg-steel text-ink-dim", label: status };
  return (
    <span className={`inline-flex items-center whitespace-nowrap rounded-full border px-2 py-0.5 font-mono text-[10.5px] uppercase tracking-wide ${s.cls}`}>
      {label ?? s.label}
    </span>
  );
}

export function DataModeBadge({ mode }: { mode: "Sample dataset" | "Live source" | "Cached snapshot" | "Simulation" }) {
  return (
    <span className="inline-flex items-center gap-1.5 rounded-full border border-amber/40 bg-amber/10 px-2.5 py-0.5 font-mono text-[10.5px] uppercase tracking-wider text-amber">
      <span className="h-1.5 w-1.5 rounded-full bg-amber" aria-hidden /> {mode}
    </span>
  );
}

export function Stat({ label, value, sub, tone = "ink" }: { label: string; value: ReactNode; sub?: ReactNode; tone?: "ink" | "danger" | "amber" | "mint" | "cyan" }) {
  const toneCls = { ink: "text-ink", danger: "text-danger", amber: "text-amber", mint: "text-mint", cyan: "text-ink" }[tone];
  return (
    <div className="min-w-0">
      <div className="eyebrow">{label}</div>
      <div className={`mt-1 font-display text-4xl font-bold tabular-nums leading-none ${toneCls}`}>{value}</div>
      {sub && <div className="mt-1 text-xs text-ink-faint">{sub}</div>}
    </div>
  );
}

export function Modal({ open, title, onClose, children }: { open: boolean; title: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const prev = document.activeElement as HTMLElement | null;
    const el = ref.current;
    const focusables = () => Array.from(el?.querySelectorAll<HTMLElement>('button, [href], input, textarea, select, [tabindex]:not([tabindex="-1"])') ?? []);
    focusables()[0]?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
      if (e.key === "Tab") {
        const f = focusables();
        if (!f.length) return;
        if (e.shiftKey && document.activeElement === f[0]) {
          e.preventDefault();
          f[f.length - 1].focus();
        } else if (!e.shiftKey && document.activeElement === f[f.length - 1]) {
          e.preventDefault();
          f[0].focus();
        }
      }
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      prev?.focus();
    };
  }, [open, onClose]);
  if (!open) return null;
  return (
    <div className="overlay-in fixed inset-0 z-50 flex items-center justify-center bg-[var(--dn-scrim)] p-4" onMouseDown={onClose}>
      <div ref={ref} role="dialog" aria-modal="true" aria-label={title} className="panel scale-in w-full max-w-lg !bg-graphite shadow-2xl" onMouseDown={(e) => e.stopPropagation()}>
        <div className="panel-head">
          <h2 className="font-display text-base font-semibold">{title}</h2>
          <button className="rounded p-1 text-ink-dim hover:text-ink" onClick={onClose} aria-label="Close dialog">
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="p-4">{children}</div>
      </div>
    </div>
  );
}

/** Required rules passed, as a single neutral bar that grows on mount and animates when a review changes it. */
/** The mono title block of a drawing frame. Absolute (bottom-right of a `panel`) by default; `inline` makes it a footer row. */
export function TitleBlock({ no, sheet = "1/1", inline = false }: { no: string; sheet?: string; inline?: boolean }) {
  const text = <>DWG. NO. {no} · SHEET {sheet}</>;
  if (inline) return <div className="flex justify-end border-t border-line" aria-hidden><span className="title-block !static !border-t-0">{text}</span></div>;
  return <span className="title-block" aria-hidden>{text}</span>;
}

export function ReadinessBar({ passed, total, delay = 0 }: { passed: number; total: number; delay?: number }) {
  return <Bar value={passed} max={total} delay={delay} label="Required rules passed" />;
}
