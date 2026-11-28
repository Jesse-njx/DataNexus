# Architecture

## Layout

```
DataNexus/
  apps/web/            React 18 + TypeScript (Vite 6, Tailwind 3, TanStack Query, react-router 6, @xyflow/react (deterministic column layout), pdfjs-dist)
  services/api/        FastAPI app (app/), Alembic migrations, pytest suite
  fixtures/            generate_demo.py -> fixtures/demo/ (synthetic manufacturer files)
  infra/               Dockerfiles, nginx.conf, docker-compose.yml (written, NOT built/verified)
  scripts/dev.sh       one-command local start (no Docker)
  docs/                this file, threat model, demo script, assets, screenshots
```

`packages/contracts/` and `tests/e2e/` are empty placeholders from the suggested layout. The E2E tests live in `apps/web/e2e/`, and the TypeScript types are hand-written in `apps/web/src/lib/types.ts` rather than generated from OpenAPI.

## Request path

- In development, the browser talks only to the Vite origin (`:5174`). Vite proxies `/api`, `/healthz` and `/readyz` to `127.0.0.1:8102`.
- In the Compose layout, nginx plays the same role.
- The frontend never hard-codes the API host.

## Backend modules (`services/api/app`)

| Module | Responsibility |
|---|---|
| `routers/` | Thin HTTP layer for auth, documents, web sources, pipelines, jobs, products, graph, exports and system. Each router validates input, checks `ctx.require(perm)`, and delegates to services. |
| `security/auth.py` | Server-side sessions. A 256-bit random token lives in an HttpOnly `dn_session` cookie (SameSite=Lax; Secure when configured). Only the SHA-256 of the token is stored. It also holds TTL and logout revocation, the role → permission matrix, and the workspace-scoped `Ctx`. |
| `security/uploads.py` | Streaming quarantine with SHA-256, a size cap and a magic-byte type check. It also covers OOXML zip safety (entry count, ratio, total size, traversal, symlinks, nested archives, macros), encrypted-PDF rejection, an image pixel cap, and EXIF stripping by re-encoding. |
| `security/ssrf.py` | Fetcher for the single-page web import (details below). |
| `parsers/` | `runner.py` starts `python -s -m app.parsers.worker` as a subprocess with RLIMIT_CPU, RLIMIT_FSIZE and a wall-clock timeout. The worker turns a file into chunks with anchors: PDF line plus page plus bbox, CSV/XLSX row plus column, HTML CSS selector, DOCX paragraph. |
| `services/extraction.py`, `normalize.py` | Deterministic extraction (details below). |
| `services/llm_extract.py` | Optional LLM prose extraction (details below). |
| `services/fields.py` | Merges candidates into field states: `missing`, `single_source`, `corroborated`, `conflict` or `reviewed`. Ordering is deterministic (document filename, chunk seq, method), so results do not depend on insertion order. |
| `services/validation.py` | Declarative ruleset `demo-ca-export@1.0.0`. Readiness = passed required ÷ applicable required. Results are stored as `validation_issues`. |
| `services/classification.py` | Demo-schema tariff candidates (`DEMO-CAND-*`, status `proposed`), each carrying the reason and the evidence it used, plus a link to the CBSA tariff page. |
| `services/pipeline.py` | Runs the stages (details below). |
| `services/exports.py` | Builds CSV, JSON and ZIP exports (details below). |
| `services/command.py` | Command drawer: read-only tools over the database. Uses the LLM only when it is allowed; otherwise a rule-based parser, clearly labelled. |
| `jobs/executor.py` | Bounded in-process `ThreadPoolExecutor` with the `queued → running → succeeded/failed/cancelled` state machine (details below). |
| `providers/ai.py` (chain) | `FallbackChainProvider`: primary → fallback once (on timeout, connection error, 5xx/429 after retries, or 402) → caller's deterministic or rule path. `AIResult.provider` and `.model` (as returned by the provider) are recorded in responses, audit and pipeline events. |
| `providers/ai.py` | OpenAI-compatible adapter (details below). |
| `errors.py` | RFC 9457 Problem Details for every error, including `request_id`. |
| `main.py` | JSON logs, request-ID middleware, security headers (CSP, nosniff, frame-ancestors, Referrer-Policy) and a CSRF guard. The guard requires an allow-listed `Origin` (when present) and `X-Requested-With: DataNexus` on unsafe methods. Startup runs the idempotent seed and recovers interrupted jobs. |

### Fetcher for web import (`security/ssrf.py`)

- Allows only http and https on the default ports, with no credentials in the URL.
- Resolves DNS once and requires every resolved address to be public. Loopback, private, link-local, CGNAT, multicast, reserved and the IPv6 equivalents are all rejected, including IPv4-mapped addresses.
- Connects to the *pinned* IP, so a DNS rebind cannot redirect the request. TLS still uses SNI and the hostname.
- Re-validates every redirect, up to 3, and checks robots.txt.
- Caps the byte count and enforces a timeout.
- Allows only HTML or text content types.

