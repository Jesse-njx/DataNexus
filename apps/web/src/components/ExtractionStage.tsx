import { forwardRef, useEffect, useImperativeHandle, useRef, useState, type ReactNode } from "react";
import type { ExtractionScene, SceneDoc, SceneField } from "../scene/extraction";

export interface StageHandle {
  setProgress: (t: number) => void;
  orbit: (dyaw: number, dpitch: number) => void;
  stats: () => ReturnType<ExtractionScene["stats"]> | null;
}

export const prefersReducedMotion = () => typeof window !== "undefined" && !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

function hasWebgl(): boolean {
  try {
    if (new URLSearchParams(location.search).get("webgl") === "0") return false;
    const c = document.createElement("canvas");
    return !!(c.getContext("webgl2") || c.getContext("webgl"));
  } catch {
    return false;
  }
}

/**
 * Lazy Three.js stage for the extraction scene. three is only downloaded when this mounts; if WebGL is
 * unavailable (or ?webgl=0), `fallback` is rendered instead.
 */
export const ExtractionStage = forwardRef<StageHandle, {
  mode: "scrub" | "live"; docs: SceneDoc[]; fields: SceneField[]; live?: { explode: boolean; scanDoc: string | null };
  fallback?: ReactNode; className?: string; label: string;
}>(function ExtractionStage({ mode, docs, fields, live, fallback, className, label }, ref) {
  const host = useRef<HTMLDivElement>(null);
  const scene = useRef<ExtractionScene | null>(null);
  const pending = useRef(0);
  const [ok] = useState(hasWebgl);
  const [ready, setReady] = useState(false);

  useImperativeHandle(ref, () => ({
    setProgress: (t) => { pending.current = t; scene.current?.setProgress(t); },
    orbit: (a, b) => scene.current?.orbit(a, b),
    stats: () => scene.current?.stats() ?? null,
  }), []);

  useEffect(() => {
    if (!ok || !host.current) return;
    let dead = false;
    const el = host.current;
    import("../scene/extraction").then(async (m) => {
      await document.fonts?.ready; // tags are drawn to canvas with the self-hosted fonts
      if (dead) return;
      scene.current = m.createExtractionScene(el, { mode, reduced: prefersReducedMotion() });
      scene.current.setProgress(pending.current);
      (window as any).__extraction = scene.current;
      setReady(true);
    });
    return () => {
      dead = true;
      scene.current?.dispose();
      scene.current = null;
    };
  }, [ok, mode]);

  useEffect(() => {
    if (!ready) return;
    scene.current?.setDocs(docs);
    scene.current?.setFields(fields);
  }, [ready, docs, fields]);
  useEffect(() => {
    if (ready && live) scene.current?.setLive(live);
  }, [ready, live]);

  if (!ok) return <>{fallback ?? null}</>;
  return <div ref={host} className={className} role="img" aria-label={label} data-testid="extraction-stage" style={{ touchAction: "pan-y", cursor: "grab" }} />;
});
