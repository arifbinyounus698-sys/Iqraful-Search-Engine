import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { Camera, ExternalLink, Loader2, Upload, X } from "lucide-react";
import { apiFetch } from "../lib/api";
import type { TranslationPack } from "../lib/i18n";
import type { Citation, SupportedLanguage } from "../types/search";

const MarkdownContent = lazy(() =>
  import("./MarkdownContent").then((m) => ({ default: m.MarkdownContent }))
);

interface VisualSearchModalProps {
  initialTab: "upload" | "camera";
  language: SupportedLanguage;
  t: TranslationPack;
  onClose: () => void;
}

export function VisualSearchModal({
  initialTab,
  language,
  t,
  onClose,
}: VisualSearchModalProps) {
  const [visualTab, setVisualTab] = useState<"upload" | "camera">(initialTab);
  const [previewDataUrl, setPreviewDataUrl] = useState<string | null>(null);
  const [visualMime, setVisualMime] = useState<"image/jpeg" | "image/png" | "image/webp">("image/jpeg");
  const [visualPrompt, setVisualPrompt] = useState("");
  const [visualLoading, setVisualLoading] = useState(false);
  const [visualError, setVisualError] = useState<string | null>(null);
  const [visualResult, setVisualResult] = useState<{ answer: string; citations: Citation[] } | null>(null);
  const [cameraActive, setCameraActive] = useState(false);
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setVisualTab(initialTab);
    setVisualError(null);
    setVisualResult(null);
  }, [initialTab]);

  const stopCamera = () => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((tr) => tr.stop());
      streamRef.current = null;
    }
    setCameraActive(false);
  };

  useEffect(() => {
    if (visualTab !== "camera") {
      stopCamera();
    }
    return () => stopCamera();
  }, [visualTab]);

  const startCamera = async () => {
    setVisualError(null);
    if (!navigator.mediaDevices?.getUserMedia) {
      setVisualError("Your browser does not support camera access. Please upload an image instead.");
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" } });
      streamRef.current = stream;
      setCameraActive(true);
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play();
      }
    } catch {
      setVisualError("Camera permission was denied or no camera was detected.");
    }
  };

  const captureFromCamera = () => {
    const video = videoRef.current;
    if (!video) return;
    const canvas = document.createElement("canvas");
    canvas.width = Math.min(video.videoWidth || 640, 1280);
    canvas.height = Math.round((canvas.width / (video.videoWidth || 640)) * (video.videoHeight || 480));
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    const dataUrl = canvas.toDataURL("image/jpeg", 0.85);
    setPreviewDataUrl(dataUrl);
    setVisualMime("image/jpeg");
    stopCamera();
  };

  const handleFileChange = (file: File | undefined) => {
    if (!file) return;
    if (!["image/jpeg", "image/png", "image/webp"].includes(file.type)) {
      setVisualError("Please choose a JPEG, PNG, or WebP image.");
      return;
    }
    if (file.size > 3_500_000) {
      setVisualError("Please choose an image smaller than 3.5 MB.");
      return;
    }
    setVisualError(null);
    setVisualResult(null);
    setVisualMime(file.type as "image/jpeg" | "image/png" | "image/webp");
    const reader = new FileReader();
    reader.onload = () => setPreviewDataUrl(String(reader.result));
    reader.readAsDataURL(file);
  };

  const runVisualAnalysis = async () => {
    if (!previewDataUrl) return;
    setVisualLoading(true);
    setVisualError(null);
    setVisualResult(null);
    try {
      const base64 = previewDataUrl.split(",")[1] ?? "";
      const res = await apiFetch<{ answer: string; citations: Citation[] }>("/api/ai/vision", {
        method: "POST",
        body: JSON.stringify({
          imageBase64: base64,
          mimeType: visualMime,
          prompt: visualPrompt.trim() || undefined,
          language,
        }),
      });
      setVisualResult(res);
    } catch (err) {
      setVisualError((err as Error).message || "Visual analysis failed.");
    } finally {
      setVisualLoading(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/65 p-4 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-label="Visual and Camera Search"
    >
      <div className="iq-card w-full max-w-2xl max-h-[90vh] overflow-y-auto rounded-3xl">
        <div className="iq-assistant-header flex items-center justify-between gap-4 px-6 py-4 text-white">
          <div>
            <h2 className="font-display text-lg font-bold">{t.visualSearch}</h2>
            <p className="text-xs text-white/90">
              Upload an image or capture from your camera for grounded AI visual identification.
            </p>
          </div>
          <button
            type="button"
            onClick={() => {
              stopCamera();
              onClose();
            }}
            className="flex h-9 w-9 items-center justify-center rounded-full bg-white/20 hover:bg-white/30"
            aria-label="Close"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="p-5 sm:p-6 space-y-4">
          <div className="flex items-center gap-1 rounded-full bg-blue-100/80 dark:bg-white/10 p-1 w-fit">
            <button
              type="button"
              onClick={() => setVisualTab("upload")}
              className={`flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-semibold whitespace-nowrap ${
                visualTab === "upload"
                  ? "bg-white dark:bg-blue-600 text-blue-700 dark:text-white shadow-sm"
                  : "text-[#0c2b8f] dark:text-slate-300"
              }`}
            >
              <Upload className="h-3.5 w-3.5" />
              <span>Upload Image</span>
            </button>
            <button
              type="button"
              onClick={() => setVisualTab("camera")}
              className={`flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-semibold whitespace-nowrap ${
                visualTab === "camera"
                  ? "bg-white dark:bg-blue-600 text-blue-700 dark:text-white shadow-sm"
                  : "text-[#0c2b8f] dark:text-slate-300"
              }`}
            >
              <Camera className="h-3.5 w-3.5" />
              <span>Camera Capture</span>
            </button>
          </div>

          {visualTab === "upload" ? (
            <div>
              <input
                ref={fileInputRef}
                type="file"
                accept="image/jpeg,image/png,image/webp"
                onChange={(e) => handleFileChange(e.target.files?.[0])}
                className="hidden"
              />
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="iq-tile flex w-full flex-col items-center justify-center rounded-2xl border-dashed py-8 px-4 text-center"
              >
                <Upload className="h-6 w-6 text-blue-600 dark:text-cyan-400 mb-2" />
                <span className="text-sm font-semibold text-[#0c1d52] dark:text-white">
                  Click to select a JPEG, PNG, or WebP image
                </span>
                <span className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                  Maximum file size: 3.5 MB
                </span>
              </button>
            </div>
          ) : (
            <div className="space-y-3">
              <div className="overflow-hidden rounded-2xl bg-slate-950 aspect-video flex items-center justify-center">
                <video ref={videoRef} playsInline muted className={`h-full w-full object-cover ${cameraActive ? "block" : "hidden"}`} />
                {!cameraActive && (
                  <button
                    type="button"
                    onClick={startCamera}
                    className="iq-ai-btn rounded-full px-5 py-2.5 text-sm font-bold text-white"
                  >
                    Enable Camera
                  </button>
                )}
              </div>
              {cameraActive && (
                <button
                  type="button"
                  onClick={captureFromCamera}
                  className="iq-ai-btn w-full rounded-full py-2.5 text-sm font-bold text-white"
                >
                  Capture Photo
                </button>
              )}
            </div>
          )}

          {previewDataUrl && (
            <div className="space-y-3">
              <div className="overflow-hidden rounded-2xl border border-blue-200 dark:border-white/15 max-h-64 bg-slate-950 flex items-center justify-center">
                <img
                  src={previewDataUrl}
                  alt="Selected for visual search"
                  className="max-h-64 w-auto object-contain"
                />
              </div>
              <input
                type="text"
                value={visualPrompt}
                onChange={(e) => setVisualPrompt(e.target.value)}
                placeholder="Optional question about this image (e.g., What landmark or plant is this?)"
                className="w-full rounded-full border border-blue-200 dark:border-white/20 bg-white dark:bg-slate-900 px-4 py-2.5 text-sm text-[#0c1d52] dark:text-white focus:outline-none focus:border-blue-500"
              />
              <button
                type="button"
                disabled={visualLoading}
                onClick={runVisualAnalysis}
                className="iq-ai-btn flex w-full items-center justify-center gap-2 rounded-full py-2.5 text-sm font-bold text-white disabled:opacity-60"
              >
                {visualLoading && <Loader2 className="h-4 w-4 animate-spin" />}
                <span>{visualLoading ? "Analyzing Image..." : "Analyze & Search Web"}</span>
              </button>
            </div>
          )}

          {visualError && (
            <p className="rounded-xl border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/40 px-4 py-3 text-sm text-rose-700 dark:text-rose-300">
              {visualError}
            </p>
          )}

          {visualResult && (
            <div className="iq-tile rounded-2xl p-4 space-y-4">
              <div className="prose prose-sm dark:prose-invert max-w-none leading-relaxed">
                <Suspense fallback={<div className="text-xs text-slate-500">Formatting response...</div>}>
                  <MarkdownContent>{visualResult.answer}</MarkdownContent>
                </Suspense>
              </div>
              {visualResult.citations.length > 0 && (
                <div className="border-t border-blue-200/80 dark:border-white/10 pt-3">
                  <p className="text-xs font-bold text-[#0c2b8f] dark:text-cyan-300 mb-2">
                    Verified Web Sources
                  </p>
                  <div className="flex flex-col gap-1.5">
                    {visualResult.citations.map((c) => (
                      <a
                        key={c.url}
                        href={c.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="flex items-center justify-between gap-2 text-xs font-medium text-blue-700 dark:text-cyan-400 hover:underline"
                      >
                        <span className="truncate">{c.title}</span>
                        <ExternalLink className="h-3 w-3 shrink-0" />
                      </a>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
