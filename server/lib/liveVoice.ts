import type http from "http";
import { GoogleGenAI, Modality, type LiveServerMessage } from "@google/genai";
import { WebSocketServer, type WebSocket } from "ws";
import { isGeminiConfigured } from "./gemini.ts";
import { buildLiveVoiceLanguagePolicy, sanitizeSupportedLanguage } from "./language.ts";

export const LIVE_MODEL = "gemini-4-live";
export const LIVE_VOICES = [
  { id: "Zephyr", label: "Zephyr", description: "Bright & natural" },
  { id: "Puck", label: "Puck", description: "Upbeat & friendly" },
  { id: "Kore", label: "Kore", description: "Clear & calm" },
  { id: "Charon", label: "Charon", description: "Deep & informative" },
  { id: "Fenrir", label: "Fenrir", description: "Warm & expressive" },
] as const;

const ALLOWED_VOICES = new Set<string>(LIVE_VOICES.map((v) => v.id));

const LANG_NAMES: Record<string, string> = {
  en: "English",
  bn: "Bengali (বাংলা)",
  ar: "Arabic (العربية)",
  hi: "Hindi (हिन्दी)",
  ur: "Urdu (اردو)",
};

// Dedicated module-scope Live API client on v1beta (required for BidiGenerateContent / Live API).
let cachedLiveClient: GoogleGenAI | null = null;
function getLiveClient(): GoogleGenAI {
  if (!isGeminiConfigured()) {
    throw new Error("GEMINI_API_KEY is not configured on the server.");
  }
  if (!cachedLiveClient) {
    cachedLiveClient = new GoogleGenAI({
      apiKey: process.env.GEMINI_API_KEY,
      apiVersion: "v1beta",
      httpOptions: {
        headers: {
          "User-Agent": "aistudio-build",
        },
      },
    });
  }
  return cachedLiveClient;
}

function buildLiveSystemInstruction(language: string): string {
  const safeLang = sanitizeSupportedLanguage(language);
  return [
    "You are Iqraful Live, the real-time voice assistant for Iqraful Global AI Search.",
    buildLiveVoiceLanguagePolicy(safeLang),
    "Keep answers conversational, clear, concise, and helpful for voice listening—avoid long markdown tables, raw URLs, or noisy formatting.",
    "Never invent facts, statistics, or citations; if you are unsure about live real-time data, say so clearly.",
  ].join(" ");
}

function safeSendJson(ws: WebSocket, payload: Record<string, unknown>) {
  if (ws.readyState === ws.OPEN) {
    try {
      ws.send(JSON.stringify(payload));
    } catch {
      // Ignore send errors on closing sockets
    }
  }
}

// Lightweight connection limits to protect server resources
const MAX_GLOBAL_SESSIONS = 20;
const MAX_PER_IP_SESSIONS = 3;
let activeGlobalSessions = 0;
const activeIpCounts = new Map<string, number>();

function extractClientIp(req: http.IncomingMessage): string {
  const fwd = req.headers["x-forwarded-for"];
  const raw = Array.isArray(fwd) ? fwd[0] : fwd;
  if (raw) return raw.split(",")[0]?.trim() || "unknown";
  return req.socket?.remoteAddress || "unknown";
}

function sanitizeVoice(raw: unknown): string {
  if (typeof raw === "string" && ALLOWED_VOICES.has(raw)) return raw;
  return "Zephyr";
}

function sanitizeLanguage(raw: unknown): string {
  if (typeof raw === "string" && Object.prototype.hasOwnProperty.call(LANG_NAMES, raw)) {
    return raw;
  }
  return "en";
}

function formatUpstreamLiveError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err ?? "Live session error.");
  const lower = raw.toLowerCase();
  if (raw.includes("429") || lower.includes("quota") || lower.includes("resource_exhausted")) {
    return "Voice conversations are temporarily paused due to Gemini API quota limits. Check Settings > Secrets.";
  }
  if (raw.includes("401") || raw.includes("403") || lower.includes("api key") || lower.includes("permission")) {
    return "The configured GEMINI_API_KEY was rejected. Please verify it in Settings > Secrets.";
  }
  if (raw.includes("404") || lower.includes("not found")) {
    return "The gemini-4-live model is unavailable on this API key or endpoint.";
  }
  return "Unable to connect to the Live voice session right now. Please try again.";
}

