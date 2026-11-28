export type Role = "owner" | "analyst" | "reviewer" | "viewer";

export interface Me {
  user: { id: string; email: string; display_name: string };
  workspace: { id: string; name: string; is_demo: boolean; settings: Record<string, any> };
  role: Role;
  permissions: string[];
}

export interface DocumentRow {
  id: string;
  kind: string;
  filename: string;
  sha256: string;
  mime: string;
  size: number;
  status: string;
  page_count: number | null;
  source_url: string | null;
  http_status: number | null;
  fetched_at: string | null;
  error: string | null;
  relevance: string | null;
  is_sample: boolean;
  created_at: string;
}

export interface Anchor {
  page?: number | null;
  row?: number | null;
  column?: string | null;
  selector?: string | null;
  start?: number;
  end?: number;
  bbox?: number[] | null;
}

export interface EvidenceRef {
  id: string;
  quote: string;
  anchor: Anchor;
  document_id: string;
  chunk_id: string;
}

export interface Candidate {
  id: string;
  field_path: string;
  raw_value: any;
  normalized_value: any;
  method: string;
  model_version: string | null;
  status: string;
  document_id: string;
  document_name: string | null;
  document_kind: string | null;
  chunk_id: string;
  anchor: Anchor | null;
  extracted_at: string;
  evidence: EvidenceRef[];
}

export type FieldStatus = "missing" | "single_source" | "corroborated" | "conflict" | "reviewed";

export interface FieldState {
  field_path: string;
  status: FieldStatus;
  value: any;
  unit: string | null;
  display: string;
  source_count: number;
  candidate_groups: string[][];
  candidates: Candidate[];
  had_conflict: boolean;
  revision: any;
  history: any[];
  verified: boolean;
  required: boolean;
}

export interface Readiness {
  passed_required: number;
  applicable_required: number;
  ratio: number;
  failed_rules: string[];
}

export interface ProductSummary {
  id: string;
  sku: string;
  name: string | null;
  status: "needs_review" | "ready";
  version: number;
  image_url: string | null;
  field_counts: { missing: number; conflict: number; reviewed: number; unverified: number };
  readiness: Readiness;
  updated_at: string;
}

export interface RuleResult {
  rule_id: string;
  version: string;
  field_path: string | null;
  requirement: "required" | "recommended";
  severity: string;
  status: "pass" | "fail" | "not_applicable";
  details: Record<string, any>;
}

export interface ProductDetail extends ProductSummary {
  manufacturer: { id: string; name: string; synthetic: boolean } | null;
  fields: FieldState[];
  documents: { id: string; filename: string; kind: string; page_count: number | null; source_url: string | null; sha256: string }[];
  validation: RuleResult[];
  classification_candidates: any[];
  tariff_reference_url: string;
}

export interface JobEvent {
  id: string;
  job_id: string;
  seq: number;
  stage: string;
  status: string;
  progress: number;
  message: string;
  data: Record<string, any>;
  ts: string;
}

export const STAGES = ["intake", "parse", "ocr", "extract", "resolve", "validate", "review", "export"] as const;
export type Stage = (typeof STAGES)[number];
