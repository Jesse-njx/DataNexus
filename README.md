# DataNexus — From Data Chaos to Trade Intelligence

**Live demo:** https://csclub.uwaterloo.ca/~j49ni/datanexus/ (pick a sample role: Owner, Analyst, Reviewer or Viewer; no password).

K-Dub Track 2, "Your Data, Working for You". DataNexus takes a small manufacturer's website page, PDF spec sheets and spreadsheets and turns them into structured product records. Every value links back to the page, row or HTML element it came from. A reviewer then resolves conflicts, with a written reason, before anything is exported.

It is **not** a customs or compliance product. Readiness measures how complete the data is against an illustrative demo ruleset. Tariff codes are demo-schema candidates (`DEMO-CAND-*`), never real HS classifications, and nothing is ever submitted anywhere.

## Quick start (Docker, Postgres)

```bash
cp .env.example .env    # optional: add AI_* settings; without them the app runs on rules only
docker compose -f infra/docker-compose.yml --env-file .env up --build
# open http://localhost:8080 and pick a sample role
```

Three services: `web` (nginx, the only published port), `api` (FastAPI, non-root) and `postgres`. The API has outbound
network access for the AI provider and web import, but no published port. For a public host set `PUBLIC_APP_ORIGIN`
to the site's origin.

## Quick start (no Docker)

Requirements: Python 3.11+, Node 20+ (with pnpm or npm).

```bash
cd DataNexus
cp .env.example .env        # optional; without it AI runs in a labelled rule-based fallback
./scripts/demo.sh
```

`demo.sh` checks that ports 8102 and 5174 are free, prints the URL, then runs `scripts/dev.sh`, which handles everything else (safe to run again):
- creates `services/api/.venv` and installs the pinned requirements
- generates the synthetic fixtures if they are missing
- runs `alembic upgrade head` and the idempotent seed
- installs the web dependencies if they are missing
- starts the API on 127.0.0.1:8102 and the web app on port 5174

Open http://localhost:5174 and click **Start live demo** (guided, about 2 minutes), or sign in with a sample role. Press Ctrl-C to stop both processes.

- Web: http://localhost:5174 (Vite proxies `/api`, `/healthz` and `/readyz` to the API)
- API docs (dev only): http://127.0.0.1:8102/api/docs
- Health: http://127.0.0.1:8102/healthz · readiness: http://127.0.0.1:8102/readyz · capabilities: http://127.0.0.1:8102/api/v1/capabilities

To start the demo from an empty workspace, open the user menu (top right) and choose **Reset demo workspace**. This is Owner only and resets only the demo workspace.

## Architecture

```
 Browser (React 18 + TS, Vite, Tailwind, TanStack Query, @xyflow/react, pdf.js)
   │  same-origin /api/v1/*  (HttpOnly session cookie + X-Requested-With + Origin check)
   ▼
 FastAPI (services/api/app)
   routers/   auth · documents · pipelines · products · exports · system
   security/  sessions & roles · upload validation · SSRF-safe fetcher
   services/  extraction · normalize · fields · validation · classification · pipeline · exports · command · llm_extract
   providers/ ai.py  (OpenAI-compatible adapter | disabled)
   jobs/      bounded in-process ThreadPoolExecutor + persisted job_events (SSE + polling)
   parsers/   sandboxed subprocess (rlimits + timeout): pdfplumber · csv · openpyxl · python-docx · BeautifulSoup · Pillow · rapidocr-onnxruntime (local OCR)
   │
   ├── SQLite (WAL) via SQLAlchemy 2 + Alembic   (Postgres URL supported by config; not exercised in tests)
   └── Local object store (UUID keys, never user filenames)
```

There are more details in docs/architecture.md and the security design is in docs/threat-model.md.

## What a judge sees first

