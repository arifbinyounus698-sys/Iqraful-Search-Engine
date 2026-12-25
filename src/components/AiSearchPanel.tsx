import { useEffect, useRef, useState } from "react";
import {
  AudioLines,
  Bookmark,
  ExternalLink,
  Loader2,
  Send,
  Sparkles,
  ThumbsDown,
  ThumbsUp,
  Link as LinkIcon,
} from "lucide-react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { apiFetch } from "../lib/api";
import type { AiMode, Citation, SupportedLanguage, UserProfile } from "../types/search";

interface AiSearchPanelProps {
  initialQuery: string;
  initialMode?: AiMode;
  language: SupportedLanguage;
  user: UserProfile | null;
  onRequireAuth: () => void;
  onBookmark: (item: { title: string; url: string; snippet?: string; category?: string; sourceName?: string }) => void;
  onOpenLiveVoice?: () => void;
}

interface TurnMessage {
  role: "user" | "assistant";
  content: string;
  citations?: Citation[];
  model?: string;
  providerLabel?: string;
  groundedBy?: string;
  fallbackUsed?: boolean;
}

const AI_MODES: Array<{ id: AiMode; label: string }> = [
  { id: "overview", label: "AI Overview" },
  { id: "deep", label: "Deep Research" },
  { id: "summarize", label: "Summarize" },
  { id: "factcheck", label: "Fact Check" },
  { id: "compare", label: "Compare" },
  { id: "translate", label: "Translate" },
  { id: "writing", label: "AI Writing" },
];

