import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { Camera, ExternalLink, Image as ImageIcon, Loader2, Sparkles, Upload, X } from "lucide-react";
import { apiFetch } from "../lib/api";
import type { TranslationPack } from "../lib/i18n";
import type { Citation, SupportedLanguage } from "../types/search";

const MarkdownContent = lazy(() =>
  import("./MarkdownContent").then((m) => ({ default: m.MarkdownContent }))
);

interface VisualMatchItem {
  title: string;
  link: string;
  thumbnail: string;
  source: string;
  price?: string;
}

interface VisualSearchResponse {
  ok: boolean;
  answer: string;
  citations: Citation[];
  matchType: "reverse_visual" | "ai_keyword_similar" | "analysis_only" | "none";
  visualMatches: VisualMatchItem[];
  relatedImages: VisualMatchItem[];
  suggestedQueries: string[];
  visionProvider: "gemini" | "groq" | "openrouter" | null;
  visionModel: string | null;
  lensProvider: "serpapi_google_lens" | null;
  fallbackUsed: boolean;
  warningCode?: "lens_unavailable" | "vision_unavailable" | "lens_image_too_large";
  warning?: string;
}

interface VisualCopy {
  subtitle: string;
  uploadTab: string;
  cameraTab: string;
  selectTitle: string;
  selectHint: string;
  privacyNote: string;
  enableCamera: string;
  capturePhoto: string;
  promptPlaceholder: string;
  analyzeBtn: string;
  analyzingBtn: string;
  reverseMatchesTitle: string;
  reverseMatchesSub: string;
  aiSimilarTitle: string;
  aiSimilarSub: string;
  analysisTitle: string;
  suggestedTitle: string;
  sourcesTitle: string;
  formatting: string;
  errCameraUnsupported: string;
  errCameraDenied: string;
  errCameraMissing: string;
  errInvalidType: string;
  errTooLarge: string;
  errCorruptImage: string;
  errHeicUnsupported: string;
  errGeneric: string;
  errQuota: string;
  closeLabel: string;
  previewAlt: string;
  fallbackBadge: string;
  analysisGemini: string;
  analysisGroq: string;
  analysisOpenRouter: string;
  retryAnalysisBtn: string;
  preparingImage: string;
}

