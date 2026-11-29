/**
 * A straight segment redrawn as a slightly unsteady pencil line: a smooth path through points nudged a pixel or two
 * off the true line. The nudges come from the segment's own coordinates, so a line never jitters between renders
 * and only shifts as much as its end points do.
 */
export function wobblyPath(x1: number, y1: number, x2: number, y2: number, amp = 1.6, seed = 0): string {
  const len = Math.hypot(x2 - x1, y2 - y1);
  if (len < 12) return `M${x1} ${y1} L${x2} ${y2}`;
  const steps = Math.max(2, Math.min(14, Math.round(len / 34)));
  const nx = -(y2 - y1) / len, ny = (x2 - x1) / len;
  const pts: [number, number][] = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    // fixed pseudo-noise per step; zero at both ends so the line still meets its nodes
    const o = i === 0 || i === steps ? 0 : Math.sin((i + seed) * 12.9898) * amp + Math.sin((i + seed) * 4.1414) * amp * 0.5;
    pts.push([x1 + (x2 - x1) * t + nx * o, y1 + (y2 - y1) * t + ny * o]);
  }
  let d = `M${pts[0][0].toFixed(1)} ${pts[0][1].toFixed(1)}`;
  for (let i = 1; i < pts.length - 1; i++) {
    const mx = (pts[i][0] + pts[i + 1][0]) / 2, my = (pts[i][1] + pts[i + 1][1]) / 2;
    d += ` Q${pts[i][0].toFixed(1)} ${pts[i][1].toFixed(1)} ${mx.toFixed(1)} ${my.toFixed(1)}`;
  }
  const last = pts[pts.length - 1];
  return `${d} L${last[0].toFixed(1)} ${last[1].toFixed(1)}`;
}
