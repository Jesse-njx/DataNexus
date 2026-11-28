# DataNexus — Pitch and Demo Video Script

Status: reconciled with the audited build on 2026-11-28 (see "Audit result"). Deck: https://claude.ai/artifact/FCGod94qiUGni3pEyXD7mz

Track 2, "Your Data, Working for You". Format assumed from the event site: 2 min live pitch + 3 min Q&A; YouTube demo video of about 2 min (aim for 1:55).

## One sentence (say it first, rehearse it out loud)

> DataNexus turns a small manufacturer's scattered files into trade-ready product data, with a source for every field.

## The line judges should repeat

> If we can't show where it came from, we don't call it verified.

## Live pitch — 2:00

| Time | What you say | What is on screen |
|---|---|---|
| 0:00–0:10 | The one sentence above. | Deck: cover |
| 0:10–0:25 | "A small manufacturer already has everything a trade form asks for. It lives on the website, in a spec-sheet PDF and in a spreadsheet, and the three don't agree. Today someone retypes it and quietly picks one. Watch what happens when I load four of those files." | Deck: problem, then switch to product |
| 0:25–1:25 | Live demo (below) | Product |
| 1:25–1:45 | "Three rules run the product. Evidence or nothing. People settle conflicts, with a written reason. Readiness is a count of rules passed, not a confidence score." | Deck: what is real |
| 1:45–2:00 | "Your data working for you means you can stand behind it. If we can't show where it came from, we don't call it verified. Hard cases and voice commands run on GLM-5.3 from Spur, and the demo works with it switched off." | Deck: close |

### Live demo — 60 seconds

Click **Start live demo** on the landing page; the coach panel (bottom corner) prompts every step below and advances on real server events.

1. Click "Load Demo Dataset". "A web page, a PDF spec sheet, a spreadsheet, photos and a scanned inspection record."
2. Pipeline runs. "Each stage is a real job event from the server."
3. Open the product with the conflict. "The PDF says one material, the spreadsheet another. We keep both."
4. Click the material field. "It jumps to the page and row the value came from."
5. The coach says review needs the Reviewer role; click "Sign in as Reviewer". "Roles are enforced by the API; the Analyst would get a 403." Choose a source, type a reason, save. "Readiness moves because a rule now passes. Origin is missing, so it stays empty."
5b. Open the readiness report. "One page, every row from the database, printable."
6. Export and open the file on screen. "The sources are inside it."

If anything stalls: say "let me try that again" once, then play the recorded backup.

## Demo video — 1:55 (filming deferred)

Nothing here has been recorded. Record only after the audit signs off the demo path.

| Time | Voiceover | Shot to capture |
|---|---|---|
| 0:00–0:12 | The problem, as in the live pitch. | [FILM] The four raw fixture files open side by side |
| 0:12–0:35 | "One click loads them. Each stage is a real job." | [FILM] Ingestion Studio, then the live pipeline running |
| 0:35–1:05 | "Two sources disagree. We keep both, with the quote and the page." | [FILM] Evidence review: conflict, click-through to PDF page and CSV row |
| 1:05–1:25 | "A reviewer decides and says why." | [FILM] Resolving the conflict, readiness changing |
| 1:25–1:45 | "The export carries its sources." | [FILM] Export preview, download, the file opened in a text editor |
| 1:45–1:55 | "If we can't show where it came from, we don't call it verified." | [FILM] Product graph, then logo and repo URL |

Also capture one still of the evidence review screen for the deck's demo slide.

## Q&A — 3:00

| Question | Answer |
|---|---|
| Who exactly is this for? | The person at a small Canadian manufacturer who keeps product data and prepares export paperwork, and the reviewer who signs it off. |
| Which part did you build this weekend? | All of it: parsers, extraction, review, rule engine, exports and interface, written with AI coding agents. The sample catalogue is synthetic and labelled. |
| What breaks first at scale? | Layout variety. Every supplier formats spec sheets differently, and our local OCR has only been tested on clean printed scans. |
| Does the AI make things up? | Rules extract first. Any value whose quote is not found in the source is rejected, and a missing value stays empty. |
| Are these real tariff codes? | No. Candidates are demo-schema IDs marked proposed. Inventing a code that looks official would be worse than showing none. |
| Does this make me compliant? | No. It prepares reviewable data. A person signs off, and unreviewed records cannot be exported as ready. |
| What about confidential files? | A setting controls whether any external model may read a document, and the server enforces it. |
| Can you import from a URL? | Yes, one public page at a time. The fetcher allows only http/https on ports 80/443, resolves DNS and blocks private, loopback and metadata addresses, pins the connection IP, and re-checks every redirect. |
| Why did the assistant answer with "rules"? | External model access is off per workspace by default, because the summary it sees contains product data. An Owner switches it on in Ingestion settings. Switch it on before the pitch if you want GLM to answer. |

Volunteer one weakness before being asked: OCR is local and only tested on clean printed scans; a low-confidence line is dropped rather than guessed.

## Submission text (draft)

**Title:** DataNexus — trade-ready product data with a source for every field

**Description:** DataNexus turns a small manufacturer's website, PDFs, spreadsheets and images into structured product data that a trade reviewer can stand behind. Rules extract first and a language model handles the hard cases; every value links to a quote and the exact page or row it came from. When sources disagree, both values are kept until a reviewer chooses one and records a reason. Missing values stay empty. A declarative rule engine computes readiness as rules passed out of rules that apply, and exports carry their sources, review status and a hash. It prepares data for human review; it does not grant customs approval.

## Audit result (2026-11-28)

Reproduced by the auditing session: 81 backend tests, 10 unit tests, typecheck and the end-to-end demo test pass; local OCR (rapidocr-onnxruntime) reads the scanned F-300 inspection record and links each value to its line on the scan; a second tenant gets 404 on this tenant's product; a live GLM-5.3 command returned a real tool call in under 2 s and refused a "mark everything approved" injection. Not verified: Docker/Postgres path, voice input, OCR on real-world scans, and any answer from the fallback model (its key returns HTTP 402).

Demo risk: the GLM endpoint stalled twice for 30 s during the audit, then recovered. Keep the 60-second recording ready and do not make the voice command the first thing you show.

Actual demo data: three products (P-100 pump, V-200 valve, F-300 elbow), two conflicts (P-100 materials, V-200 mass), one missing value (F-300 country of origin). The review step needs the Reviewer role. In the guided demo the coach offers "Sign in as Reviewer" (a real demo sign-in that stays on the field); outside it, the product page offers the same button.

## Confirm before recording

- [x] Load Demo Dataset produces the same three products every time, with AI disabled
- [x] The conflict field jumps to the real PDF page and CSV row (seen in screenshots, covered by the E2E test)
- [x] Readiness changes after review, and the number comes from the rule engine
- [ ] The exported file contains sources, status and hash (open it yourself once before recording)
- [x] URL import is enabled, single page, with SSRF protections
- [ ] Limits slide matches README limits
- [ ] Demo login buttons work; reset restores the same state