const VISUAL_COPY: Record<SupportedLanguage, VisualCopy> = {
  bn: {
    subtitle: "গ্যালারি বা ক্যামেরা থেকে ছবি দিয়ে একই ধরনের ছবি এবং AI বিশ্লেষণ খুঁজুন।",
    uploadTab: "ছবি আপলোড / গ্যালারি",
    cameraTab: "ক্যামেরা দিয়ে তুলুন",
    selectTitle: "JPEG, PNG, WebP অথবা HEIC ছবি নির্বাচন করুন",
    selectHint: "বড় ক্যামেরা ছবি ও HEIC স্বয়ংক্রিয়ভাবে সঠিক কোণে অপ্টিমাইজ করা হয়",
    privacyNote: "কোনো ছবি Iqraful বা Supabase-এ সংরক্ষণ করা হয় না। Reverse Visual Search-এর জন্য ছবিটি অস্থায়ীভাবে (সর্বোচ্চ ১০ মিনিট) SerpAPI Google Lens-এ পাঠানো হতে পারে।",
    enableCamera: "ক্যামেরা চালু করুন",
    capturePhoto: "ছবি তুলুন",
    promptPlaceholder: "ছবিটি সম্পর্কে কোনো প্রশ্ন থাকলে লিখুন (ঐচ্ছিক)",
    analyzeBtn: "একই ধরনের ছবি ও তথ্য খুঁজুন",
    analyzingBtn: "ছবি যাচাই ও খোঁজা হচ্ছে...",
    reverseMatchesTitle: "দৃশ্যমান মিল থাকা ছবি (Reverse Visual Search)",
    reverseMatchesSub: "Google Lens-এর মাধ্যমে খুঁজে পাওয়া বাস্তব মিল।",
    aiSimilarTitle: "AI-ভিত্তিক কাছাকাছি ছবি",
    aiSimilarSub: "ছবির বিষয়বস্তু শনাক্ত করে খোঁজা বিকল্প ছবি (Reverse Image Search নয়)।",
    analysisTitle: "AI ছবি বিশ্লেষণ",
    suggestedTitle: "সম্পর্কিত অনুসন্ধান",
    sourcesTitle: "যাচাইকৃত ওয়েব সূত্র",
    formatting: "উত্তর সাজানো হচ্ছে...",
    errCameraUnsupported: "আপনার ব্রাউজার ক্যামেরা সমর্থন করে না। অনুগ্রহ করে গ্যালারি থেকে ছবি নির্বাচন করুন।",
    errCameraDenied: "ক্যামেরা ব্যবহারের অনুমতি পাওয়া যায়নি। অনুমতি দিয়ে আবার চেষ্টা করুন।",
    errCameraMissing: "এই ডিভাইসে কোনো ক্যামেরা পাওয়া যায়নি।",
    errInvalidType: "অনুগ্রহ করে JPEG, PNG, WebP অথবা HEIC ছবি নির্বাচন করুন।",
    errTooLarge: "ছবিটির আকার অনেক বড় (সর্বোচ্চ ১৮ MB)। অনুগ্রহ করে ছোট ছবি নির্বাচন করুন।",
    errCorruptImage: "ছবিটি পড়া যায়নি বা নষ্ট হয়ে গেছে। অনুগ্রহ করে অন্য ছবি নির্বাচন করুন।",
    errHeicUnsupported: "এই ব্রাউজার HEIC/HEIF ছবি রূপান্তর করতে পারছে না। অনুগ্রহ করে JPEG বা PNG ছবি দিন।",
    errGeneric: "দুঃখিত, এই মুহূর্তে ছবির মিল বা বিশ্লেষণ পাওয়া যায়নি। অন্য ছবি দিয়ে চেষ্টা করুন।",
    errQuota: "এই মুহূর্তে AI ছবি বিশ্লেষণের সীমা সাময়িকভাবে পূর্ণ। অনুগ্রহ করে কিছুক্ষণ পর আবার চেষ্টা করুন।",
    closeLabel: "বন্ধ করুন",
    previewAlt: "ভিজ্যুয়াল সার্চের জন্য নির্বাচিত ছবি",
    fallbackBadge: "স্বয়ংক্রিয় বিকল্প চালু",
    analysisGemini: "Gemini Vision",
    analysisGroq: "Groq Vision",
    analysisOpenRouter: "OpenRouter Vision",
    retryAnalysisBtn: "আবার চেষ্টা করুন",
    preparingImage: "ছবি প্রস্তুত করা হচ্ছে...",
  },
  en: {
    subtitle: "Upload from gallery or capture with your camera to find visually similar images and AI analysis.",
    uploadTab: "Upload / Gallery",
    cameraTab: "Camera Capture",
    selectTitle: "Click to select a JPEG, PNG, WebP, or HEIC image",
    selectHint: "Large camera photos & HEIC files are automatically oriented and optimized",
    privacyNote: "Images are never stored on Iqraful or Supabase. For Reverse Visual Search, the image may be sent temporarily (auto-expires after 10 min) to SerpAPI Google Lens.",
    enableCamera: "Enable Camera",
    capturePhoto: "Capture Photo",
    promptPlaceholder: "Optional question about this image (e.g., What landmark or plant is this?)",
    analyzeBtn: "Find Similar Images & Info",
    analyzingBtn: "Searching Visual Matches...",
    reverseMatchesTitle: "Visually Matching Images (Reverse Visual Search)",
    reverseMatchesSub: "Matched directly via Google Lens.",
    aiSimilarTitle: "AI-Based Similar Images",
    aiSimilarSub: "Related images found from AI-detected keywords (not reverse image search).",
    analysisTitle: "AI Image Analysis",
    suggestedTitle: "Related Searches",
    sourcesTitle: "Verified Web Sources",
    formatting: "Formatting response...",
    errCameraUnsupported: "Your browser does not support camera access. Please upload an image instead.",
    errCameraDenied: "Camera permission was denied. Please allow camera access and try again.",
    errCameraMissing: "No camera was detected on this device.",
    errInvalidType: "Please choose a JPEG, PNG, WebP, or HEIC image.",
    errTooLarge: "This file is too large (max 18 MB). Please choose a smaller photo.",
    errCorruptImage: "This image could not be read or appears corrupted. Please choose another photo.",
    errHeicUnsupported: "Your browser cannot decode HEIC/HEIF photos directly. Please upload a JPEG or PNG copy.",
    errGeneric: "Sorry, we could not find visual matches or analyze this image right now. Please try another photo.",
    errQuota: "Image analysis capacity is temporarily full. Please try again shortly.",
    closeLabel: "Close",
    previewAlt: "Selected for visual search",
    fallbackBadge: "Fallback active",
    analysisGemini: "Gemini Vision",
    analysisGroq: "Groq Vision",
    analysisOpenRouter: "OpenRouter Vision",
    retryAnalysisBtn: "Retry Analysis",
    preparingImage: "Preparing photo...",
  },
  ar: {
    subtitle: "ارفع صورة من المعرض أو التقط بالكاميرا للعثور على صور مشابهة وتحليل بالذكاء الاصطناعي.",
    uploadTab: "رفع / المعرض",
    cameraTab: "التقاط بالكاميرا",
    selectTitle: "اختر صورة JPEG أو PNG أو WebP أو HEIC",
    selectHint: "تُصحح وتُضغط صور الكاميرا الكبيرة وملفات HEIC تلقائيًا",
    privacyNote: "لا يتم حفظ الصور في Iqraful أو Supabase. قد تُرسل الصورة مؤقتًا (تنتهي خلال 10 دقائق) إلى SerpAPI Google Lens للبحث العكسي.",
    enableCamera: "تفعيل الكاميرا",
    capturePhoto: "التقاط صورة",
    promptPlaceholder: "سؤال اختياري حول الصورة",
    analyzeBtn: "ابحث عن صور مشابهة ومعلومات",
    analyzingBtn: "جاري البحث عن صور مطابقة...",
    reverseMatchesTitle: "صور مطابقة بصريًا (بحث عكسي)",
    reverseMatchesSub: "نتائج مباشرة عبر Google Lens.",
    aiSimilarTitle: "صور مشابهة بالذكاء الاصطناعي",
    aiSimilarSub: "صور مرتبطة بكلمات مفتاحية مستخرجة من الصورة (ليست بحثًا عكسيًا).",
    analysisTitle: "تحليل الصورة بالذكاء الاصطناعي",
    suggestedTitle: "عمليات بحث ذات صلة",
    sourcesTitle: "مصادر ويب موثوقة",
    formatting: "جاري تنسيق الرد...",
    errCameraUnsupported: "متصفحك لا يدعم الكاميرا. يرجى رفع صورة من المعرض.",
    errCameraDenied: "تم رفض إذن الكاميرا. يرجى السماح بالوصول والمحاولة مرة أخرى.",
    errCameraMissing: "لم يتم العثور على كاميرا في هذا الجهاز.",
    errInvalidType: "يرجى اختيار صورة بصيغة JPEG أو PNG أو WebP أو HEIC.",
    errTooLarge: "حجم الملف كبير جدًا (الحد الأقصى 18 ميجابايت).",
    errCorruptImage: "تعذر قراءة الصورة أو يبدو أنها تالفة. يرجى اختيار صورة أخرى.",
    errHeicUnsupported: "متصفحك لا يدعم تحويل صور HEIC/HEIF مباشرة. يرجى رفع نسخة JPEG أو PNG.",
    errGeneric: "عذرًا، تعذر العثور على صور مطابقة أو تحليل الصورة حاليًا.",
    errQuota: "تم بلوغ الحد المؤقت لتحليل الصور. يرجى المحاولة لاحقًا.",
    closeLabel: "إغلاق",
    previewAlt: "الصورة المحددة للبحث المرئي",
    fallbackBadge: "وضع بديل نشط",
    analysisGemini: "Gemini Vision",
    analysisGroq: "Groq Vision",
    analysisOpenRouter: "OpenRouter Vision",
    retryAnalysisBtn: "إعادة المحاولة",
    preparingImage: "جاري تجهيز الصورة...",
  },
  hi: {
    subtitle: "गैलरी या कैमरे से फ़ोटो चुनकर मिलती-जुलती छवियाँ और AI विश्लेषण खोजें।",
    uploadTab: "अपलोड / गैलरी",
    cameraTab: "कैमरा कैप्चर",
    selectTitle: "JPEG, PNG, WebP या HEIC छवि चुनें",
    selectHint: "बड़ी कैमरा फ़ोटो और HEIC स्वतः सही दिशा व आकार में ऑप्टिमाइज़ होंगी",
    privacyNote: "छवियाँ Iqraful या Supabase पर सहेजी नहीं जातीं। रिवर्स सर्च के लिए छवि अस्थायी रूप से (10 मिनट में समाप्त) SerpAPI Google Lens को भेजी जा सकती है।",
    enableCamera: "कैमरा चालू करें",
    capturePhoto: "फ़ोटो खींचें",
    promptPlaceholder: "इस छवि के बारे में कोई प्रश्न (वैकल्पिक)",
    analyzeBtn: "मिलती-जुलती छवियाँ और जानकारी खोजें",
    analyzingBtn: "छवियाँ खोजी जा रही हैं...",
    reverseMatchesTitle: "दृष्टिगत रूप से मिलती छवियाँ (रिवर्स विज़ुअल सर्च)",
    reverseMatchesSub: "सीधे Google Lens द्वारा खोजी गईं।",
    aiSimilarTitle: "AI-आधारित मिलती-जुलती छवियाँ",
    aiSimilarSub: "AI द्वारा पहचाने गए विषय के आधार पर खोजी गईं (रिवर्स इमेज सर्च नहीं)।",
    analysisTitle: "AI छवि विश्लेषण",
    suggestedTitle: "संबंधित खोजें",
    sourcesTitle: "सत्यापित वेब स्रोत",
    formatting: "उत्तर तैयार हो रहा है...",
    errCameraUnsupported: "आपका ब्राउज़र कैमरे का समर्थन नहीं करता। कृपया गैलरी से छवि चुनें।",
    errCameraDenied: "कैमरा अनुमति अस्वीकार कर दी गई। कृपया अनुमति देकर फिर प्रयास करें।",
    errCameraMissing: "इस डिवाइस पर कोई कैमरा नहीं मिला।",
    errInvalidType: "कृपया JPEG, PNG, WebP या HEIC छवि चुनें।",
    errTooLarge: "फ़ाइल बहुत बड़ी है (अधिकतम 18 MB)। कृपया छोटी फ़ोटो चुनें।",
    errCorruptImage: "यह छवि पढ़ी नहीं जा सकी या खराब है। कृपया दूसरी फ़ोटो चुनें।",
    errHeicUnsupported: "आपका ब्राउज़र HEIC/HEIF फ़ोटो सीधे नहीं बदल सकता। कृपया JPEG या PNG अपलोड करें।",
    errGeneric: "क्षमा करें, अभी मिलती-जुलती छवियाँ या विश्लेषण नहीं मिल सका।",
    errQuota: "AI इमेज विश्लेषण की सीमा अस्थायी रूप से पूरी है। कृपया कुछ देर बाद प्रयास करें।",
    closeLabel: "बंद करें",
    previewAlt: "विज़ुअल सर्च के लिए चुनी गई छवि",
    fallbackBadge: "वैकल्पिक स्रोत सक्रिय",
    analysisGemini: "Gemini Vision",
    analysisGroq: "Groq Vision",
    analysisOpenRouter: "OpenRouter Vision",
    retryAnalysisBtn: "फिर से प्रयास करें",
    preparingImage: "फ़ोटो तैयार हो रही है...",
  },
  ur: {
    subtitle: "گیلری یا کیمرے سے تصویر منتخب کر کے ملتی جلتی تصاویر اور AI تجزیہ تلاش کریں۔",
    uploadTab: "اپ لوڈ / گیلری",
    cameraTab: "کیمرہ کیپچر",
    selectTitle: "JPEG، PNG، WebP یا HEIC تصویر منتخب کریں",
    selectHint: "بڑی کیمرہ تصاویر اور HEIC خودکار طور پر درست سمت اور سائز میں بہتر ہوں گی",
    privacyNote: "تصاویر Iqraful یا Supabase میں محفوظ نہیں ہوتیں۔ ریورس سرچ کے لیے تصویر عارضی طور پر (10 منٹ میں ختم) SerpAPI Google Lens کو بھیجی جا سکتی ہے۔",
    enableCamera: "کیمرہ آن کریں",
    capturePhoto: "تصویر لیں",
    promptPlaceholder: "اس تصویر کے بارے میں کوئی سوال (اختیاری)",
    analyzeBtn: "ملتی جلتی تصاویر اور معلومات تلاش کریں",
    analyzingBtn: "ملتی جلتی تصاویر تلاش کی جا رہی ہیں...",
    reverseMatchesTitle: "بصری طور پر ملتی جلتی تصاویر (ریورس ویژول سرچ)",
    reverseMatchesSub: "براہ راست Google Lens سے حاصل شدہ نتائج۔",
    aiSimilarTitle: "AI پر مبنی ملتی جلتی تصاویر",
    aiSimilarSub: "تصویر کے موضوع سے تلاش کی گئی متبادل تصاویر (ریورس سرچ نہیں)۔",
    analysisTitle: "AI تصویری تجزیہ",
    suggestedTitle: "متعلقہ تلاشیں",
    sourcesTitle: "تصدیق شدہ ویب ذرائع",
    formatting: "جواب ترتیب دیا جا رہا ہے...",
    errCameraUnsupported: "آپ کا براؤزر کیمرہ سپورٹ نہیں کرتا۔ براہ کرم گیلری سے تصویر منتخب کریں۔",
    errCameraDenied: "کیمرہ کی اجازت نہیں ملی۔ براہ کرم اجازت دے کر دوبارہ کوشش کریں۔",
    errCameraMissing: "اس ڈیوائس پر کوئی کیمرہ نہیں ملا۔",
    errInvalidType: "براہ کرم JPEG، PNG، WebP یا HEIC تصویر منتخب کریں۔",
    errTooLarge: "فائل بہت بڑی ہے (زیادہ سے زیادہ 18 MB)۔ براہ کرم چھوٹی تصویر منتخب کریں۔",
    errCorruptImage: "یہ تصویر پڑھی نہیں جا سکی یا خراب ہے۔ براہ کرم دوسری تصویر منتخب کریں۔",
    errHeicUnsupported: "آپ کا براؤزر HEIC/HEIF تصویر براہ راست تبدیل نہیں کر سکتا۔ براہ کرم JPEG یا PNG منتخب کریں۔",
    errGeneric: "معذرت، فی الحال ملتی جلتی تصاویر یا تجزیہ دستیاب نہیں ہے۔",
    errQuota: "AI تصویری تجزیے کی حد عارضی طور پر مکمل ہے۔ کچھ دیر بعد دوبارہ کوشش کریں۔",
    closeLabel: "بند کریں",
    previewAlt: "ویژول سرچ کے لیے منتخب تصویر",
    fallbackBadge: "متبادل فعال",
    analysisGemini: "Gemini Vision",
    analysisGroq: "Groq Vision",
    analysisOpenRouter: "OpenRouter Vision",
    retryAnalysisBtn: "دوبارہ کوشش کریں",
    preparingImage: "تصویر تیار ہو رہی ہے...",
  },
};

