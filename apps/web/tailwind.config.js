/** @type {import('tailwindcss').Config} */
export default {
  content: ["./index.html", "./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        // CYANOTYPE: Prussian blueprint blue, white linework. Saturated colour is rationed to two signals:
        // evidence blue-white (source links) and reviewer red (conflicts, corrections). Amber = missing only.
        obsidian: "#071E38",
        graphite: "#0B2D52",
        steel: "#12406F",
        line: "#3F6592",
        violet: { DEFAULT: "#B9CDE6", soft: "#D6E3F3" },
        cyan: { DEFAULT: "#A9E4FF" },
        mint: { DEFAULT: "#E6F3FF" },
        amber: { DEFAULT: "#F2B441" },
        danger: "#FF4D3D",
        pencil: "#FF4D3D",
        evidence: "#CFEAFF",
        ink: { DEFAULT: "#F1F7FF", dim: "#B4CBE6", faint: "#7FA0C6" },
      },
      borderRadius: { md: "2px", lg: "2px", xl: "2px", "2xl": "3px" },
      fontFamily: {
        display: ["'Space Grotesk'", "Inter", "system-ui", "sans-serif"],
        sans: ["Inter", "system-ui", "sans-serif"],
        mono: ["'IBM Plex Mono'", "ui-monospace", "monospace"],
      },
    },
  },
  plugins: [],
};
