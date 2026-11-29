import { useEffect, useRef, useState } from "react";

/** Motion tokens, mirrored from the CSS custom properties in styles/index.css. */
export const MOTION = { fast: 160, base: 260, slow: 520, slower: 900, stagger: 90 } as const;

/** cubic-bezier(.22,1,.36,1) is close to easeOutQuint; JS tweens use that so they match the CSS curve. */
export function easeOut(t: number): number {
  return t >= 1 ? 1 : 1 - Math.pow(1 - t, 5);
}

export function prefersReducedMotion(): boolean {
  return typeof window !== "undefined" && !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
}

export function useReducedMotion(): boolean {
  const [reduce, setReduce] = useState(prefersReducedMotion);
  useEffect(() => {
    const mq = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    if (!mq) return;
    const on = () => setReduce(mq.matches);
    mq.addEventListener?.("change", on);
    return () => mq.removeEventListener?.("change", on);
  }, []);
  return reduce;
}

/**
 * Tween a number towards `target` with requestAnimationFrame. The first render starts from `from` (0 by default);
 * later changes tween from the value currently on screen, so a review that changes readiness animates the change.
 * Reduced motion returns the target immediately. The final frame is always exactly `target`.
 */
export function useTween(target: number, { duration = 800, delay = 0, from = 0 }: { duration?: number; delay?: number; from?: number } = {}): number {
  const reduce = useReducedMotion();
  const [value, setValue] = useState(reduce ? target : from);
  const current = useRef(reduce ? target : from);

  useEffect(() => {
    if (reduce || !Number.isFinite(target)) {
      current.current = target;
      setValue(target);
      return;
    }
    const start = current.current;
    if (start === target) {
      setValue(target);
      return;
    }
    let raf = 0;
    let t0 = 0;
    const tick = (now: number) => {
      if (!t0) t0 = now;
      const t = Math.min(1, Math.max(0, (now - t0 - delay) / duration));
      const v = t >= 1 ? target : start + (target - start) * easeOut(t);
      current.current = v;
      setValue(v);
      if (t < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [target, duration, delay, reduce]);

  return value;
}
