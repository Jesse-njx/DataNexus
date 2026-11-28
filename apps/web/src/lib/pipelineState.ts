import { STAGES, type JobEvent, type Stage } from "./types";

export interface StageView {
  stage: Stage;
  status: "pending" | "running" | "succeeded" | "partial" | "skipped" | "waiting" | "idle" | "error";
  records: number;
  errors: number;
  durationMs: number | null;
  events: JobEvent[];
}

export interface DocView {
  id: string;
  filename: string;
  kind: string;
  reached: Stage;
  relevance?: string;
  candidates?: number;
  chunks?: number;
  ocrLines?: number;
  error?: string;
}

/** Pure reduction of real job events into the view model (unit-tested). */
export function reduceEvents(events: JobEvent[]) {
  const stages: Record<Stage, StageView> = Object.fromEntries(
    STAGES.map((s) => [s, { stage: s, status: "pending", records: 0, errors: 0, durationMs: null, events: [] as JobEvent[] }]),
  ) as Record<Stage, StageView>;
  const docs = new Map<string, DocView>();
  const samples: JobEvent[] = [];
  let quality: { missing: number; conflict: number; reviewed: number; unverified: number } | null = null;
  let jobStatus: string = "queued";
  const conflictsSeen = new Set<string>();
  let missingSeen = 0;

  for (const e of events) {
    if (e.stage === "job") {
      jobStatus = e.status;
      continue;
    }
    const st = stages[e.stage as Stage];
    if (!st) continue;
    st.events.push(e);
    const first = st.events[0];
    st.durationMs = Math.max(0, new Date(e.ts).getTime() - new Date(first.ts).getTime());
    if (e.status === "item" || e.status === "sample" || e.status === "running") {
      if (st.status === "pending") st.status = "running";
    } else if (e.status === "error") {
      st.errors += 1;
      st.status = "running";
    } else {
      st.status = e.status as StageView["status"];
    }
    if (typeof e.data?.records === "number") st.records = e.data.records;
    if (typeof e.data?.errors === "number") st.errors = e.data.errors;
    const did = e.data?.document_id as string | undefined;
    if (did) {
      const d: DocView = docs.get(did) ?? { id: did, filename: e.data.filename ?? "document", kind: e.data.kind ?? "", reached: "intake" };
      if (e.data.filename) d.filename = e.data.filename;
      if (e.data.kind) d.kind = e.data.kind;
      if (STAGES.indexOf(e.stage as Stage) > STAGES.indexOf(d.reached)) d.reached = e.stage as Stage;
      if (e.data.relevance) d.relevance = e.data.relevance;
      if (typeof e.data.candidates === "number") d.candidates = e.data.candidates;
      if (typeof e.data.chunks === "number") d.chunks = e.data.chunks;
      if (e.stage === "ocr" && typeof e.data.lines === "number") d.ocrLines = e.data.lines;
      if (e.data.error) d.error = e.data.error;
      docs.set(did, d);
    }
    if (e.stage === "extract" && e.status === "sample") samples.push(e);
    if (e.stage === "resolve" && e.status === "item") {
      (e.data.conflicts ?? []).forEach((f: string) => conflictsSeen.add(`${e.data.sku}:${f}`));
      missingSeen += (e.data.missing ?? []).filter((f: string) => ["name", "materials", "mass", "country_of_origin"].includes(f)).length;
    }
    if (e.data?.quality) quality = e.data.quality;
  }
  if (!quality && stages.resolve.status !== "pending") {
    quality = { missing: missingSeen, conflict: conflictsSeen.size, reviewed: 0, unverified: 0 };
  }
  const extractStatus = stages.extract.events.length ? stages.extract.status : "pending";
  return { stages, docs: [...docs.values()], samples, quality, jobStatus, extractStatus };
}
