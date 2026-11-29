import { useEffect, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { ArrowRight, FileText, GitMerge, PlayCircle, ShieldCheck, Table2 } from "lucide-react";
import { ExplodedValve, type ValvePhase } from "../components/ExplodedValve";
import { BrandMark } from "../components/Shell";
import { ErrorBox, TitleBlock } from "../components/ui";
import { PencilUnderline } from "../components/pencil";
import { ROLE_INFO, useSession } from "../lib/session";
import { useCoach } from "../lib/coach";
import type { Role } from "../lib/types";

const SEEN_KEY = "dn-intro-seen";

export default function Launch() {
  const { me, login } = useSession();
  const coach = useCoach();
  const nav = useNavigate();
  const [params] = useSearchParams();
  const [seen] = useState(() => {
    try {
      return sessionStorage.getItem(SEEN_KEY) === "1";
    } catch {
      return false;
    }
  });
  const [phase, setPhase] = useState<ValvePhase>(seen ? "exploded" : "assembled");
  const [err, setErr] = useState<unknown>(null);
  const [busy, setBusy] = useState<Role | null>(null);

  useEffect(() => {
    if (seen) return;
    const t = setTimeout(() => setPhase("exploded"), 450);
    try {
      sessionStorage.setItem(SEEN_KEY, "1");
    } catch {
      /* storage unavailable: intro simply replays */
    }
    return () => clearTimeout(t);
  }, [seen]);

  const go = (path: string) => {
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reduce) return nav(path);
    setPhase("core");
    setTimeout(() => nav(path), 750);
  };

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

  return (
    <div className="relative overflow-hidden">
      <div className="grid-texture absolute inset-0 opacity-60" aria-hidden />
      <div className="relative mx-auto grid max-w-[1480px] gap-8 px-4 pb-10 pt-10 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.15fr)] lg:pt-16">
        <section className="flex flex-col justify-center">
          <div className="flex items-center gap-2">
            <BrandMark className="h-8 w-8" />
            <span className="eyebrow">K-Dub Track 2 · Your data, working for you</span>
          </div>
          <h1 className="h-display mt-6 text-[44px] leading-[1.02] sm:text-6xl xl:text-7xl">
            From data chaos
            <br />
            to <PencilUnderline>trade intelligence.</PencilUnderline>
          </h1>
          <p className="mt-5 max-w-xl text-base text-ink-dim sm:text-lg">
            DataNexus turns a small manufacturer&apos;s website, PDF spec sheets and spreadsheets into structured product records where every value
            links back to the exact page, row or element it came from — then a human reviewer resolves conflicts before anything is exported.
          </p>
          <ol className="mt-6 grid max-w-xl grid-cols-2 gap-2 text-sm sm:grid-cols-4" aria-label="How it works">
            {[
              [FileText, "Raw files"],
              [Table2, "Evidence"],
              [GitMerge, "Resolved entity"],
              [ShieldCheck, "Reviewed export"],
            ].map(([Icon, t], i) => {
              const I = Icon as typeof FileText;
              return (
                <li key={t as string} className="flex items-center gap-2 rounded-lg border border-line bg-graphite/70 px-2.5 py-2">
                  <I className="h-4 w-4 text-ink" aria-hidden />
                  <span className="text-ink-dim"><span className="mono mr-1 text-ink-faint">{i + 1}</span>{t as string}</span>
                </li>
              );
            })}
          </ol>

          <div className="mt-8">
            <div className="mb-5 flex max-w-xl flex-wrap items-center gap-3">
              <button className="btn-primary !px-5 !py-2.5 text-[15px]" onClick={() => coach.start()} disabled={!!coach.busy} data-testid="start-live-demo">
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
                <div className="eyebrow mb-2">Or sign in yourself · sample roles in a synthetic demo workspace</div>
                <div className="grid max-w-xl grid-cols-2 gap-2">
                  {(Object.keys(ROLE_INFO) as Role[]).map((r) => (
                    <button key={r} onClick={() => signIn(r)} disabled={!!busy}
                      className={`group rounded-xl border px-3 py-2.5 text-left transition-colors ${r === "analyst" ? "border-violet bg-violet/10 hover:bg-violet/10" : "border-line bg-graphite/80 hover:border-ink-faint"}`}
                      data-testid={`login-${r}`}>
                      <div className="flex items-center justify-between">
                        <span className="font-display font-semibold">{ROLE_INFO[r].label}</span>
                        <ArrowRight className="h-4 w-4 text-ink-faint transition-transform group-hover:translate-x-0.5" aria-hidden />
                      </div>
                      <div className="text-xs text-ink-faint">{busy === r ? "Signing in…" : ROLE_INFO[r].blurb}</div>
                    </button>
                  ))}
                </div>
                <p className="mt-2 max-w-xl text-xs text-ink-faint">
                  Start as <b className="text-ink-dim">Analyst</b> to load the sample manufacturer, then switch to <b className="text-ink-dim">Reviewer</b> from the
                  top-right menu to resolve conflicts. Roles are enforced by the API, not just hidden in the UI.
                </p>
              </div>
            )}
            {err != null && <div className="mt-3 max-w-xl"><ErrorBox error={err} /></div>}
          </div>
        </section>

        <section className="relative" aria-label="Illustrative hero">
          <div className="panel relative aspect-[760/460] w-full overflow-hidden">
            <ExplodedValve phase={phase} />
            {/* approval stamp, blue mono like the rest of the linework */}
            <div className="mono pointer-events-none absolute left-3 top-3 -rotate-2 border-2 border-violet/70 px-2 py-1 text-[10px] uppercase leading-tight tracking-[0.14em] text-violet" aria-hidden>
              Issued for review<br />not for export
            </div>
            <TitleBlock no="DN-000" />
          </div>
          <div className="mt-1 flex items-center justify-between gap-3">
            <span className="mono mt-1 text-ink-faint">Illustrative exploded view · original vector render · not engineering CAD</span>
            {phase === "assembled" && (
              <button className="text-xs text-ink-faint underline-offset-2 hover:underline" onClick={() => setPhase("exploded")}>Skip intro</button>
            )}
          </div>
          <div className="mt-5 grid grid-cols-2 gap-3">
            {[
              ["/renders/P-100_pump_illustrative.png", "P-100 centrifugal pump"],
              ["/renders/V-200_ball_valve_illustrative.png", "V-200 ball valve"],
            ].map(([src, alt]) => (
              <figure key={src} className="overflow-hidden rounded-[3px] border border-line bg-graphite">
                <img src={src} alt={`${alt}, illustrative render`} className="render-print aspect-[3/2] w-full object-cover" loading="lazy" />
                <figcaption className="flex items-center justify-between gap-2 px-3 py-2 text-xs">
                  <span className="text-ink-dim">{alt}</span>
                  <span className="mono text-amber">illustrative</span>
                </figcaption>
              </figure>
            ))}
          </div>
        </section>
      </div>
    </div>
  );
}
