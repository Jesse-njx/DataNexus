import { lazy, type ComponentType } from "react";

/**
 * Route chunks are content-hashed. After a redeploy, a tab that is still running the previous build asks for chunk
 * names that no longer exist; a static host with an SPA fallback answers them with index.html, so the dynamic import
 * fails and React drops the whole tree (a blank page until the user reloads). Reloading once fetches the new
 * index.html and its new chunk names. The timestamp guard stops a reload loop when the chunk is really broken: the
 * error then reaches RouteErrorBoundary instead.
 */
const KEY = "datanexus:chunk-reload-at";
const WINDOW_MS = 10_000;
let reloading = false;

export function reloadOnceForStaleBuild(): boolean {
  if (reloading) return true; // a reload is already on its way (e.g. started by vite:preloadError)
  try {
    const last = Number(sessionStorage.getItem(KEY) ?? 0);
    if (Date.now() - last < WINDOW_MS) return false;
    sessionStorage.setItem(KEY, String(Date.now()));
  } catch {
    return false; // storage blocked: never risk a loop
  }
  reloading = true;
  window.location.reload();
  return true;
}

/** True for the errors browsers raise when a module script cannot be fetched or is served as HTML. */
export function isChunkLoadError(e: unknown): boolean {
  const msg = e instanceof Error ? `${e.name} ${e.message}` : String(e);
  return /dynamically imported module|Importing a module script failed|module script|ChunkLoadError|Unable to preload CSS/i.test(msg);
}

export function lazyPage<T extends ComponentType<any>>(load: () => Promise<{ default: T }>) {
  return lazy(() =>
    load().catch((e: unknown) => {
      // the URL already points at the page being opened, so the reload lands on it
      if (isChunkLoadError(e) && reloadOnceForStaleBuild()) return new Promise<{ default: T }>(() => {});
      throw e;
    }),
  );
}
