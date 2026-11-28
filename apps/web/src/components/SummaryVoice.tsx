import { useEffect, useState } from "react";
import { Square, Volume2, VolumeX } from "lucide-react";
import { api } from "../lib/api";

/** Browser TTS of a summary computed by the backend from the database. Only starts on a user click. */
export function SummaryVoice() {
  const supported = typeof window !== "undefined" && "speechSynthesis" in window;
  const [caption, setCaption] = useState<string | null>(null);
  const [speaking, setSpeaking] = useState(false);
  const [muted, setMuted] = useState(false);

  useEffect(() => () => { if (supported) window.speechSynthesis.cancel(); }, [supported]);

  const play = async () => {
    const s = await api<{ text: string }>("/api/v1/summary");
    setCaption(s.text);
    if (!supported || muted) return;
    window.speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(s.text);
    u.rate = 1;
    u.volume = 1;
    u.onend = () => setSpeaking(false);
    u.onerror = () => setSpeaking(false);
    setSpeaking(true);
    window.speechSynthesis.speak(u);
  };
  const stop = () => {
    if (supported) window.speechSynthesis.cancel();
    setSpeaking(false);
  };

  return (
    <div className="relative flex items-center">
      <button className="btn-ghost !px-2.5" onClick={speaking ? stop : play} aria-label={speaking ? "Stop summary" : "Read workspace summary aloud"} title="Data analyst voice">
        {speaking ? <Square className="h-4 w-4" /> : <Volume2 className="h-4 w-4" />}
        <span className="hidden xl:inline">Summary</span>
      </button>
      {supported && (
        <button className="ml-1 rounded p-1.5 text-ink-faint hover:text-ink" onClick={() => { setMuted((m) => !m); stop(); }} aria-label={muted ? "Unmute voice" : "Mute voice"} aria-pressed={muted}>
          {muted ? <VolumeX className="h-4 w-4" /> : <Volume2 className="h-3.5 w-3.5 opacity-50" />}
        </button>
      )}
      {caption && (
        <div role="status" className="panel absolute right-0 top-11 w-80 !bg-graphite p-3 text-sm shadow-xl">
          <div className="eyebrow mb-1">Caption · computed from database</div>
          {caption}
          <button className="mt-2 block text-xs text-ink-faint hover:text-ink" onClick={() => { setCaption(null); stop(); }}>Dismiss</button>
        </div>
      )}
    </div>
  );
}