function isSafeHttpLink(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" || parsed.protocol === "http:";
  } catch {
    return false;
  }
}

const MAX_RAW_UPLOAD_BYTES = 18_000_000;
const MAX_NORMALIZED_VISION_BYTES = 2_600_000; // Keeps base64 data-URL safely under Groq's 4 MB limit
const ALLOWED_EXTENSIONS = new Set([".jpg", ".jpeg", ".png", ".webp", ".heic", ".heif"]);
const ALLOWED_MIMES = new Set([
  "image/jpeg",
  "image/jpg",
  "image/png",
  "image/webp",
  "image/heic",
  "image/heif",
]);

function isHeicLikeFile(file: File): boolean {
  const mime = (file.type || "").toLowerCase();
  const name = (file.name || "").toLowerCase();
  return (
    mime === "image/heic" ||
    mime === "image/heif" ||
    name.endsWith(".heic") ||
    name.endsWith(".heif")
  );
}

function isAcceptedImageFile(file: File): boolean {
  const mime = (file.type || "").toLowerCase();
  if (mime && ALLOWED_MIMES.has(mime)) return true;
  const dot = file.name.lastIndexOf(".");
  if (dot >= 0) {
    return ALLOWED_EXTENSIONS.has(file.name.slice(dot).toLowerCase());
  }
  return false;
}

