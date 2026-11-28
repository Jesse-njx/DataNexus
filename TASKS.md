# TASKS

Status as of 2026-11-28. Nothing has been committed, pushed or deployed.

## Done (P0 core path)

- [x] One-command local start (`scripts/dev.sh`): venv, pinned dependencies, fixtures, Alembic, idempotent seed, API on :8102, web on :5174
- [x] Synthetic demo dataset: HTML, a 2-page PDF, CSV, an irrelevant DOCX and 2 illustrative PNGs, with deliberate conflicts and a missing value
- [x] Upload security: magic bytes, size and count caps, OOXML zip safety and macros, encrypted PDFs, image pixel cap and EXIF strip, SHA-256 dedupe
- [x] Sandboxed parser subprocess with chunks and anchors (PDF bbox, row and column, CSS selector)
- [x] Deterministic extraction and normalisation (mm, kg, ISO country, materials); every quote is a substring of its chunk
- [x] Entity resolution by SKU; conflicts keep both candidates; missing values stay null
- [x] Pipeline job: monotonic events, single terminal event, cancel, retry, `partial` status; SSE with Last-Event-ID, heartbeat and JSON polling fallback
- [x] Review flow: reason required, versioned revisions, If-Match / expected_version (409 stale, 428 missing), audit log
- [x] Ruleset demo-ca-export@1.0.0; readiness = passed required ÷ applicable required; mark-ready gate
- [x] Demo-schema tariff candidates (`DEMO-CAND-*`, proposed, with a CBSA link)
- [x] Exports: CSV, JSON and ZIP (manifest with SHA-256), schema_version, refs, CSV formula-injection escaping, DRAFT banner, `X-Content-SHA256`
- [x] Sessions (hashed token, HttpOnly), 4 roles enforced server-side, tenant isolation, Origin and CSRF header check, login rate limit
- [x] Problem Details errors, `/healthz`, `/readyz`, `/api/v1/capabilities`, Idempotency-Key (pipelines, web import, exports)
- [x] SSRF-safe single-page web import with tests (mock resolver and opener, no network)
- [x] AI provider (OpenAI-compatible) with retries, timeouts, budget, circuit breaker; workspace "allow external model" consent (default off); LLM chunk cache
- [x] UI: Launch hero with one-click roles; Ingest; Pipeline (replayed real events); Graph (overview and product subgraph); Product (PDF bbox and CSV row jump); Readiness & Export; command drawer; read-aloud summary
- [x] AI provider chain: primary → fallback provider (`AI_FALLBACK_*`, tried once on timeout, connection error, 5xx/429/402) → rules or deterministic. Responses, the drawer badge, audit records and pipeline events name the provider and the model id it *returned*.
- [x] Command drawer: explains every rule-based answer, has a short timeout (`AI_COMMAND_TIMEOUT_SECONDS=12` per attempt, no 5xx retries), shows a pending state with an elapsed counter, and handles wider phrasings in the rule fallback.
- [x] Local OCR (rapidocr-onnxruntime 1.4.4) in the sandboxed worker, for images and PDFs without a text layer. Evidence carries page + bbox, and the PDF/image preview highlights the OCR line. The demo includes an image-only F-300 inspection scan.
- [x] Disabled buttons show a one-line reason (run pipeline, web import, review confirm, export preview, draft generate).
- [x] Docs: README, docs/architecture.md, docs/threat-model.md, docs/demo.md, docs/assets.md

## Done (v2, branch v2-hackathon, uncommitted)

- [x] Guided "Start live demo" coach (landing + home), advancing on real events; reset branch; one-click real Reviewer sign-in on the review step (RBAC unchanged)
- [x] Operator console `/home` (`GET /dashboard`): greeting, 4 KPI cards with "how computed", 3D graph, files-to-reviewed chart, readiness per product, needs-attention list, latest run summary, role permissions, audit activity
- [x] Work summary per run (`GET /pipelines/{id}/summary`): counts and job timestamps only
- [x] Document scanner on Ingest (camera / file → upload validation → pipeline OCR → `GET /documents/{id}/ocr` overlay with kept, used and dropped lines); EXIF orientation applied before stripping
- [x] Readiness report page + downloadable HTML (`GET /products/{id}/report[.html]`)
- [x] 3D product graph (SVG, deterministic 3D force layout, `GET /graph/full`); capabilities `graph_3d.available = true`
- [x] Command drawer: engine status, "Answered by" label, human-in-the-loop boundary, Owner toggle for external model access
- [x] `scripts/demo.sh` one-command start; mobile fixes at 375 px (Ingest source list, coach docking)

