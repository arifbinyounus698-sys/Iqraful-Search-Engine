export type AiErrorClassification =
  | "ok"
  | "auth_error"
  | "insufficient_quota"
  | "rate_limit"
  | "model_unavailable"
  | "bad_request"
  | "timeout"
  | "network_error"
  | "server_error"
  | "cooldown_skipped"
  | "unconfigured"
  | "unknown";

export interface ClassifiedAiError {
  httpStatus: number;
  classification: AiErrorClassification;
  retryAfterMs?: number;
  retryableSameProvider: boolean;
  failover: boolean;
  isCooldownSkip: boolean;
  summary: string;
}

export interface AiDiagnosticEntry {
  timestamp: string;
  provider: string;
  model: string;
  requestSource: string;
  httpStatus: number;
  classification: AiErrorClassification;
  durationMs: number;
  ok: boolean;
  fallbackUsed?: boolean;
  note?: string;
}

const MAX_DIAGNOSTIC_ENTRIES = 40;
const recentDiagnostics: AiDiagnosticEntry[] = [];

// Never allow secrets, bearer tokens, or long prompt text into diagnostic logs
function sanitizeNote(input?: string): string | undefined {
  if (!input) return undefined;
  const cleaned = input
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, "Bearer [REDACTED]")
    .replace(/(api[_-]?key|token|secret|password|authorization)\s*[:=]\s*[^\s,;'"&]+/gi, "$1=[REDACTED]")
    .replace(/AIza[0-9A-Za-z_-]{20,}/g, "[REDACTED_KEY]")
    .replace(/sk-[0-9A-Za-z_-]{16,}/g, "[REDACTED_KEY]")
    .replace(/gsk_[0-9A-Za-z_-]{16,}/g, "[REDACTED_KEY]")
    .replace(/\s+/g, " ")
    .trim();
  return cleaned ? cleaned.slice(0, 180) : undefined;
}

export function logAiDiagnostic(entry: Omit<AiDiagnosticEntry, "timestamp">): void {
  const safe: AiDiagnosticEntry = {
    timestamp: new Date().toISOString(),
    provider: entry.provider,
    model: entry.model || "unknown",
    requestSource: entry.requestSource,
    httpStatus: entry.httpStatus,
    classification: entry.classification,
    durationMs: Math.max(0, Math.round(entry.durationMs)),
    ok: entry.ok,
    fallbackUsed: entry.fallbackUsed,
    note: sanitizeNote(entry.note),
  };

  recentDiagnostics.unshift(safe);
  if (recentDiagnostics.length > MAX_DIAGNOSTIC_ENTRIES) {
    recentDiagnostics.length = MAX_DIAGNOSTIC_ENTRIES;
  }

  const line = JSON.stringify({ event: "ai_provider_call", ...safe });
  if (safe.ok) {
    console.info(line);
  } else {
    console.warn(line);
  }
}

export function getRecentAiDiagnostics(): AiDiagnosticEntry[] {
  return recentDiagnostics.slice(0, MAX_DIAGNOSTIC_ENTRIES);
}

export class CooldownSkipError extends Error {
  readonly isCooldownSkip = true;
  readonly httpStatus = 0;
  readonly classification: AiErrorClassification = "cooldown_skipped";
  readonly retryAfterMs: number;

  constructor(providerLabel: string, retryAfterMs: number) {
    const secs = Math.max(1, Math.ceil(retryAfterMs / 1000));
    super(`${providerLabel} is temporarily paused by local circuit breaker (${secs}s remaining).`);
    this.name = "CooldownSkipError";
    this.retryAfterMs = retryAfterMs;
  }
}

export function parseRetryAfterMs(headerVal: string | null | undefined): number | undefined {
  if (!headerVal) return undefined;
  const numeric = Number(headerVal.trim());
  if (Number.isFinite(numeric) && numeric > 0) {
    return Math.min(numeric * 1000, 10 * 60_000);
  }
  const dateMs = Date.parse(headerVal);
  if (Number.isFinite(dateMs) && dateMs > Date.now()) {
    return Math.min(dateMs - Date.now(), 10 * 60_000);
  }
  return undefined;
}

function extractExplicitHttpStatus(err: unknown, rawMessage: string): number {
  const e = err as {
    status?: unknown;
    statusCode?: unknown;
    code?: unknown;
    response?: { status?: unknown };
    error?: { code?: unknown; status?: unknown };
  };

  const numericCandidates = [
    e?.status,
    e?.statusCode,
    e?.response?.status,
    e?.error?.code,
    typeof e?.code === "number" ? e.code : undefined,
  ];
  for (const val of numericCandidates) {
    if (typeof val === "number" && val >= 400 && val <= 599) {
      return val;
    }
  }

  // Only match anchored HTTP/status markers, NEVER random 3-digit numbers like IDs or ports
  const anchored = rawMessage.match(/(?:\bHTTP\s*|\bstatus\s*[:=]?\s*|\"code\"\s*:\s*)(400|401|402|403|404|429|500|502|503|504)\b/i);
  if (anchored) return Number(anchored[1]);

  return 0;
}

export function classifyAiError(err: unknown): ClassifiedAiError {
  if (
    err instanceof CooldownSkipError ||
    (typeof err === "object" && err !== null && "isCooldownSkip" in err && (err as { isCooldownSkip?: unknown }).isCooldownSkip === true)
  ) {
    const retryAfterMs = (err as { retryAfterMs?: number }).retryAfterMs ?? 0;
    const secs = Math.max(1, Math.ceil(retryAfterMs / 1000));
    return {
      httpStatus: 0,
      classification: "cooldown_skipped",
      retryAfterMs,
      retryableSameProvider: false,
      failover: true,
      isCooldownSkip: true,
      summary: `Skipped locally during cooldown (${secs}s remaining; provider was not called).`,
    };
  }

  const e = err as { name?: string; message?: string; retryAfterMs?: number; code?: string | number };
  const raw = e instanceof Error ? e.message : String(e?.message ?? err ?? "Unknown provider error");
  const lower = raw.toLowerCase();
  const status = extractExplicitHttpStatus(err, raw);
  const codeStr = typeof e?.code === "string" ? e.code.toLowerCase() : "";

  if (lower.includes("is not configured")) {
    return {
      httpStatus: 503,
      classification: "unconfigured",
      retryableSameProvider: false,
      failover: true,
      isCooldownSkip: false,
      summary: "API key is not configured.",
    };
  }

  // 1. Timeout / Abort
  if (
    e?.name === "AbortError" ||
    lower.includes("timeout after") ||
    lower.includes("timed out") ||
    lower.includes("request aborted") ||
    status === 504
  ) {
    return {
      httpStatus: status === 504 ? 504 : 504,
      classification: "timeout",
      retryableSameProvider: false,
      failover: true,
      isCooldownSkip: false,
      summary: "Request timed out before provider responded.",
    };
  }

  // 2. Network / DNS / Transport errors
  if (
    codeStr === "enotfound" ||
    codeStr === "econnreset" ||
    codeStr === "econnrefused" ||
    codeStr === "eai_again" ||
    codeStr === "etimedout" ||
    lower.includes("fetch failed") ||
    lower.includes("network error") ||
    lower.includes("socket hang up") ||
    lower.includes("enotfound") ||
    lower.includes("econnreset")
  ) {
    return {
      httpStatus: 0,
      classification: "network_error",
      retryableSameProvider: false,
      failover: true,
      isCooldownSkip: false,
      summary: "Network error while reaching provider.",
    };
  }

  // 3. Authentication / Authorization (never misclassify as quota!)
  if (
    status === 401 ||
    status === 403 ||
    lower.includes("api key not valid") ||
    lower.includes("invalid api key") ||
    lower.includes("unauthorized") ||
    lower.includes("permission_denied") ||
    lower.includes("authentication failed")
  ) {
    return {
      httpStatus: status || 401,
      classification: "auth_error",
      retryableSameProvider: false,
      failover: true,
      isCooldownSkip: false,
      summary: `Authentication failed (HTTP ${status || 401}). Check provider API key.`,
    };
  }

  // 4. Model unavailable / not found (never misclassify as quota!)
  if (
    status === 404 ||
    lower.includes("model not found") ||
    lower.includes("does not exist") ||
    lower.includes("decommissioned") ||
    lower.includes("not supported for") ||
    lower.includes("model_not_found")
  ) {
    return {
      httpStatus: status || 404,
      classification: "model_unavailable",
      retryableSameProvider: false,
      failover: true,
      isCooldownSkip: false,
      summary: `Requested model is unavailable (HTTP ${status || 404}).`,
    };
  }

  // 5. Insufficient quota / credits / billing (explicit evidence only!)
  const hasExplicitQuotaEvidence =
    status === 402 ||
    lower.includes("insufficient credits") ||
    lower.includes("insufficient_quota") ||
    lower.includes("exceeded your current quota") ||
    lower.includes("billing") ||
    lower.includes("payment required") ||
    lower.includes("daily quota") ||
    lower.includes("free-models-per-day") ||
    (lower.includes("resource_exhausted") && (lower.includes("quota") || lower.includes("billing") || lower.includes("limit: 0")));

  if (hasExplicitQuotaEvidence) {
    return {
      httpStatus: status === 402 ? 402 : status || 429,
      classification: "insufficient_quota",
      retryAfterMs: e?.retryAfterMs,
      retryableSameProvider: false,
      failover: true,
      isCooldownSkip: false,
      summary: `Insufficient quota or credits (HTTP ${status === 402 ? 402 : status || 429}).`,
    };
  }

  // 6. Rate limit (HTTP 429 / temporary throttling — DISTINCT from exhausted quota!)
  if (
    status === 429 ||
    lower.includes("rate limit") ||
    lower.includes("rate_limit") ||
    lower.includes("too many requests") ||
    lower.includes("resource_exhausted")
  ) {
    return {
      httpStatus: 429,
      classification: "rate_limit",
      retryAfterMs: e?.retryAfterMs,
      retryableSameProvider: false,
      failover: true,
      isCooldownSkip: false,
      summary: "Temporary rate limit reached (HTTP 429).",
    };
  }

  // 7. Bad request
  if (status === 400 || lower.includes("invalid_argument")) {
    return {
      httpStatus: 400,
      classification: "bad_request",
      retryableSameProvider: false,
      failover: true,
      isCooldownSkip: false,
      summary: "Provider rejected request parameters (HTTP 400).",
    };
  }

  // 8. Server errors (5xx)
  if (status >= 500 || lower.includes("overloaded") || lower.includes("service unavailable")) {
    return {
      httpStatus: status || 503,
      classification: "server_error",
      retryableSameProvider: true,
      failover: true,
      isCooldownSkip: false,
      summary: `Temporary provider server error (HTTP ${status || 503}).`,
    };
  }

  return {
    httpStatus: status || 502,
    classification: "unknown",
    retryableSameProvider: false,
    failover: true,
    isCooldownSkip: false,
    summary: status ? `Provider request failed (HTTP ${status}).` : "Provider request failed.",
  };
}
