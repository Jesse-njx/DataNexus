/**
 * Theme colours for places that need a colour string instead of a Tailwind class (SVG attributes, React Flow styles).
 * Each value is a CSS variable reference, so it follows the active theme in styles/index.css; nothing here is a fixed hex.
 */
const v = (name: string) => `rgb(var(--dn-${name}))`;
/** Same token with an alpha, e.g. alpha("danger", 0.08). */
export const alpha = (name: string, a: number) => `rgb(var(--dn-${name}) / ${a})`;

export const C = {
  paper: v("obsidian"),
  panel: v("graphite"),
  wash: v("steel"),
  rule: v("line"),
  ink: v("ink"),
  inkDim: v("ink-dim"),
  inkFaint: v("ink-faint"),
  /** Structural linework: blueprint blue on the blueline sheet. */
  linework: v("linework"),
  evidence: v("evidence"),
  conflict: v("danger"),
  conflictText: v("danger-text"),
  missing: v("amber"),
  missingText: v("amber-text"),
  ready: v("mint"),
} as const;
