/** @type {import('tailwindcss').Config} */
// Every colour is a CSS variable (RGB triplet) defined per theme in src/styles/index.css.
// The token names predate the blueline theme: obsidian = page, graphite = panel, steel = inner wash, ink = text.
const v = (name) => `rgb(var(--dn-${name}) / <alpha-value>)`;
export default {
  content: ["./index.html", "./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        obsidian: v("obsidian"),
        graphite: v("graphite"),
        steel: v("steel"),
        line: v("line"),
        violet: { DEFAULT: v("violet"), soft: v("violet-soft") },
        cyan: { DEFAULT: v("cyan") },
        mint: { DEFAULT: v("mint") },
        amber: { DEFAULT: v("amber") },
        danger: v("danger"),
        evidence: v("evidence"),
        ink: { DEFAULT: v("ink"), dim: v("ink-dim"), faint: v("ink-faint") },
      },
      // Text needs 4.5:1 on paper, so status colours get a darker text variant than their fill/stroke.
      textColor: {
        amber: { DEFAULT: v("amber-text") },
        danger: v("danger-text"),
      },
      boxShadow: {
        // Drawings are flat: only popovers and modals are lifted.
        "2xl": "var(--dn-shadow-pop)",
      },
      fontFamily: {
        display: ["'Space Grotesk'", "Inter", "system-ui", "sans-serif"],
        sans: ["Inter", "system-ui", "sans-serif"],
        mono: ["'IBM Plex Mono'", "ui-monospace", "monospace"],
      },
    },
  },
  plugins: [],
};
