import type { CSSProperties, ReactNode } from "react";

/**
 * Red-pencil marks, the way a checker marks up a print. Reviewer red is used for nothing else in the app.
 * Each mark is an SVG path stretched over its content and drawn once with stroke-dashoffset (see .pencil-stroke);
 * with reduced motion the finished mark is shown at once.
 */

/** A struck-through value: the reading a reviewer rejected. */
export function PencilStrike({ children, delay = 0 }: { children: ReactNode; delay?: number }) {
  return (
    <span className="relative inline-block max-w-full align-baseline" data-pencil="strike">
      <span className="opacity-70">{children}</span>
      <svg className="pointer-events-none absolute -inset-x-1 inset-y-0 h-full w-[calc(100%+0.5rem)] overflow-visible" viewBox="0 0 100 20" preserveAspectRatio="none" aria-hidden>
        <path className="pencil-stroke" d="M1 12 C 18 8, 34 14, 52 10 S 84 12, 99 8" style={{ "--len": 420, "--d": `${delay}ms` } as CSSProperties} />
      </svg>
    </span>
  );
}

/** A circled value: the reading a reviewer accepted, or a conflict that still needs one. */
export function PencilCircle({ children, delay = 0 }: { children: ReactNode; delay?: number }) {
  return (
    <span className="relative inline-block max-w-full px-3 py-1 align-baseline" data-pencil="circle">
      {children}
      <svg className="pointer-events-none absolute -inset-x-1 -inset-y-0.5 h-[calc(100%+0.25rem)] w-[calc(100%+0.5rem)] overflow-visible" viewBox="0 0 100 40" preserveAspectRatio="none" aria-hidden>
        <path className="pencil-stroke" d="M 9 24 C 5 9, 38 1, 68 3 C 97 5, 100 30, 72 37 C 42 43, 4 39, 3 21 C 3 11, 13 5, 27 4"
          style={{ "--len": 900, "--d": `${delay}ms` } as CSSProperties} />
      </svg>
    </span>
  );
}

/** A reviewer's annotation: red mono text under a short red rule. */
export function PencilNote({ children, className = "" }: { children: ReactNode; className?: string }) {
  return <div className={`pencil-note ${className}`} data-pencil="note">{children}</div>;
}

/** The underline a draftsman pencils under a title. */
export function PencilUnderline({ children }: { children: ReactNode }) {
  return (
    <span className="relative inline-block whitespace-nowrap">
      {children}
      <svg className="pointer-events-none absolute -bottom-[0.14em] left-0 h-[0.22em] w-full overflow-visible" viewBox="0 0 100 10" preserveAspectRatio="none" aria-hidden>
        <path className="pencil-stroke" d="M1 6 C 20 2, 38 9, 58 5 S 88 3, 99 6" style={{ "--len": 420, "--d": "500ms", strokeWidth: 3.5 } as CSSProperties} />
      </svg>
    </span>
  );
}