async function decodeImageSource(
  blob: Blob
): Promise<{ width: number; height: number; draw: (ctx: CanvasRenderingContext2D, w: number, h: number) => void; close: () => void }> {
  if (typeof createImageBitmap === "function") {
    try {
      const bitmap = await createImageBitmap(blob, { imageOrientation: "from-image" });
      return {
        width: bitmap.width || 1,
        height: bitmap.height || 1,
        draw: (ctx, w, h) => ctx.drawImage(bitmap, 0, 0, w, h),
        close: () => bitmap.close(),
      };
    } catch {
      // Fall back to HTMLImageElement below for older browsers or unsupported decode options.
    }
  }

  return new Promise((resolve, reject) => {
    const objectUrl = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => {
      resolve({
        width: img.naturalWidth || img.width || 1,
        height: img.naturalHeight || img.height || 1,
        draw: (ctx, w, h) => ctx.drawImage(img, 0, 0, w, h),
        close: () => URL.revokeObjectURL(objectUrl),
      });
    };
    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      reject(new Error("Image decode failed"));
    };
    img.src = objectUrl;
  });
}

function estimateBase64Bytes(b64: string): number {
  return Math.floor((b64.length * 3) / 4);
}

// Orientation-aware conversion & compression to a clean JPEG safely under Groq's 4 MB base64 cap.
async function normalizeImageFile(
  file: File
): Promise<{ dataUrl: string; mimeType: "image/jpeg" }> {
  const source = await decodeImageSource(file);
  try {
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Canvas unavailable");

    const attempts: Array<{ maxDim: number; quality: number }> = [
      { maxDim: 1600, quality: 0.86 },
      { maxDim: 1400, quality: 0.8 },
      { maxDim: 1200, quality: 0.74 },
      { maxDim: 960, quality: 0.68 },
    ];

    for (const { maxDim, quality } of attempts) {
      const ratio = Math.min(1, maxDim / Math.max(source.width, source.height));
      canvas.width = Math.max(1, Math.round(source.width * ratio));
      canvas.height = Math.max(1, Math.round(source.height * ratio));
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      source.draw(ctx, canvas.width, canvas.height);
      const dataUrl = canvas.toDataURL("image/jpeg", quality);
      const b64 = dataUrl.split(",")[1] ?? "";
      const bytes = estimateBase64Bytes(b64);
      if (bytes > 20 && bytes <= MAX_NORMALIZED_VISION_BYTES) {
        return { dataUrl, mimeType: "image/jpeg" };
      }
    }
    throw new Error("Unable to compress image below limit");
  } finally {
    source.close();
  }
}