## Verification (v2 run, 2026-11-28)

| Command | Result |
|---|---|
| `cd services/api && .venv/bin/python -m pytest -q -p no:cacheprovider` | **90 passed** (81 v1 + 9 in `tests/test_insights.py`) |
| `cd apps/web && npx tsc -b --noEmit && npx eslint src --max-warnings=0` | clean |
| `cd apps/web && npx vitest run` | **12 passed** (4 files) |
| `cd apps/web && npx vite build` | built |
| `cd apps/web && npx playwright test --repeat-each=2` (stack running) | **4 passed** (core demo path + guided live demo, twice each) |
| Guided live demo at 375 x 812 (temporary copy of the spec) | passed |

## Verification (v1 run, 2026-11-28)

| Command | Result |
|---|---|
| `cd services/api && .venv/bin/python -m pytest -q -p no:cacheprovider` | **81 passed** (about 60 s; OCR runs on each demo-fixture pipeline) |
| `cd apps/web && npx tsc -b --noEmit` | clean |
| `cd apps/web && npx eslint src --max-warnings=0` | clean |
| `cd apps/web && npx vitest run` | **10 passed** (3 files) |
| `cd apps/web && npx vite build` | built |
| `cd apps/web && npx playwright test` (stack running) | **1 passed**; also passed with `--repeat-each=2` |
| `cd apps/web && npx playwright test -c playwright.screenshots.config.ts` | **1 passed**: 30 PNGs in `docs/screenshots/` (adds `command-drawer-*` and `product-ocr-*`), no console errors, no horizontal overflow |
| Grep of `apps/web/dist`, docs, source, tests, fixtures and logs for the AI key values | 0 matches |

Live provider checks, run once each with tiny prompts:
- The primary (`spur-glm-5-3`) answered "ok" through the chain in 1.3 s.
- The fallback key alone returned **HTTP 402** in 0.13 s.
- With the primary forced unreachable, the chain reported "primary unreachable; fallback HTTP 402" in 1.2 s, and callers then use rules.
- The fallback model has **not** been observed answering.

## Not done / stubbed (labelled in the UI where relevant)

- [ ] OCR limits: printed text only (no handwriting or table structure), at most 10 PDF pages per document, lines under 0.6 confidence dropped. It often drops spaces between words; label matching tolerates this, values are kept as read.
- [ ] Antivirus / CDR scanning of uploads.
- [ ] Real identity provider or password login. Demo one-click roles only (`DEMO_LOGIN_ENABLED`).
- [ ] Redis or an external worker. A bounded in-process executor is used; running jobs are marked failed on restart.
- [ ] Postgres in the automated tests. The Compose stack was exercised by hand on Postgres; pytest still runs on SQLite only.
- [x] Docker Compose (`infra/`). Built and run on 2026-11-28 with Postgres: demo sign-in, demo load (3 products) and the command drawer checked by hand. Fixed on the way: the web image build (pnpm build approvals), the fixtures path in the API image, a 40-character `pipeline_version` column that Postgres rejected (migration 0003), and API egress for AI and web import.
- [ ] 3D graph is SVG (no WebGL); not tuned for large graphs.
- [ ] Multi-page crawling. Web import fetches a single page.
- [ ] Real tariff classification. Demo-schema placeholders only.
- [ ] Voice input. Browser `SpeechRecognition` is feature-detected behind a consent notice, but not covered by tests.
- [ ] OpenAPI-generated TypeScript contracts. `packages/contracts/` is empty; types are hand-written.
- [ ] The live LLM extraction and command paths are tested only with mocked providers (including the fallback chain). The live endpoints were smoke-tested with trivial prompts only.
- [ ] The fallback provider is wired and configured, but its key currently has no credit (HTTP 402). No fallback-model answer has been observed.

## Possible next steps (P1/P2)

- Add tests for encrypted PDFs, the robots.txt deny path, the audit-log content, the login rate limit and the LLM chunk cache.
- Run the test suite against Postgres.