- **Start live demo** (landing page and home): a small coach panel says what to click next and what just happened. It advances only on real events: an API call that succeeded, the pipeline job's terminal event, the server session's role, or the route. It can be minimised, closed and restarted. If the workspace already has data it offers a reset (which signs in as Owner, resets, then signs back in as Analyst). When the review step needs the Reviewer role it offers a one-click real sign-in as Reviewer and stays on the same field; the API still refuses review actions for an Analyst.
- **Operator console** (`/home`): greeting, four KPI cards (each states how it is computed), a 3D product graph, a "from files to reviewed fields" chart, readiness per product, a needs-attention list (every row opens the product field), the latest run's work summary, the permissions of your role, and recent audit-log activity. All numbers come from `GET /api/v1/dashboard`.
- **Work summary** after a run (`GET /api/v1/pipelines/{id}/summary`): documents parsed, fields extracted with evidence, in conflict, missing, reviewed by a person, and pipeline time from the job's own timestamps. No hours or money saved are estimated.
- **Document scanner** (Ingest → Scan with camera): phone camera via `<input capture>`, or the device camera via `getUserMedia`. The photo is resized in the browser, goes through the normal upload validation and the real pipeline OCR stage, then the recognised lines are drawn on the photo with the lines that produced fields and the lines dropped for low confidence (`GET /api/v1/documents/{id}/ocr`).
- **Readiness report** (`/products/{id}/report`, product page → Readiness report): one printable page per product with value, source quote, page/row, review status, reviewer and reason, rules passed out of rules that apply, what is missing and the latest export hash. **Download HTML** returns a self-contained file (`GET /api/v1/products/{id}/report.html`).
- **3D graph** (home, and Graph → 3D overview): products, fields and documents in a deterministic 3D force layout, perspective-projected to SVG (no WebGL, no new dependency). Evidence links are blue, conflicts red dashed with red rings. Clicking a product or field opens its review page; a document opens the stored file. The 2D graph stays the review interface.
- **Command drawer**: shows which engine is active and labels every answer "Answered by: rule engine (no AI)" or the model the provider reported. It states which commands run immediately (read-only navigation), which need your click (exports open a preview only) and which are never available (reviews, mark ready, settings). When external model access is off, an Owner can turn it on from the drawer.

## The demo, in one paragraph

Load the bundled synthetic manufacturer (Northbridge Fluid Systems). The pipeline replays its real persisted events. The graph shows red **contradicts** edges for two real conflicts:
- P-100 `materials`: the PDF says "stainless steel 316", the CSV says "cast iron".
- V-200 `mass`: 2.4 kg vs 3.1 kg.

F-300 has no country of origin, and it stays `null`. F-300's material and weight are also read from a scanned (image-only) inspection record by local OCR. When you click a candidate, the PDF page renders with the source line highlighted, or the CSV opens on the exact row. A Reviewer picks a value and writes a reason. That creates revision v2, and readiness changes. The export is a real CSV, JSON or ZIP file containing the schema version, evidence refs, a SHA-256 and a DRAFT warning. The click-by-click script is in docs/demo.md.

## Environment variables

Every variable is optional. See `.env.example` for the full list. The important ones:

