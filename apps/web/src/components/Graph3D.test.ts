import { describe, expect, it } from "vitest";
import { layout3d, nodeTarget } from "./Graph3D";

const nodes = [
  { id: "product:1", type: "product", label: "P-100", ref: "1" },
  { id: "field:1:materials", type: "material", label: "materials", ref: "1", field_path: "materials" },
  { id: "document:d", type: "source", label: "spec.pdf", ref: "d" },
  { id: "manufacturer:m", type: "supplier", label: "Northbridge" },
];
const edges = [
  { id: "a", source: "field:1:materials", target: "product:1", type: "belongs_to" },
  { id: "b", source: "field:1:materials", target: "document:d", type: "extracted_from" },
  { id: "c", source: "product:1", target: "manufacturer:m", type: "belongs_to" },
];

describe("3D graph layout", () => {
  it("is deterministic and fits the view", () => {
    const a = layout3d(nodes, edges);
    const b = layout3d(nodes, edges);
    expect([...a.entries()]).toEqual([...b.entries()]);
    for (const p of a.values()) {
      expect(p.every(Number.isFinite)).toBe(true);
      expect(Math.hypot(...p)).toBeLessThanOrEqual(230.001);
    }
  });

  it("maps nodes to real detail pages", () => {
    expect(nodeTarget(nodes[0])).toEqual({ route: "/products/1" });
    expect(nodeTarget(nodes[1])).toEqual({ route: "/products/1?field=materials" });
    expect(nodeTarget(nodes[2])).toEqual({ href: "/api/v1/documents/d/file" });
    expect(nodeTarget(nodes[3])).toEqual({});
  });
});
