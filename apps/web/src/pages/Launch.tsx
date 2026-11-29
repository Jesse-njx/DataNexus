import { useEffect, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { ArrowRight, FileText, GitMerge, PlayCircle, ShieldCheck, Table2 } from "lucide-react";
import gsap from "gsap";
import { ScrollTrigger } from "gsap/ScrollTrigger";
import { ExplodedValve } from "../components/ExplodedValve";
import { ExtractionStage, prefersReducedMotion, type StageHandle } from "../components/ExtractionStage";
import { Struck } from "../components/drafting";
import { BrandMark } from "../components/Shell";
import { ErrorBox } from "../components/ui";
import { ROLE_INFO, useSession } from "../lib/session";
import { useCoach } from "../lib/coach";
import type { Role } from "../lib/types";
import type { SceneDoc, SceneField } from "../scene/extraction";

gsap.registerPlugin(ScrollTrigger);

/**
 * The sample manufacturer's real fixture files (fixtures/demo) and values that are really in them. The two
 * conflicts are the ones the pipeline finds: P-100 material and V-200 mass disagree between the catalogue and the price list.
 */
const DOCS: SceneDoc[] = [
  { id: "html", name: "northbridge-catalogue.html", kind: "html" },
  { id: "pdf", name: "northbridge-spec-sheet.pdf", kind: "pdf" },
  { id: "csv", name: "northbridge-price-list.csv", kind: "csv" },
  { id: "scan", name: "northbridge-F-300-inspection-scan.pdf", kind: "pdf" },
  { id: "img", name: "P-100_pump_illustrative.png", kind: "png" },
];
const FIELDS: SceneField[] = [
  { id: "f1", docId: "html", label: "P-100 · name", value: "Centrifugal Pump" },
  { id: "f2", docId: "html", label: "P-100 · material", value: "Stainless steel 316", conflict: true },
  { id: "f3", docId: "pdf", label: "V-200 · mass", value: "2.4 kg", conflict: true },
  { id: "f4", docId: "csv", label: "P-100 · material", value: "Cast iron ASTM A48", conflict: true },
  { id: "f5", docId: "csv", label: "V-200 · mass", value: "3.1 kg", conflict: true },
  { id: "f6", docId: "csv", label: "P-100 · origin", value: "CA" },
  { id: "f7", docId: "csv", label: "V-200 · length", value: "14.0 cm" },
  { id: "f8", docId: "csv", label: "F-300 · mass", value: "0.45 kg" },
];
const STEP_AT = [0, 0.16, 0.5, 0.9];

export default function Launch() {
  const { me, login } = useSession();
  const coach = useCoach();
  const nav = useNavigate();
  const [params] = useSearchParams();
  const [err, setErr] = useState<unknown>(null);
  const [busy, setBusy] = useState<Role | null>(null);
  const [step, setStep] = useState(0);
  const [pct, setPct] = useState(0);
  const wrap = useRef<HTMLDivElement>(null);
  const stage = useRef<StageHandle>(null);
  const cta = useRef<HTMLButtonElement>(null);
  const [scrolly] = useState(() => typeof window !== "undefined" && window.matchMedia("(min-width: 1024px)").matches && !prefersReducedMotion());

  // scroll is the narrative: the page position scrubs the whole extraction timeline
  useEffect(() => {
    const apply = (t: number) => {
      stage.current?.setProgress(t);
      setPct(Math.round(t * 100));
      setStep(STEP_AT.reduce((a, v, i) => (t >= v ? i : a), 0));
    };
    if (prefersReducedMotion()) { apply(1); return; }
    if (scrolly && wrap.current) {
      const st = ScrollTrigger.create({ trigger: wrap.current, start: "top top", end: "bottom bottom", scrub: 0.5, onUpdate: (self) => apply(self.progress) });
      return () => st.kill();
    }
    // narrow screens: no scroll-jacking, the timeline plays once on its own
    const o = { t: 0 };
    const tw = gsap.to(o, { t: 1, duration: 11, delay: 0.8, ease: "none", onUpdate: () => apply(o.t) });
    return () => { tw.kill(); };
  }, [scrolly]);

  // magnetic primary CTA (landing only, 6px max)
  useEffect(() => {
    const el = cta.current;
    if (!el || prefersReducedMotion()) return;
    const move = (e: PointerEvent) => {
      const r = el.getBoundingClientRect();
      const dx = e.clientX - (r.left + r.width / 2), dy = e.clientY - (r.top + r.height / 2);
      const near = Math.hypot(dx, dy) < 140;
      el.style.transform = near ? `translate(${Math.max(-6, Math.min(6, dx * 0.12))}px, ${Math.max(-6, Math.min(6, dy * 0.2))}px)` : "";
    };
    window.addEventListener("pointermove", move);
    return () => window.removeEventListener("pointermove", move);
  }, []);

  const go = (path: string) => nav(path);

  const signIn = async (role: Role) => {
    setErr(null);
    setBusy(role);
    try {
      await login(role);
      go(params.get("next") || "/home");
    } catch (e) {
      setErr(e);
    } finally {
      setBusy(null);
    }
  };

  const steps: [typeof FileText, string][] = [[FileText, "Raw files"], [Table2, "Evidence"], [GitMerge, "Resolved entity"], [ShieldCheck, "Reviewed export"]];

  return (
    <div ref={wrap} className="relative" style={scrolly ? { height: "360vh" } : undefined}>
      <div className={scrolly ? "sticky top-14 h-[calc(100vh-56px)] overflow-hidden" : "relative overflow-hidden"}>
        <div className="grid-texture absolute inset-0" aria-hidden />
        <div className="relative mx-auto grid h-full max-w-[1680px] gap-6 px-5 pb-6 pt-8 lg:grid-cols-[minmax(0,0.82fr)_minmax(0,1.5fr)] lg:pt-10">
          <section className="flex flex-col justify-center">
            <div className="flex items-center gap-2">
              <BrandMark className="h-8 w-8" />
              <span className="eyebrow">K-Dub Track 2 · Your data, working for you</span>
            </div>
            <h1 className="h-display mt-5 text-[42px] leading-[1.0] sm:text-6xl xl:text-[68px]">
              <span className="kin-line"><span>From data <Struck on>chaos</Struck></span></span>
              <span className="kin-line"><span style={{ animationDelay: "0.12s" }}>to trade</span></span>
              <span className="kin-line"><span style={{ animationDelay: "0.24s" }}>intelligence.</span></span>
            </h1>
            <p className="mt-4 max-w-xl text-[15px] text-ink-dim">
              Every value in a product record links back to the exact page, row or element it came from. A human reviewer resolves conflicts — in red pencil — before anything is exported.
            </p>
            <ol className="mt-5 grid max-w-xl grid-cols-2 gap-2 text-sm sm:grid-cols-4" aria-label="How it works">
              {steps.map(([I, t], i) => (
                <li key={t} className={`flex items-center gap-2 border px-2.5 py-2 transition-colors duration-300 ${i === step ? "border-ink bg-ink/10 text-ink" : i < step ? "border-ink/40 text-ink-dim" : "border-line text-ink-faint"}`} aria-current={i === step ? "step" : undefined}>
                  <I className="h-4 w-4 shrink-0" aria-hidden />
                  <span><span className="mono mr-1 opacity-70">{i + 1}</span>{t}</span>
                </li>
              ))}
            </ol>

            <div className="mt-6">
              <div className="mb-4 flex max-w-xl flex-wrap items-center gap-3">
                <button ref={cta} className="btn-primary !px-5 !py-2.5 text-[15px] transition-transform duration-200" onClick={() => coach.start()} disabled={!!coach.busy} data-testid="start-live-demo">
                  <PlayCircle className="h-4 w-4" /> {coach.busy ? coach.busy : "Start live demo"}
                </button>
                <span className="text-xs text-ink-faint">A coach walks you through the real path, about 2 minutes. It signs you in as Analyst.</span>
              </div>
              {me ? (
                <div className="flex flex-wrap gap-3">
                  <button className="btn-ghost !px-5 !py-2.5 text-[15px]" onClick={() => go("/home")}>
                    Open operator console <ArrowRight className="h-4 w-4" />
                  </button>
                  <span className="self-center text-sm text-ink-faint">Signed in as {me.user.display_name}</span>
                </div>
              ) : (
                <div>
                  <div className="eyebrow mb-2">Or sign in yourself · sample roles, synthetic workspace</div>
                  <div className="grid max-w-xl grid-cols-2 gap-2">
                    {(Object.keys(ROLE_INFO) as Role[]).map((r) => (
                      <button key={r} onClick={() => signIn(r)} disabled={!!busy}
                        className={`group border px-3 py-2 text-left transition-colors ${r === "analyst" ? "border-ink bg-ink/10 hover:bg-ink/15" : "border-line hover:border-ink-dim"}`}
                        data-testid={`login-${r}`}>
                        <div className="flex items-center justify-between">
                          <span className="font-display font-semibold">{ROLE_INFO[r].label}</span>
                          <ArrowRight className="h-4 w-4 text-ink-faint transition-transform group-hover:translate-x-0.5" aria-hidden />
                        </div>
                        <div className="text-xs text-ink-faint">{busy === r ? "Signing in…" : ROLE_INFO[r].blurb}</div>
                      </button>
                    ))}
                  </div>
                  <p className="mt-2 max-w-xl text-xs text-ink-faint" title="Roles are enforced by the API, not just hidden in the UI.">
                    Start as <b className="text-ink-dim">Analyst</b>, then switch to <b className="text-ink-dim">Reviewer</b> from the top-right menu to resolve conflicts.
                  </p>
                </div>
              )}
              {err != null && <div className="mt-3 max-w-xl"><ErrorBox error={err} /></div>}
            </div>
          </section>

          <section className="relative flex min-h-[340px] flex-col" aria-label="Extraction: sources to structured record">
            <div className="relative min-h-0 flex-1 border border-ink/60">
              <span className="callout absolute left-3 top-2 z-10">FIG. 01 — EXTRACTION · {FIELDS.length} FIELDS FROM {DOCS.length} SOURCE FILES</span>
              <span className="callout absolute right-3 top-2 z-10 tabular-nums">T {String(pct).padStart(3, "0")}%</span>
              <ExtractionStage ref={stage} mode="scrub" docs={DOCS} fields={FIELDS} className="absolute inset-0"
                label="Sample source files explode into a stack, are scanned, and their extracted fields fly into a structured record; two conflicts are circled in red"
                fallback={<div className="absolute inset-0 flex items-center p-6"><ExplodedValve phase="exploded" /></div>} />
              {step === 3 && <span className="stamp absolute bottom-10 right-5 z-10 text-pencil" data-testid="landing-stamp">2 conflicts · reviewer required</span>}
              {scrolly && pct < 4 && <span className="callout pulse-soft absolute bottom-10 left-1/2 z-10 -translate-x-1/2">Scroll ↓ to run the extraction</span>}
              <div className="absolute bottom-0 right-0 z-10 flex h-[22px] items-center border-l border-t border-ink/50 bg-obsidian/60 px-3 font-mono text-[9px] tracking-[0.14em] text-ink-dim">DWG. NO. DN-00 · SAMPLE DATASET · SHEET 1/1</div>
            </div>
            <p className="mono mt-2 text-ink-faint">File names and values are the bundled sample manufacturer&apos;s fixtures. Drag to turn the scene.</p>
          </section>
        </div>
      </div>
    </div>
  );
}
