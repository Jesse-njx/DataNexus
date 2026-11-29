import { Suspense } from "react";
import { Route, Routes, useLocation } from "react-router-dom";
import { RequireAuth, Shell } from "./components/Shell";
import { Empty, Spinner } from "./components/ui";
import { RouteErrorBoundary } from "./components/RouteErrorBoundary";
import { lazyPage } from "./lib/lazyPage";
import Launch from "./pages/Launch";

const Ingest = lazyPage(() => import("./pages/Ingest"));
const Pipeline = lazyPage(() => import("./pages/Pipeline"));
const Graph = lazyPage(() => import("./pages/Graph"));
const Product = lazyPage(() => import("./pages/Product"));
const Compliance = lazyPage(() => import("./pages/Compliance"));
const Home = lazyPage(() => import("./pages/Home"));
const Report = lazyPage(() => import("./pages/Report"));

const guard = (el: JSX.Element) => <RequireAuth>{el}</RequireAuth>;

export default function App() {
  const loc = useLocation();
  return (
    <Shell>
      <RouteErrorBoundary key={loc.pathname}>
      <Suspense fallback={<div className="p-10"><Spinner /></div>}>
        {/* keyed by path: every route change replays the 200ms fade + 8px rise (query-string changes do not) */}
        <div key={loc.pathname} className="view-enter">
        <Routes>
          <Route path="/" element={<Launch />} />
          <Route path="/home" element={guard(<Home />)} />
          <Route path="/ingest" element={guard(<Ingest />)} />
          <Route path="/pipeline/:jobId" element={guard(<Pipeline />)} />
          <Route path="/graph" element={guard(<Graph />)} />
          <Route path="/products/:id" element={guard(<Product />)} />
          <Route path="/products/:id/report" element={guard(<Report />)} />
          <Route path="/compliance" element={guard(<Compliance />)} />
          <Route path="*" element={<div className="mx-auto max-w-xl p-10"><Empty title="Page not found" /></div>} />
        </Routes>
        </div>
      </Suspense>
      </RouteErrorBoundary>
    </Shell>
  );
}