// Create a compressed JPEG copy <= ~450 KB for SerpAPI Google Lens (500 KB API limit)
async function buildLensCopy(
  dataUrl: string
): Promise<{ base64: string; mimeType: "image/jpeg" } | null> {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      try {
        const canvas = document.createElement("canvas");
        const ctx = canvas.getContext("2d");
        if (!ctx) return resolve(null);

        const attempts: Array<{ maxDim: number; quality: number }> = [
          { maxDim: 1024, quality: 0.8 },
          { maxDim: 840, quality: 0.72 },
          { maxDim: 680, quality: 0.62 },
          { maxDim: 520, quality: 0.55 },
        ];

        for (const { maxDim, quality } of attempts) {
          const ratio = Math.min(1, maxDim / Math.max(img.width || 1, img.height || 1));
          canvas.width = Math.max(1, Math.round(img.width * ratio));
          canvas.height = Math.max(1, Math.round(img.height * ratio));
          ctx.clearRect(0, 0, canvas.width, canvas.height);
          ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
          const out = canvas.toDataURL("image/jpeg", quality);
          const b64 = out.split(",")[1] ?? "";
          const approxBytes = estimateBase64Bytes(b64);
          if (approxBytes > 20 && approxBytes <= 460_000) {
            return resolve({ base64: b64, mimeType: "image/jpeg" });
          }
        }
        resolve(null);
      } catch {
        resolve(null);
      }
    };
    img.onerror = () => resolve(null);
    img.src = dataUrl;
  });
}