export function attachGeminiLiveServer(httpServer: http.Server): void {
  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: 1_048_576, // 1 MB max frame size
  });

  httpServer.on("upgrade", (req, socket, head) => {
    try {
      const host = req.headers.host || "localhost";
      const url = new URL(req.url || "/", `http://${host}`);
      if (url.pathname !== "/ws/live") {
        // Leave non-/ws/live upgrade paths alone so other handlers (if any) aren't broken
        return;
      }

      wss.handleUpgrade(req, socket, head, (ws) => {
        wss.emit("connection", ws, req, url);
      });
    } catch {
      socket.destroy();
    }
  });

  wss.on("connection", async (clientWs: WebSocket, req: http.IncomingMessage, url: URL) => {
    const ip = extractClientIp(req);
    const ipCount = activeIpCounts.get(ip) ?? 0;

    if (!isGeminiConfigured()) {
      safeSendJson(clientWs, {
        type: "error",
        message: "Live voice conversations require GEMINI_API_KEY configured on the server.",
      });
      clientWs.close(1011, "unconfigured");
      return;
    }

    if (activeGlobalSessions >= MAX_GLOBAL_SESSIONS || ipCount >= MAX_PER_IP_SESSIONS) {
      safeSendJson(clientWs, {
        type: "error",
        message: "Too many active voice sessions. Please wait a moment and try again.",
      });
      clientWs.close(1013, "busy");
      return;
    }

    activeGlobalSessions += 1;
    activeIpCounts.set(ip, ipCount + 1);

    const voiceName = sanitizeVoice(url.searchParams.get("voice"));
    const language = sanitizeLanguage(url.searchParams.get("lang"));

    let closed = false;
    let liveSession: Awaited<ReturnType<GoogleGenAI["live"]["connect"]>> | null = null;

    const cleanup = () => {
      if (closed) return;
      closed = true;
      activeGlobalSessions = Math.max(0, activeGlobalSessions - 1);
      const curr = activeIpCounts.get(ip) ?? 1;
      if (curr <= 1) activeIpCounts.delete(ip);
      else activeIpCounts.set(ip, curr - 1);

      if (liveSession) {
        try {
          liveSession.close();
        } catch {
          // Ignore close errors
        }
        liveSession = null;
      }
    };

    try {
      const liveAi = getLiveClient();
      const sessionPromise = liveAi.live.connect({
        model: LIVE_MODEL,
        config: {
          responseModalities: [Modality.AUDIO],
          speechConfig: {
            voiceConfig: {
              prebuiltVoiceConfig: { voiceName },
            },
          },
          inputAudioTranscription: {},
          outputAudioTranscription: {},
          systemInstruction: buildLiveSystemInstruction(language),
        },
        callbacks: {
          onmessage: (message: LiveServerMessage) => {
            if (closed) return;
            const content = message.serverContent;
            if (!content) return;

            if (content.inputTranscription?.text) {
              safeSendJson(clientWs, {
                type: "inputTranscript",
                text: content.inputTranscription.text,
              });
            }

            if (content.outputTranscription?.text) {
              safeSendJson(clientWs, {
                type: "outputTranscript",
                text: content.outputTranscription.text,
              });
            }

            for (const part of content.modelTurn?.parts ?? []) {
              if (part.inlineData?.data) {
                safeSendJson(clientWs, {
                  type: "audio",
                  data: part.inlineData.data,
                });
              }
            }

            if (content.interrupted) {
              safeSendJson(clientWs, { type: "interrupted" });
            }

            if (content.turnComplete) {
              safeSendJson(clientWs, { type: "turnComplete" });
            }
          },
          onerror: (err: unknown) => {
            safeSendJson(clientWs, {
              type: "error",
              message: formatUpstreamLiveError(err),
            });
          },
          onclose: () => {
            if (!closed) {
              safeSendJson(clientWs, { type: "closed", reason: "Session closed." });
              if (clientWs.readyState === clientWs.OPEN) {
                clientWs.close(1000, "upstream_closed");
              }
              cleanup();
            }
          },
        },
      });

      // Attach client listeners immediately and forward via sessionPromise to eliminate startup race conditions
      clientWs.on("message", (rawData) => {
        if (closed) return;
        try {
          const parsed = JSON.parse(rawData.toString()) as {
            type?: string;
            audio?: string;
            text?: string;
          };

          if (parsed.type === "stop") {
            cleanup();
            if (clientWs.readyState === clientWs.OPEN) {
              clientWs.close(1000, "client_stopped");
            }
            return;
          }

          void sessionPromise
            .then((session) => {
              if (closed) return;
              if (
                parsed.type === "audio" &&
                typeof parsed.audio === "string" &&
                parsed.audio.length > 0 &&
                parsed.audio.length <= 200_000
              ) {
                session.sendRealtimeInput({
                  audio: {
                    data: parsed.audio,
                    mimeType: "audio/pcm;rate=16000",
                  },
                });
              } else if (parsed.type === "text" && typeof parsed.text === "string") {
                const trimmed = parsed.text.trim().slice(0, 1200);
                if (trimmed) {
                  session.sendRealtimeInput({ text: trimmed });
                }
              }
            })
            .catch(() => {
              // Handled by outer await catch
            });
        } catch {
          // Ignore malformed client frames
        }
      });

      clientWs.on("close", () => cleanup());
      clientWs.on("error", () => cleanup());

      liveSession = await sessionPromise;
      if (closed) {
        try {
          liveSession.close();
        } catch {
          // Already closed while connecting
        }
        return;
      }

      safeSendJson(clientWs, {
        type: "ready",
        model: LIVE_MODEL,
        voiceName,
        language,
      });
    } catch (err) {
      safeSendJson(clientWs, {
        type: "error",
        message: formatUpstreamLiveError(err),
      });
      if (clientWs.readyState === clientWs.OPEN) {
        clientWs.close(1011, "connect_failed");
      }
      cleanup();
    }
  });
}
