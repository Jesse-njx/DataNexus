import { Component, type ErrorInfo, type ReactNode } from "react";
import { isChunkLoadError } from "../lib/lazyPage";
import { Empty } from "./ui";

/**
 * Catches anything thrown while a page loads or renders, so one broken view leaves the header and navigation usable
 * instead of unmounting the app. Keyed by pathname in App, so moving to another page clears it.
 */
export class RouteErrorBoundary extends Component<{ children: ReactNode }, { error: unknown }> {
  state: { error: unknown } = { error: null };

  static getDerivedStateFromError(error: unknown) {
    return { error };
  }

  componentDidCatch(error: unknown, info: ErrorInfo) {
    console.error("Page failed to render", error, info.componentStack);
  }

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    const stale = isChunkLoadError(error);
    return (
      <div className="mx-auto max-w-xl p-10" role="alert">
        <Empty title={stale ? "This page was updated" : "This page could not be shown"}>
          <p>
            {stale
              ? "A newer version of DataNexus was deployed while this tab was open. Reload to get it."
              : error instanceof Error ? error.message : String(error)}
          </p>
          <button className="btn-primary mt-4" onClick={() => window.location.reload()}>Reload page</button>
        </Empty>
      </div>
    );
  }
}
