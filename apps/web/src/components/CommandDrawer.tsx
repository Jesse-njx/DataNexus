import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Mic, Send, X } from "lucide-react";
import { api } from "../lib/api";

interface CmdResult {
  text: string;
  mode: "llm" | "rules";
  provider?: "primary" | "fallback" | "rules";
  model?: string | null;
  note?: string | null;
  tool?: string | null;
  actions: { type: string; label: string; route: string; requires_confirmation?: boolean }[];
  references: { type: string; id: string; label: string }[];
}

const SUGGESTIONS = ["Show unresolved fields", "Compare material evidence", "Open SKU P-100", "Generate draft export"];

export function CommandDrawer({ open, onOpen, onClose }: { open: boolean; onOpen: () => void; onClose: () => void }) {
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);
  const [log, setLog] = useState<{ q: string; r?: CmdResult; err?: string }[]>([]);
  const [voiceConsent, setVoiceConsent] = useState(false);
  const [listening, setListening] = useState(false);
  const [pending, setPending] = useState<{ q: string; started: number } | null>(null);
  const [elapsed, setElapsed] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const nav = useNavigate();
  const SR: any = typeof window !== "undefined" ? (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition : null;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        if (open) onClose();
        else onOpen();
      }
      if (e.key === "Escape" && open) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onOpen, onClose]);

  useEffect(() => {
    if (open) setTimeout(() => inputRef.current?.focus(), 30);
  }, [open]);

  // visible pending state with a real elapsed-seconds counter (the server answers or falls back within its command timeout)
  useEffect(() => {
    if (!pending) return;
    setElapsed(0);
    const t = setInterval(() => setElapsed(Math.floor((Date.now() - pending.started) / 1000)), 500);
    return () => clearInterval(t);
  }, [pending]);

  const send = async (text: string) => {
    if (!text.trim() || busy) return;
    setBusy(true);
    setMsg("");
    setPending({ q: text, started: Date.now() });
    const entry: { q: string; r?: CmdResult; err?: string } = { q: text };
    try {
      entry.r = await api<CmdResult>("/api/v1/ai/command", { method: "POST", json: { message: text } });
      const first = entry.r.actions[0];
      // read-only navigation runs directly; anything flagged requires_confirmation lands on a preview page that needs a click
      if (first && first.type === "navigate") nav(first.route);
    } catch (e: any) {
      entry.err = e.message;
    }
    setLog((l) => [entry, ...l].slice(0, 8));
    setPending(null);
    setBusy(false);
  };

  const listen = () => {
    if (!SR) return;
    const rec = new SR();
    rec.lang = "en-US";
    rec.interimResults = false;
    rec.onresult = (e: any) => {
      const t = e.results[0][0].transcript;
      setMsg(t);
      send(t);
    };
    rec.onend = () => setListening(false);
    rec.onerror = () => setListening(false);
    setListening(true);
    rec.start();
  };

  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-black/40" onMouseDown={onClose}>
      <aside role="dialog" aria-modal="true" aria-label="Command drawer" className="flex h-full w-full max-w-md flex-col border-l border-line bg-graphite shadow-2xl" onMouseDown={(e) => e.stopPropagation()}>
        <div className="panel-head">
          <div>
            <div className="font-display text-base font-semibold">Command</div>
            <div className="text-xs text-ink-faint">Navigates, filters and previews. It never confirms compliance or changes reviewed values.</div>
          </div>
          <button onClick={onClose} className="rounded p-1 text-ink-dim hover:text-ink" aria-label="Close command drawer"><X className="h-4 w-4" /></button>
        </div>
        <form className="flex gap-2 p-4" onSubmit={(e) => { e.preventDefault(); send(msg); }}>
          <input ref={inputRef} className="input" value={msg} onChange={(e) => setMsg(e.target.value)} placeholder="e.g. Open SKU P-100" aria-label="Command" maxLength={500} />
          {SR && (
            <button type="button" className={`btn-ghost !px-2.5 ${listening ? "text-danger" : ""}`} aria-label="Voice command"
              onClick={() => (voiceConsent ? listen() : setVoiceConsent(true))}>
              <Mic className="h-4 w-4" />
            </button>
          )}
          <button className="btn-primary !px-3" disabled={busy} aria-label="Send command"><Send className="h-4 w-4" /></button>
        </form>
        {voiceConsent && !listening && SR && (
          <div className="mx-4 mb-2 rounded-lg border border-amber/40 bg-amber/10 p-3 text-xs text-ink-dim">
            Voice input uses your browser&apos;s speech recognition, which may send audio to the browser vendor. Press the mic again to start.
          </div>
        )}
        <div className="flex flex-wrap gap-2 px-4">
          {SUGGESTIONS.map((s) => (
            <button key={s} disabled={busy} className="rounded-full border border-line px-3 py-1 text-xs text-ink-dim hover:border-cyan hover:text-ink disabled:opacity-50" onClick={() => send(s)}>{s}</button>
          ))}
        </div>
        <div className="mt-4 flex-1 space-y-3 overflow-y-auto px-4 pb-4" aria-live="polite">
          {pending && (
            <div className="rounded-lg border border-cyan/40 bg-cyan/5 p-3" data-testid="command-pending">
              <div className="text-xs text-ink-faint">› {pending.q}</div>
              <div className="mt-1 flex items-center gap-2 text-sm text-ink-dim">
                <span className="h-2 w-2 animate-pulse rounded-full bg-cyan" aria-hidden />
                Working… {elapsed}s
              </div>
              {elapsed >= 3 && (
                <div className="mt-1 text-xs text-ink-faint">Waiting for the external model. If it does not answer within the command timeout, the rule-based fallback answers instead.</div>
              )}
            </div>
          )}
          {log.map((e, i) => (
            <div key={i} className="rounded-lg border border-line bg-obsidian/60 p-3">
              <div className="text-xs text-ink-faint">› {e.q}</div>
              {e.err && <div className="mt-1 text-sm text-danger">{e.err}</div>}
              {e.r && (
                <>
                  <div className="mt-1 text-sm">{e.r.text}</div>
                  <div className="mt-2 flex flex-wrap items-center gap-2">
                    <span className="mono rounded bg-steel px-1.5 py-0.5 text-ink-faint" data-testid="command-mode">
                      {e.r.mode === "llm"
                        ? `${e.r.provider === "fallback" ? "Fallback model" : "Primary model"} · reported ${e.r.model ?? "unknown"} · ${e.r.tool ?? "text reply"}`
                        : "Rule-based (no AI)"}
                    </span>
                    {e.r.actions.map((a) => (
                      <button key={a.route} className="btn-ghost !py-1 text-xs" onClick={() => nav(a.route)}>{a.label}</button>
                    ))}
                  </div>
                  {e.r.note && <div className="mt-2 rounded border border-amber/40 bg-amber/10 px-2 py-1.5 text-xs text-amber" data-testid="command-note">{e.r.note}</div>}
                </>
              )}
            </div>
          ))}
        </div>
        <div className="border-t border-line px-4 py-2 text-[11px] text-ink-faint"><span className="kbd">⌘K</span> / <span className="kbd">Ctrl K</span> toggles · <span className="kbd">Esc</span> closes</div>
      </aside>
    </div>
  );
}