export function AiSearchPanel({
  initialQuery,
  initialMode = "overview",
  language,
  user,
  onRequireAuth,
  onBookmark,
  onOpenLiveVoice,
}: AiSearchPanelProps) {
  const [mode, setMode] = useState<AiMode>(initialMode);
  const [messages, setMessages] = useState<TurnMessage[]>([]);
  const [conversationId, setConversationId] = useState<string | undefined>(undefined);
  const [followUp, setFollowUp] = useState("");
  const [targetUrl, setTargetUrl] = useState("");
  const [showUrlField, setShowUrlField] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [feedbackSent, setFeedbackSent] = useState<"helpful" | "not_helpful" | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const lastAutoQueryRef = useRef<string>("");
  const inFlightKeyRef = useRef<string | null>(null);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  const executePrompt = async (promptText: string, resetThread = false, activeMode: AiMode = mode) => {
    const trimmed = promptText.trim();
    if (!trimmed) return;

    const requestKey = `${activeMode}::${language}::${trimmed}`;
    // Prevent duplicate concurrent requests for the exact same prompt/mode/language
    if (inFlightKeyRef.current === requestKey) return;

    // Cancel any previous in-flight AI request to prevent duplicate traffic and stale overwrites
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    inFlightKeyRef.current = requestKey;

    setLoading(true);
    setError(null);
    setFeedbackSent(null);

    const priorHistory = resetThread
      ? []
      : messages.map((m) => ({ role: m.role, content: m.content }));

    const nextBase: TurnMessage[] = resetThread
      ? [{ role: "user", content: trimmed }]
      : [...messages, { role: "user", content: trimmed }];
    setMessages(nextBase);

    try {
      const res = await apiFetch<{
        answer: string;
        citations: Citation[];
        model: string;
        providerLabel?: string;
        groundedBy?: string;
        fallbackUsed?: boolean;
        conversationId?: string;
      }>("/api/ai/search", {
        method: "POST",
        signal: controller.signal,
        body: JSON.stringify({
          query: trimmed,
          mode: activeMode,
          language,
          conversationId: resetThread ? undefined : conversationId,
          targetUrl: targetUrl.trim() || undefined,
          history: priorHistory,
        }),
      });
      if (abortRef.current !== controller) return;
      setConversationId(res.conversationId);
      setMessages([
        ...nextBase,
        {
          role: "assistant",
          content: res.answer || "No synthesized answer was returned for this query.",
          citations: res.citations ?? [],
          model: res.model,
          providerLabel: res.providerLabel,
          groundedBy: res.groundedBy,
          fallbackUsed: res.fallbackUsed,
        },
      ]);
      setFollowUp("");
    } catch (err) {
      if ((err as Error).name === "AbortError" || abortRef.current !== controller) return;
      setError((err as Error).message || "AI Search request failed.");
    } finally {
      if (abortRef.current === controller) {
        inFlightKeyRef.current = null;
        setLoading(false);
      }
    }
  };

  useEffect(() => {
    setMode(initialMode);
  }, [initialMode]);

  useEffect(() => {
    const trimmed = initialQuery.trim();
    if (!trimmed) {
      lastAutoQueryRef.current = "";
      return;
    }
    const autoKey = `${initialMode}::${trimmed}`;
    if (lastAutoQueryRef.current === autoKey) return;
    lastAutoQueryRef.current = autoKey;
    void executePrompt(trimmed, true, initialMode);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialQuery, initialMode]);

  const sendFeedback = async (rating: "helpful" | "not_helpful") => {
    if (!initialQuery && messages.length === 0) return;
    try {
      await apiFetch("/api/feedback", {
        method: "POST",
        body: JSON.stringify({
          query: messages[0]?.content || initialQuery,
          category: "ai",
          rating,
        }),
      });
      setFeedbackSent(rating);
    } catch {
      // Ignore quietly
    }
  };

  return (
    <div className="space-y-5">
      {/* Mode Selector Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="iq-card flex flex-wrap items-center gap-1 rounded-full p-1">
          {AI_MODES.map((m) => (
            <button
              key={m.id}
              type="button"
              onClick={() => {
                setMode(m.id);
                if (messages.length > 0 && !loading) {
                  void executePrompt(messages[0].content, true, m.id);
                }
              }}
              className={`rounded-full px-3.5 py-1.5 text-xs font-bold whitespace-nowrap transition-all ${
                mode === m.id
                  ? "iq-ai-btn text-white shadow-sm"
                  : "text-[#0c2b8f] hover:bg-blue-50 dark:text-slate-300 dark:hover:bg-white/10"
              }`}
            >
              {m.label}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-2">
          {onOpenLiveVoice && (
            <button
              type="button"
              onClick={onOpenLiveVoice}
              className="iq-ai-btn flex items-center gap-1.5 rounded-full px-3.5 py-2 text-xs font-bold text-white shadow-sm hover:brightness-110 whitespace-nowrap"
            >
              <AudioLines className="h-3.5 w-3.5" />
              <span>Live Voice</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => setShowUrlField((v) => !v)}
            className="iq-card flex items-center gap-1.5 rounded-full px-3.5 py-2 text-xs font-bold text-[#0e329f] dark:text-cyan-200 hover:brightness-105 whitespace-nowrap"
          >
            <LinkIcon className="h-3.5 w-3.5 text-blue-600 dark:text-cyan-400" />
            <span>{showUrlField ? "Hide URL Context" : "Analyze Source URL"}</span>
          </button>
        </div>
      </div>

      {showUrlField && (
        <div className="flex flex-col sm:flex-row gap-2">
          <input
            type="url"
            value={targetUrl}
            onChange={(e) => setTargetUrl(e.target.value)}
            placeholder="https://example.com/article (optional article URL to summarize or verify)"
            className="flex-1 rounded-full border border-white/90 dark:border-white/20 bg-white/95 dark:bg-[#0d1638] px-4 py-2.5 text-sm text-[#0c1d52] dark:text-white shadow-sm focus:outline-none focus:border-blue-500"
          />
          {targetUrl && (
            <button
              type="button"
              onClick={() => setTargetUrl("")}
              className="iq-card rounded-full px-4 py-2 text-xs font-bold text-[#0c2b8f] dark:text-slate-200"
            >
              Clear
            </button>
          )}
        </div>
      )}

      {/* Empty Welcome State */}
      {messages.length === 0 && !loading && (
        <div className="iq-card iq-fade-in rounded-2xl overflow-hidden">
          <div className="iq-assistant-header px-5 py-3 text-white flex items-center gap-2">
            <Sparkles className="h-4.5 w-4.5 text-amber-300" />
            <h3 className="font-display text-base font-bold">Ask Iqraful AI Anything</h3>
          </div>
          <div className="p-8 text-center flex flex-col items-center gap-3">
            <img
              src="/assets/aistudio/iqraful-avatar.webp"
              alt="Iqraful AI Assistant"
              width={80}
              height={80}
              loading="lazy"
              decoding="async"
              className="h-20 w-20 rounded-full object-cover ring-2 ring-cyan-300 shadow-lg"
            />
            <p className="text-sm text-slate-600 dark:text-slate-300 max-w-xl">
              Enter a question above to generate a live grounded answer with verifiable citations, or choose a research mode such as Deep Research, Fact Check, or Compare.
            </p>
          </div>
        </div>
      )}

      {/* Conversation Thread */}
      <div className="space-y-4">
        {messages.map((msg, idx) => (
          <div key={idx} className="iq-card iq-result-card rounded-2xl overflow-hidden">
            {msg.role === "assistant" && (
              <div className="iq-assistant-header flex items-center justify-between px-5 py-2 text-xs font-bold text-white">
                <span className="flex items-center gap-1.5">
                  <Sparkles className="h-3.5 w-3.5 text-amber-300" />
                  Iqraful AI Answer
                </span>
                <span className="text-white/90 font-medium truncate">
                  {msg.providerLabel
                    ? `${msg.fallbackUsed ? "Fallback AI" : "AI Synthesis"} · ${msg.providerLabel}${msg.groundedBy ? ` (${msg.groundedBy})` : ""}`
                    : "Grounded web synthesis"}
                </span>
              </div>
            )}
            <div className="p-5 sm:p-6">
              {msg.role === "user" ? (
                <div className="flex items-center gap-3">
                  <span className="h-7 w-7 rounded-full iq-signin-btn flex items-center justify-center text-xs font-bold text-white shrink-0">
                    Q
                  </span>
                  <p className="text-base font-bold text-[#0c1d52] dark:text-white">{msg.content}</p>
                </div>
              ) : (
                <div className="space-y-5">
                  <div className="prose prose-sm sm:prose-base dark:prose-invert max-w-none leading-relaxed prose-a:text-blue-700 dark:prose-a:text-cyan-400">
                    <ReactMarkdown remarkPlugins={[remarkGfm]}>{msg.content}</ReactMarkdown>
                  </div>

                  {msg.citations && msg.citations.length > 0 && (
                    <div className="border-t border-blue-100 dark:border-white/10 pt-4 space-y-2.5">
                      <h4 className="text-xs font-bold text-[#0c2b8f] dark:text-cyan-300">
                        Sources & Citations ({msg.citations.length})
                      </h4>
                      <div className="iq-stagger grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
                        {msg.citations.map((c, cIdx) => (
                          <div key={c.url} className="iq-tile flex items-start justify-between gap-2 rounded-xl p-3 transition-all duration-200">
                            <a
                              href={c.url}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="min-w-0 flex-1 space-y-0.5 group"
                            >
                              <div className="flex items-center gap-1.5 text-xs text-slate-500 dark:text-slate-400">
                                <span className="font-mono font-bold tabular-nums text-blue-600 dark:text-cyan-400">
                                  {cIdx + 1}
                                </span>
                                <span className="truncate">{c.domain}</span>
                              </div>
                              <p className="text-xs font-bold text-[#0c1d52] dark:text-white truncate group-hover:text-blue-700 dark:group-hover:text-cyan-300">
                                {c.title}
                              </p>
                            </a>
                            <button
                              type="button"
                              onClick={() =>
                                user
                                  ? onBookmark({ title: c.title, url: c.url, category: "ai", sourceName: c.domain })
                                  : onRequireAuth()
                              }
                              title="Bookmark source"
                              className="p-1 text-slate-400 hover:text-blue-600 shrink-0"
                            >
                              <Bookmark className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {idx === messages.length - 1 && (
                    <div className="flex flex-wrap items-center justify-between gap-3 border-t border-blue-100 dark:border-white/10 pt-3">
                      <div className="flex items-center gap-2 text-xs font-medium text-slate-600 dark:text-slate-400">
                        <span>Was this answer helpful?</span>
                        <button
                          type="button"
                          onClick={() => void sendFeedback("helpful")}
                          className={`rounded-full p-1.5 transition-colors ${
                            feedbackSent === "helpful" ? "bg-emerald-100 text-emerald-600" : "hover:bg-blue-100 dark:hover:bg-white/10"
                          }`}
                          aria-label="Helpful"
                        >
                          <ThumbsUp className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => void sendFeedback("not_helpful")}
                          className={`rounded-full p-1.5 transition-colors ${
                            feedbackSent === "not_helpful" ? "bg-rose-100 text-rose-600" : "hover:bg-blue-100 dark:hover:bg-white/10"
                          }`}
                          aria-label="Not helpful"
                        >
                          <ThumbsDown className="h-3.5 w-3.5" />
                        </button>
                        {feedbackSent && <span className="text-emerald-600 dark:text-emerald-400 font-bold">Feedback saved.</span>}
                      </div>
                      {!user && (
                        <button
                          type="button"
                          onClick={onRequireAuth}
                          className="text-xs font-bold text-blue-700 dark:text-cyan-400 hover:underline flex items-center gap-1"
                        >
                          <span>Sign in to save conversation history</span>
                          <ExternalLink className="h-3 w-3" />
                        </button>
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        ))}

        {loading && (
          <div className="iq-card flex items-center gap-3 rounded-2xl p-6 text-sm font-medium text-[#0c2b8f] dark:text-slate-200">
            <Loader2 className="h-5 w-5 animate-spin text-blue-600 dark:text-cyan-400" />
            <span>Searching live sources and synthesizing grounded answer...</span>
          </div>
        )}

        {error && (
          <div className="rounded-2xl border border-rose-300 dark:border-rose-800 bg-rose-50/95 dark:bg-rose-950/50 p-5 text-sm font-medium text-rose-700 dark:text-rose-200">
            {error}
          </div>
        )}
      </div>

      {/* Follow-Up Question Input */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (followUp.trim() && !loading) {
            void executePrompt(followUp, messages.length === 0, mode);
          }
        }}
        className="iq-search-shell flex items-center gap-2 rounded-full ps-5 pe-1.5 py-1.5"
      >
        <Sparkles className="h-4 w-4 text-violet-600 dark:text-violet-400 shrink-0" />
        <input
          type="text"
          value={followUp}
          onChange={(e) => setFollowUp(e.target.value)}
          placeholder="Ask a follow-up question..."
          className="flex-1 bg-transparent py-1.5 text-sm font-medium text-[#0c1d52] placeholder:text-slate-500 dark:text-white focus:outline-none"
        />
        <button
          type="submit"
          disabled={loading || !followUp.trim()}
          className="iq-ai-btn flex h-10 items-center gap-1.5 rounded-full px-5 text-sm font-bold text-white disabled:opacity-50"
        >
          <Send className="h-4 w-4" />
          <span className="hidden sm:inline">Ask</span>
        </button>
      </form>
    </div>
  );
}
