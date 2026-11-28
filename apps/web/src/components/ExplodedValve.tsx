/**
 * Original vector illustration of a two-piece ball valve in exploded view (illustrative, not CAD).
 * Parts move with CSS transforms only (GPU friendly); "core" converges everything into the Product Data Core.
 */
export type ValvePhase = "assembled" | "exploded" | "core";

interface Part {
  id: string;
  dx: number;
  dy: number;
  el: JSX.Element;
}

const STEEL = "url(#dn-steel)";
const EDGE = "#9AA8B8";

export function ExplodedValve({ phase }: { phase: ValvePhase }) {
  const parts: Part[] = [
    {
      id: "capL", dx: -118, dy: 0,
      el: (
        <g>
          <path d="M150 230 l18 -34 h44 l18 34 l-18 34 h-44 z" fill={STEEL} stroke={EDGE} strokeWidth="1.5" />
          <rect x="118" y="212" width="36" height="36" rx="4" fill="#1C2530" stroke={EDGE} />
          <circle cx="190" cy="230" r="14" fill="#0B0E14" stroke="#22D3EE" strokeWidth="1.5" />
        </g>
      ),
    },
    {
      id: "seatL", dx: -80, dy: 0,
      el: <ellipse cx="262" cy="230" rx="10" ry="38" fill="#2A3442" stroke="#A78BFA" strokeWidth="2" />,
    },
    {
      id: "body", dx: 0, dy: 0,
      el: (
        <g>
          <rect x="280" y="176" width="160" height="108" rx="22" fill={STEEL} stroke={EDGE} strokeWidth="1.5" />
          <rect x="270" y="196" width="14" height="68" rx="3" fill="#2A3442" stroke={EDGE} />
          <rect x="436" y="196" width="14" height="68" rx="3" fill="#2A3442" stroke={EDGE} />
          <path d="M300 190 h120" stroke="rgba(255,255,255,0.35)" strokeWidth="2" />
          <rect x="340" y="150" width="40" height="30" rx="4" fill={STEEL} stroke={EDGE} />
        </g>
      ),
    },
    {
      id: "ball", dx: 0, dy: 112,
      el: (
        <g>
          <circle cx="360" cy="230" r="40" fill="url(#dn-ball)" stroke="#E6EDF5" strokeWidth="1.2" />
          <ellipse cx="360" cy="230" rx="14" ry="22" fill="#0B0E14" stroke="#22D3EE" strokeWidth="1.5" />
        </g>
      ),
    },
    {
      id: "seatR", dx: 80, dy: 0,
      el: <ellipse cx="458" cy="230" rx="10" ry="38" fill="#2A3442" stroke="#A78BFA" strokeWidth="2" />,
    },
    {
      id: "capR", dx: 118, dy: 0,
      el: (
        <g>
          <path d="M490 230 l18 -34 h44 l18 34 l-18 34 h-44 z" fill={STEEL} stroke={EDGE} strokeWidth="1.5" />
          <rect x="566" y="212" width="36" height="36" rx="4" fill="#1C2530" stroke={EDGE} />
          <circle cx="530" cy="230" r="14" fill="#0B0E14" stroke="#22D3EE" strokeWidth="1.5" />
        </g>
      ),
    },
    {
      id: "stem", dx: 0, dy: -38,
      el: (
        <g>
          <rect x="352" y="104" width="16" height="50" rx="3" fill="#C8D2DE" stroke={EDGE} />
          <rect x="346" y="120" width="28" height="6" rx="2" fill="#8B5CF6" />
        </g>
      ),
    },
    {
      id: "handle", dx: 30, dy: -62,
      el: (
        <g>
          <rect x="330" y="86" width="210" height="22" rx="11" fill="#8B5CF6" stroke="#C4B5FD" strokeWidth="1.2" />
          <circle cx="360" cy="97" r="7" fill="#0B0E14" stroke="#C4B5FD" />
        </g>
      ),
    },
  ];

  const offset = (p: Part) => {
    if (phase === "exploded") return `translate(${p.dx}px, ${p.dy}px)`;
    if (phase === "core") return `translate(0px, 0px) scale(0.2)`;
    return "translate(0px, 0px)";
  };

  const labels = [
    { x: 40, y: 92, tx: 150, ty: 230, k: "SKU", v: "V-200" },
    { x: 592, y: 70, tx: 432, ty: 186, k: "Material", v: "Brass C46500" },
    { x: 600, y: 360, tx: 520, ty: 270, k: "Dimensions", v: "140 mm face-to-face" },
    { x: 40, y: 380, tx: 360, ty: 350, k: "Country of origin", v: "CA · to verify" },
  ];

  return (
    <svg viewBox="0 0 760 460" className="h-full w-full" role="img" aria-label="Illustrative exploded view of a ball valve with floating data labels for SKU, material, dimensions and country of origin">
      <defs>
        <linearGradient id="dn-steel" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#CBD5E1" />
          <stop offset="0.45" stopColor="#64748B" />
          <stop offset="1" stopColor="#334155" />
        </linearGradient>
        <radialGradient id="dn-ball" cx="0.35" cy="0.3" r="0.8">
          <stop offset="0" stopColor="#F1F5F9" />
          <stop offset="0.6" stopColor="#94A3B8" />
          <stop offset="1" stopColor="#334155" />
        </radialGradient>
        <radialGradient id="dn-core">
          <stop offset="0" stopColor="#22D3EE" stopOpacity="0.9" />
          <stop offset="0.5" stopColor="#8B5CF6" stopOpacity="0.45" />
          <stop offset="1" stopColor="#8B5CF6" stopOpacity="0" />
        </radialGradient>
      </defs>
      {/* axis */}
      <line x1="60" y1="230" x2="700" y2="230" stroke="#263241" strokeDasharray="4 6" />
      <line x1="360" y1="40" x2="360" y2="400" stroke="#263241" strokeDasharray="4 6" />
      <circle cx="360" cy="230" r={phase === "core" ? 120 : 0} fill="url(#dn-core)" style={{ transition: "r 700ms ease-out" }} />
      {parts.map((p) => (
        <g key={p.id} style={{ transform: offset(p), transformOrigin: "360px 230px", transformBox: "view-box", transition: "transform 1100ms cubic-bezier(.2,.8,.2,1)" }}>
          {p.el}
        </g>
      ))}
      {labels.map((l) => (
        <g key={l.k} style={{ opacity: phase === "exploded" ? 1 : 0, transition: "opacity 500ms ease" }}>
          <line x1={l.tx} y1={l.ty} x2={l.x + 70} y2={l.y + 22} stroke="#3B82F6" strokeWidth="1" strokeDasharray="3 3" />
          <circle cx={l.tx} cy={l.ty} r="3" fill="#3B82F6" />
          <rect x={l.x} y={l.y} width="150" height="44" rx="8" fill="rgba(20,27,36,0.92)" stroke="#263241" />
          <text x={l.x + 10} y={l.y + 17} fill="#64748B" fontSize="10" fontFamily="IBM Plex Mono" letterSpacing="1.4">{l.k.toUpperCase()}</text>
          <text x={l.x + 10} y={l.y + 34} fill="#E6EDF5" fontSize="12.5" fontFamily="Inter">{l.v}</text>
        </g>
      ))}
    </svg>
  );
}
