import { useEffect, useRef, useState } from "react";
import { api } from "./api";
import type { JobEvent } from "./types";

const TERMINAL = new Set(["succeeded", "failed", "cancelled"]);

/**
 * Subscribes to real backend job events (SSE with Last-Event-ID resume; bounded 2 s polling fallback).
 * Returns every received event, de-duplicated by seq. Nothing here fabricates progress.
 */
export function useJobEvents(jobId: string | undefined) {
  const [events, setEvents] = useState<JobEvent[]>([]);
  const [transport, setTransport] = useState<"sse" | "polling" | "idle">("idle");
  const [done, setDone] = useState(false);
  const lastSeq = useRef(0);

  useEffect(() => {
    if (!jobId) return;
    lastSeq.current = 0;
    setEvents([]);
    setDone(false);
    let es: EventSource | null = null;
    let pollTimer: ReturnType<typeof setTimeout> | null = null;
    let closed = false;
    let failures = 0;

    const push = (items: JobEvent[]) => {
      const fresh = items.filter((e) => e.seq > lastSeq.current);
      if (!fresh.length) return;
      lastSeq.current = fresh[fresh.length - 1].seq;
      setEvents((prev) => [...prev, ...fresh]);
      if (fresh.some((e) => e.stage === "job" && TERMINAL.has(e.status))) setDone(true);
    };

    const poll = async () => {
      if (closed) return;
      try {
        const r = await api<{ items: JobEvent[]; status: string }>(`/api/v1/jobs/${jobId}/events?format=json&after=${lastSeq.current}`);
        push(r.items);
        if (TERMINAL.has(r.status) && !r.items.length) {
          setDone(true);
          return;
        }
      } catch {
        /* retry below */
      }
      pollTimer = setTimeout(poll, 2000);
    };

    const startSse = () => {
      // EventSource sends Last-Event-ID automatically on reconnect; `after` covers manual restarts.
      es = new EventSource(`/api/v1/jobs/${jobId}/events?after=${lastSeq.current}`);
      setTransport("sse");
      es.addEventListener("job_event", (m) => push([JSON.parse((m as MessageEvent).data)]));
      es.addEventListener("end", () => {
        es?.close();
        setDone(true);
      });
      es.onerror = () => {
        failures += 1;
        if (failures >= 3) {
          es?.close();
          setTransport("polling");
          poll();
        }
      };
    };

    if (typeof EventSource !== "undefined") startSse();
    else {
      setTransport("polling");
      poll();
    }
    return () => {
      closed = true;
      es?.close();
      if (pollTimer) clearTimeout(pollTimer);
    };
  }, [jobId]);

  return { events, transport, done };
}
