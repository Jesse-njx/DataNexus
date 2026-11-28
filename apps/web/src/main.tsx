import "./lib/basePath"; // first: patches URL handling when served under a path prefix
import { BASE } from "./lib/basePath";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ApiError } from "./lib/api";
import { SessionProvider } from "./lib/session";
import { CoachProvider } from "./lib/coach";
import App from "./App";
import "./styles/index.css";

const qc = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 5_000,
      refetchOnWindowFocus: false,
      // retry only idempotent reads, never on auth/permission/not-found errors
      retry: (n, e) => !(e instanceof ApiError && [401, 403, 404, 409, 422].includes(e.status)) && n < 2,
    },
    mutations: { retry: false },
  },
});

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <QueryClientProvider client={qc}>
      <BrowserRouter basename={BASE || undefined}>
        <SessionProvider>
          <CoachProvider>
            <App />
          </CoachProvider>
        </SessionProvider>
      </BrowserRouter>
    </QueryClientProvider>
  </StrictMode>,
);
