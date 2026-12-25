import { useEffect, useRef, useState } from "react";
import {
  AudioLines,
  Loader2,
  Mic,
  MicOff,
  PhoneOff,
  Send,
  Sparkles,
  Volume2,
  X,
} from "lucide-react";
import { apiFetch } from "../lib/api";
import type { SupportedLanguage } from "../types/search";

interface LiveVoiceModalProps {
  language: SupportedLanguage;
  onClose: () => void;
}

interface VoiceOption {
  id: string;
  label: string;
  description: string;
}

interface TranscriptEntry {
  id: string;
  role: "user" | "assistant";
  text: string;
}

type ConnectionState = "idle" | "connecting" | "connected" | "error";

const DEFAULT_VOICES: VoiceOption[] = [
  { id: "Zephyr", label: "Zephyr", description: "Bright & natural" },
  { id: "Puck", label: "Puck", description: "Upbeat & friendly" },
  { id: "Kore", label: "Kore", description: "Clear & calm" },
  { id: "Charon", label: "Charon", description: "Deep & informative" },
  { id: "Fenrir", label: "Fenrir", description: "Warm & expressive" },
];

// Downsample Float32 PCM from browser mic sample rate to 16 kHz Int16 little-endian base64
function float32ToPcm16Base64(input: Float32Array, inputSampleRate: number, targetSampleRate = 16000): string {
  let samples = input;
  if (inputSampleRate !== targetSampleRate && inputSampleRate > targetSampleRate) {
    const ratio = inputSampleRate / targetSampleRate;
    const outLength = Math.floor(input.length / ratio);
    const downsampled = new Float32Array(outLength);
    for (let i = 0; i < outLength; i++) {
      const start = Math.floor(i * ratio);
      const end = Math.min(input.length, Math.floor((i + 1) * ratio));
      let sum = 0;
      let count = 0;
      for (let j = start; j < end; j++) {
        sum += input[j];
        count++;
      }
      downsampled[i] = count > 0 ? sum / count : 0;
    }
    samples = downsampled;
  }

  const pcm16 = new Int16Array(samples.length);
  for (let i = 0; i < samples.length; i++) {
    const clamped = Math.max(-1, Math.min(1, samples[i]));
    pcm16[i] = clamped < 0 ? Math.round(clamped * 0x8000) : Math.round(clamped * 0x7fff);
  }

  const bytes = new Uint8Array(pcm16.buffer);
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

// Decode base64 24 kHz 16-bit little-endian PCM into Float32Array for gapless AudioContext playback
function base64Pcm16ToFloat32(base64: string): Float32Array {
  const binary = atob(base64);
  const len = binary.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  const int16 = new Int16Array(bytes.buffer, 0, Math.floor(bytes.byteLength / 2));
  const float32 = new Float32Array(int16.length);
  for (let i = 0; i < int16.length; i++) {
    float32[i] = int16[i] / 0x8000;
  }
  return float32;
}

export function LiveVoiceModal({ language, onClose }: LiveVoiceModalProps) {
  const [voices, setVoices] = useState<VoiceOption[]>(DEFAULT_VOICES);
  const [selectedVoice, setSelectedVoice] = useState("Zephyr");
  const [status, setStatus] = useState<ConnectionState>("idle");
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [serverConfigured, setServerConfigured] = useState<boolean | null>(null);
  const [muted, setMuted] = useState(false);
  const [modelSpeaking, setModelSpeaking] = useState(false);
  const [inputLevel, setInputLevel] = useState(0);
  const [transcripts, setTranscripts] = useState<TranscriptEntry[]>([]);
  const [textDraft, setTextDraft] = useState("");

  // Mutable refs so audio callbacks never read stale React closures
  const wsRef = useRef<WebSocket | null>(null);
  const inputCtxRef = useRef<AudioContext | null>(null);
  const outputCtxRef = useRef<AudioContext | null>(null);
  const micStreamRef = useRef<MediaStream | null>(null);
  const processorRef = useRef<ScriptProcessorNode | null>(null);
  const sourceNodeRef = useRef<MediaStreamAudioSourceNode | null>(null);
  const mutedRef = useRef(false);
  const connectedRef = useRef(false);
  const nextStartTimeRef = useRef(0);
  const activeSourcesRef = useRef<Set<AudioBufferSourceNode>>(new Set());
  const setupTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const transcriptEndRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    mutedRef.current = muted;
  }, [muted]);

  useEffect(() => {
    transcriptEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [transcripts]);

  useEffect(() => {
    apiFetch<{ configured?: boolean; voices?: VoiceOption[] }>("/api/live/status")
      .then((res) => {
        setServerConfigured(Boolean(res.configured));
        if (Array.isArray(res.voices) && res.voices.length > 0) {
          setVoices(res.voices);
        }
      })
      .catch(() => setServerConfigured(null));
  }, []);

  const stopPlaybackQueue = () => {
    activeSourcesRef.current.forEach((src) => {
      try {
        src.stop();
        src.disconnect();
      } catch {
        // Already stopped
      }
    });
    activeSourcesRef.current.clear();
    if (outputCtxRef.current) {
      nextStartTimeRef.current = outputCtxRef.current.currentTime;
    } else {
      nextStartTimeRef.current = 0;
    }
    setModelSpeaking(false);
  };

  const cleanupSession = () => {
    connectedRef.current = false;
    if (setupTimeoutRef.current) {
      clearTimeout(setupTimeoutRef.current);
      setupTimeoutRef.current = null;
    }
    stopPlaybackQueue();

    if (processorRef.current) {
      processorRef.current.onaudioprocess = null;
      try {
        processorRef.current.disconnect();
      } catch {
        // Ignore
      }
      processorRef.current = null;
    }

    if (sourceNodeRef.current) {
      try {
        sourceNodeRef.current.disconnect();
      } catch {
        // Ignore
      }
      sourceNodeRef.current = null;
    }

    if (micStreamRef.current) {
      micStreamRef.current.getTracks().forEach((tr) => tr.stop());
      micStreamRef.current = null;
    }

    if (inputCtxRef.current) {
      void inputCtxRef.current.close().catch(() => {});
      inputCtxRef.current = null;
    }

    if (outputCtxRef.current) {
      void outputCtxRef.current.close().catch(() => {});
      outputCtxRef.current = null;
    }

    if (wsRef.current) {
      const ws = wsRef.current;
      wsRef.current = null;
      if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
        ws.close(1000, "closed_by_user");
      }
    }

    setInputLevel(0);
    setModelSpeaking(false);
  };

  useEffect(() => {
    return () => cleanupSession();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const appendTranscript = (role: "user" | "assistant", chunk: string) => {
    const cleaned = chunk;
    if (!cleaned) return;
    setTranscripts((prev) => {
      const last = prev[prev.length - 1];
      if (last && last.role === role) {
        return [...prev.slice(0, -1), { ...last, text: `${last.text}${cleaned}` }];
      }
      return [...prev.slice(-39), { id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, role, text: cleaned.trimStart() }];
    });
  };

  const schedulePcm24kPlayback = (base64: string) => {
    const ctx = outputCtxRef.current;
    if (!ctx) return;
    if (ctx.state === "suspended") {
      void ctx.resume().catch(() => {});
    }

    const float32 = base64Pcm16ToFloat32(base64);
    if (float32.length === 0) return;

    const buffer = ctx.createBuffer(1, float32.length, 24000);
    buffer.getChannelData(0).set(float32);

    const src = ctx.createBufferSource();
    src.buffer = buffer;
    src.connect(ctx.destination);

    const startAt = Math.max(ctx.currentTime + 0.02, nextStartTimeRef.current);
    src.start(startAt);
    nextStartTimeRef.current = startAt + buffer.duration;

    activeSourcesRef.current.add(src);
    setModelSpeaking(true);
    src.onended = () => {
      activeSourcesRef.current.delete(src);
      if (activeSourcesRef.current.size === 0) {
        setModelSpeaking(false);
      }
    };
  };

  const startConversation = async () => {
    cleanupSession();
    setErrorMsg(null);
    setTranscripts([]);
    setStatus("connecting");

    if (!navigator.mediaDevices?.getUserMedia) {
      setStatus("error");
      setErrorMsg("Your browser does not support microphone capture. Try Chrome, Edge, or Safari.");
      return;
    }

    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });
    } catch (err) {
      const errName = (err as { name?: string })?.name || "";
      setStatus("error");
      if (errName === "NotFoundError" || errName === "DevicesNotFoundError") {
        setErrorMsg("No microphone was detected on this device. Connect a microphone and try again.");
      } else if (errName === "NotReadableError" || errName === "TrackStartError") {
        setErrorMsg("Your microphone is currently busy in another app or tab. Close it and try again.");
      } else {
        setErrorMsg("Microphone permission was denied. Please allow microphone access to start a live voice conversation.");
      }
      return;
    }

    micStreamRef.current = stream;

    // 1. Mint a single-use, short-lived ephemeral token on the server (never exposes GEMINI_API_KEY)
    let sessionGrant: {
      token: string;
      wsEndpoint: string;
      model: string;
      voiceName: string;
      language: string;
    };
    try {
      sessionGrant = await apiFetch("/api/live/token", {
        method: "POST",
        body: JSON.stringify({ voiceName: selectedVoice, language }),
      });
    } catch (err) {
      cleanupSession();
      setStatus("error");
      setErrorMsg((err as Error).message || "Unable to create a secure Live Voice session token.");
      return;
    }

    try {
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      const inputCtx = new AudioCtx({ sampleRate: 16000 });
      const outputCtx = new AudioCtx({ sampleRate: 24000 });
      inputCtxRef.current = inputCtx;
      outputCtxRef.current = outputCtx;
      nextStartTimeRef.current = outputCtx.currentTime;

      if (inputCtx.state === "suspended") await inputCtx.resume();
      if (outputCtx.state === "suspended") await outputCtx.resume();

      // 2. Connect directly to Gemini Live API using the constrained single-use ephemeral token
      const wsUrl = `${sessionGrant.wsEndpoint}?access_token=${encodeURIComponent(sessionGrant.token)}`;
      const ws = new WebSocket(wsUrl);
      wsRef.current = ws;

      let opened = false;
      setupTimeoutRef.current = setTimeout(() => {
        if (!opened && wsRef.current === ws) {
          setErrorMsg("Live Voice handshake timed out before the session became ready. Please check your connection and try again.");
          setStatus("error");
          cleanupSession();
        }
      }, 12_000);

      ws.onopen = () => {
        if (wsRef.current !== ws) return;
        ws.send(
          JSON.stringify({
            setup: {
              model: `models/${sessionGrant.model}`,
            },
          })
        );
      };

      ws.onmessage = async (event) => {
        if (wsRef.current !== ws) return;
        try {
          const rawText =
            typeof event.data === "string"
              ? event.data
              : event.data instanceof Blob
                ? await event.data.text()
                : String(event.data);
          const msg = JSON.parse(rawText) as {
            setupComplete?: Record<string, unknown>;
            serverContent?: {
              inputTranscription?: { text?: string };
              outputTranscription?: { text?: string };
              interrupted?: boolean;
              turnComplete?: boolean;
              modelTurn?: {
                parts?: Array<{ inlineData?: { data?: string; mimeType?: string } }>;
              };
            };
            error?: { message?: string };
          };

          if (msg.setupComplete) {
            if (setupTimeoutRef.current) {
              clearTimeout(setupTimeoutRef.current);
              setupTimeoutRef.current = null;
            }
            opened = true;
            connectedRef.current = true;
            setStatus("connected");
            return;
          }

          if (msg.error?.message) {
            setErrorMsg(msg.error.message);
            setStatus("error");
            cleanupSession();
            return;
          }

          const content = msg.serverContent;
          if (!content) return;

          if (content.inputTranscription?.text) {
            appendTranscript("user", content.inputTranscription.text);
          }
          if (content.outputTranscription?.text) {
            appendTranscript("assistant", content.outputTranscription.text);
          }
          for (const part of content.modelTurn?.parts ?? []) {
            if (part.inlineData?.data) {
              schedulePcm24kPlayback(part.inlineData.data);
            }
          }
          if (content.interrupted) {
            stopPlaybackQueue();
          }
        } catch {
          // Ignore malformed frame
        }
      };

      ws.onerror = () => {
        if (wsRef.current !== ws) return;
        setErrorMsg(
          opened
            ? "Voice connection was interrupted. Tap Start Voice Conversation to reconnect."
            : "Unable to establish a live voice connection right now. Please try again."
        );
        setStatus("error");
        cleanupSession();
      };

      ws.onclose = (ev) => {
        if (wsRef.current !== ws) return;
        if (connectedRef.current) {
          setStatus("idle");
          cleanupSession();
        } else if (!opened) {
          setStatus((curr) => (curr === "connecting" ? "error" : curr));
          setErrorMsg((curr) =>
            curr ||
            (ev.reason
              ? `Live Voice session closed: ${ev.reason}`
              : "Live Voice session could not be established. Please check your connection and try again.")
          );
          cleanupSession();
        }
      };

      const source = inputCtx.createMediaStreamSource(stream);
      const processor = inputCtx.createScriptProcessor(4096, 1, 1);
      sourceNodeRef.current = source;
      processorRef.current = processor;

      source.connect(processor);
      processor.connect(inputCtx.destination);

      processor.onaudioprocess = (e) => {
        if (!connectedRef.current || !wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) return;
        const channel = e.inputBuffer.getChannelData(0);

        if (mutedRef.current) {
          setInputLevel(0);
          return;
        }

        let sumSq = 0;
        for (let i = 0; i < channel.length; i += 4) {
          sumSq += channel[i] * channel[i];
        }
        const rms = Math.sqrt(sumSq / Math.max(1, channel.length / 4));
        setInputLevel(Math.min(1, rms * 5));

        const base64 = float32ToPcm16Base64(channel, inputCtx.sampleRate, 16000);
        wsRef.current.send(
          JSON.stringify({
            realtimeInput: {
              audio: {
                data: base64,
                mimeType: "audio/pcm;rate=16000",
              },
            },
          })
        );
      };
    } catch {
      cleanupSession();
      setStatus("error");
      setErrorMsg("Unable to initialize audio playback. Please try again.");
    }
  };

  const handleEnd = () => {
    cleanupSession();
    setStatus("idle");
  };

  const handleSendText = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = textDraft.trim();
    if (!cleaned || !wsRef.current || wsRef.current.readyState !== WebSocket.OPEN || !connectedRef.current) return;
    wsRef.current.send(JSON.stringify({ realtimeInput: { text: cleaned } }));
    appendTranscript("user", cleaned);
    setTextDraft("");
  };

  const orbScale =
    status === "connected"
      ? modelSpeaking
        ? 1.12
        : 1 + inputLevel * 0.18
      : 1;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/70 p-4 backdrop-blur-md"
      role="dialog"
      aria-modal="true"
      aria-label="Iqraful Live Voice Conversation"
    >
      <div className="iq-card w-full max-w-xl max-h-[90vh] flex flex-col rounded-3xl overflow-hidden shadow-2xl">
        {/* Header matching approved Iqraful assistant chrome */}
        <div className="iq-assistant-header flex items-center justify-between gap-3 px-6 py-4 text-white shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="flex h-9 w-9 items-center justify-center rounded-full bg-white/20 shrink-0">
              <AudioLines className="h-5 w-5 text-cyan-100" />
            </div>
            <div className="min-w-0">
              <h2 className="font-display text-base sm:text-lg font-bold truncate">
                Iqraful Live Voice
              </h2>
              <p className="text-[11px] text-white/90 truncate">
                Real-time voice conversation powered by gemini-4-live
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => {
              cleanupSession();
              onClose();
            }}
            className="flex h-9 w-9 items-center justify-center rounded-full bg-white/20 hover:bg-white/30 transition-colors shrink-0"
            aria-label="Close Live Voice"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5 sm:p-6 space-y-5">
          {/* Interactive Voice Orb */}
          <div className="flex flex-col items-center justify-center py-3">
            <div className="relative flex h-32 w-32 items-center justify-center">
              {status === "connected" && (
                <span
                  className={`absolute inset-0 rounded-full blur-xl opacity-55 transition-transform duration-150 ${
                    modelSpeaking
                      ? "bg-gradient-to-tr from-cyan-400 via-blue-500 to-fuchsia-500"
                      : "bg-gradient-to-tr from-blue-500 via-cyan-400 to-violet-500"
                  }`}
                  style={{ transform: `scale(${orbScale * 1.15})` }}
                />
              )}
              <div
                className={`relative flex h-24 w-24 items-center justify-center rounded-full shadow-xl transition-transform duration-150 ${
                  status === "connected"
                    ? modelSpeaking
                      ? "bg-gradient-to-br from-cyan-400 via-blue-600 to-fuchsia-600 text-white"
                      : "bg-gradient-to-br from-blue-600 via-indigo-600 to-cyan-500 text-white"
                    : status === "connecting"
                      ? "bg-gradient-to-br from-indigo-500 to-purple-600 text-white"
                      : "bg-gradient-to-br from-blue-100 to-violet-100 dark:from-slate-800 dark:to-indigo-950 text-[#0e329f] dark:text-cyan-300 border border-blue-200 dark:border-cyan-400/30"
                }`}
                style={{ transform: `scale(${orbScale})` }}
              >
                {status === "connecting" ? (
                  <Loader2 className="h-9 w-9 animate-spin" />
                ) : status === "connected" ? (
                  modelSpeaking ? (
                    <Volume2 className="h-9 w-9" />
                  ) : muted ? (
                    <MicOff className="h-9 w-9" />
                  ) : (
                    <Mic className="h-9 w-9" />
                  )
                ) : (
                  <Sparkles className="h-9 w-9" />
                )}
              </div>
            </div>

            <p className="mt-3 text-sm font-bold text-[#0c1d52] dark:text-white">
              {status === "idle" && "Ready to talk"}
              {status === "connecting" && "Connecting to gemini-4-live..."}
              {status === "connected" && (modelSpeaking ? "Iqraful is speaking..." : muted ? "Microphone muted" : "Listening — speak naturally")}
              {status === "error" && "Connection issue"}
            </p>
            <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400 text-center max-w-sm">
              {status === "connected"
                ? "You can interrupt anytime simply by speaking, or type a message below."
                : "Choose a voice and start a low-latency, two-way spoken conversation."}
            </p>
          </div>

          {/* Voice Picker (shown before connecting) */}
          {status !== "connected" && status !== "connecting" && (
            <div className="space-y-2">
              <p className="text-xs font-bold uppercase tracking-wide text-[#0c2b8f] dark:text-cyan-300">
                Voice Persona
              </p>
              <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
                {voices.map((v) => {
                  const active = selectedVoice === v.id;
                  return (
                    <button
                      key={v.id}
                      type="button"
                      onClick={() => setSelectedVoice(v.id)}
                      className={`rounded-xl px-2.5 py-2 text-center border transition-all ${
                        active
                          ? "bg-gradient-to-br from-blue-600 to-violet-600 text-white border-transparent shadow-md"
                          : "bg-white/80 dark:bg-white/[0.04] border-blue-200 dark:border-white/15 text-[#0c1d52] dark:text-slate-200 hover:bg-blue-50 dark:hover:bg-white/10"
                      }`}
                    >
                      <span className="block text-xs font-bold">{v.label}</span>
                      <span className={`block text-[10px] truncate ${active ? "text-white/85" : "text-slate-500 dark:text-slate-400"}`}>
                        {v.description}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {serverConfigured === false && status === "idle" && (
            <p className="rounded-xl border border-amber-200 dark:border-amber-700/60 bg-amber-50 dark:bg-amber-950/40 px-4 py-3 text-xs font-medium text-amber-800 dark:text-amber-200">
              Live voice conversations require <span className="font-mono font-bold">GEMINI_API_KEY</span> configured in server Settings &gt; Secrets.
            </p>
          )}

          {errorMsg && (
            <p className="rounded-xl border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/40 px-4 py-3 text-xs font-medium text-rose-700 dark:text-rose-300">
              {errorMsg}
            </p>
          )}

          {/* Live Transcript */}
          {transcripts.length > 0 && (
            <div className="space-y-2">
              <p className="text-xs font-bold uppercase tracking-wide text-[#0c2b8f] dark:text-cyan-300">
                Live Transcript
              </p>
              <div className="iq-tile rounded-2xl p-3 max-h-48 overflow-y-auto space-y-2">
                {transcripts.map((entry) => (
                  <div
                    key={entry.id}
                    className={`flex ${entry.role === "user" ? "justify-end" : "justify-start"}`}
                  >
                    <div
                      className={`max-w-[85%] rounded-2xl px-3.5 py-2 text-xs leading-relaxed ${
                        entry.role === "user"
                          ? "bg-gradient-to-r from-blue-600 to-indigo-600 text-white"
                          : "bg-white dark:bg-slate-800/90 text-[#0c1d52] dark:text-slate-100 border border-blue-100 dark:border-white/10"
                      }`}
                    >
                      {entry.text}
                    </div>
                  </div>
                ))}
                <div ref={transcriptEndRef} />
              </div>
            </div>
          )}

          {/* Controls */}
          <div className="flex flex-wrap items-center justify-center gap-3 pt-1">
            {status === "connected" || status === "connecting" ? (
              <>
                <button
                  type="button"
                  onClick={() => setMuted((prev) => !prev)}
                  disabled={status !== "connected"}
                  className={`flex items-center gap-2 rounded-full px-5 py-2.5 text-sm font-bold transition-all disabled:opacity-50 ${
                    muted
                      ? "bg-amber-500 text-white shadow-md"
                      : "iq-tile text-[#0c2b8f] dark:text-white"
                  }`}
                >
                  {muted ? <MicOff className="h-4 w-4" /> : <Mic className="h-4 w-4" />}
                  <span>{muted ? "Unmute" : "Mute"}</span>
                </button>
                <button
                  type="button"
                  onClick={handleEnd}
                  className="flex items-center gap-2 rounded-full bg-rose-600 hover:bg-rose-700 px-6 py-2.5 text-sm font-bold text-white shadow-lg transition-colors"
                >
                  <PhoneOff className="h-4 w-4" />
                  <span>End Conversation</span>
                </button>
              </>
            ) : (
              <button
                type="button"
                onClick={() => void startConversation()}
                disabled={serverConfigured === false}
                className="iq-ai-btn flex items-center gap-2 rounded-full px-7 py-3 text-sm font-bold text-white shadow-lg transition-all disabled:opacity-50"
              >
                <Mic className="h-4 w-4" />
                <span>Start Voice Conversation</span>
              </button>
            )}
          </div>

          {/* Optional mid-call text prompt */}
          {status === "connected" && (
            <form
              onSubmit={handleSendText}
              className="flex items-center gap-2 rounded-full border border-blue-200 dark:border-white/20 bg-blue-50/75 dark:bg-slate-900/75 ps-4 pe-1.5 py-1"
            >
              <input
                type="text"
                value={textDraft}
                onChange={(e) => setTextDraft(e.target.value)}
                placeholder="Type a message during your call..."
                className="flex-1 min-w-0 bg-transparent text-xs sm:text-sm text-[#0c1d52] placeholder:text-slate-500 dark:text-white dark:placeholder:text-slate-400 focus:outline-none"
              />
              <button
                type="submit"
                disabled={!textDraft.trim()}
                className="iq-ai-btn flex h-8 w-8 items-center justify-center rounded-full text-white disabled:opacity-40 shrink-0"
                aria-label="Send message"
              >
                <Send className="h-3.5 w-3.5" />
              </button>
            </form>
          )}
        </div>
      </div>
    </div>
  );
}
