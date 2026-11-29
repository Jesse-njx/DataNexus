import { useQuery } from "@tanstack/react-query";
import { api } from "../lib/api";
import type { ReactNode } from "react";
import { ErrorBox, Spinner } from "./ui";
import { CountUp, InfoPopover } from "./motion";

export interface WorkSummaryData {
  pipeline_id: string;
  status: string;
  elapsed_seconds: number | null;
  documents_total: number;
  documents_parsed: number;
  documents_irrelevant: number;
  documents_failed: number;
  ocr_lines: number;
  products: number;
  candidates_created: number;
  current: { fields_with_evidence: number; fields_in_conflict: number; fields_missing_required: number; fields_reviewed: number; fields_populated: number };
  at_pipeline_end: { fields_in_conflict: number | null; fields_missing_required: number | null; fields_reviewed: number | null };
  how_computed: Record<string, string>;
}

/** "Work saved" panel: counts and job timestamps from the database only. No hours or money are estimated. */
export function WorkSummary({ pipelineId, compact = false }: { pipelineId: string; compact?: boolean }) {
  const q = useQuery({ queryKey: ["pipeline-summary", pipelineId], queryFn: () => api<WorkSummaryData>(`/api/v1/pipelines/${pipelineId}/summary`) });
  if (q.isLoading) return <Spinner label="Loading summary" />;
  if (q.error || !q.data) return <ErrorBox error={q.error ?? "Summary unavailable"} onRetry={() => q.refetch()} />;
  const s = q.data;
  const h = s.how_computed;
  const n = (v: number, i: number) => <CountUp value={v} delay={i * 90} duration={700} />;
  const tiles: { label: string; value: ReactNode; tone: string; how: string; testId: string }[] = [
    { label: "Documents parsed", value: <>{n(s.documents_parsed, 0)}/{s.documents_total}</>, tone: "text-ink", how: h.documents_parsed, testId: "ws-docs" },
    { label: "Fields extracted with evidence", value: n(s.current.fields_with_evidence, 1), tone: "text-ink", how: h.fields_with_evidence, testId: "ws-evidence" },
    { label: "In conflict", value: n(s.current.fields_in_conflict, 2), tone: s.current.fields_in_conflict ? "text-danger" : "text-mint", how: h.fields_in_conflict, testId: "ws-conflict" },
    { label: "Missing (required)", value: n(s.current.fields_missing_required, 3), tone: s.current.fields_missing_required ? "text-amber" : "text-mint", how: h.fields_missing_required, testId: "ws-missing" },
    { label: "Reviewed by a person", value: n(s.current.fields_reviewed, 4), tone: s.current.fields_reviewed ? "text-mint" : "text-ink", how: h.fields_reviewed, testId: "ws-reviewed" },
    { label: "Pipeline time", value: s.elapsed_seconds == null ? "running" : <><CountUp value={s.elapsed_seconds} decimals={1} delay={450} duration={700} /> s</>, tone: "text-ink", how: h.elapsed_seconds, testId: "ws-elapsed" },
  ];
  return (
    <div data-testid="work-summary">
      <ul className={`grid gap-3 ${compact ? "grid-cols-2 sm:grid-cols-3" : "grid-cols-2 sm:grid-cols-3 xl:grid-cols-6"}`}>
        {tiles.map((t) => (
          <li key={t.label} title={t.how} className="min-w-0 rounded-lg border border-line bg-obsidian/50 px-3 py-2" data-testid={t.testId}>
            <div className="eyebrow truncate !text-[10px]">{t.label}</div>
            <div className={`mt-1 font-display text-2xl font-bold tabular-nums leading-none ${t.tone}`}>{t.value}</div>
          </li>
        ))}
      </ul>
      <div className="mt-2 flex items-center gap-1.5 text-[11px] text-ink-faint">
        Counted from the database now
        <InfoPopover label="How the work summary is computed" align="left">
          <span className="block space-y-1">
            {tiles.map((t) => <span key={t.label} className="block"><b className="text-ink">{t.label}:</b> {t.how}</span>)}
            <span className="block">
              {s.at_pipeline_end.fields_in_conflict != null && s.at_pipeline_end.fields_in_conflict !== s.current.fields_in_conflict ? `The run itself found ${s.at_pipeline_end.fields_in_conflict} conflicts. ` : ""}
              {s.candidates_created} candidate rows and {s.ocr_lines} OCR lines stored{s.documents_irrelevant ? `; ${s.documents_irrelevant} document marked irrelevant` : ""}. We do not convert these into hours or money saved.
            </span>
          </span>
        </InfoPopover>
      </div>
    </div>
  );
}
