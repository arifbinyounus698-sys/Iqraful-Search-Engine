// Auth tokens live strictly in JS/React memory (never localStorage or sessionStorage)
let activeAuthToken: string | null = null;
let activeAdminToken: string | null = null;

export function setAuthToken(token: string | null) {
  activeAuthToken = token;
}

export function getAuthToken(): string | null {
  return activeAuthToken;
}

export function setAdminToken(token: string | null) {
  activeAdminToken = token;
}

export function getAdminToken(): string | null {
  return activeAdminToken;
}

const DEFAULT_API_TIMEOUT_MS = 15_000;
const AI_API_TIMEOUT_MS = 27_000;

export interface ApiFetchOptions extends RequestInit {
  timeoutMs?: number;
}

export async function apiFetch<T>(
  url: string,
  options: ApiFetchOptions = {},
  useAdminToken = false
): Promise<T> {
  const { timeoutMs, signal: externalSignal, ...fetchOptions } = options;
  const token = useAdminToken ? activeAdminToken || activeAuthToken : activeAuthToken;
  const headers: Record<string, string> = {
    ...(fetchOptions.headers as Record<string, string> | undefined),
  };
  if (fetchOptions.body && !headers["Content-Type"]) {
    headers["Content-Type"] = "application/json";
  }
  if (token) {
    headers["Authorization"] = `Bearer ${token}`;
  }

  const resolvedTimeoutMs =
    typeof timeoutMs === "number" && timeoutMs > 0
      ? timeoutMs
      : url.startsWith("/api/ai/")
        ? AI_API_TIMEOUT_MS
        : DEFAULT_API_TIMEOUT_MS;

  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, resolvedTimeoutMs);

  const onExternalAbort = () => controller.abort();
  if (externalSignal) {
    if (externalSignal.aborted) {
      clearTimeout(timer);
      throw new DOMException("Aborted", "AbortError");
    }
    externalSignal.addEventListener("abort", onExternalAbort, { once: true });
  }

  try {
    const res = await fetch(url, { ...fetchOptions, headers, signal: controller.signal });
    const contentType = res.headers.get("content-type") ?? "";
    const payload = contentType.includes("application/json") ? await res.json() : await res.text();
    if (!res.ok) {
      const message =
        typeof payload === "object" && payload !== null && "error" in payload
          ? String((payload as { error: unknown }).error)
          : `Request failed (${res.status})`;
      throw new Error(message);
    }
    return payload as T;
  } catch (err) {
    if (timedOut) {
      const timeoutErr = new Error("Request timed out. Please check your connection and try again.");
      timeoutErr.name = "TimeoutError";
      throw timeoutErr;
    }
    throw err;
  } finally {
    clearTimeout(timer);
    if (externalSignal) {
      externalSignal.removeEventListener("abort", onExternalAbort);
    }
  }
}
