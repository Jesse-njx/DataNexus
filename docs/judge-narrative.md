# DataNexus: how to explain the design to judges

Companion to `pitch-script.md`. That file says what to do on stage. This one says how to describe each design choice so a judge hears a decision, not a feature.

Every explanation follows one pattern: **the constraint, the choice, the proof on screen.** Say the constraint in the user's words, the choice in one sentence, then point at something the judge can see.

## The thesis

> A small manufacturer already owns every fact a trade form asks for. It just cannot prove where any of them came from. DataNexus is the proof.

## The hook (the non-obvious point)

> The expensive mistake is not a missing value. Everyone notices a blank. The expensive mistake is two documents that disagree, and someone quietly picking one.

Say it while the conflict is on screen: the spec sheet and the price list give different materials for the same pump. Then: "Every other tool would have shown you one of these. We show you both, and we make a person choose and say why."

Optional fact, check before saying: a CUSMA certification of origin has nine minimum data elements, and country of origin is central to it. In the demo, the F-300 elbow has no origin anywhere in the files. The tool leaves it empty instead of guessing. That is the claim "missing stays empty" made concrete.

## Design choices, and how to say them

| Choice | Say this | Point at |
|---|---|---|
| A value is only accepted if its quote is found in the source | "Evidence or nothing. If the quote is not in the file, the value is thrown away, even if the model was sure." | Click a field, land on the page and row |
| Conflicts are kept, not merged | "We do not average and we do not pick. Disagreement is information." | Two values side by side |
| A reviewer resolves a conflict with a written reason | "The reason is stored with the value. In a year, someone can read why." | The reason box, then the audit log |
| Readiness is rules passed out of rules that apply | "A confidence score is the model grading its own homework. This is a count. You can read every rule." | The readiness panel |
| Missing values stay empty | "An empty field is honest. A plausible guess is a liability with your signature on it." | F-300 country of origin |
| Rules extract first, the model handles hard prose, OCR runs locally | "Cheapest reliable method first. The model is the last resort, not the first." | The method tag on a field |
| Sending a document to an external model is off by default, per workspace, enforced on the server | "Your price list does not leave the building unless an Owner says so." | The setting; the assistant answering from rules |
| Tariff candidates are marked proposed and use a demo schema | "Inventing a code that looks official would be worse than showing none." | The proposed tag |
| Exports carry sources, review status and a hash | "The file defends itself. Whoever receives it can check it was not edited." | The opened export |
| URL import resolves and pins the address, blocks private networks | "It fetches a public page and nothing else. It cannot be pointed at your intranet." | Mention only if asked |

## The line that carries the product

> If we can't show where it came from, we don't call it verified.

A shorter one for the boundary, in the style that won this host's last event: **"The AI reads. The rules decide. A person signs."**

## Who does what

| Automatic | Suggested | Needs a person |
|---|---|---|
| Parsing, OCR, rule extraction, evidence linking, conflict detection, readiness count | Hard-case values from the model (only with a verified quote); tariff candidates; command drawer plans | Resolving a conflict; confirming a field; enabling the external model; exporting as ready |

## Rubric walk (say one sentence per item while clicking)

| Item | Sentence |
|---|---|
| Dashboard | "What came in, what is ready, and what needs a person, in that order." |
| Detail pages | "Every product, every document and every field opens. Nothing is a dead end." |
| Doc scanner | "This one is a scan with no text layer. It is read locally, and each value points at its line on the image." |
| Automation | "One click starts a five-stage job. The stages you see are server events." |
| AI speedup | "The model only gets the paragraphs the rules could not parse, and its answer is checked against the source before we keep it." |
| Roles | "An Analyst can upload and run. Only a Reviewer can confirm. Only an Owner can let data out." |
| Report | "The export, with sources and a hash inside it." |
| Setup | "One command, seeded, the same three products every time." |

The v2 additions are listed at the end.

## At the table (Saturday preliminary assessment)

Judges come to the table, so there is no stage and no slides. Have the P-100 conflict open before they arrive. Order: one sentence, click the material field to land on the PDF page and the CSV row, resolve it with a reason, show readiness move, open the export. Then stop and let them click. Ask them one question back: "Which part would you want to see break?" It signals confidence and tells you what they care about.

## Close with a pilot, not a vision

> "Next step is small. Thirty days with one manufacturer and their customs broker: we load one product line, and we count two things, how many fields the broker had to ask about, and how many conflicts nobody knew existed."

Do not claim a customer. Say "we would like to".

## Words to use and words to avoid

Use: evidence, source, conflict, reviewed, ready for review, rules passed.
Avoid: compliant, certified, accurate, confidence, automated compliance, verified by AI. The product prepares data for a person; it does not approve anything.

## If a judge pushes

| Push | Answer |
|---|---|
| "Isn't this just OCR plus a model?" | "The extraction is the easy half. The product is what happens after: every value traceable, every disagreement kept, every decision signed. That is the half people get fined for." |
| "Why not let the AI resolve conflicts?" | "Because the person signing the customs form is liable, not the model. We make the decision fast for them. We do not make it for them." |
| "The sample data is synthetic." | "Yes, and it is labelled. It was written to contain the three failures that matter: a conflict, a missing value and an unreadable scan." |
| "What about real tariff codes?" | "We would load the official schedule as a dated snapshot and keep the same rule: proposed until a person confirms." |

## v2 additions (fill in after audit)

Audited on 2026-11-28: 90 backend tests, 12 unit tests and 2 Playwright tests (core path and guided demo) pass on the v2 branch.

| Addition | Say this | Point at |
|---|---|---|
| Guided demo advances on real events | "The guide moves when the server reports the job finished, not on a timer." | The coach panel |
| The review step signs in as the Reviewer for real | "I am changing hats on purpose. The Analyst who loaded the files is not allowed to approve them, and the server is what says no." | "Sign in as Reviewer", then the role badge |
| Home shows counts with their formula | "Twenty-one of twenty-one fields have a quote. Thirty of thirty-six required rules pass. Every card says how it was counted." | The KPI cards and their captions |
| Work summary refuses to invent savings | "We show what the run did: documents, fields, conflicts, seconds. We do not turn that into hours or dollars saved, because we have not measured it." | "What this run did" |
| 3D product graph | "Every blue line is a quote. The red dashed line is two documents disagreeing. Click it and you are on the field." | The graph on Home |
| Camera scanner shows kept and dropped lines | "It shows you what it read and what it refused to read. A dropped line is drawn in red with the reason." | The overlay on the photo |
| Readiness report | "One page per product: value, quote, page, who reviewed it and why, and the hash of the export." | Print or download |
| Command drawer boundary | "Three lists: runs now, needs your click, never. Review and mark-ready are in never." | The boundary box |
| Stall handling | "We measured our model provider stalling for a minute at a time. So the server checks it every twenty seconds. If it is not answering, your request goes straight to the rules and the label says so. You do not watch a spinner." | The drawer badge |
| Reasoning turned down | "Picking a tool is not a reasoning task. We turned the model's hidden reasoning down: the median reply went from 2.8 seconds to 0.8, with the same tool picked in every test case." | Only if a judge asks about speed |

New demo path: Start live demo, then follow the coach through eleven steps. The role switch from the user menu is no longer needed.

Be exact about the graph: it is a 3D layout drawn in SVG, not WebGL, and it is sized for a demo catalogue. Camera capture was verified with an uploaded photo of a printed label; a live webcam and a phone camera were not tried. Scanning a label whose SKU matches a demo product adds real candidates to that product, so reset afterwards.
