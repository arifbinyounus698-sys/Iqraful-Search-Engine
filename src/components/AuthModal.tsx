import { useState } from "react";
import { Loader2, X } from "lucide-react";
import { apiFetch, setAuthToken } from "../lib/api";
import type { UserProfile } from "../types/search";
import { IaLogo } from "./IaLogo";

interface AuthModalProps {
  mode: "login" | "register";
  onModeChange: (mode: "login" | "register") => void;
  onClose: () => void;
  onSuccess: (user: UserProfile, notice?: string) => void;
}

export function AuthModal({ mode, onModeChange, onClose, onSuccess }: AuthModalProps) {
  const [displayName, setDisplayName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [forgotMode, setForgotMode] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setError(null);
    setSuccessMsg(null);
    try {
      if (forgotMode) {
        const res = await apiFetch<{ ok: boolean; message: string }>("/api/auth/forgot-password", {
          method: "POST",
          body: JSON.stringify({ email: email.trim() }),
        });
        setSuccessMsg(res.message);
        return;
      }

      const endpoint = mode === "register" ? "/api/auth/register" : "/api/auth/login";
      const body =
        mode === "register"
          ? { displayName: displayName.trim(), email: email.trim(), password }
          : { email: email.trim(), password };
      const res = await apiFetch<{
        user: UserProfile;
        token: string;
        requiresEmailVerification?: boolean;
        storageMode: string;
      }>(endpoint, {
        method: "POST",
        body: JSON.stringify(body),
      });

      if (res.token) {
        setAuthToken(res.token);
      }
      if (res.requiresEmailVerification) {
        setSuccessMsg("Account created! Please check your email inbox to verify your address before signing in.");
        return;
      }
      const notice =
        res.storageMode === "preview"
          ? "Signed in using local preview store. Add Supabase env vars to sync across devices."
          : undefined;
      onSuccess(res.user, notice);
    } catch (err) {
      setError((err as Error).message || "Authentication failed.");
    } finally {
      setLoading(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-label={forgotMode ? "Reset Password" : mode === "register" ? "Create Account" : "Sign In"}
    >
      <div className="iq-card w-full max-w-md rounded-3xl overflow-hidden">
        <div className={`${mode === "register" && !forgotMode ? "iq-create-btn" : "iq-features-header"} flex items-center justify-between gap-3 px-6 py-4 text-white`}>
          <div className="flex items-center gap-2.5">
            <div className="bg-white/95 rounded-xl p-1">
              <IaLogo className="h-7 w-9" />
            </div>
            <div>
              <h2 className="font-display text-lg font-bold leading-tight">
                {forgotMode ? "Reset Password" : mode === "register" ? "Create Account" : "Sign In to Iqraful"}
              </h2>
              <p className="text-xs text-white/90">
                {forgotMode ? "We will email you a secure password recovery link." : "Save searches, bookmarks & AI threads."}
              </p>
            </div>
          </div>
          <button type="button" onClick={onClose} className="rounded-full p-1.5 bg-white/20 hover:bg-white/30" aria-label="Close">
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="p-6 space-y-5">
          <form onSubmit={handleSubmit} className="space-y-3.5">
            {mode === "register" && !forgotMode && (
              <div className="space-y-1">
                <label className="text-xs font-bold text-[#0c2b8f] dark:text-slate-200" htmlFor="auth-name">
                  Full Name
                </label>
                <input
                  id="auth-name"
                  type="text"
                  required
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  placeholder="Your name"
                  className="w-full rounded-full border border-blue-200 dark:border-white/20 bg-white dark:bg-slate-900 px-4 py-2.5 text-sm text-[#0c1d52] dark:text-white focus:outline-none focus:border-blue-500"
                />
              </div>
            )}

            <div className="space-y-1">
              <label className="text-xs font-bold text-[#0c2b8f] dark:text-slate-200" htmlFor="auth-email">
                Email Address
              </label>
              <input
                id="auth-email"
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="you@example.com"
                className="w-full rounded-full border border-blue-200 dark:border-white/20 bg-white dark:bg-slate-900 px-4 py-2.5 text-sm text-[#0c1d52] dark:text-white focus:outline-none focus:border-blue-500"
              />
            </div>

            {!forgotMode && (
              <div className="space-y-1">
                <div className="flex items-center justify-between">
                  <label className="text-xs font-bold text-[#0c2b8f] dark:text-slate-200" htmlFor="auth-password">
                    Password
                  </label>
                  {mode === "login" && (
                    <button
                      type="button"
                      onClick={() => {
                        setError(null);
                        setSuccessMsg(null);
                        setForgotMode(true);
                      }}
                      className="text-[11px] font-semibold text-blue-700 dark:text-cyan-400 hover:underline"
                    >
                      Forgot password?
                    </button>
                  )}
                </div>
                <input
                  id="auth-password"
                  type="password"
                  required
                  minLength={8}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="At least 8 characters"
                  className="w-full rounded-full border border-blue-200 dark:border-white/20 bg-white dark:bg-slate-900 px-4 py-2.5 text-sm text-[#0c1d52] dark:text-white focus:outline-none focus:border-blue-500"
                />
              </div>
            )}

            {error && (
              <p className="rounded-xl border border-rose-300 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/40 px-3.5 py-2 text-xs font-medium text-rose-700 dark:text-rose-200">
                {error}
              </p>
            )}

            {successMsg && (
              <p className="rounded-xl border border-emerald-300 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/40 px-3.5 py-2 text-xs font-medium text-emerald-700 dark:text-emerald-200">
                {successMsg}
              </p>
            )}

            <button
              type="submit"
              disabled={loading}
              className={`${mode === "register" && !forgotMode ? "iq-create-btn" : "iq-ai-btn"} flex w-full items-center justify-center gap-2 rounded-full py-2.5 text-sm font-bold text-white disabled:opacity-60`}
            >
              {loading && <Loader2 className="h-4 w-4 animate-spin" />}
              <span>{forgotMode ? "Send Reset Link" : mode === "register" ? "Create Account" : "Sign In"}</span>
            </button>
          </form>

          <p className="text-center text-xs text-slate-600 dark:text-slate-300">
            {forgotMode ? (
              <button
                type="button"
                onClick={() => {
                  setForgotMode(false);
                  setError(null);
                  setSuccessMsg(null);
                }}
                className="font-bold text-blue-700 dark:text-cyan-400 hover:underline"
              >
                Back to Sign In
              </button>
            ) : (
              <>
                {mode === "register" ? "Already have an account?" : "New to Iqraful?"}{" "}
                <button
                  type="button"
                  onClick={() => {
                    setError(null);
                    setSuccessMsg(null);
                    onModeChange(mode === "register" ? "login" : "register");
                  }}
                  className="font-bold text-blue-700 dark:text-cyan-400 hover:underline"
                >
                  {mode === "register" ? "Sign In" : "Create Account"}
                </button>
              </>
            )}
          </p>
        </div>
      </div>
    </div>
  );
}
