import { useState, type ReactNode } from "react";
import { Link, NavLink, Navigate, useLocation, useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { Command, LogOut, RotateCcw, UserRound } from "lucide-react";
import { api } from "../lib/api";
import { ROLE_INFO, useSession } from "../lib/session";
import type { Role } from "../lib/types";
import { CommandDrawer } from "./CommandDrawer";
import { CoachPanel } from "./CoachPanel";
import { SummaryVoice } from "./SummaryVoice";
import { Modal, Spinner } from "./ui";
import { PencilDefs } from "./drafting";
import { useQueryClient } from "@tanstack/react-query";

export function BrandMark({ className = "h-7 w-7" }: { className?: string }) {
  return (
    <svg viewBox="0 0 32 32" className={className} aria-hidden>
      <rect x="1" y="1" width="30" height="30" fill="#0B2D52" stroke="#F1F7FF" strokeWidth="1" />
      <path d="M1 6h4M1 26h4M27 6h4M27 26h4M6 1v4M26 1v4M6 27v4M26 27v4" stroke="#F1F7FF" strokeWidth="0.8" opacity="0.7" />
      <path d="M8 22V10l8 6 8-6v12" fill="none" stroke="#F1F7FF" strokeWidth="2" strokeLinejoin="miter" />
      <circle cx="16" cy="16" r="3.4" fill="none" stroke="#FF4D3D" strokeWidth="1.5" />
    </svg>
  );
}

function LatestPipelineLink() {
  const { data } = useQuery({ queryKey: ["pipelines"], queryFn: () => api<{ items: any[] }>("/api/v1/pipelines") });
  const latest = data?.items?.[0];
  const cls = ({ isActive }: { isActive: boolean }) => navCls(isActive);
  if (!latest) return <span className="px-3 py-1.5 text-sm text-ink-faint" title="No pipeline run yet">Pipeline</span>;
  return (
    <NavLink to={`/pipeline/${latest.job_id}`} className={cls}>
      Pipeline
    </NavLink>
  );
}

const navCls = (active: boolean) =>
  `px-3 py-1.5 font-mono text-[12px] uppercase tracking-[0.12em] transition-colors border-b ${active ? "border-ink text-ink" : "border-transparent text-ink-dim hover:text-ink"}`;

export function RequireAuth({ children }: { children: ReactNode }) {
  const { me, loading } = useSession();
  const loc = useLocation();
  if (loading) return <div className="p-10"><Spinner /></div>;
  if (!me) return <Navigate to={`/?signin=1&next=${encodeURIComponent(loc.pathname + loc.search)}`} replace />;
  return <>{children}</>;
}

export function Shell({ children }: { children: ReactNode }) {
  const { me, login, logout, can } = useSession();
  const [cmdOpen, setCmdOpen] = useState(false);
  const [menu, setMenu] = useState(false);
  const [confirmReset, setConfirmReset] = useState(false);
  const [resetting, setResetting] = useState(false);
  const nav = useNavigate();
  const loc = useLocation();
  const qc = useQueryClient();

  const switchRole = async (r: Role) => {
    setMenu(false);
    await login(r);
  };

  return (
    <div className="flex min-h-screen flex-col">
      <header className="sticky top-0 z-40 border-b border-line bg-obsidian/85 backdrop-blur">
        <div className="mx-auto flex h-14 max-w-[1680px] items-center gap-3 px-4">
          <Link to={me ? "/home" : "/"} className="flex items-center gap-2" aria-label="DataNexus home">
            <BrandMark />
            <span className="font-display text-[15px] font-bold tracking-tight">DataNexus</span>
          </Link>
          {me && (
            <nav aria-label="Primary" className="ml-4 hidden items-center gap-1 md:flex">
              <NavLink to="/home" className={({ isActive }) => navCls(isActive)}>Home</NavLink>
              <NavLink to="/ingest" className={({ isActive }) => navCls(isActive)}>Ingest</NavLink>
              <LatestPipelineLink />
              <NavLink to="/graph" className={({ isActive }) => navCls(isActive)}>Graph</NavLink>
              <NavLink to="/compliance" className={({ isActive }) => navCls(isActive)}>Readiness &amp; Export</NavLink>
            </nav>
          )}
          <div className="ml-auto flex items-center gap-2">
            {me && <SummaryVoice />}
            {me && (
              <button className="btn-ghost !px-2.5" onClick={() => setCmdOpen(true)} aria-label="Open command drawer">
                <Command className="h-4 w-4" /> <span className="hidden lg:inline">Command</span>
              </button>
            )}
            {me && (
              <div className="relative">
                <button className="btn-ghost !px-2.5" onClick={() => setMenu((m) => !m)} aria-haspopup="menu" aria-expanded={menu}>
                  <UserRound className="h-4 w-4" />
                  <span className="hidden sm:inline">{me.user.display_name}</span>
                  <span className="rounded border border-ink/50 px-1.5 font-mono text-[10px] uppercase text-ink">{me.role}</span>
                </button>
                {menu && (
                  <div role="menu" className="panel absolute right-0 mt-2 w-72 !bg-graphite p-2 shadow-2xl">
                    <div className="eyebrow px-2 pb-1 pt-1">Switch sample role</div>
                    {(Object.keys(ROLE_INFO) as Role[]).map((r) => (
                      <button key={r} role="menuitem" onClick={() => switchRole(r)}
                        className={`flex w-full flex-col items-start rounded-md px-2 py-1.5 text-left hover:bg-steel ${me.role === r ? "bg-steel" : ""}`}>
                        <span className="text-sm">{ROLE_INFO[r].label}</span>
                        <span className="text-xs text-ink-faint">{ROLE_INFO[r].blurb}</span>
                      </button>
                    ))}
                    <div className="my-1 border-t border-line" />
                    {can("reset_demo") && (
                      <button role="menuitem" className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-sm text-amber hover:bg-steel" onClick={() => { setMenu(false); setConfirmReset(true); }}>
                        <RotateCcw className="h-4 w-4" /> Reset demo workspace
                      </button>
                    )}
                    <button role="menuitem" className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-sm text-ink-dim hover:bg-steel" onClick={async () => { setMenu(false); await logout(); nav("/"); }}>
                      <LogOut className="h-4 w-4" /> Sign out
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
        {me && (
          <nav aria-label="Primary mobile" className="flex gap-1 overflow-x-auto border-t border-line px-2 py-1 md:hidden">
            <NavLink to="/home" className={({ isActive }) => navCls(isActive)}>Home</NavLink>
            <NavLink to="/ingest" className={({ isActive }) => navCls(isActive)}>Ingest</NavLink>
            <LatestPipelineLink />
            <NavLink to="/graph" className={({ isActive }) => navCls(isActive)}>Graph</NavLink>
            <NavLink to="/compliance" className={({ isActive }) => navCls(isActive)}>Readiness</NavLink>
          </nav>
        )}
      </header>
      <PencilDefs />
      <main className="route-rise flex-1" key={loc.pathname.split("/")[1]}>{children}</main>
      <footer className="border-t border-line px-4 py-3 text-center text-[11px] text-ink-faint">
        DataNexus produces evidence-backed data for human review. It is not a customs ruling or a legal compliance guarantee. Demo data is synthetic.
      </footer>
      {me && <CommandDrawer open={cmdOpen} onOpen={() => setCmdOpen(true)} onClose={() => setCmdOpen(false)} />}
      <CoachPanel />
      <Modal open={confirmReset} title="Reset demo workspace?" onClose={() => setConfirmReset(false)}>
        <p className="text-sm text-ink-dim">
          This deletes all documents, products, reviews, pipeline runs and exports in <b className="text-ink">{me?.workspace.name}</b> only. Sample users and
          the audit log are kept. This cannot be undone.
        </p>
        <div className="mt-4 flex justify-end gap-2">
          <button className="btn-ghost" onClick={() => setConfirmReset(false)}>Cancel</button>
          <button className="btn-danger" disabled={resetting} onClick={async () => {
            setResetting(true);
            try {
              await api("/api/v1/demo/reset", { method: "POST" });
              qc.invalidateQueries();
              setConfirmReset(false);
              nav("/home");
            } finally {
              setResetting(false);
            }
          }}>
            {resetting ? "Resetting…" : "Reset demo data"}
          </button>
        </div>
      </Modal>
    </div>
  );
}
