# DataNexus light theme: "blueline print"

Front-end only. No API, data, demo-flow, login or font changes.

## Implementation approach

The theme is a set of CSS variables, not scattered overrides.

- `apps/web/src/styles/index.css` defines every colour as an RGB triplet under
  `:root, [data-theme="blueline"]`. The previous graphite theme is kept intact under
  `[data-theme="dark"]`.
- `apps/web/tailwind.config.js` maps the existing colour names (`obsidian`, `graphite`, `steel`,
  `line`, `ink`, `violet`, `danger`, ...) to `rgb(var(--dn-*) / <alpha-value>)`, so existing
  utility classes pick up the new theme without renaming.
- `apps/web/src/lib/theme.ts` exposes the same variables as `C.*` / `alpha()` strings for SVG and
  React Flow, which cannot use Tailwind classes. No hex literals remain in components.

**Reverting:** set `data-theme="dark"` on `<html>` in `apps/web/index.html` to get the old palette
back, or revert this single commit.

## Token table (blueline)

| Token | Value | Use |
| --- | --- | --- |
| `--dn-obsidian` (paper) | `#F7F5EF` | Page base, with 10px/50px grid at `rgba(30,80,160,0.06)` |
| `--dn-graphite` (panel) | `#FFFFFF` | Drawing-frame fill |
| `--dn-steel` | `#EEF3FA` | Inset fills, table headers |
| `--dn-line` | `#C9D6E8` | Inner rules |
| frame hairline | `#1E4E8C` at 40% | Panel border and corner ticks |
| `--dn-ink` | `#12283F` | Body text |
| `--dn-ink-dim` | `#3A526E` | Secondary text |
| `--dn-ink-faint` | `#566C88` | Mono labels, hashes |
| `--dn-violet` / `--dn-cyan` (linework) | `#1E4E8C` | Headings, structural lines, graph edges |
| `--dn-evidence` | `#1D5FD1` | Evidence links |
| `--dn-danger` | `#E03A2B` | Red-pencil marks, conflict edges, blocked dial zone |
| `--dn-danger-text` | `#C4281C` | Red text (conflicts and reviewer annotations only) |
| `--dn-amber` | `#B97A1E` | Missing hatch |
| `--dn-amber-text` | `#8A580E` | Amber text |
| `--dn-mint` | `#1F7A4D` | Ready / resolved |

Shadows are removed from panels; only modals and popovers keep a soft blue-grey shadow. The
cyan-to-violet gradient is gone everywhere, including the landing headline, which is ink-blue with a
red-pencil underline stroke.

## Surfaces

- **Frames**: `.panel` is a white drawing frame with a 40% ink-blue hairline and corner ticks. Major
  frames carry a mono title block (`DWG. NO. DN-00` to `DN-04`, `DN-03R` for review).
- **Graph 2D**: blue leader lines, callout node frames, conflict edges as red dashed hand-wobbled
  paths. Layout row pitch now follows the frame aspect ratio; fit padding is 4%. Occupancy went from
  about 60% to 94% x 96% of the frame.
- **Graph 3D**: the scene is SVG, so it is rendered light (blue wireframe on white). Occupancy went
  from 52% to 90% x 92%.
- **Readiness dial**: blue ticks, ink needle, red only for the blocked segment, amber hatch for open.
  Ring segments and the centre percentage are both computed from rules (passed vs not), so they
  agree.
- **Ingest / pipeline**: white rows, blue line icons, blue-grey mono hashes, blue scan band.
- **Review**: accepted value circled in red pencil, rejected candidate struck through with a
  `REJECTED` tag, reviewer note as red mono text with a red rule. All are SVG stroke-draw animations
  and are static under `prefers-reduced-motion`.
- **Landing**: white sheet, ink-blue headline, exploded valve as blue linework with a red
  "to verify" leader, approval stamp in blue mono.
- **Info popovers**: restyled as `NOTES` blocks in title-block style.

## Kept dark

Nothing. The 3D graph is SVG rather than WebGL, so no framed dark inset was needed. The sample
product render PNGs are dark-background images; they are shown through a CSS "print" filter
(`.render-print`) instead of being regenerated.

## Contrast spot-checks

| Foreground | on paper | on white | on steel |
| --- | --- | --- | --- |
| ink `#12283F` | 13.75 | 14.99 | 13.44 |
| ink-dim `#3A526E` | 7.37 | 8.04 | 7.21 |
| ink-faint `#566C88` | 4.94 | 5.39 | 4.83 |
| linework `#1E4E8C` | 7.63 | 8.32 | 7.46 |
| evidence `#1D5FD1` | 5.34 | 5.82 | 5.22 |
| danger-text `#C4281C` | 5.25 | 5.73 | 5.14 |
| amber-text `#8A580E` | 5.53 | 6.03 | 5.41 |
| mint `#1F7A4D` | 4.88 | 5.32 | 4.77 |

The prompt's reviewer red `#E03A2B` (4.37 on white) and amber `#B97A1E` (3.58) are below 4.5:1, so
they are used for strokes, hatches and marks only; text uses the darker `-text` variants.

## Checks

- `tsc -b`, `eslint src --max-warnings=0`: clean.
- `vitest`: 12/12. Playwright e2e: 2/2 (core demo path, guided live demo).
- `./scripts/demo.sh` started both servers; the e2e suite passed against it.
- No console errors during the screenshot run.

## Screenshots

| Surface | File |
| --- | --- |
| Landing | `01-landing.png` |
| Home | `02-home.png`, `02-home-after-review.png` |
| Ingest | `03-ingest.png` |
| Pipeline | `04-pipeline.png` |
| Graph 2D | `05-graph-2d.png`, `05-graph-2d-product.png` |
| Graph 3D | `06-graph-3d.png` |
| Review, conflict open | `07-review-conflict.png` |
| Review, resolved | `08-review-resolved.png`, `08-review-resolved-drawer.png` |
| Readiness and export | `09-readiness-export.png` |
