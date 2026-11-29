import { Suspense } from "react";
import { render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const stale = () => new TypeError("Failed to fetch dynamically imported module: https://host/app/assets/Report-OLD.js");
const KEY = "datanexus:chunk-reload-at";

// fresh module state per test (the module remembers a reload already in flight)
async function load() {
  vi.resetModules();
  const lp = await import("./lazyPage");
  const { RouteErrorBoundary } = await import("../components/RouteErrorBoundary");
  return { ...lp, RouteErrorBoundary };
}

describe("stale-build recovery", () => {
  const reload = vi.fn();
  beforeEach(() => {
    sessionStorage.clear();
    reload.mockReset();
    vi.stubGlobal("location", { ...window.location, reload });
    vi.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("recognises the browsers' chunk-load errors and nothing else", async () => {
    const { isChunkLoadError } = await load();
    expect(isChunkLoadError(stale())).toBe(true);
    expect(isChunkLoadError(new TypeError("Importing a module script failed."))).toBe(true);
    expect(isChunkLoadError(new Error("Cannot read properties of undefined"))).toBe(false);
  });

  it("reloads at most once, also when asked twice in one page", async () => {
    const { reloadOnceForStaleBuild } = await load();
    expect(reloadOnceForStaleBuild()).toBe(true);
    expect(reloadOnceForStaleBuild()).toBe(true);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("does not reload again right after a reload (no loop when the chunk is really broken)", async () => {
    sessionStorage.setItem(KEY, String(Date.now()));
    const { reloadOnceForStaleBuild } = await load();
    expect(reloadOnceForStaleBuild()).toBe(false);
    expect(reload).not.toHaveBeenCalled();
  });

  it("a stale chunk reloads the page instead of blanking it", async () => {
    const { lazyPage, RouteErrorBoundary } = await load();
    const Page = lazyPage(() => Promise.reject(stale()));
    render(<RouteErrorBoundary><Suspense fallback={<span>loading</span>}><Page /></Suspense></RouteErrorBoundary>);
    await vi.waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
    expect(screen.getByText("loading")).toBeInTheDocument();
  });

  it("when the reload already happened, the boundary shows a reload prompt, not a blank page", async () => {
    sessionStorage.setItem(KEY, String(Date.now()));
    const { lazyPage, RouteErrorBoundary } = await load();
    const Page = lazyPage(() => Promise.reject(stale()));
    render(<RouteErrorBoundary><Suspense fallback={null}><Page /></Suspense></RouteErrorBoundary>);
    expect(await screen.findByText("This page was updated")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Reload page" })).toBeInTheDocument();
    expect(reload).not.toHaveBeenCalled();
  });

  it("a render error inside a page is contained by the boundary", async () => {
    const { RouteErrorBoundary } = await load();
    const Broken = () => { throw new Error("boom"); };
    render(<RouteErrorBoundary><Broken /></RouteErrorBoundary>);
    expect(await screen.findByText("boom")).toBeInTheDocument();
  });
});