function sanitizeErrorForUser(rawMsg: string | undefined, copy: VisualCopy): string {
  const msg = (rawMsg ?? "").trim();
  if (!msg) return copy.errGeneric;
  const lower = msg.toLowerCase();
  // Never leak raw English Gemini quota/billing errors verbatim to users
  if (
    lower.includes("gemini reported insufficient quota") ||
    lower.includes("insufficient quota") ||
    lower.includes("verify your gemini api billing") ||
    lower.includes("configure groq/openrouter fallback") ||
    lower.includes("api_key")
  ) {
    return copy.errQuota;
  }
  return msg;
}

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
  const copy = VISUAL_COPY[language] ?? VISUAL_COPY.en;
  const [visualTab, setVisualTab] = useState<"upload" | "camera">(initialTab);
  const [previewDataUrl, setPreviewDataUrl] = useState<string | null>(null);
  const [visualMime, setVisualMime] = useState<"image/jpeg" | "image/png" | "image/webp">("image/jpeg");
  const [visualPrompt, setVisualPrompt] = useState("");
  const [visualLoading, setVisualLoading] = useState(false);
  const [preparingImage, setPreparingImage] = useState(false);
  const [visualError, setVisualError] = useState<string | null>(null);
  const [visualResult, setVisualResult] = useState<VisualSearchResponse | null>(null);
  const [brokenImages, setBrokenImages] = useState<Record<string, boolean>>({});
  const [cameraActive, setCameraActive] = useState(false);
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const abortRef = useRef<AbortController | null>(null);
  const inFlightRef = useRef(false);

  const cancelInFlightRequest = () => {
    if (abortRef.current) {
      abortRef.current.abort();
      abortRef.current = null;
    }
    inFlightRef.current = false;
    setVisualLoading(false);
  };

  useEffect(() => {
    setVisualTab(initialTab);
    setVisualError(null);
    setVisualResult(null);
    return () => {
      cancelInFlightRequest();
    };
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
      setVisualError(copy.errCameraUnsupported);
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: "environment" },
      });
      streamRef.current = stream;
      setCameraActive(true);
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play();
      }
    } catch (err) {
      const name = err instanceof Error ? err.name : "";
      if (name === "NotFoundError" || name === "DevicesNotFoundError") {
        setVisualError(copy.errCameraMissing);
      } else {
        setVisualError(copy.errCameraDenied);
      }
    }
  };

  const captureFromCamera = () => {
    const video = videoRef.current;
    if (!video || !video.videoWidth || !video.videoHeight) {
      setVisualError(copy.errCorruptImage);
      return;
    }
    cancelInFlightRequest();
    const canvas = document.createElement("canvas");
    const vw = video.videoWidth;
    const vh = video.videoHeight;
    const maxDim = 1600;
    const ratio = Math.min(1, maxDim / Math.max(vw, vh));
    canvas.width = Math.max(1, Math.round(vw * ratio));
    canvas.height = Math.max(1, Math.round(vh * ratio));
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      setVisualError(copy.errCorruptImage);
      return;
    }
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    const dataUrl = canvas.toDataURL("image/jpeg", 0.86);
    setPreviewDataUrl(dataUrl);
    setVisualMime("image/jpeg");
    setVisualResult(null);
    setVisualError(null);
    setBrokenImages({});
    stopCamera();
  };

  const handleFileChange = async (file: File | undefined) => {
    if (!file) return;
    cancelInFlightRequest();
    if (!isAcceptedImageFile(file)) {
      setVisualError(copy.errInvalidType);
      return;
    }
    if (file.size <= 0) {
      setVisualError(copy.errCorruptImage);
      return;
    }
    if (file.size > MAX_RAW_UPLOAD_BYTES) {
      setVisualError(copy.errTooLarge);
      return;
    }
    setVisualError(null);
    setVisualResult(null);
    setBrokenImages({});
    setPreparingImage(true);
    try {
      const normalized = await normalizeImageFile(file);
      setPreviewDataUrl(normalized.dataUrl);
      setVisualMime(normalized.mimeType);
    } catch {
      setPreviewDataUrl(null);
      setVisualError(isHeicLikeFile(file) ? copy.errHeicUnsupported : copy.errCorruptImage);
    } finally {
      setPreparingImage(false);
    }
  };

  const runVisualAnalysis = async () => {
    if (!previewDataUrl || inFlightRef.current || preparingImage) return;
    cancelInFlightRequest();
    const ac = new AbortController();
    abortRef.current = ac;
    inFlightRef.current = true;
    setVisualLoading(true);
    setVisualError(null);
    setVisualResult(null);
    setBrokenImages({});
    try {
      const base64 = previewDataUrl.split(",")[1] ?? "";
      const lensCopy = await buildLensCopy(previewDataUrl);
      if (ac.signal.aborted) return;
      const res = await apiFetch<VisualSearchResponse>("/api/ai/vision", {
        method: "POST",
        signal: ac.signal,
        body: JSON.stringify({
          imageBase64: base64,
          mimeType: visualMime,
          ...(lensCopy
            ? {
                lensImageBase64: lensCopy.base64,
                lensMimeType: lensCopy.mimeType,
              }
            : {}),
          prompt: visualPrompt.trim() || undefined,
          language,
        }),
      });
      if (ac.signal.aborted) return;
      setVisualResult(res);
    } catch (err) {
      if ((err instanceof Error && err.name === "AbortError") || ac.signal.aborted) {
        return;
      }
      const raw = err instanceof Error ? err.message : "";
      setVisualError(sanitizeErrorForUser(raw, copy));
    } finally {
      if (abortRef.current === ac) {
        abortRef.current = null;
        inFlightRef.current = false;
        setVisualLoading(false);
      }
    }
  };

  const activeImages =
    visualResult && visualResult.visualMatches.length > 0
      ? visualResult.visualMatches
      : visualResult?.relatedImages ?? [];
  const isReverseMatch =
    Boolean(visualResult) && (visualResult?.visualMatches.length ?? 0) > 0;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/65 p-4 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-label={t.visualSearch}
    >
      <div className="iq-card w-full max-w-2xl max-h-[90vh] overflow-y-auto rounded-3xl">
        <div className="iq-assistant-header flex items-center justify-between gap-4 px-6 py-4 text-white">
          <div>
            <h2 className="font-display text-lg font-bold">{t.visualSearch}</h2>
            <p className="text-xs text-white/90">{copy.subtitle}</p>
          </div>
          <button
            type="button"
            onClick={() => {
              cancelInFlightRequest();
              stopCamera();
              onClose();
            }}
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-white/20 hover:bg-white/30"
            aria-label={copy.closeLabel}
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="p-5 sm:p-6 space-y-4">
          <div className="flex items-center gap-1 rounded-full bg-blue-100/80 dark:bg-white/10 p-1 w-fit">
            <button
              type="button"
              onClick={() => {
                cancelInFlightRequest();
                setVisualTab("upload");
              }}
              className={`flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-semibold whitespace-nowrap ${
                visualTab === "upload"
                  ? "bg-white dark:bg-blue-600 text-blue-700 dark:text-white shadow-sm"
                  : "text-[#0c2b8f] dark:text-slate-300"
              }`}
            >
              <Upload className="h-3.5 w-3.5" />
              <span>{copy.uploadTab}</span>
            </button>
            <button
              type="button"
              onClick={() => {
                cancelInFlightRequest();
                setVisualTab("camera");
              }}
              className={`flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-semibold whitespace-nowrap ${
                visualTab === "camera"
                  ? "bg-white dark:bg-blue-600 text-blue-700 dark:text-white shadow-sm"
                  : "text-[#0c2b8f] dark:text-slate-300"
              }`}
            >
              <Camera className="h-3.5 w-3.5" />
              <span>{copy.cameraTab}</span>
            </button>
          </div>

          {visualTab === "upload" ? (
            <div>
              <input
                ref={fileInputRef}
                type="file"
                accept="image/jpeg,image/png,image/webp,image/heic,image/heif,.jpg,.jpeg,.png,.webp,.heic,.heif"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  e.target.value = "";
                  void handleFileChange(file);
                }}
                className="hidden"
              />
              <button
                type="button"
                disabled={preparingImage}
                onClick={() => fileInputRef.current?.click()}
                className="iq-tile flex w-full flex-col items-center justify-center rounded-2xl border-dashed py-8 px-4 text-center disabled:opacity-60"
              >
                {preparingImage ? (
                  <Loader2 className="h-6 w-6 animate-spin text-blue-600 dark:text-cyan-400 mb-2" />
                ) : (
                  <Upload className="h-6 w-6 text-blue-600 dark:text-cyan-400 mb-2" />
                )}
                <span className="text-sm font-semibold text-[#0c1d52] dark:text-white">
                  {preparingImage ? copy.preparingImage : copy.selectTitle}
                </span>
                <span className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                  {copy.selectHint}
                </span>
              </button>
            </div>
          ) : (
            <div className="space-y-3">
              <div className="overflow-hidden rounded-2xl bg-slate-950 aspect-video flex items-center justify-center">
                <video
                  ref={videoRef}
                  playsInline
                  muted
                  className={`h-full w-full object-cover ${cameraActive ? "block" : "hidden"}`}
                />
                {!cameraActive && (
                  <button
                    type="button"
                    onClick={startCamera}
                    className="iq-ai-btn rounded-full px-5 py-2.5 text-sm font-bold text-white"
                  >
                    {copy.enableCamera}
                  </button>
                )}
              </div>
              {cameraActive && (
                <button
                  type="button"
                  onClick={captureFromCamera}
                  className="iq-ai-btn w-full rounded-full py-2.5 text-sm font-bold text-white"
                >
                  {copy.capturePhoto}
                </button>
              )}
            </div>
          )}

          {previewDataUrl && (
            <div className="space-y-3">
              <div className="overflow-hidden rounded-2xl border border-blue-200 dark:border-white/15 max-h-64 bg-slate-950 flex items-center justify-center">
                <img
                  src={previewDataUrl}
                  alt={copy.previewAlt}
                  className="max-h-64 w-auto object-contain"
                />
              </div>
              <input
                type="text"
                value={visualPrompt}
                onChange={(e) => setVisualPrompt(e.target.value)}
                placeholder={copy.promptPlaceholder}
                className="w-full rounded-full border border-blue-200 dark:border-white/20 bg-white dark:bg-slate-900 px-4 py-2.5 text-sm text-[#0c1d52] dark:text-white focus:outline-none focus:border-blue-500"
              />
              <button
                type="button"
                disabled={visualLoading}
                onClick={runVisualAnalysis}
                className="iq-ai-btn flex w-full items-center justify-center gap-2 rounded-full py-2.5 text-sm font-bold text-white disabled:opacity-60"
              >
                {visualLoading && <Loader2 className="h-4 w-4 animate-spin" />}
                <span>{visualLoading ? copy.analyzingBtn : copy.analyzeBtn}</span>
              </button>
              <p className="text-[11px] leading-relaxed text-slate-500 dark:text-slate-400 px-1">
                {copy.privacyNote}
              </p>
            </div>
          )}

          {visualError && (
            <p className="rounded-xl border border-rose-200 dark:border-rose-800 bg-rose-50 dark:bg-rose-950/40 px-4 py-3 text-sm text-rose-700 dark:text-rose-300">
              {visualError}
            </p>
          )}

          {visualResult && (
            <div className="space-y-4">
              {visualResult.warning && (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-200 dark:border-amber-800/70 bg-amber-50 dark:bg-amber-950/35 px-4 py-2.5 text-xs text-amber-800 dark:text-amber-200">
                  <p className="flex-1 min-w-[200px]">{visualResult.warning}</p>
                  {previewDataUrl && (visualResult.warningCode === "vision_unavailable" || !visualResult.answer) && (
                    <button
                      type="button"
                      disabled={visualLoading}
                      onClick={runVisualAnalysis}
                      className="shrink-0 rounded-full border border-amber-400/70 dark:border-amber-600 bg-white dark:bg-amber-900/50 px-3 py-1 text-[11px] font-semibold text-amber-900 dark:text-amber-100 hover:bg-amber-100 dark:hover:bg-amber-900/80 disabled:opacity-60"
                    >
                      {copy.retryAnalysisBtn}
                    </button>
                  )}
                </div>
              )}

              {activeImages.length > 0 && (
                <div className="iq-tile rounded-2xl p-4 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h3 className="flex items-center gap-1.5 text-sm font-bold text-[#0c1d52] dark:text-white">
                        <ImageIcon className="h-4 w-4 text-blue-600 dark:text-cyan-400" />
                        <span>
                          {isReverseMatch ? copy.reverseMatchesTitle : copy.aiSimilarTitle}
                        </span>
                      </h3>
                      <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                        {isReverseMatch ? copy.reverseMatchesSub : copy.aiSimilarSub}
                      </p>
                    </div>
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
                    {activeImages.map((item) => {
                      if (
                        !isSafeHttpLink(item.link) ||
                        !isSafeHttpLink(item.thumbnail) ||
                        brokenImages[item.thumbnail]
                      ) {
                        return null;
                      }
                      return (
                        <a
                          key={item.link}
                          href={item.link}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="group overflow-hidden rounded-xl border border-blue-200/70 dark:border-white/10 bg-white dark:bg-slate-900/70 transition hover:border-blue-400 dark:hover:border-cyan-400"
                        >
                          <div className="aspect-[4/3] w-full overflow-hidden bg-slate-100 dark:bg-slate-800">
                            <img
                              src={item.thumbnail}
                              alt={item.title}
                              loading="lazy"
                              referrerPolicy="no-referrer"
                              onError={() =>
                                setBrokenImages((prev) => ({
                                  ...prev,
                                  [item.thumbnail]: true,
                                }))
                              }
                              className="h-full w-full object-cover transition duration-300 group-hover:scale-105"
                            />
                          </div>
                          <div className="p-2">
                            <p className="line-clamp-2 text-[11px] font-semibold leading-snug text-[#0c1d52] dark:text-slate-100">
                              {item.title}
                            </p>
                            <div className="mt-1 flex items-center justify-between gap-1 text-[10px] text-slate-500 dark:text-slate-400">
                              <span className="truncate">{item.source}</span>
                              {item.price && (
                                <span className="shrink-0 font-semibold text-emerald-700 dark:text-emerald-400">
                                  {item.price}
                                </span>
                              )}
                            </div>
                          </div>
                        </a>
                      );
                    })}
                  </div>
                </div>
              )}

              {visualResult.answer && (
                <div className="iq-tile rounded-2xl p-4 space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="flex items-center gap-1.5 text-sm font-bold text-[#0c1d52] dark:text-white">
                      <Sparkles className="h-4 w-4 text-blue-600 dark:text-cyan-400" />
                      <span>{copy.analysisTitle}</span>
                    </h3>
                    {visualResult.visionProvider && (
                      <span className="text-[11px] font-semibold text-[#0c2b8f] dark:text-cyan-300">
                        {visualResult.visionProvider === "groq"
                          ? copy.analysisGroq
                          : visualResult.visionProvider === "openrouter"
                          ? copy.analysisOpenRouter
                          : copy.analysisGemini}
                        {visualResult.fallbackUsed ? ` · ${copy.fallbackBadge}` : ""}
                      </span>
                    )}
                  </div>
                  <div className="prose prose-sm dark:prose-invert max-w-none leading-relaxed">
                    <Suspense
                      fallback={
                        <div className="text-xs text-slate-500">{copy.formatting}</div>
                      }
                    >
                      <MarkdownContent>{visualResult.answer}</MarkdownContent>
                    </Suspense>
                  </div>
                  {visualResult.suggestedQueries.length > 0 && (
                    <div className="border-t border-blue-200/80 dark:border-white/10 pt-3">
                      <p className="text-xs font-bold text-[#0c2b8f] dark:text-cyan-300 mb-2">
                        {copy.suggestedTitle}
                      </p>
                      <div className="flex flex-wrap gap-1.5">
                        {visualResult.suggestedQueries.map((q) => (
                          <span
                            key={q}
                            className="rounded-full border border-blue-200 dark:border-white/15 bg-blue-50/70 dark:bg-white/5 px-3 py-1 text-[11px] font-medium text-[#0c2b8f] dark:text-slate-200"
                          >
                            {q}
                          </span>
                        ))}
                      </div>
                    </div>
                  )}
                  {visualResult.citations.length > 0 && (
                    <div className="border-t border-blue-200/80 dark:border-white/10 pt-3">
                      <p className="text-xs font-bold text-[#0c2b8f] dark:text-cyan-300 mb-2">
                        {copy.sourcesTitle}
                      </p>
                      <div className="flex flex-col gap-1.5">
                        {visualResult.citations.map((c) => {
                          if (!isSafeHttpLink(c.url)) return null;
                          return (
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
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