| Variable | Meaning |
|---|---|
| `AI_MODE` | `live`, `demo` or `disabled` (default `disabled`). `demo` behaves like `disabled`: the rule-based fallback, clearly labelled. |
| `AI_BASE_URL`, `AI_API_KEY`, `AI_MODEL` | OpenAI-compatible endpoint. Server-side only. The key is never sent to the browser or logged. |
| `AI_FALLBACK_BASE_URL`, `AI_FALLBACK_API_KEY`, `AI_FALLBACK_MODEL` | Optional second OpenAI-compatible provider. It is tried **once** when the primary times out, cannot be reached, or returns 5xx, 429 or 402. If it also fails, the labelled rule or deterministic path answers. Server-side only. |
| `AI_MAX_TOKENS` (2000), `AI_TIMEOUT_SECONDS` (40), `AI_MAX_REQUESTS_PER_SESSION` (30), `AI_MAX_CONCURRENT` (2) | AI budgets. Reasoning models count reasoning tokens against max tokens, so keep it at 1500 or more. |
| `AI_COMMAND_TIMEOUT_SECONDS` (12) | Command drawer only. A short timeout with no 5xx retries, so a stalled upstream falls back to the labelled rule-based answer quickly. Extraction keeps `AI_TIMEOUT_SECONDS`. |
| `DATABASE_URL` | Default is the SQLite file `services/api/var/datanexus.db`. |
| `STORAGE_DIR` | Default is `services/api/var/objects`. |
| `ALLOWED_ORIGINS`, `PUBLIC_APP_ORIGIN` | Origin allow-list for state-changing requests. |
| `COOKIE_SECURE` | Set to `true` behind HTTPS. |
| `DEMO_LOGIN_ENABLED` | One-click sample-role sign-in (default true). Disable it on any real deployment. |
| `WEB_IMPORT_ENABLED` | Enables the SSRF-hardened single-page web import. |

Even with `AI_MODE=live`, **nothing is sent to the model** unless an Owner turns on "Allow external model to read documents" on the Ingest page. That setting is per workspace and off by default.

## AI usage (honest scope)

- **Extraction is deterministic.** It uses label maps, a SKU regex and unit and country normalisation, so the demo result is identical with AI on or off.
- **Optional LLM pass.** When it is allowed and live, the LLM is asked only for prose fields from chunks that were already parsed. Its output goes through a strict schema check: the quote must be a verbatim substring of the chunk, the field must be allow-listed, and values are normalised. Results are cached per (tenant, chunk hash, model, prompt version) so retries do not re-send text. The LLM never overrides deterministic values. It can only add candidates, and those still need review.
- **Command drawer.** It uses read-only tools when the LLM is allowed; otherwise it uses a labelled rules fallback. Write actions are not exposed to the model.
  - Every rule-based answer carries a note explaining why: AI not configured, the workspace has not opted in, the session budget is used up, or the model timed out or failed.
  - The drawer shows a pending state with an elapsed-seconds counter while it waits.
  - The rules understand natural phrasings of the four scripted commands, e.g. "which fields still disagree between sources?".
- **Read aloud.** The browser `speechSynthesis` reads a summary built from the database. It only plays after a user click.
- **Live check.** A live call to the configured OpenAI-compatible model was made once during the build as a smoke test. It returned `ok` with 62 total tokens. Automated tests never touch the network.
- **Provider chain.** The chain is primary model → fallback model (if configured) → rules (or deterministic extraction).
  - It is used by both the command drawer and hard-case extraction.
  - The command-drawer response, the drawer badge, the audit record (`answered_by`, `model_reported`, `attempts`) and the pipeline's extraction event all name the provider that answered. They report the model id **returned by the provider**, which can differ from the id requested.
  - An HTTP 402 (no credit) is not retried, so it fails fast.
  - Measured state during the build: the configured fallback key returned HTTP 402. The chain was verified with mocked providers in `tests/test_ssrf_ai.py`. No response from the fallback model has been observed, so no claim is made that it answered.
