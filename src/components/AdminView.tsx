import { useEffect, useState } from "react";
import { Loader2, Lock, RefreshCw, Shield } from "lucide-react";
import { apiFetch, getAdminToken, setAdminToken } from "../lib/api";

interface AdminOverviewData {
  storageMode: string;
  supabaseConfigured: boolean;
  supabaseSchemaReady?: boolean | null;
  supabaseSchemaError?: string;
  userCount: number;
  totalRequests: number;
  errorCount: number;
  avgLatencyMs: number;
  categoryBreakdown: Array<{ category: string; count: number }>;
  providerUsage: Array<{ provider: string; count: number }>;
  recentErrors: Array<{ timestamp: string; route: string; provider: string; error?: string }>;
  feedback: Array<{
    id: string;
    query: string;
    category: string;
    rating: string;
    comment: string;
    status: "open" | "reviewed" | "resolved";
    createdAt: string;
  }>;
  providers: {
    openApisActive: string[];
    [key: string]: unknown;
  };
}

export function AdminView() {
  const [setupStatus, setSetupStatus] = useState<{
    envConfigured: boolean;
    claimed: boolean;
    requiresInitialClaim: boolean;
  } | null>(null);
  const [passcode, setPasscode] = useState("");
  const [authed, setAuthed] = useState(Boolean(getAdminToken()));
  const [overview, setOverview] = useState<AdminOverviewData | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadStatus = async () => {
    try {
      const status = await apiFetch<{ envConfigured: boolean; claimed: boolean; requiresInitialClaim: boolean }>("/api/admin/status");
      setSetupStatus(status);
    } catch {
      // Ignore
    }
  };

  const loadOverview = async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await apiFetch<AdminOverviewData>("/api/admin/overview", {}, true);
      setOverview(data);
      setAuthed(true);
    } catch (err) {
      setAuthed(false);
      setOverview(null);
      if (getAdminToken()) {
        setError((err as Error).message);
      }
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadStatus();
    void loadOverview();
  }, []);

  const handleAuthSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setError(null);
    try {
      const endpoint = setupStatus?.requiresInitialClaim ? "/api/admin/claim" : "/api/admin/login";
      const res = await apiFetch<{ token: string }>(endpoint, {
        method: "POST",
        body: JSON.stringify({ passcode }),
      });
      setAdminToken(res.token);
      setPasscode("");
      await loadStatus();
      await loadOverview();
    } catch (err) {
      setError((err as Error).message || "Authorization failed.");
    } finally {
      setLoading(false);
    }
  };

  if (!authed || !overview) {
    return (
      <div className="mx-auto max-w-md px-4 py-16">
        <div className="iq-card rounded-3xl overflow-hidden">
          <div className="iq-create-btn flex items-center gap-3 px-6 py-4 text-white">
            <Shield className="h-5 w-5" />
            <div>
              <h1 className="font-display text-lg font-bold leading-tight">Admin Control Center</h1>
              <p className="text-xs text-white/90">
                {setupStatus?.requiresInitialClaim
                  ? "First-run setup: claim an admin passcode (8+ chars)."
                  : "Protected administrative session."}
              </p>
            </div>
          </div>

          <div className="p-6 space-y-4">
            <form onSubmit={handleAuthSubmit} className="space-y-3">
              <input
                type="password"
                required
                minLength={setupStatus?.requiresInitialClaim ? 8 : 1}
                value={passcode}
                onChange={(e) => setPasscode(e.target.value)}
                placeholder={setupStatus?.requiresInitialClaim ? "Choose initial admin passcode" : "Enter admin passcode"}
                className="w-full rounded-full border border-blue-200 dark:border-white/20 bg-white dark:bg-slate-900 px-4 py-2.5 text-sm text-[#0c1d52] dark:text-white focus:outline-none focus:border-blue-500"
              />
              {error && <p className="text-xs font-medium text-rose-600 dark:text-rose-400">{error}</p>}
              <button
                type="submit"
                disabled={loading}
                className="iq-create-btn flex w-full items-center justify-center gap-2 rounded-full py-2.5 text-sm font-bold text-white disabled:opacity-60"
              >
                {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Lock className="h-4 w-4" />}
                <span>{setupStatus?.requiresInitialClaim ? "Set Admin Passcode" : "Unlock Admin Center"}</span>
              </button>
            </form>
            <p className="text-[11px] leading-relaxed text-slate-600 dark:text-slate-400">
              Setting <span className="font-mono font-bold">ADMIN_PASSCODE</span> in server environment variables always overrides any claimed fallback passcode.
            </p>
          </div>
        </div>
      </div>
    );
  }

  const keyedProviders = Object.entries(overview.providers).filter(([key]) => key !== "openApisActive") as Array<
    [string, { configured: boolean; envVar: string; role: string }]
  >;

  return (
    <div className="mx-auto max-w-[1380px] px-4 sm:px-6 lg:px-8 py-8 space-y-6">
      <div className="iq-card rounded-2xl p-5 flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl sm:text-3xl font-extrabold text-[#0c2b8f] dark:text-white">
            Admin <span className="iq-gradient-text">Control Center</span>
          </h1>
          <p className="text-xs font-medium text-slate-600 dark:text-slate-300 mt-1">
            Storage: {overview.supabaseConfigured ? "Supabase PostgreSQL" : "Local Preview Store"}
            {overview.supabaseConfigured
              ? overview.supabaseSchemaReady
                ? " · Database tables verified"
                : " · Run supabase/migrations/001_initial_schema.sql in SQL Editor"
              : " · Add Supabase env vars for production database persistence."}
          </p>
          {overview.supabaseSchemaError && (
            <p className="text-[11px] font-medium text-amber-700 dark:text-amber-300 mt-1">
              Database schema check: {overview.supabaseSchemaError}
            </p>
          )}
        </div>
        <button
          type="button"
          onClick={() => void loadOverview()}
          className="iq-signin-btn flex items-center gap-1.5 rounded-full px-4 py-2 text-xs font-bold text-white"
        >
          <RefreshCw className="h-3.5 w-3.5" /> Refresh
        </button>
      </div>

      {/* Metrics Row */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        {[
          { label: "Registered Users", value: overview.userCount },
          { label: "API Requests Logged", value: overview.totalRequests },
          { label: "Upstream Errors", value: overview.errorCount },
          { label: "Avg Response Time", value: `${overview.avgLatencyMs} ms` },
        ].map((m) => (
          <div key={m.label} className="iq-card rounded-2xl p-5">
            <p className="text-xs font-semibold text-slate-500 dark:text-slate-400">{m.label}</p>
            <p className="mt-1 font-display text-2xl font-extrabold text-[#0c2b8f] dark:text-white tabular-nums">
              {m.value}
            </p>
          </div>
        ))}
      </div>

      {/* Provider Configuration Matrix */}
      <section className="iq-card rounded-2xl overflow-hidden">
        <div className="iq-features-header px-5 py-3 text-white">
          <h2 className="font-display text-base font-bold">AI & Search Provider Status</h2>
        </div>
        <div className="overflow-x-auto p-2">
          <table className="w-full text-start text-sm">
            <thead className="border-b border-blue-100 dark:border-white/10 text-xs text-slate-500 dark:text-slate-400">
              <tr>
                <th className="px-4 py-3 text-start font-bold">Provider</th>
                <th className="px-4 py-3 text-start font-bold">Role</th>
                <th className="px-4 py-3 text-start font-bold">Env Variable</th>
                <th className="px-4 py-3 text-start font-bold">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-blue-100/70 dark:divide-white/10">
              {keyedProviders.map(([name, info]) => (
                <tr key={name}>
                  <td className="px-4 py-3 font-bold capitalize text-[#0c1d52] dark:text-white">{name}</td>
                  <td className="px-4 py-3 text-slate-600 dark:text-slate-300">{info.role}</td>
                  <td className="px-4 py-3 font-mono text-xs text-slate-500 dark:text-slate-400">{info.envVar}</td>
                  <td className={`px-4 py-3 text-xs font-bold ${info.configured ? "text-emerald-600 dark:text-emerald-400" : "text-amber-600 dark:text-amber-400"}`}>
                    {info.configured ? "Configured" : "Key Not Set"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="px-5 py-3 border-t border-blue-100 dark:border-white/10 text-xs text-slate-600 dark:text-slate-400">
          Zero-key open providers active: {overview.providers.openApisActive.join(" · ")}
        </p>
      </section>

      {/* Usage & Feedback */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        <section className="iq-card rounded-2xl overflow-hidden">
          <div className="iq-assistant-header px-5 py-3 text-white">
            <h2 className="font-display text-base font-bold">Search Category Volume</h2>
          </div>
          <div className="p-5">
            {overview.categoryBreakdown.length === 0 ? (
              <p className="text-xs text-slate-600 dark:text-slate-400">No searches logged yet in this session.</p>
            ) : (
              <div className="space-y-2.5">
                {overview.categoryBreakdown.map((item) => (
                  <div key={item.category} className="iq-tile flex items-center justify-between rounded-xl px-3.5 py-2 text-sm">
                    <span className="capitalize font-semibold text-[#0c1d52] dark:text-white">{item.category}</span>
                    <span className="font-mono font-bold tabular-nums text-blue-700 dark:text-cyan-300">{item.count}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </section>

        <section className="iq-card rounded-2xl overflow-hidden">
          <div className="iq-features-header px-5 py-3 text-white">
            <h2 className="font-display text-base font-bold">Recent Search Feedback ({overview.feedback.length})</h2>
          </div>
          <div className="p-5">
            {overview.feedback.length === 0 ? (
              <p className="text-xs text-slate-600 dark:text-slate-400">No feedback submitted yet.</p>
            ) : (
              <div className="space-y-2 max-h-64 overflow-y-auto">
                {overview.feedback.map((f) => (
                  <div key={f.id} className="iq-tile flex items-center justify-between gap-3 rounded-xl px-3.5 py-2 text-xs">
                    <div className="min-w-0">
                      <p className="font-bold text-[#0c1d52] dark:text-white truncate">{f.query}</p>
                      <p className="text-slate-500 dark:text-slate-400">{f.category} · {f.rating}</p>
                    </div>
                    <select
                      value={f.status}
                      onChange={async (e) => {
                        const nextStatus = e.target.value as "open" | "reviewed" | "resolved";
                        try {
                          await apiFetch(`/api/admin/feedback/${f.id}`, {
                            method: "PATCH",
                            body: JSON.stringify({ status: nextStatus }),
                          }, true);
                          setOverview((prev) =>
                            prev
                              ? { ...prev, feedback: prev.feedback.map((item) => (item.id === f.id ? { ...item, status: nextStatus } : item)) }
                              : prev
                          );
                        } catch (err) {
                          setError((err as Error).message || "Unable to update feedback status.");
                        }
                      }}
                      className="rounded-full border border-blue-200 dark:border-white/20 bg-white dark:bg-slate-900 px-3 py-1 text-xs font-semibold"
                    >
                      <option value="open">open</option>
                      <option value="reviewed">reviewed</option>
                      <option value="resolved">resolved</option>
                    </select>
                  </div>
                ))}
              </div>
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
