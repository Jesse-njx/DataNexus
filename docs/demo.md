# Demo script (about 2 minutes, from an empty workspace)

Start the stack with `./scripts/demo.sh`, then open http://localhost:5174.

## Guided path (recommended; this is what to film)

Click **Start live demo**. A coach panel in the bottom corner lists, for each step, the page you should be on and numbered clicks ("Click X in Y"); the current click is outlined on the page with a small tag naming it, **Show me** scrolls to it, and the list icon in the panel header shows all 11 steps with progress. Sub-steps tick off from what is actually on the page (the radio picked, the reason typed, the preview open); it advances only on real events (API success, job finished, session role, route). It is covered by the Playwright test `guided live demo` in `apps/web/e2e/demo.spec.ts`.

1. **Start live demo** on `/`: real sign-in as Analyst (Arjun), lands on the operator console `/home`.
2. If the workspace already has data, the coach offers **Reset demo workspace** (signs in as Owner, resets, signs back in as Analyst). On an empty workspace this step passes by itself.
3. Coach → **Open Ingest**, then click **Load demo dataset & run pipeline** (outlined).
4. The pipeline page plays the real job events. When the job finishes the coach states the elapsed time and counts, and the page shows "What this run did" (database counts only).
5. Click **Continue to product graph**.
6. Click **Review →** next to P-100 *materials* in the conflicts list.
7. Click the quote on a candidate (e.g. the PDF one) to see the page line or CSV row.
8. Coach: **Sign in as Reviewer** (real sign-in as Rosa; you stay on the same field).
9. Choose **Use this value** on the PDF candidate, type a reason, click **Confirm materials as reviewed**. The coach shows the revision and the readiness before and after.
10. Coach → **Open readiness report**: the printable one-page report; **Download HTML** saves it.
11. Coach → **Open Readiness & export**, click **Preview export**, then **Confirm & generate draft CSV**. The coach shows the file name and SHA-256; **Download** it.
12. Coach → **Back to home**: one conflict and one missing field remain in "Needs attention"; the 3D graph shows the remaining conflict.

Optional extras: Ingest → **Scan with camera** (photo of a printed label with a SKU; shows kept, used and dropped OCR lines), Graph → **3D overview**, the command drawer (⌘K) with its "Answered by" label.

## Manual path (v1)

Logging in now lands on `/home`; open **Ingest** from the nav for step 3. On the product page an Analyst sees **Sign in as Reviewer (Rosa) to confirm** instead of switching from the user menu (both work).

Every step below runs against the real API and database. The Playwright spec `apps/web/e2e/demo.spec.ts` automates the same path, steps 1 to 11.

| # | Click / action | What the judge sees | What is real |
|---|---|---|---|
| 0 | (Optional) On `/`, click **Owner**. Open the user menu, top right, and choose **Reset demo workspace** → **Reset demo data**. | Empty demo workspace | Deletes only the demo tenant's documents, products, jobs and exports. The other tenant is untouched. |
| 1 | On `/`, wait about 0.5 s | The SVG ball valve explodes into labelled parts: SKU, Material, Dimensions, Origin | Illustrative SVG; it is labelled as such |
| 2 | Click **Analyst** (or **Owner**) | Lands on **Ingest** | Real server session: an HttpOnly cookie and a hashed token |
| 3 | Click **Load demo dataset & run pipeline** | Navigates to **Pipeline** | Seven synthetic files, including an image-only scan, go through the normal upload validation, and a job starts |
| 4 | Watch about 10 s, or click **Skip to end** | The stage nodes light up in order. The sample area shows raw source text with the extracted span highlighted, next to the JSON. Quality counters: conflicts 2, missing required 1. The newsletter is tagged *irrelevant*. The OCR stage reads the scanned F-300 inspection record and the text printed on the two renders locally. | Every node, count and duration is replayed from persisted job events (SSE). Nothing is random. |
| 5 | Click **Continue to product graph** | Overview graph of 3 products, their source documents and the supplier. Red dashed **contradicts** edges go from the issue nodes *Conflict: materials* (P-100) and *Conflict: mass* (V-200). F-300 shows *Missing: country_of_origin*. | Built from database joins |
| 6 | (Optional) Click the **P-100** chip | Product subgraph. Each conflicting field expands into its evidence nodes, joined by a contradicts edge. | Tick "Show evidence for every field" to expand everything |
| 7 | In the right-hand list, click **Review →** next to *Conflict: materials* (or click the red edge) | Product page for P-100, `materials` selected, status **Conflict**, readiness shown as e.g. `x/12` | — |
| 8 | Click **Show source** on the CSV candidate | The CSV preview jumps to the P-100 row, and the `material` cell is highlighted: "Cast iron ASTM A48" | The anchor (row and column) is stored with the evidence |
| 9 | Click **Show source** on the PDF candidate | pdf.js renders page 1 of the spec sheet, with a blue box on the "Stainless steel 316" line | The bbox was extracted by pdfplumber and stored with the evidence |
| 10 | Open the user menu, top right, and under *Switch sample role* choose **Reviewer** | The header shows the Reviewer (Rosa) | A new session with the reviewer role. An Analyst gets 403 from the API for review actions. |
| 11 | Choose **Use this value** on the PDF candidate. Type the reason "PDF data sheet is the controlled document; CSV export is outdated". Click **Confirm materials as reviewed**. | "Saved revision v2 …". `materials` shows **Reviewed** and the readiness number changes. | Optimistic concurrency (If-Match). The revision row, reason and audit log are all persisted. Both candidates are still visible. |
| 12 | Reload the page | The same state | Nothing is held client-side only |
| 13 | Click **Readiness & export** in the nav | Before/after table, per-product readiness, and the open issues list | Readiness = passed required ÷ applicable required |
| 14 | (Optional) Click **Propose demo-schema candidates** for a product | `DEMO-CAND-*` codes with status *proposed* and a link to the CBSA Customs Tariff | Placeholders, not HS codes |
| 15 | Leave **CSV** and **Draft export** selected. Click **Preview export**, then **Confirm & generate draft CSV**, then **Download**. | A real `.csv` downloads. Its first line is `# DRAFT EXPORT …`, then the `schema_version=dn-product-schema@1.0` line. There is one row per product, with P-100 = stainless steel 316, plus evidence refs. The SHA-256 is shown in the UI. | Formula-injection-safe cells. The hash matches the `X-Content-SHA256` header. |

## Talking points (honest)

- "If we can't show where it came from, we don't call it verified." Unreviewed values are labelled *Corroborated* or *Single source*, never *verified*.
- AI is optional. With `AI_MODE=disabled` the demo is identical, because extraction is deterministic. Documents reach the external model only after an Owner opts in on the Ingest page.
- Optional: open F-300 → `mass` → **Show source** on the scan candidate. The scanned page renders with the OCR line boxed, and an amber note says the value was read by OCR.
- Not shown, because it is not implemented: real tariff classification. The 3D graph is an SVG overview; review happens in the 2D graph and the product page.

## Recovery

- If you click things out of order, everything is driven by server state, so any route can be reloaded.
- If you want a clean slate, use **Reset demo workspace** (Owner), then **Load demo dataset** again. The results are deterministic: the same SKUs, conflicts and readiness every time (`test_deterministic_results_after_reset`).
