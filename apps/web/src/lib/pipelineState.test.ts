import { describe, expect, it } from "vitest";
import { reduceEvents } from "./pipelineState";
import type { JobEvent } from "./types";

let seq = 0;
const ev = (stage: string, status: string, data: Record<string, any> = {}, ms = 0): JobEvent => ({
  id: String(++seq), job_id: "j", seq, stage, status, progress: 0, message: `${stage} ${status}`, data, ts: new Date(1_700_000_000_000 + ms).toISOString(),
});

describe("reduceEvents", () => {
  it("records OCR line counts per document from the ocr stage", () => {
    const r = reduceEvents([
      ev("parse", "item", { document_id: "s1", filename: "scan.pdf", kind: "pdf", chunks: 0 }),
      ev("ocr", "item", { document_id: "s1", lines: 7, engine: "rapidocr-onnxruntime@1.4.4" }),
      ev("ocr", "succeeded", { records: 7 }),
    ]);
    const d = r.docs.find((x) => x.id === "s1")!;
    expect(d.chunks).toBe(0);
    expect(d.ocrLines).toBe(7);
    expect(d.reached).toBe("ocr");
    expect(r.stages.ocr.status).toBe("succeeded");
  });

  it("derives stage status, records and durations only from events", () => {
    const r = reduceEvents([
      ev("job", "running"),
      ev("intake", "running", {}, 0),
      ev("intake", "item", { document_id: "d1", filename: "a.pdf", kind: "pdf" }, 5),
      ev("intake", "succeeded", { records: 1 }, 12),
      ev("parse", "item", { document_id: "d1", chunks: 9 }, 20),
      ev("parse", "error", { document_id: "d2", error: "bad" }, 30),
    ]);
    expect(r.stages.intake.status).toBe("succeeded");
    expect(r.stages.intake.records).toBe(1);
    expect(r.stages.intake.durationMs).toBe(12);
    expect(r.stages.parse.status).toBe("running");
    expect(r.stages.parse.errors).toBe(1);
    expect(r.stages.extract.status).toBe("pending");
    expect(r.docs.find((d) => d.id === "d1")?.reached).toBe("parse");
    expect(r.quality).toBeNull();
  });

  it("uses backend quality counts when present and never invents them", () => {
    const r = reduceEvents([ev("resolve", "item", { sku: "P-100", conflicts: ["materials"], missing: ["country_of_origin", "brand"] }), ev("resolve", "succeeded")]);
    expect(r.quality).toEqual({ missing: 1, conflict: 1, reviewed: 0, unverified: 0 });
    const r2 = reduceEvents([ev("validate", "succeeded", { quality: { missing: 1, conflict: 2, reviewed: 0, unverified: 19 } })]);
    expect(r2.quality?.conflict).toBe(2);
  });

  it("tracks the terminal job status", () => {
    expect(reduceEvents([ev("job", "running"), ev("job", "succeeded")]).jobStatus).toBe("succeeded");
  });
});
