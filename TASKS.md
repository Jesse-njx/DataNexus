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
- [x] Docs: README, docs/architecture.md, docs/threat-model.md, docs/demo.md, docs/assets.md

## Verification (latest run, 2026-11-28)

| Command | Result |
|---|---|
| `cd services/api && .venv/bin/python -m pytest -q -p no:cacheprovider` | **67 passed** |
| `cd apps/web && npx tsc -b --noEmit` | clean |
| `cd apps/web && npx eslint src --max-warnings=0` | clean |
| `cd apps/web && npx vitest run` | **9 passed** (3 files) |
| `cd apps/web && npx vite build` | built |
| `cd apps/web && npx playwright test` (stack running) | **1 passed**; also passed with `--repeat-each=2` |
| `cd apps/web && npx playwright test -c playwright.screenshots.config.ts` | **1 passed**: 24 PNGs in `docs/screenshots/`, no console errors, no horizontal page overflow |
| Grep of `apps/web/dist`, docs, source, tests, fixtures and logs for the AI key value | 0 matches |
| One live call to the configured model (`spur-glm-5-3`) through `providers/ai.py` | Returned `ok`, 62 total tokens |

## Not done / stubbed (labelled in the UI where relevant)

- [ ] OCR. No engine is installed. Reported as unavailable in `/capabilities` and in the pipeline's OCR stage (`skipped`).
- [ ] Antivirus / CDR scanning of uploads.
- [ ] Real identity provider or password login. Demo one-click roles only (`DEMO_LOGIN_ENABLED`).
- [ ] Redis or an external worker. A bounded in-process executor is used; running jobs are marked failed on restart.
- [ ] Postgres verification. Only SQLite has been exercised.
- [ ] Docker Compose (`infra/`). Written but never built or run. Its internal network also blocks egress for AI and web import.
- [ ] 3D graph. Only the 2D graph exists. The hero is an SVG illustration.
- [ ] Multi-page crawling. Web import fetches a single page.
- [ ] Real tariff classification. Demo-schema placeholders only.
- [ ] Voice input. Browser `SpeechRecognition` is feature-detected behind a consent notice, but not covered by tests.
- [ ] OpenAPI-generated TypeScript contracts. `packages/contracts/` is empty; types are hand-written.
- [ ] The live LLM extraction and command paths are tested only with mocked providers. The live endpoint was smoke-tested once with a trivial prompt.

## Possible next steps (P1/P2)

- Add tests for encrypted PDFs, the robots.txt deny path, the audit-log content, the login rate limit and the LLM chunk cache.
- Verify the Postgres and Compose path.
- Add an OCR adapter once Tesseract is available.
