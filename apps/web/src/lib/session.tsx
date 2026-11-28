import { createContext, useContext, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "./api";
import type { Me, Role } from "./types";

interface SessionCtx {
  me: Me | null;
  loading: boolean;
  login: (role: Role) => Promise<Me>;
  logout: () => Promise<void>;
  can: (perm: string) => boolean;
}

const Ctx = createContext<SessionCtx | null>(null);

export function SessionProvider({ children }: { children: ReactNode }) {
  const qc = useQueryClient();
  const q = useQuery<Me | null>({
    queryKey: ["me"],
    queryFn: async () => {
      const s = await api<Me & { authenticated: boolean }>("/api/v1/auth/session");
      return s.authenticated ? s : null;
    },
    staleTime: 60_000,
  });
  const loginM = useMutation({
    mutationFn: (role: Role) => api<Me>("/api/v1/auth/demo-login", { method: "POST", json: { role } }),
    onSuccess: (me) => {
      qc.clear();
      qc.setQueryData(["me"], me);
    },
  });
  const value: SessionCtx = {
    me: q.data ?? null,
    loading: q.isLoading,
    login: (role) => loginM.mutateAsync(role),
    logout: async () => {
      await api("/api/v1/auth/logout", { method: "POST" });
      qc.clear();
      qc.setQueryData(["me"], null);
    },
    can: (perm) => !!q.data?.permissions.includes(perm),
  };
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useSession(): SessionCtx {
  const v = useContext(Ctx);
  if (!v) throw new Error("SessionProvider missing");
  return v;
}

export const ROLE_INFO: Record<Role, { label: string; blurb: string }> = {
  owner: { label: "Owner", blurb: "Workspace settings, sources, reset demo" },
  analyst: { label: "Analyst", blurb: "Upload sources, run pipelines" },
  reviewer: { label: "Reviewer", blurb: "Resolve conflicts, confirm fields, mark ready" },
  viewer: { label: "Viewer", blurb: "Read-only access" },
};
