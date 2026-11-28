import { useQuery } from "@tanstack/react-query";
import { api } from "../lib/api";
import { ErrorBox, Spinner } from "./ui";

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
  const tiles: { label: string; value: string; tone: string; how: string; testId: string }[] = [
    { label: "Documents parsed", value: `${s.documents_parsed}/${s.documents_total}`, tone: "text-ink", how: h.documents_parsed, testId: "ws-docs" },
    { label: "Fields extracted with evidence", value: String(s.current.fields_with_evidence), tone: "text-cyan", how: h.fields_with_evidence, testId: "ws-evidence" },
    { label: "In conflict", value: String(s.current.fields_in_conflict), tone: s.current.fields_in_conflict ? "text-danger" : "text-mint", how: h.fields_in_conflict, testId: "ws-conflict" },
    { label: "Missing (required)", value: String(s.current.fields_missing_required), tone: s.current.fields_missing_required ? "text-amber" : "text-mint", how: h.fields_missing_required, testId: "ws-missing" },
    { label: "Reviewed by a person", value: String(s.current.fields_reviewed), tone: "text-mint", how: h.fields_reviewed, testId: "ws-reviewed" },
    { label: "Pipeline time", value: s.elapsed_seconds == null ? "running" : `${s.elapsed_seconds.toFixed(1)} s`, tone: "text-ink", how: h.elapsed_seconds, testId: "ws-elapsed" },
  ];
  return (
    <div data-testid="work-summary">
      <ul className={`grid gap-3 ${compact ? "grid-cols-2 sm:grid-cols-3" : "grid-cols-2 sm:grid-cols-3 xl:grid-cols-6"}`}>
        {tiles.map((t) => (
          <li key={t.label} title={t.how} className="min-w-0 rounded-lg border border-line bg-obsidian/50 px-3 py-2" data-testid={t.testId}>
            <div className="eyebrow truncate !text-[10px]">{t.label}</div>
            <div className={`mt-1 font-display text-2xl font-bold tabular-nums leading-none ${t.tone}`}>{t.value}</div>
            {!compact && <div className="mt-1 text-[10.5px] leading-snug text-ink-faint">{t.how}</div>}
          </li>
        ))}
      </ul>
      <p className="mt-2 text-[11px] text-ink-faint">
        Counted from the database now{s.at_pipeline_end.fields_in_conflict != null && s.at_pipeline_end.fields_in_conflict !== s.current.fields_in_conflict ? ` (the run itself found ${s.at_pipeline_end.fields_in_conflict} conflicts)` : ""}.
        {" "}{s.candidates_created} candidate rows and {s.ocr_lines} OCR lines stored{s.documents_irrelevant ? `; ${s.documents_irrelevant} document marked irrelevant` : ""}. We do not convert these into hours or money saved.
      </p>
    </div>
  );
}