### Deterministic extraction (`extraction.py`, `normalize.py`)

- Label → field maps and a SKU regex.
- Unit normalisation with Decimal for mm and kg.
- ISO 3166 alpha-2 country codes and material vocabulary normalisation.
- Every candidate has evidence whose quote is a verbatim substring of its chunk, with start and end offsets.

### Optional LLM prose extraction (`llm_extract.py`)

- It runs only when the workspace setting `allow_external_model` is true **and** the provider is live.
- Model output must pass a strict schema. The quote must be a substring of the chunk, the field must be allow-listed, and the value must normalise.
- Responses are cached in `llm_chunk_cache`, keyed by workspace, chunk hash, model and prompt version.

### Pipeline stages (`pipeline.py`)

The stages are intake → parse → ocr → extract → resolve → validate → review → export.

The ocr stage covers images and PDFs without a text layer:
- It runs `rapidocr-onnxruntime` inside the same sandboxed worker (`ocr-image` / `ocr-pdf`).
- Scanned PDFs are rendered at 2× with pypdfium2, and boxes are mapped back to PDF points.
- Chunks are stored with `column="ocr"`, `parser_version=dn-ocr@1.0+…` and a bbox.

- Each stage writes `job_events` with a monotonic `progress` value.
- The session commits before every emit, because SQLite allows only one writer.
- Unchanged inputs and unchanged parser and extractor versions hit a cache key.
- A failed document marks the stage `partial` and keeps the rest of the run.
- Retry re-runs a pipeline over the same documents.

### Exports (`exports.py`)

- CSV, JSON and ZIP. The ZIP contains `products.csv`, `products.json`, `evidence.json` and a `manifest.json` with SHA-256s.
- Files carry `schema_version=dn-product-schema@1.0` and refs to revisions and evidence.
- Every CSV cell starting with `= + - @ \t \r` is prefixed with `'` to block formula injection.
- A DRAFT banner is added when any record is not marked ready.
- The SHA-256 is returned in `X-Content-SHA256`.

### Job executor (`jobs/executor.py`)

- Progress is monotonic and there is exactly one terminal event.
- Cancellation is checked between stages.
- There is a per-job timeout.
- On startup, jobs that were running are marked failed. They cannot resume, because they lived in process memory.
- Events are served over SSE: a 15-second heartbeat, `Last-Event-ID`/`?after=` resume, and `X-Accel-Buffering: no`. There is also a JSON polling fallback (`?format=json`).

### AI provider (`providers/ai.py`)

- OpenAI-compatible adapter with a timeout.
- Up to 2 retries on 429 or 5xx, with jittered exponential backoff that honours Retry-After.
- A concurrency semaphore and a small circuit breaker.
- A per-session request budget.
- The `disabled` mode raises `AIUnavailable`, so every caller has a deterministic fallback.

## Data model (main tables)

| Area | Tables |
|---|---|
| Tenancy and auth | `workspaces`, `users`, `memberships`, `sessions` |
| Sources | `manufacturers`, `documents` (sha256, storage key, kind, relevance, status), `document_chunks` (text, anchor JSON, hash), `web_sources` |
| Products | `products` (normalised SKU, unique per workspace, plus `version` for optimistic concurrency), `product_field_candidates` (raw and normalised value, method, chunk), `evidence` (quote, start and end offsets, anchor) |
| Review | `product_field_revisions` (append-only, reviewer, reason, chosen candidate) |
| Rules and classification | `validation_rulesets`, `validation_issues`, `classification_candidates` |
| Jobs | `jobs`, `job_events`, `pipeline_runs`, `idempotency_keys` |
| Outputs and logs | `exports`, `audit_logs`, `llm_chunk_cache` |

Every table holding tenant data has `workspace_id`, and every query filters on the session's workspace.

## Concurrency

`PATCH /products/{id}/fields/{path}` requires either `If-Match: "<version>"` or `expected_version`:
- Missing both returns 428.
- The update is a single `UPDATE products SET version = version + 1 WHERE id = ? AND version = ?`.
- If zero rows are affected, the response is 409 Problem Details carrying the current version.

## Frontend (`apps/web/src`)

| Route | Content |
|---|---|
| `/` | Hero and the one-click role buttons |
| `/ingest` | Uploads, web import, the AI-consent setting, stored documents, and the demo load button |
| `/pipeline/:jobId` | React Flow stage graph driven by the persisted events, raw-text → JSON samples, and the quality panel |
| `/graph` | Overview of products, documents, supplier and issues; `?product=` gives the product subgraph |
| `/products/:id?field=` | Field matrix, candidates with evidence, the PDF/CSV/HTML source preview with highlight, and the review form |
| `/compliance` | Readiness per product, demo tariff candidates, and export preview → generate → download |

- Server state lives in TanStack Query.
- The pipeline view replays events through a pure reducer (`lib/pipelineState.ts`), which has unit tests.
- pdf.js renders the stored PDF from the API's `/file` endpoint and draws the stored bbox as a highlight.