- **Latency and stall handling (measured on 2026-11-28).** Three things were added after live testing against the configured endpoint:
  - `AI_REASONING_EFFORT` (default `low`) is sent to the primary provider. With the configured model, tool-selection calls took a median of 2.8 s with the provider's default reasoning and 0.8 s with `low`, with the same tool chosen in every test case. If a provider rejects the parameter, it is dropped and the request is retried once.
  - `AI_BACKUP_MODEL` (optional) names a second model on the primary endpoint and key. It is tried last and reported as the fallback, with the model id the provider returns. It covers an unknown model id (HTTP 404) and model-specific errors; it does not help when the whole endpoint stalls. On the configured platform the backup id was answered by the same underlying model (the response reported the primary's model id), so here it only protects against a retired or mistyped model id.
  - The endpoint sometimes stalls for one to three minutes for every model behind the key (single requests of 40 to 90 s were observed). A timeout therefore pauses that endpoint for 45 s, and a background probe (`AI_HEALTH_PROBE_SECONDS`, default 20, `0` = off) sends a one-token request and pauses the endpoint as soon as it stops answering within 5 s. While paused, requests are answered at once by the next tier and labelled as such; a probe that answers lifts the pause. `GET /api/v1/capabilities` shows the last probe result under `ai.endpoint_probe`.

## Roles and permissions (enforced in the API)

| Permission | Owner | Analyst | Reviewer | Viewer |
|---|:-:|:-:|:-:|:-:|
| read | ✓ | ✓ | ✓ | ✓ |
| upload / web import / run pipeline / delete document | ✓ | ✓ | | |
| review fields (confirm / resolve / correct) | ✓ | | ✓ | |
| validate / propose classification / export | ✓ | ✓ | ✓ | |
| mark ready | ✓ | | ✓ | |
| workspace settings / reset demo | ✓ | | | |

Every query is scoped to the session's workspace. There is a second, separate seeded tenant, and tests prove its resources return 404 to the demo users.

## API (all under `/api/v1` unless noted)

| Area | Endpoints |
|---|---|
| Auth | `POST /auth/demo-login`, `GET /auth/session`, `GET /auth/me`, `POST /auth/logout` |
| Documents | `POST/GET /documents`, `GET/DELETE /documents/{id}`, `GET /documents/{id}/chunks`, `/preview`, `/file`; `POST/GET /sources/web` |
| Pipeline / jobs | `POST/GET /pipelines`, `GET /pipelines/{id}`, `POST /pipelines/{id}/retry`, `GET /jobs/{id}`, `POST /jobs/{id}/cancel`, `GET /jobs/{id}/events` (SSE, or JSON with `?format=json`) |
| Products | `GET /products`, `GET /products/{id}` (ETag), `PATCH /products/{id}/fields/{field_path}` (If-Match or `expected_version`; stale returns 409, missing returns 428), `POST /products/{id}/validate`, `POST /products/{id}/status`, `POST /products/{id}/classification/propose`, `PATCH /products/{id}/classification/{cid}`, `GET /evidence/{id}` |
| Graph | `GET /graph` (overview), `GET /products/{id}/graph?expand=all` |
| Exports | `POST /exports/preview`, `POST /exports`, `GET /exports`, `GET /exports/{id}`, `GET /exports/{id}/download` |
| System | `/healthz`, `/readyz` (no prefix), `GET /capabilities`, `GET/PUT /workspace/settings`, `POST /demo/load`, `POST /demo/reset`, `GET /audit`, `GET /summary`, `POST /ai/command` |
| Insights (read-only) | `GET /dashboard`, `GET /pipelines/{id}/summary`, `GET /products/{id}/report`, `GET /products/{id}/report.html`, `GET /graph/full`, `GET /documents/{id}/ocr` |

- Errors are RFC 9457 Problem Details (`application/problem+json`) and include `request_id`.
- `POST /pipelines`, `POST /sources/web` and `POST /exports` honour an `Idempotency-Key` header: a replay returns the same job. Uploads are deduplicated by SHA-256 instead.

## Data sources

All demo data is **synthetic** and generated by `fixtures/generate_demo.py` into `fixtures/demo/`. The manufacturer, products and documents are fictitious.

- The newsletter `.docx` is intentionally irrelevant.
- The HTML page contains a hidden prompt-injection `div`. It is stripped and never extracted.
- `northbridge-F-300-inspection-scan.pdf` is an image-only scan with no text layer. Its F-300 material and weight are read by local OCR and corroborate the other sources. It says nothing about country of origin, so that field stays `null`.

The two product images are original illustrative renders, labelled "illustrative" wherever they are shown; see docs/assets.md.

The only real external reference is a link to the CBSA Customs Tariff page.

## Implemented vs not implemented

**Real (works end to end against the database)**

Ingestion and parsing:
- Upload with magic-byte checks, size/zip-bomb/macro/encrypted-PDF rejection, EXIF stripping and SHA-256 dedupe.
- Sandboxed parsing of PDF, CSV, XLSX, DOCX, HTML and images.
- Camera photos have their EXIF orientation applied before metadata is stripped.
- **Local OCR** with `rapidocr-onnxruntime` 1.4.4, running in the same sandboxed worker with no external service. It covers images and PDF pages without a text layer.
  - Each OCR line becomes a chunk with its page and bounding box. `Label: value` lines become candidates (method `rule:ocr-key-value@1`) whose evidence highlights the line on the scan.
  - Lines below 0.6 confidence are dropped. They are kept in the OCR job event (not as evidence) so the scanner can show them as dropped.
  - OCR often drops spaces ("Netweight"). Label matching tolerates this, but values are kept exactly as read.

Extraction and review:
- Deterministic extraction where every quote is anchored by page plus bbox, row plus column, or CSS selector.
- Entity resolution by normalised SKU.
- Conflict detection that keeps both candidates.
- Missing values stay `null`.
- Reviewer resolution requires a reason, creates versioned revisions, returns 409 on a stale version, and writes to the audit log.

Rules and classification:
- Declarative rule engine; readiness = passed required ÷ applicable required.
- Demo-schema tariff candidates, status `proposed`, with a CBSA link.

Exports:
- CSV, JSON and ZIP with a manifest, schema_version, refs and SHA-256.
- Formula-injection escaping and a DRAFT header.

Jobs and events:
- Job state machine with monotonic progress, a single terminal event, cancel and retry of failed stages.
- SSE with Last-Event-ID, a 15-second heartbeat and a polling fallback.

Platform:
- Sessions with hashed tokens, the role matrix, tenant isolation, an Origin and CSRF header check, and login rate limiting.
- SSRF-safe single-page web import with DNS pinning, per-redirect revalidation and robots.txt.
- Workspace AI-consent setting, the AI command drawer with a rules fallback, and read-aloud.
- `/healthz`, `/readyz` and `/capabilities`.

**Seeded / stubbed / not implemented (also labelled in the UI)**

- **OCR scope.** Printed text only, tested on the bundled synthetic scan and renders. There is no handwriting or table-structure recognition, and at most 10 pages are OCR'd per PDF.
- **No virus scanning.** Uploads are validated structurally only.
- **Demo identities only.** One-click sample roles; no password login, OIDC or SSO.
- **Jobs run in-process.** A bounded executor, not Redis. A job that is running when the API restarts is marked failed on startup and can be retried.
- **SQLite** is the database the automated tests use. The Docker Compose stack runs on Postgres and was built and run on 2026-11-28: demo sign-in, demo data load and a live AI call were checked by hand against the stack; the automated tests still run on SQLite only.
- **3D graph is SVG, not WebGL.** It is a 3D force layout with perspective projection; fine for the demo's ~50 nodes, not tuned for thousands. The 2D graph is the review interface. The hero is an original SVG illustration, not CAD.
- **Scanner.** Tested with synthetic printed labels and the bundled scan, not with real-world phone photos in poor light. Fields are extracted only from "Label: value" lines when a SKU is visible.
- **Ruleset `demo-ca-export@1.0.0` is illustrative.** It is not CBSA or CUSMA logic. Tariff codes are `DEMO-CAND-*` placeholders.
- **Voice input is browser-only and unverified.** The command drawer offers a mic button only where the browser exposes `SpeechRecognition`, and shows a consent notice first, because the browser vendor may process the audio. It was not exercised in the automated tests. Text input always works.
- **Multi-page web crawling is not implemented.** Web import fetches one page.

## Visual identity: CYANOTYPE / THE RED PENCIL

The front end reads as a technical drawing of a supply chain. Nothing in this layer changes the API or the data model.

- **Tokens** (`apps/web/tailwind.config.js`, `src/styles/index.css`): Prussian blueprint gradient `#0B2D52 → #071E38` under a
  10 px / 50 px drafting grid with crop marks; panels are drawing frames (white hairline, corner ticks, an auto-numbered
  `DWG. NO. DN-xx` title block). Colour is rationed: evidence blue-white `#CFEAFF` for source links, reviewer red `#FF4D3D`
  only for conflicts and corrections, amber `#F2B441` only as the "missing field" hatch.
- **Extraction scene** (`src/scene/extraction.ts`, Three.js, lazy-loaded): the source files float as an exploded stack, a scan
  plane sweeps them, and extracted fields fly along leader lines into a record frame; conflicts get a red-pencil ring. On the
  landing page scroll scrubs the timeline over the bundled sample fixtures; on the Pipeline page it is driven by the real job
  events (documents from intake, tags from extract samples, rings from the conflicts the resolve stage reports).
  Pixel ratio is capped at 2, rendering pauses off-screen, and it drops to pixel ratio 1 without trails below 30 fps.
  Without WebGL (or with `?webgl=0`) the 2D views carry the flow.
- **Readiness gauge** (`ReadinessGauge` in `src/components/drafting.tsx`): an SVG dial whose needle sweeps to
  required rules passed ÷ applicable, from the last value it showed, on Home and Readiness & Export.
- **Red-pencil review**: once a reviewer resolves a conflict, the losing source value is struck through, the winner is circled
  and the typed reason is pinned as a margin note (Product page); changed cells are circled in the before/after matrix.
- **Evidence threads**: hovering a value or a source quote draws a leader line to the highlighted source line with its page / row.
- **Product graph**: the SVG 3D overview is redrawn as blueprint callouts with collision-free labels and zoom-to-fit.
- **Gesture mode** (Graph → 3D overview, opt-in, off by default): MediaPipe HandLandmarker runs in the browser; the model and
  WASM are vendored under `apps/web/public/vendor/mediapipe/`. Open palm orbits, a pinch opens the node under the crosshair,
  Esc exits. No frame leaves the page.
- Reduced motion resolves every animation to its final state.

## Tests

The latest results are in TASKS.md.

```bash
cd services/api && .venv/bin/python -m pytest -q          # backend (no network; AI disabled; sync jobs)
cd apps/web && npx tsc -b --noEmit && npx eslint src --max-warnings=0 && npx vitest run && npx vite build
cd apps/web && npx playwright test                         # E2E core demo path against the running dev stack
cd apps/web && npx playwright test -c playwright.screenshots.config.ts   # screenshots -> docs/screenshots/
```

Playwright uses the locally installed Google Chrome when it is present; see `playwright.config.ts`.

## Third-party licences

Added for the visual layer: three (MIT), gsap (GreenSock standard licence), @mediapipe/tasks-vision and the hand landmarker model (Apache-2.0).

All runtime dependencies are open source:
- MIT: FastAPI, Starlette, SQLAlchemy, Alembic, pydantic, React, react-router, TanStack Query, @xyflow/react, Tailwind CSS, Vite and BeautifulSoup.
- BSD: uvicorn and httpx.
- Apache-2.0: pdf.js.
- ISC: lucide.
- Other open-source licences: pdfplumber (MIT), openpyxl (MIT), python-docx (MIT), Pillow (MIT-CMU) and reportlab (BSD, used only to generate fixtures).
- Fonts: Inter, Space Grotesk and IBM Plex Mono via @fontsource (SIL OFL 1.1).

Asset provenance is in docs/assets.md.

## Serving under a path prefix

The live demo runs behind a reverse proxy at a path prefix (`/~user/app/`). Build the web app with
`VITE_BASE_PATH=/~user/app/` and serve it with `vite preview`: assets, routes and API calls then carry the prefix
(`apps/web/src/lib/basePath.ts`). With the default `/` nothing changes.
