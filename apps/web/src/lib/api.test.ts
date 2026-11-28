import { afterEach, describe, expect, it, vi } from "vitest";
import { api, ApiError, fmtBytes } from "./api";

afterEach(() => vi.restoreAllMocks());

describe("api client", () => {
  it("sends the CSRF header on writes and parses Problem Details", async () => {
    const spy = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ code: "version_conflict", detail: "changed", status: 409 }), { status: 409, headers: { "content-type": "application/problem+json" } }),
    );
    await expect(api("/api/v1/x", { method: "PATCH", json: { a: 1 } })).rejects.toMatchObject({ status: 409, code: "version_conflict" });
    const init = spy.mock.calls[0][1] as RequestInit;
    expect((init.headers as Record<string, string>)["X-Requested-With"]).toBe("DataNexus");
    expect(init.credentials).toBe("same-origin");
  });
  it("does not send the CSRF header on GET", async () => {
    const spy = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("{}", { status: 200, headers: { "content-type": "application/json" } }));
    await api("/api/v1/y");
    expect((spy.mock.calls[0][1]!.headers as Record<string, string>)["X-Requested-With"]).toBeUndefined();
  });
  it("formats bytes", () => {
    expect(fmtBytes(2048)).toBe("2.0 KB");
    expect(new ApiError(1, "c", "d", {})).toBeInstanceOf(Error);
  });
});
