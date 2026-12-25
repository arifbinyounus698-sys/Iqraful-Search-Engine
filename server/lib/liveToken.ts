import type { GoogleGenAI } from "@google/genai";
import { isGeminiConfigured } from "./gemini.ts";
import { buildLiveVoiceLanguagePolicy, sanitizeSupportedLanguage } from "./language.ts";

export const LIVE_MODEL = "gemini-4-live";
export const LIVE_WS_ENDPOINT =
  "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContentConstrained";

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

let cachedTokenClient: GoogleGenAI | null = null;
async function getLiveTokenClient(): Promise<{
  client: GoogleGenAI;
  Modality: (typeof import("@google/genai"))["Modality"];
}> {
  if (!isGeminiConfigured()) {
    throw new Error("GEMINI_API_KEY is not configured on the server.");
  }
  const sdk = await import("@google/genai");
  if (!cachedTokenClient) {
    cachedTokenClient = new sdk.GoogleGenAI({
      apiKey: process.env.GEMINI_API_KEY,
      apiVersion: "v1beta",
      httpOptions: {
        headers: { "User-Agent": "aistudio-build" },
        timeout: 8000,
      },
    });
  }
  return { client: cachedTokenClient, Modality: sdk.Modality };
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

export async function mintLiveVoiceToken(params: {
  voiceName?: string;
  language?: string;
}): Promise<{
  token: string;
  wsEndpoint: string;
  model: string;
  voiceName: string;
  language: string;
  expiresAt: string;
}> {
  const voiceName = params.voiceName && ALLOWED_VOICES.has(params.voiceName) ? params.voiceName : "Zephyr";
  const language =
    params.language && Object.prototype.hasOwnProperty.call(LANG_NAMES, params.language) ? params.language : "en";

  const { client, Modality } = await getLiveTokenClient();
  const expireTime = new Date(Date.now() + 10 * 60_000).toISOString();
  const newSessionExpireTime = new Date(Date.now() + 60_000).toISOString();

  const authToken = await client.authTokens.create({
    config: {
      uses: 1,
      expireTime,
      newSessionExpireTime,
      liveConnectConstraints: {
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
      },
      httpOptions: { apiVersion: "v1beta" },
    },
  });

  if (!authToken?.name) {
    throw new Error("Upstream did not return a valid ephemeral Live Voice token.");
  }

  return {
    token: authToken.name,
    wsEndpoint: LIVE_WS_ENDPOINT,
    model: LIVE_MODEL,
    voiceName,
    language,
    expiresAt: expireTime,
  };
}
