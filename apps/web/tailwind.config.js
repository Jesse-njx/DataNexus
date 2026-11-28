/** @type {import('tailwindcss').Config} */
export default {
  content: ["./index.html", "./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        obsidian: "#0B0E14",
        graphite: "#141B24",
        steel: "#1C2530",
        line: "#263241",
        violet: { DEFAULT: "#8B5CF6", soft: "#A78BFA" },
        cyan: { DEFAULT: "#22D3EE" },
        mint: { DEFAULT: "#34D399" },
        amber: { DEFAULT: "#F59E0B" },
        danger: "#F05252",
        evidence: "#3B82F6",
        ink: { DEFAULT: "#E6EDF5", dim: "#9AA8B8", faint: "#64748B" },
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
