import { useCallback, useEffect, useRef, useState } from "react";
import { createClient, type RealtimeChannel, type SupabaseClient } from "@supabase/supabase-js";
import {
  AlertTriangle,
  ArrowLeft,
  Ban,
  Bot,
  Check,
  CheckCircle2,
  Clock,
  Flag,
  Globe,
  Loader2,
  LogOut,
  MessageCircle,
  RefreshCw,
  Send,
  ShieldCheck,
  Sparkles,
  Trash2,
  UserCheck,
  UserX,
  Wifi,
  WifiOff,
  X,
} from "lucide-react";
import type { SupportedLanguage } from "../types/search";

type ChatLanguageOption = "any" | SupportedLanguage;
type ChatUiPhase = "lobby" | "waiting" | "matched" | "ended";
type ConnectionState = "disconnected" | "connecting" | "connected" | "reconnecting";
type ReportReason = "spam" | "harassment" | "inappropriate" | "scam" | "other";

interface PartnerInfo {
  alias: string;
  countryCode: string | null;
  countryLabel: string;
  language: ChatLanguageOption;
  partnerType?: "human" | "ai";
}

interface ChatMessageItem {
  id: string;
  sender: "self" | "partner" | "system";
  content: string;
  createdAt: string;
  partnerType?: "human" | "ai";
  delivery?: "sending" | "sent" | "failed";
}

interface ChatStats {
  onlineCount: number;
  waitingCount: number;
  activeRooms: number;
}

interface ChatPublicConfig {
  realtimeEnabled: boolean;
  supabaseUrl: string | null;
  supabaseAnonKey: string | null;
  transport: "supabase_realtime" | "supabase_http_sync" | "server_http_sync";
  backend: "supabase_atomic" | "server_memory_fallback";
  supabaseConfigured: boolean;
  supabaseSchemaReady: boolean;
  realtimeBroadcastOk: boolean;
  missingMigration: string | null;
}

interface SessionPayload {
  sessionToken?: string;
  inboxChannel?: string;
  senderTag?: string;
  self?: PartnerInfo;
  status: ChatUiPhase | "idle";
  roomId: string | null;
  channelName: string | null;
  partner: PartnerInfo | null;
  messages: ChatMessageItem[];
  queuedAt?: string | null;
  secondsWaiting?: number;
  aiFallbackAfterSec?: number;
  stats: ChatStats;
}

interface AiActivateResponse {
  activated: boolean;
  status: "matched_human" | "matched_ai" | "waiting" | "ended";
  aiFallbackAfterSec: number;
  secondsRemaining: number;
  aiToken?: string;
  roomId?: string;
  partner?: PartnerInfo;
  greeting?: ChatMessageItem;
  provider?: string;
  model?: string;
  fallbackUsed?: boolean;
  humanMatch?: SessionPayload;
}

interface AiMessageResponse {
  ok: boolean;
  userMessage: ChatMessageItem;
  aiMessage: ChatMessageItem;
  provider: string;
  model: string;
  fallbackUsed: boolean;
}

interface HumanPeekResponse {
  available: boolean;
  waitingCount: number;
  preview?: { countryLabel: string; language: ChatLanguageOption };
}

interface AnonymousChatViewProps {
  language: SupportedLanguage;
  onBackHome: () => void;
}

interface ChatCopy {
  title: string;
  subtitle: string;
  backToSearch: string;
  noAccount: string;
  autoDelete: string;
  realMatch: string;
  preferredLang: string;
  anyLanguage: string;
  startChat: string;
  onlineNow: string;
  waitingLabel: string;
  waitingTitle: string;
  waitingDesc: string;
  cancel: string;
  connected: string;
  connecting: string;
  reconnecting: string;
  partnerReconnecting: string;
  partnerLeft: string;
  youEnded: string;
  nextPartner: string;
  endChat: string;
  block: string;
  report: string;
  leave: string;
  typing: string;
  placeholder: string;
  send: string;
  newChat: string;
  reportTitle: string;
  reportSubtitle: string;
  reportDetails: string;
  alsoBlock: string;
  submitReport: string;
  networkNoteRealtime: string;
  networkNoteSync: string;
  networkNoteFallback: string;
  emptyRoomHint: string;
  youLabel: string;
  matchedBanner: string;
  blockedNotice: string;
  aiBadge: string;
  aiPartnerConnected: string;
  aiMatchedBanner: string;
  aiTyping: string;
  countdownHint: string;
  aiJoining: string;
  humanFoundTitle: string;
  humanFoundSub: string;
  switchToHuman: string;
  stayWithAi: string;
  switchConfirmTitle: string;
  switchConfirmDesc: string;
  switchConfirmBtn: string;
  offlineLabel: string;
  connectionLostBanner: string;
  msgSending: string;
  msgSent: string;
  msgFailedRetry: string;
  aiUnavailableNotice: string;
  aiBackgroundSearching: string;
}

const CHAT_COPY: Record<SupportedLanguage, ChatCopy> = {
  en: {
    title: "Anonymous Global Chat",
    subtitle: "Talk directly with a real person anywhere in the world — no account, login, or profile required.",
    backToSearch: "Back to Search",
    noAccount: "No Account Required",
    autoDelete: "Auto-Deleted After Chat",
    realMatch: "Real-Time Global Match",
    preferredLang: "Preferred Language",
    anyLanguage: "Any Language",
    startChat: "Start Chat",
    onlineNow: "Online now",
    waitingLabel: "In queue",
    waitingTitle: "Finding a real partner worldwide...",
    waitingDesc: "No bots or simulated replies. As soon as another real person joins, you will connect automatically.",
    cancel: "Cancel",
    connected: "Connected",
    connecting: "Connecting...",
    reconnecting: "Reconnecting...",
    partnerReconnecting: "Partner reconnecting...",
    partnerLeft: "Your partner disconnected or moved to another chat.",
    youEnded: "Chat ended. All messages were cleared immediately.",
    nextPartner: "Next Partner",
    endChat: "End Chat",
    block: "Block",
    report: "Report",
    leave: "Leave",
    typing: "is typing...",
    placeholder: "Type a message...",
    send: "Send",
    newChat: "Find New Partner",
    reportTitle: "Report Anonymous User",
    reportSubtitle: "Reports are anonymous and contain no personal identity.",
    reportDetails: "Optional note (what happened?)",
    alsoBlock: "Also block this user and end the chat",
    submitReport: "Submit Report",
    networkNoteRealtime: "Live global Realtime network",
    networkNoteSync: "Live synced global queue",
    networkNoteFallback: "Temporary sync mode (configure Supabase for global scale)",
    emptyRoomHint: "Say hello! Keep conversations respectful and never share private info.",
    youLabel: "You",
    matchedBanner: "You are now connected with a real person. Messages clear automatically when the chat ends.",
    blockedNotice: "User blocked for 24 hours. You will not be matched with them again.",
    aiBadge: "AI",
    aiPartnerConnected: "AI Partner Connected",
    aiMatchedBanner: "You are chatting with Iqraful AI Chat Partner (AI assistant — not a real human). We will alert you if a real person becomes available.",
    aiTyping: "is typing...",
    countdownHint: "Searching for a real human first. If no one joins in {s}s, Iqraful AI Chat Partner will step in.",
    aiJoining: "No human found yet — connecting Iqraful AI Chat Partner...",
    humanFoundTitle: "Human Partner Found!",
    humanFoundSub: "A real person from {c} is ready to chat right now.",
    switchToHuman: "Switch to Human Chat",
    stayWithAi: "Stay with AI",
    switchConfirmTitle: "Switch to Human Chat?",
    switchConfirmDesc: "Your current AI conversation will end and clear immediately, and we will connect you with the real person.",
    switchConfirmBtn: "Yes, Switch Now",
    offlineLabel: "Offline",
    connectionLostBanner: "Connection lost. Trying to reconnect automatically...",
    msgSending: "Sending...",
    msgSent: "Sent",
    msgFailedRetry: "Failed · Retry",
    aiUnavailableNotice: "Iqraful AI Chat Partner is temporarily unavailable. Still searching for a real human...",
    aiBackgroundSearching: "Checking for real humans in the background",
  },
  bn: {
    title: "অ্যানোনিমাস গ্লোবাল চ্যাট",
    subtitle: "কোনো অ্যাকাউন্ট, লগইন বা প্রোফাইল ছাড়াই পৃথিবীর যেকোনো প্রান্তের একজন বাস্তব মানুষের সাথে সরাসরি কথা বলুন। মানুষ না পেলে স্বচ্ছভাবে পরিচিত Iqraful AI Chat Partner যুক্ত হবে।",
    backToSearch: "সার্চে ফিরুন",
    noAccount: "কোনো অ্যাকাউন্ট লাগবে না",
    autoDelete: "চ্যাট শেষে স্বয়ংক্রিয় ডিলিট",
    realMatch: "হিউম্যান ফার্স্ট · AI ব্যাকআপ",
    preferredLang: "পছন্দের ভাষা",
    anyLanguage: "যেকোনো ভাষা",
    startChat: "চ্যাট শুরু করুন",
    onlineNow: "এখন অনলাইনে",
    waitingLabel: "অপেক্ষায়",
    waitingTitle: "বিশ্বজুড়ে একজন বাস্তব পার্টনার খোঁজা হচ্ছে...",
    waitingDesc: "প্রথমে বাস্তব মানুষের সাথে সংযোগের চেষ্টা চলছে। অন্য কেউ যুক্ত হলেই সরাসরি কানেক্ট হয়ে যাবেন।",
    cancel: "বাতিল করুন",
    connected: "সংযুক্ত",
    connecting: "সংযোগ হচ্ছে...",
    reconnecting: "পুনরায় সংযোগ হচ্ছে...",
    partnerReconnecting: "পার্টনার পুনরায় সংযোগ হচ্ছে...",
    partnerLeft: "আপনার পার্টনার চ্যাট ছেড়ে গেছেন বা সংযোগ বিচ্ছিন্ন হয়েছে।",
    youEnded: "চ্যাট শেষ হয়েছে। সব মেসেজ তাৎক্ষণিকভাবে মুছে ফেলা হয়েছে।",
    nextPartner: "নতুন পার্টনার",
    endChat: "চ্যাট শেষ",
    block: "ব্লক",
    report: "রিপোর্ট",
    leave: "বের হন",
    typing: "লিখছেন...",
    placeholder: "আপনার মেসেজ লিখুন...",
    send: "পাঠান",
    newChat: "আরেকজন পার্টনার খুঁজুন",
    reportTitle: "ব্যবহারকারীর বিরুদ্ধে রিপোর্ট করুন",
    reportSubtitle: "রিপোর্ট সম্পূর্ণ গোপনীয় — কোনো ব্যক্তিগত তথ্য সংরক্ষণ হয় না।",
    reportDetails: "ঐচ্ছিক মন্তব্য (কী ঘটেছে?)",
    alsoBlock: "এই ব্যবহারকারীকে ব্লক করে চ্যাট শেষ করুন",
    submitReport: "রিপোর্ট পাঠান",
    networkNoteRealtime: "লাইভ গ্লোবাল রিয়েলটাইম নেটওয়ার্ক",
    networkNoteSync: "লাইভ সিঙ্কড গ্লোবাল কিউ",
    networkNoteFallback: "অস্থায়ী সিঙ্ক মোড (গ্লোবাল স্কেলের জন্য Supabase সেট করুন)",
    emptyRoomHint: "হ্যালো বলুন! ভদ্রভাবে কথা বলুন এবং ব্যক্তিগত তথ্য শেয়ার করবেন না।",
    youLabel: "আপনি",
    matchedBanner: "আপনি একজন বাস্তব মানুষের সাথে যুক্ত হয়েছেন। চ্যাট শেষ হলেই মেসেজ মুছে যাবে।",
    blockedNotice: "ব্যবহারকারীকে ২৪ ঘণ্টার জন্য ব্লক করা হয়েছে।",
    aiBadge: "AI",
    aiPartnerConnected: "AI পার্টনার সংযুক্ত",
    aiMatchedBanner: "আপনি এখন Iqraful AI Chat Partner-এর সাথে কথা বলছেন (AI সহকারী — বাস্তব মানুষ নয়)। কোনো বাস্তব মানুষ পাওয়া গেলে আমরা আপনাকে জানাব।",
    aiTyping: "লিখছে...",
    countdownHint: "প্রথমে বাস্তব মানুষ খোঁজা হচ্ছে। {s} সেকেন্ডের মধ্যে কাউকে না পেলে Iqraful AI Chat Partner যুক্ত হবে।",
    aiJoining: "এখনো বাস্তব মানুষ পাওয়া যায়নি — Iqraful AI Chat Partner যুক্ত হচ্ছে...",
    humanFoundTitle: "বাস্তব পার্টনার পাওয়া গেছে!",
    humanFoundSub: "{c} থেকে একজন বাস্তব মানুষ এই মুহূর্তে কথা বলতে প্রস্তুত।",
    switchToHuman: "Human Chat-এ যান",
    stayWithAi: "AI-এর সাথে থাকুন",
    switchConfirmTitle: "Human Chat-এ পরিবর্তন করবেন?",
    switchConfirmDesc: "আপনার চলমান AI কথোপকথনটি সঙ্গে সঙ্গে শেষ ও মুছে যাবে, এবং আপনাকে বাস্তব মানুষটির সাথে যুক্ত করা হবে।",
    switchConfirmBtn: "হ্যাঁ, পরিবর্তন করুন",
    offlineLabel: "অফলাইন",
    connectionLostBanner: "ইন্টারনেট সংযোগ বিচ্ছিন্ন হয়েছে। স্বয়ংক্রিয়ভাবে পুনরায় সংযোগের চেষ্টা চলছে...",
    msgSending: "পাঠানো হচ্ছে...",
    msgSent: "পাঠানো হয়েছে",
    msgFailedRetry: "ব্যর্থ · আবার চেষ্টা",
    aiUnavailableNotice: "Iqraful AI Chat Partner এই মুহূর্তে সাড়া দিতে পারছে না। বাস্তব মানুষ খোঁজা অব্যাহত আছে...",
    aiBackgroundSearching: "ব্যাকগ্রাউন্ডে বাস্তব মানুষ খোঁজা হচ্ছে",
  },
  ar: {
    title: "الدردشة العالمية المجهولة",
    subtitle: "تحدث مباشرة مع شخص حقيقي حول العالم، وإن لم يتوفر شخص الآن سينضم شريك Iqraful AI بشفافية.",
    backToSearch: "العودة للبحث",
    noAccount: "بدون حساب",
    autoDelete: "حذف تلقائي بعد المحادثة",
    realMatch: "بشر أولاً · AI احتياطي",
    preferredLang: "اللغة المفضلة",
    anyLanguage: "أي لغة",
    startChat: "ابدأ الدردشة",
    onlineNow: "متصل الآن",
    waitingLabel: "في الانتظار",
    waitingTitle: "جارٍ البحث عن شريك حقيقي حول العالم...",
    waitingDesc: "نبحث أولاً عن شخص حقيقي. ستتصل تلقائياً فور انضمام أحد.",
    cancel: "إلغاء",
    connected: "متصل",
    connecting: "جارٍ الاتصال...",
    reconnecting: "إعادة الاتصال...",
    partnerReconnecting: "الشريك يعيد الاتصال...",
    partnerLeft: "غادر الشريك المحادثة أو انقطع الاتصال.",
    youEnded: "انتهت المحادثة وتم مسح الرسائل تلقائياً.",
    nextPartner: "شريك جديد",
    endChat: "إنهاء",
    block: "حظر",
    report: "إبلاغ",
    leave: "مغادرة",
    typing: "يكتب الآن...",
    placeholder: "اكتب رسالتك...",
    send: "إرسال",
    newChat: "ابحث عن شريك جديد",
    reportTitle: "الإبلاغ عن مستخدم مجهول",
    reportSubtitle: "البلاغات مجهولة الهوية تماماً.",
    reportDetails: "ملاحظة اختيارية",
    alsoBlock: "حظر هذا المستخدم وإنهاء الدردشة أيضاً",
    submitReport: "إرسال البلاغ",
    networkNoteRealtime: "شبكة البث المباشر العالمية",
    networkNoteSync: "طابور عالمي متزامن",
    networkNoteFallback: "وضع المزامنة المؤقت",
    emptyRoomHint: "ابدأ بالتحية ولا تشارك معلوماتك الشخصية.",
    youLabel: "أنت",
    matchedBanner: "أنت الآن متصل بشخص حقيقي. يتم مسح الرسائل عند إنهاء الدردشة.",
    blockedNotice: "تم حظر المستخدم لمدة 24 ساعة.",
    aiBadge: "AI",
    aiPartnerConnected: "شريك AI متصل",
    aiMatchedBanner: "أنت تتحدث الآن مع Iqraful AI Chat Partner (مساعد ذكي وليس إنساناً حقيقياً).",
    aiTyping: "يكتب الآن...",
    countdownHint: "نبحث عن شخص حقيقي أولاً. إن لم ينضم أحد خلال {s} ثانية سينضم شريك Iqraful AI.",
    aiJoining: "جارٍ توصيل Iqraful AI Chat Partner...",
    humanFoundTitle: "تم العثور على شريك حقيقي!",
    humanFoundSub: "شخص حقيقي من {c} مستعد للدردشة الآن.",
    switchToHuman: "الانتقال إلى دردشة حقيقية",
    stayWithAi: "البقاء مع AI",
    switchConfirmTitle: "الانتقال إلى دردشة بشرية؟",
    switchConfirmDesc: "ستنتهي محادثة AI الحالية وتُمسح فوراً للاتصال بالشخص الحقيقي.",
    switchConfirmBtn: "نعم، انتقل الآن",
    offlineLabel: "غير متصل",
    connectionLostBanner: "انقطع الاتصال. جارٍ إعادة المحاولة...",
    msgSending: "جارٍ الإرسال...",
    msgSent: "تم الإرسال",
    msgFailedRetry: "فشل · إعادة المحاولة",
    aiUnavailableNotice: "شريك AI غير متاح مؤقتاً. مستمرون في البحث عن شخص حقيقي...",
    aiBackgroundSearching: "نبحث عن أشخاص حقيقيين في الخلفية",
  },
  hi: {
    title: "एनोनिमस ग्लोबल चैट",
    subtitle: "दुनिया भर के असली व्यक्ति से सीधे बात करें। तुरंत कोई न मिले तो Iqraful AI Chat Partner पारदर्शी रूप से जुड़ जाएगा।",
    backToSearch: "सर्च पर लौटें",
    noAccount: "कोई अकाउंट आवश्यक नहीं",
    autoDelete: "चैट के बाद ऑटो-डिलीट",
    realMatch: "इंसान पहले · AI बैकअप",
    preferredLang: "पसंदीदा भाषा",
    anyLanguage: "कोई भी भाषा",
    startChat: "चैट शुरू करें",
    onlineNow: "अभी ऑनलाइन",
    waitingLabel: "कतार में",
    waitingTitle: "दुनिया भर में किसी असली पार्टनर को खोजा जा रहा है...",
    waitingDesc: "पहले असली इंसान की खोज की जा रही है। जैसे ही कोई जुड़ेगा, आप कनेक्ट हो जाएंगे।",
    cancel: "रद्द करें",
    connected: "कनेक्टेड",
    connecting: "कनेक्ट हो रहा है...",
    reconnecting: "पुनः कनेक्ट हो रहा है...",
    partnerReconnecting: "पार्टनर पुनः कनेक्ट हो रहा है...",
    partnerLeft: "आपका पार्टनर चैट से बाहर चला गया।",
    youEnded: "चैट समाप्त। सभी संदेश तुरंत हटा दिए गए।",
    nextPartner: "नया पार्टनर",
    endChat: "चैट समाप्त",
    block: "ब्लॉक",
    report: "रिपोर्ट",
    leave: "बाहर निकलें",
    typing: "टाइप कर रहे हैं...",
    placeholder: "अपना संदेश लिखें...",
    send: "भेजें",
    newChat: "नया पार्टनर खोजें",
    reportTitle: "उपयोगकर्ता की रिपोर्ट करें",
    reportSubtitle: "रिपोर्ट पूरी तरह गोपनीय रहती है।",
    reportDetails: "वैकल्पिक टिप्पणी",
    alsoBlock: "इस उपयोगकर्ता को ब्लॉक भी करें और चैट समाप्त करें",
    submitReport: "रिपोर्ट भेजें",
    networkNoteRealtime: "लाइव ग्लोबल रियलटाइम नेटवर्क",
    networkNoteSync: "लाइव सिंक्ड ग्लोबल क्यू",
    networkNoteFallback: "अस्थायी सिंक मोड",
    emptyRoomHint: "नमस्ते कहें! सम्मान से बात करें और निजी जानकारी साझा न करें।",
    youLabel: "आप",
    matchedBanner: "आप अब एक असली व्यक्ति से जुड़ चुके हैं। चैट समाप्त होने पर संदेश मिट जाएंगे।",
    blockedNotice: "उपयोगकर्ता को 24 घंटे के लिए ब्लॉक किया गया।",
    aiBadge: "AI",
    aiPartnerConnected: "AI पार्टनर कनेक्टेड",
    aiMatchedBanner: "आप Iqraful AI Chat Partner (AI सहायक — असली इंसान नहीं) से बात कर रहे हैं।",
    aiTyping: "लिख रहा है...",
    countdownHint: "पहले असली इंसान खोजा जा रहा है। {s} सेकंड में कोई न मिलने पर Iqraful AI जुड़ जाएगा।",
    aiJoining: "Iqraful AI Chat Partner से जोड़ा जा रहा है...",
    humanFoundTitle: "असली पार्टनर मिल गया!",
    humanFoundSub: "{c} से एक असली व्यक्ति अभी बात करने के लिए तैयार है।",
    switchToHuman: "Human Chat पर जाएं",
    stayWithAi: "AI के साथ रहें",
    switchConfirmTitle: "असली व्यक्ति से चैट शुरू करें?",
    switchConfirmDesc: "आपकी वर्तमान AI बातचीत तुरंत समाप्त होकर मिट जाएगी।",
    switchConfirmBtn: "हाँ, बदलें",
    offlineLabel: "ऑफ़लाइन",
    connectionLostBanner: "कनेक्शन टूट गया। पुनः जुड़ने की कोशिश जारी है...",
    msgSending: "भेजा जा रहा है...",
    msgSent: "भेजा गया",
    msgFailedRetry: "विफल · फिर प्रयास करें",
    aiUnavailableNotice: "AI पार्टनर अभी अनुपलब्ध है। असली इंसान की खोज जारी है...",
    aiBackgroundSearching: "बैकग्राउंड में असली इंसान खोजे जा रहे हैं",
  },
  ur: {
    title: "گمنام عالمی چیٹ",
    subtitle: "دنیا بھر کے حقیقی شخص سے بات کریں۔ کوئی فوراً نہ ملے تو Iqraful AI Chat Partner شفاف طور پر شامل ہو جائے گا۔",
    backToSearch: "تلاش پر واپس جائیں",
    noAccount: "اکاؤنٹ کی ضرورت نہیں",
    autoDelete: "چیٹ کے بعد خودکار حذف",
    realMatch: "انسان پہلے · AI بیک اپ",
    preferredLang: "پسندیدہ زبان",
    anyLanguage: "کوئی بھی زبان",
    startChat: "چیٹ شروع کریں",
    onlineNow: "ابھی آن لائن",
    waitingLabel: "انتظار میں",
    waitingTitle: "دنیا بھر میں ایک حقیقی ساتھی تلاش کیا جا رہا ہے...",
    waitingDesc: "پہلے حقیقی انسان کو تلاش کیا جا رہا ہے۔ جیسے ہی کوئی شامل ہوگا آپ منسلک ہو جائیں گے۔",
    cancel: "منسوخ کریں",
    connected: "منسلک",
    connecting: "منسلک ہو رہا ہے...",
    reconnecting: "دوبارہ منسلک ہو رہا ہے...",
    partnerReconnecting: "ساتھی دوبارہ منسلک ہو رہا ہے...",
    partnerLeft: "آپ کا ساتھی چیٹ چھوڑ گیا یا رابطہ منقطع ہو گیا۔",
    youEnded: "چیٹ ختم ہو گئی۔ تمام پیغامات فوراً حذف کر دیے گئے۔",
    nextPartner: "نیا ساتھی",
    endChat: "چیٹ ختم",
    block: "بلاک",
    report: "رپورٹ",
    leave: "چھوڑیں",
    typing: "لکھ رہا ہے...",
    placeholder: "اپنا پیغام لکھیں...",
    send: "بھیجیں",
    newChat: "نیا ساتھی تلاش کریں",
    reportTitle: "صارف کی رپورٹ کریں",
    reportSubtitle: "رپورٹ مکمل طور پر گمنام ہے۔",
    reportDetails: "اختیاری وضاحت",
    alsoBlock: "اس صارف کو بلاک بھی کریں اور چیٹ ختم کریں",
    submitReport: "رپورٹ جمع کریں",
    networkNoteRealtime: "لائیو گلوبل ریئل ٹائم نیٹ ورک",
    networkNoteSync: "لائیو سنکڈ گلوبل قطار",
    networkNoteFallback: "عارضی سنک موڈ",
    emptyRoomHint: "سلام کہیں! باادب گفتگو کریں اور ذاتی معلومات شیئر نہ کریں۔",
    youLabel: "آپ",
    matchedBanner: "آپ اب ایک حقیقی شخص سے منسلک ہیں۔ چیٹ ختم ہونے پر پیغامات حذف ہو جائیں گے۔",
    blockedNotice: "صارف کو 24 گھنٹے کے لیے بلاک کر دیا گیا ہے۔",
    aiBadge: "AI",
    aiPartnerConnected: "AI پارٹنر منسلک",
    aiMatchedBanner: "آپ Iqraful AI Chat Partner (AI معاون — حقیقی انسان نہیں) سے بات کر رہے ہیں۔",
    aiTyping: "لکھ رہا ہے...",
    countdownHint: "پہلے حقیقی انسان تلاش کیا جا رہا ہے۔ {s} سیکنڈ میں کوئی نہ ملا تو Iqraful AI شامل ہوگا۔",
    aiJoining: "Iqraful AI Chat Partner سے رابطہ ہو رہا ہے...",
    humanFoundTitle: "حقیقی ساتھی مل گیا!",
    humanFoundSub: "{c} سے ایک حقیقی شخص ابھی بات کرنے کے لیے تیار ہے۔",
    switchToHuman: "Human Chat میں جائیں",
    stayWithAi: "AI کے ساتھ رہیں",
    switchConfirmTitle: "حقیقی انسان سے چیٹ شروع کریں؟",
    switchConfirmDesc: "موجودہ AI گفتگو فوراً ختم اور حذف ہو جائے گی۔",
    switchConfirmBtn: "جی ہاں، تبدیل کریں",
    offlineLabel: "آف لائن",
    connectionLostBanner: "رابطہ منقطع ہو گیا۔ دوبارہ جڑنے کی کوشش جاری ہے...",
    msgSending: "بھیجا جا رہا ہے...",
    msgSent: "بھیج دیا گیا",
    msgFailedRetry: "ناکام · دوبارہ کوشش",
    aiUnavailableNotice: "AI پارٹنر عارضی طور پر دستیاب نہیں۔ حقیقی انسان کی تلاش جاری ہے...",
    aiBackgroundSearching: "پس منظر میں حقیقی انسان تلاش کیے جا رہے ہیں",
  },
};

const LANG_OPTIONS: Array<{ code: ChatLanguageOption; label: string }> = [
  { code: "any", label: "Global (Any)" },
  { code: "en", label: "English" },
  { code: "bn", label: "বাংলা" },
  { code: "ar", label: "العربية" },
  { code: "hi", label: "हिन्दी" },
  { code: "ur", label: "اردو" },
];

const REPORT_REASONS: Array<{ id: ReportReason; label: string }> = [
  { id: "spam", label: "Spam or repeated flooding" },
  { id: "harassment", label: "Harassment or hate speech" },
  { id: "inappropriate", label: "Inappropriate content" },
  { id: "scam", label: "Scam or suspicious links" },
  { id: "other", label: "Other safety concern" },
];

function createUuid(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

function countryCodeToFlag(code: string | null): string | null {
  if (!code || !/^[A-Z]{2}$/.test(code)) return null;
  const base = 127397;
  return String.fromCodePoint(code.charCodeAt(0) + base, code.charCodeAt(1) + base);
}

function formatTime(iso: string): string {
  try {
    return new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  } catch {
    return "";
  }
}

export function AnonymousChatView({ language, onBackHome }: AnonymousChatViewProps) {
  const copy = CHAT_COPY[language] ?? CHAT_COPY.en;
  const copyRef = useRef(copy);
  copyRef.current = copy;

  // Ephemeral session identity strictly in React memory (NEVER localStorage / sessionStorage)
  const sessionTokenRef = useRef<string | null>(null);
  const deviceKeyRef = useRef<string>(createUuid());
  const senderTagRef = useRef<string>("");
  const inboxChannelNameRef = useRef<string | null>(null);
  const roomChannelNameRef = useRef<string | null>(null);

  const supabaseRef = useRef<SupabaseClient | null>(null);
  const inboxChannelRef = useRef<RealtimeChannel | null>(null);
  const roomChannelRef = useRef<RealtimeChannel | null>(null);
  const typingTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isTypingSentRef = useRef(false);
  const partnerHadPresenceRef = useRef(false);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);
  // Ephemeral AI hybrid state strictly in React memory (never localStorage/sessionStorage)
  const aiTokenRef = useRef<string | null>(null);
  const aiAbortRef = useRef<AbortController | null>(null);
  const aiActivatingRef = useRef(false);
  const aiRetryAfterRef = useRef(0);

  const [connState, setConnState] = useState<ConnectionState>("connecting");
  const [chatConfig, setChatConfig] = useState<ChatPublicConfig | null>(null);
  const [phase, setPhase] = useState<ChatUiPhase>("lobby");
  const [preferredLang, setPreferredLang] = useState<ChatLanguageOption>("any");
  const [selfInfo, setSelfInfo] = useState<PartnerInfo | null>(null);
  const [partner, setPartner] = useState<PartnerInfo | null>(null);
  const [partnerReconnecting, setPartnerReconnecting] = useState(false);
  const [partnerTyping, setPartnerTyping] = useState(false);
  const [messages, setMessages] = useState<ChatMessageItem[]>([]);
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [waitSeconds, setWaitSeconds] = useState(0);
  const [aiFallbackSec, setAiFallbackSec] = useState(12);
  const [aiJoining, setAiJoining] = useState(false);
  const [humanAvailable, setHumanAvailable] = useState<{ countryLabel: string; language: ChatLanguageOption } | null>(null);
  const [switchConfirmOpen, setSwitchConfirmOpen] = useState(false);
  const [switchingToHuman, setSwitchingToHuman] = useState(false);
  const [endedReason, setEndedReason] = useState<"ended" | "left" | "blocked" | null>(null);
  const [stats, setStats] = useState<ChatStats>({ onlineCount: 0, waitingCount: 0, activeRooms: 0 });
  const [banner, setBanner] = useState<{ kind: "warning" | "error" | "notice"; text: string } | null>(null);
  const [reportOpen, setReportOpen] = useState(false);
  const [reportReason, setReportReason] = useState<ReportReason>("spam");
  const [reportDetails, setReportDetails] = useState("");
  const [reportAlsoBlock, setReportAlsoBlock] = useState(true);

  const showBanner = useCallback((kind: "warning" | "error" | "notice", text: string) => {
    setBanner({ kind, text });
    if (kind !== "error") {
      setTimeout(() => {
        setBanner((curr) => (curr && curr.text === text ? null : curr));
      }, 5000);
    }
  }, []);

  const chatFetch = useCallback(async <T,>(path: string, init?: RequestInit & { timeoutMs?: number }): Promise<T> => {
    const { timeoutMs, signal: externalSignal, ...fetchInit } = init ?? {};
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      ...((fetchInit.headers as Record<string, string>) ?? {}),
    };
    if (sessionTokenRef.current) {
      headers.Authorization = `Bearer ${sessionTokenRef.current}`;
    }

    const resolvedTimeoutMs =
      typeof timeoutMs === "number" && timeoutMs > 0
        ? timeoutMs
        : path.startsWith("/api/chat/ai/activate") || path.startsWith("/api/chat/ai/message")
          ? 22_000
          : 12_000;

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
      const res = await fetch(path, { ...fetchInit, headers, signal: controller.signal });
      const json = (await res.json().catch(() => ({}))) as T & { error?: string; warning?: string; roomEnded?: boolean };
      if (!res.ok) {
        const err = new Error(json.error || json.warning || `Request failed (${res.status})`) as Error & {
          status?: number;
          warning?: string;
          roomEnded?: boolean;
        };
        err.status = res.status;
        err.warning = json.warning;
        err.roomEnded = json.roomEnded;
        throw err;
      }
      return json;
    } catch (err) {
      if (timedOut) {
        const timeoutErr = new Error("Connection timed out. Please try again.");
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
  }, []);

  const appendMessageUnique = useCallback((msg: ChatMessageItem) => {
    setMessages((prev) => {
      if (prev.some((m) => m.id === msg.id)) return prev;
      return [...prev, msg];
    });
  }, []);

  const teardownRoomChannel = useCallback(() => {
    roomChannelNameRef.current = null;
    partnerHadPresenceRef.current = false;
    if (roomChannelRef.current && supabaseRef.current) {
      void supabaseRef.current.removeChannel(roomChannelRef.current);
      roomChannelRef.current = null;
    }
  }, []);

  const teardownAllChannels = useCallback(() => {
    teardownRoomChannel();
    inboxChannelNameRef.current = null;
    if (inboxChannelRef.current && supabaseRef.current) {
      void supabaseRef.current.removeChannel(inboxChannelRef.current);
      inboxChannelRef.current = null;
    }
  }, [teardownRoomChannel]);

  const subscribeToRoom = useCallback(
    (channelName: string, mySenderTag: string) => {
      const client = supabaseRef.current;
      if (!client || !channelName) return;
      if (roomChannelNameRef.current === channelName && roomChannelRef.current) return;

      teardownRoomChannel();
      roomChannelNameRef.current = channelName;
      senderTagRef.current = mySenderTag;
      partnerHadPresenceRef.current = false;

      const channel = client.channel(channelName, {
        config: {
          broadcast: { self: false, ack: false },
          presence: { key: mySenderTag || createUuid() },
        },
      });

      channel
        .on("broadcast", { event: "message:new" }, ({ payload }) => {
          const data = payload as { id?: string; senderTag?: string; content?: string; createdAt?: string };
          if (!data?.id || !data.content) return;
          if (mySenderTag && data.senderTag === mySenderTag) return;
          setPartnerTyping(false);
          appendMessageUnique({
            id: data.id,
            sender: "partner",
            content: data.content,
            createdAt: data.createdAt || new Date().toISOString(),
          });
        })
        .on("broadcast", { event: "partner:typing" }, ({ payload }) => {
          const data = payload as { senderTag?: string; isTyping?: boolean };
          if (mySenderTag && data?.senderTag === mySenderTag) return;
          setPartnerTyping(Boolean(data?.isTyping));
        })
        .on("broadcast", { event: "partner:left" }, ({ payload }) => {
          const data = payload as { senderTag?: string; reason?: string };
          if (mySenderTag && data?.senderTag === mySenderTag) return;
          teardownRoomChannel();
          setPartnerTyping(false);
          setPartnerReconnecting(false);
          setMessages([]);
          setEndedReason(data?.reason === "blocked" ? "blocked" : "left");
          setPhase("ended");
        })
        .on("presence", { event: "sync" }, () => {
          const state = channel.presenceState();
          const activeKeys = Object.keys(state);
          const hasPartner = activeKeys.some((k) => k !== mySenderTag);
          if (hasPartner) {
            partnerHadPresenceRef.current = true;
            setPartnerReconnecting(false);
          } else if (partnerHadPresenceRef.current) {
            setPartnerReconnecting(true);
          }
        })
        .subscribe((status) => {
          if (status === "SUBSCRIBED") {
            setConnState("connected");
            void channel.track({ onlineAt: new Date().toISOString() });
          } else if (status === "CHANNEL_ERROR" || status === "TIMED_OUT") {
            setConnState("reconnecting");
          }
        });

      roomChannelRef.current = channel;
    },
    [appendMessageUnique, teardownRoomChannel]
  );

  const cancelInFlightAi = useCallback(() => {
    if (aiAbortRef.current) {
      aiAbortRef.current.abort();
      aiAbortRef.current = null;
    }
    setAiJoining(false);
    aiActivatingRef.current = false;
  }, []);

  const endAiSessionSilently = useCallback(() => {
    const token = aiTokenRef.current;
    cancelInFlightAi();
    aiTokenRef.current = null;
    setHumanAvailable(null);
    setSwitchConfirmOpen(false);
    if (token && sessionTokenRef.current) {
      void chatFetch("/api/chat/ai/end", {
        method: "POST",
        body: JSON.stringify({ aiToken: token }),
      }).catch(() => null);
    }
  }, [cancelInFlightAi, chatFetch]);

  const applyMatchedState = useCallback(
    (payload: {
      partner: PartnerInfo;
      channelName: string | null;
      senderTag?: string;
      messages?: ChatMessageItem[];
    }) => {
      // Human match ALWAYS supersedes any AI session
      endAiSessionSilently();
      setPartner({ ...payload.partner, partnerType: payload.partner.partnerType ?? "human" });
      setPartnerReconnecting(false);
      setPartnerTyping(false);
      setEndedReason(null);
      setPhase("matched");

      const sysMsg: ChatMessageItem = {
        id: `sys-match-${payload.channelName || createUuid()}`,
        sender: "system",
        content: copyRef.current.matchedBanner,
        createdAt: new Date().toISOString(),
      };
      if (Array.isArray(payload.messages) && payload.messages.length > 0) {
        setMessages((prev) => {
          const map = new Map<string, ChatMessageItem>();
          map.set(sysMsg.id, sysMsg);
          for (const m of prev) if (m.sender !== "system") map.set(m.id, m);
          for (const m of payload.messages!) map.set(m.id, m);
          return Array.from(map.values()).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
        });
      } else {
        setMessages([sysMsg]);
      }

      if (payload.channelName) {
        senderTagRef.current = payload.senderTag || "";
        subscribeToRoom(payload.channelName, payload.senderTag || "");
      }
    },
    [endAiSessionSilently, subscribeToRoom]
  );

  const applyAiMatchedState = useCallback(
    (res: AiActivateResponse) => {
      if (!res.aiToken || !res.partner) return;
      teardownRoomChannel();
      aiTokenRef.current = res.aiToken;
      setAiJoining(false);
      setHumanAvailable(null);
      setSwitchConfirmOpen(false);
      setPartner({ ...res.partner, partnerType: "ai" });
      setPartnerReconnecting(false);
      setPartnerTyping(false);
      setEndedReason(null);
      setPhase("matched");

      const sysMsg: ChatMessageItem = {
        id: `sys-ai-${res.roomId || createUuid()}`,
        sender: "system",
        content: copyRef.current.aiMatchedBanner,
        createdAt: new Date().toISOString(),
        partnerType: "ai",
      };
      const initial: ChatMessageItem[] = [sysMsg];
      if (res.greeting) {
        initial.push({ ...res.greeting, partnerType: "ai" });
      }
      setMessages(initial);
    },
    [teardownRoomChannel]
  );

  const subscribeToInbox = useCallback(
    (inboxChannel: string) => {
      const client = supabaseRef.current;
      if (!client || !inboxChannel) return;
      if (inboxChannelNameRef.current === inboxChannel && inboxChannelRef.current) return;

      if (inboxChannelRef.current) {
        void client.removeChannel(inboxChannelRef.current);
      }
      inboxChannelNameRef.current = inboxChannel;

      const ch = client.channel(inboxChannel, {
        config: { broadcast: { self: false, ack: false } },
      });

      ch.on("broadcast", { event: "chat:matched" }, async () => {
        // Reconcile authoritatively via server so we get our verified senderTag & room state
        try {
          const synced = await chatFetch<SessionPayload>("/api/chat/sync");
          if (synced.stats) setStats(synced.stats);
          if (synced.status === "matched" && synced.partner) {
            applyMatchedState({
              partner: synced.partner,
              channelName: synced.channelName,
              senderTag: synced.senderTag,
              messages: synced.messages,
            });
          }
        } catch {
          // Next waiting poll reconciles automatically
        }
      }).subscribe((status) => {
        if (status === "SUBSCRIBED") setConnState("connected");
      });

      inboxChannelRef.current = ch;
    },
    [applyMatchedState, chatFetch]
  );

  const ensureSession = useCallback(
    async (langChoice: ChatLanguageOption) => {
      const session = await chatFetch<SessionPayload>("/api/chat/session", {
        method: "POST",
        body: JSON.stringify({
          sessionToken: sessionTokenRef.current ?? undefined,
          deviceKey: deviceKeyRef.current,
          preferredLanguage: langChoice,
        }),
      });
      if (session.sessionToken) sessionTokenRef.current = session.sessionToken;
      if (session.self) setSelfInfo(session.self);
      if (session.stats) setStats(session.stats);
      if (session.inboxChannel && supabaseRef.current) {
        subscribeToInbox(session.inboxChannel);
      }
      if (session.status === "matched" && session.partner) {
        applyMatchedState({
          partner: session.partner,
          channelName: session.channelName,
          senderTag: session.senderTag,
          messages: session.messages,
        });
      }
      return session;
    },
    [applyMatchedState, chatFetch, subscribeToInbox]
  );

  // Boot: load public config -> init Supabase Realtime client -> create anonymous session
  useEffect(() => {
    let active = true;

    (async () => {
      try {
        setConnState("connecting");
        const cfg = await chatFetch<ChatPublicConfig>("/api/chat/config");
        if (!active) return;
        setChatConfig(cfg);

        if (cfg.realtimeEnabled && cfg.supabaseUrl && cfg.supabaseAnonKey) {
          supabaseRef.current = createClient(cfg.supabaseUrl, cfg.supabaseAnonKey, {
            auth: { persistSession: false, autoRefreshToken: false },
            realtime: { params: { eventsPerSecond: 10 } },
          });
        }

        await ensureSession("any");
        if (active) setConnState("connected");
      } catch (err) {
        if (!active) return;
        setConnState("disconnected");
        showBanner("error", (err as Error).message || "Unable to connect to Anonymous Chat.");
      }
    })();

    const onPageHide = () => {
      if (sessionTokenRef.current && typeof navigator.sendBeacon === "function") {
        navigator.sendBeacon(
          "/api/chat/leave",
          new Blob([JSON.stringify({ sessionToken: sessionTokenRef.current })], { type: "text/plain" })
        );
      }
    };
    window.addEventListener("pagehide", onPageHide);

    return () => {
      active = false;
      window.removeEventListener("pagehide", onPageHide);
      if (typingTimeoutRef.current) clearTimeout(typingTimeoutRef.current);
      cancelInFlightAi();
      teardownAllChannels();
      if (supabaseRef.current) {
        void supabaseRef.current.removeAllChannels();
        supabaseRef.current = null;
      }
      if (sessionTokenRef.current && typeof navigator.sendBeacon === "function") {
        navigator.sendBeacon(
          "/api/chat/leave",
          new Blob([JSON.stringify({ sessionToken: sessionTokenRef.current })], { type: "text/plain" })
        );
      }
    };
  }, [cancelInFlightAi, chatFetch, ensureSession, showBanner, teardownAllChannels]);

  // Heartbeat every 20s to keep session alive, refresh live counts & recover dropped events (paused while tab is hidden)
  useEffect(() => {
    const runHeartbeat = async () => {
      if (!sessionTokenRef.current || document.hidden) return;
      try {
        const res = await chatFetch<SessionPayload>("/api/chat/heartbeat", {
          method: "POST",
          body: JSON.stringify({}),
        });
        if (res.stats) setStats(res.stats);
        setConnState("connected");

        if (phase === "waiting" && res.status === "matched" && res.partner) {
          applyMatchedState({
            partner: res.partner,
            channelName: res.channelName,
            senderTag: res.senderTag,
            messages: res.messages,
          });
        } else if (phase === "matched" && partner?.partnerType !== "ai" && res.status !== "matched") {
          teardownRoomChannel();
          setPartnerTyping(false);
          setPartnerReconnecting(false);
          setMessages([]);
          setEndedReason("left");
          setPhase("ended");
        } else if (phase === "matched" && partner?.partnerType !== "ai" && res.messages?.length) {
          for (const m of res.messages) appendMessageUnique(m);
        }
      } catch {
        setConnState("reconnecting");
      }
    };

    const timer = setInterval(() => {
      void runHeartbeat();
    }, 20_000);
    const onVisibilityChange = () => {
      if (!document.hidden && (phase === "waiting" || phase === "matched")) {
        void runHeartbeat();
      }
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [appendMessageUnique, applyMatchedState, chatFetch, partner?.partnerType, phase, teardownRoomChannel]);

  // Browser online/offline reconnect handling
  useEffect(() => {
    const onOffline = () => {
      setConnState("reconnecting");
    };
    const onOnline = async () => {
      setConnState("reconnecting");
      if (!sessionTokenRef.current) return;
      try {
        const res = await chatFetch<SessionPayload>("/api/chat/sync");
        if (res.stats) setStats(res.stats);
        setConnState("connected");
        if (res.status === "matched" && res.partner) {
          applyMatchedState({
            partner: res.partner,
            channelName: res.channelName,
            senderTag: res.senderTag,
            messages: res.messages,
          });
        } else if (res.status === "waiting") {
          if (typeof res.secondsWaiting === "number") setWaitSeconds(res.secondsWaiting);
          if (typeof res.aiFallbackAfterSec === "number") setAiFallbackSec(res.aiFallbackAfterSec);
        }
      } catch {
        setConnState("disconnected");
      }
    };
    window.addEventListener("offline", onOffline);
    window.addEventListener("online", onOnline);
    return () => {
      window.removeEventListener("offline", onOffline);
      window.removeEventListener("online", onOnline);
    };
  }, [applyMatchedState, chatFetch]);

  // Waiting safety poll + server-authoritative countdown -> automatic AI partner activation
  useEffect(() => {
    if (phase !== "waiting") return;
    let active = true;

    const tryActivateAi = async () => {
      if (!active || !sessionTokenRef.current || aiActivatingRef.current) return;
      if (Date.now() < aiRetryAfterRef.current) return;
      aiActivatingRef.current = true;
      setAiJoining(true);
      try {
        const aiRes = await chatFetch<AiActivateResponse>("/api/chat/ai/activate", {
          method: "POST",
          body: JSON.stringify({ preferredLanguage: preferredLang }),
        });
        if (!active) return;
        if (aiRes.status === "matched_human" && aiRes.humanMatch?.partner) {
          applyMatchedState({
            partner: aiRes.humanMatch.partner,
            channelName: aiRes.humanMatch.channelName,
            senderTag: aiRes.humanMatch.senderTag,
            messages: aiRes.humanMatch.messages,
          });
          return;
        }
        if (aiRes.activated && aiRes.status === "matched_ai" && aiRes.aiToken) {
          applyAiMatchedState(aiRes);
          return;
        }
        if (aiRes.status === "waiting" && aiRes.secondsRemaining > 0) {
          setWaitSeconds(Math.max(0, aiRes.aiFallbackAfterSec - aiRes.secondsRemaining));
        }
      } catch {
        if (!active) return;
        // Never invent a fake AI message — keep searching for a real human and retry after 15s
        aiRetryAfterRef.current = Date.now() + 15_000;
        showBanner("warning", copy.aiUnavailableNotice);
      } finally {
        if (active) setAiJoining(false);
        aiActivatingRef.current = false;
      }
    };

    const secTimer = setInterval(() => {
      setWaitSeconds((prev) => {
        const next = prev + 1;
        if (next >= aiFallbackSec) {
          void tryActivateAi();
        }
        return next;
      });
    }, 1000);

    const pollTimer = setInterval(async () => {
      if (!sessionTokenRef.current || document.hidden) return;
      try {
        const res = await chatFetch<SessionPayload>("/api/chat/sync");
        if (!active) return;
        if (res.stats) setStats(res.stats);
        if (typeof res.aiFallbackAfterSec === "number") setAiFallbackSec(res.aiFallbackAfterSec);
        if (res.status === "matched" && res.partner) {
          applyMatchedState({
            partner: res.partner,
            channelName: res.channelName,
            senderTag: res.senderTag,
            messages: res.messages,
          });
          return;
        }
        if (typeof res.secondsWaiting === "number") {
          setWaitSeconds(res.secondsWaiting);
          if (res.secondsWaiting >= (res.aiFallbackAfterSec ?? aiFallbackSec)) {
            void tryActivateAi();
          }
        }
      } catch {
        // Ignore transient poll errors
      }
    }, 3500);

    return () => {
      active = false;
      clearInterval(secTimer);
      clearInterval(pollTimer);
    };
  }, [aiFallbackSec, applyAiMatchedState, applyMatchedState, chatFetch, copy.aiUnavailableNotice, phase, preferredLang, showBanner]);

  // Background read-only human match check while chatting with AI Partner
  useEffect(() => {
    if (phase !== "matched" || partner?.partnerType !== "ai") return;
    let active = true;
    const checkHuman = async () => {
      if (!sessionTokenRef.current || document.hidden) return;
      try {
        const res = await chatFetch<HumanPeekResponse>("/api/chat/ai/check-human", {
          method: "POST",
          body: JSON.stringify({ preferredLanguage: preferredLang }),
        });
        if (!active) return;
        if (res.available && res.preview) {
          setHumanAvailable(res.preview);
        } else {
          setHumanAvailable(null);
        }
      } catch {
        // Ignore transient peek errors
      }
    };
    const timer = setInterval(() => void checkHuman(), 7000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [chatFetch, partner?.partnerType, phase, preferredLang]);

  // HTTP sync fallback ONLY for human chats when Realtime Broadcast is unavailable
  useEffect(() => {
    if (phase !== "matched" || partner?.partnerType === "ai" || chatConfig?.realtimeEnabled) return;
    const pollTimer = setInterval(async () => {
      if (!sessionTokenRef.current || document.hidden) return;
      try {
        const res = await chatFetch<SessionPayload>("/api/chat/sync");
        if (res.stats) setStats(res.stats);
        if (res.status !== "matched") {
          setMessages([]);
          setEndedReason("left");
          setPhase("ended");
          return;
        }
        if (Array.isArray(res.messages)) {
          for (const m of res.messages) appendMessageUnique(m);
        }
      } catch {
        // Ignore transient sync error
      }
    }, 2500);
    return () => clearInterval(pollTimer);
  }, [appendMessageUnique, chatConfig?.realtimeEnabled, chatFetch, partner?.partnerType, phase]);

  // Auto-scroll messages
  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, partnerTyping]);

  const handleStartChat = async () => {
    setBanner(null);
    setEndedReason(null);
    setMessages([]);
    setWaitSeconds(0);
    setAiJoining(false);
    aiRetryAfterRef.current = 0;
    endAiSessionSilently();
    try {
      if (!sessionTokenRef.current) {
        await ensureSession(preferredLang);
      }
      const res = await chatFetch<SessionPayload>("/api/chat/queue/join", {
        method: "POST",
        body: JSON.stringify({ preferredLanguage: preferredLang }),
      });
      if (res.stats) setStats(res.stats);
      if (typeof res.aiFallbackAfterSec === "number") setAiFallbackSec(res.aiFallbackAfterSec);
      if (typeof res.secondsWaiting === "number") setWaitSeconds(res.secondsWaiting);
      if (res.status === "matched" && res.partner) {
        applyMatchedState({
          partner: res.partner,
          channelName: res.channelName,
          senderTag: res.senderTag,
          messages: res.messages,
        });
      } else {
        setPhase("waiting");
      }
    } catch (err) {
      const e = err as Error & { status?: number };
      if (e.status === 401) {
        sessionTokenRef.current = null;
        await ensureSession(preferredLang).catch(() => null);
      }
      showBanner("error", e.message || "Unable to join matchmaking queue.");
    }
  };

  const handleCancelWait = async () => {
    cancelInFlightAi();
    setPhase("lobby");
    setWaitSeconds(0);
    try {
      const res = await chatFetch<{ stats?: ChatStats }>("/api/chat/queue/cancel", {
        method: "POST",
        body: JSON.stringify({}),
      });
      if (res.stats) setStats(res.stats);
    } catch {
      // Ignore
    }
  };

  const sendMessageWithId = async (content: string, msgId: string, isRetry = false) => {
    if (!content || phase !== "matched") return;
    const isAi = partner?.partnerType === "ai" && Boolean(aiTokenRef.current);

    if (!isRetry) {
      setDraft("");
      appendMessageUnique({
        id: msgId,
        sender: "self",
        content,
        createdAt: new Date().toISOString(),
        delivery: "sending",
      });
    } else {
      setMessages((prev) =>
        prev.map((m) => (m.id === msgId ? { ...m, delivery: "sending" } : m))
      );
    }

    setSending(true);
    try {
      if (isAi) {
        const controller = new AbortController();
        aiAbortRef.current = controller;
        setPartnerTyping(true);
        const history = messages
          .filter((m) => (m.sender === "self" || m.sender === "partner") && m.id !== msgId && m.delivery !== "failed")
          .slice(-14)
          .map((m) => ({
            role: (m.sender === "self" ? "user" : "assistant") as "user" | "assistant",
            content: m.content,
          }));
        const res = await chatFetch<AiMessageResponse>("/api/chat/ai/message", {
          method: "POST",
          body: JSON.stringify({
            aiToken: aiTokenRef.current,
            content,
            clientMsgId: msgId,
            history,
          }),
          signal: controller.signal,
        });
        setMessages((prev) =>
          prev.map((m) => (m.id === msgId ? { ...m, delivery: "sent" } : m))
        );
        if (res.aiMessage) {
          appendMessageUnique({ ...res.aiMessage, partnerType: "ai" });
        }
      } else {
        const res = await chatFetch<{ ok: boolean; message: ChatMessageItem }>("/api/chat/message", {
          method: "POST",
          body: JSON.stringify({ content, clientMsgId: msgId }),
        });
        setMessages((prev) =>
          prev.map((m) =>
            m.id === msgId
              ? { ...(res.message || m), delivery: "sent" }
              : m
          )
        );
        if (isTypingSentRef.current) {
          isTypingSentRef.current = false;
          void chatFetch("/api/chat/typing", { method: "POST", body: JSON.stringify({ isTyping: false }) }).catch(() => null);
        }
      }
    } catch (err) {
      if (err instanceof Error && err.name === "AbortError") return;
      const e = err as Error & { warning?: string; roomEnded?: boolean; switchedToHuman?: boolean };
      if (e.warning) {
        setMessages((prev) => prev.filter((m) => m.id !== msgId));
        showBanner("warning", e.warning);
      } else if (e.roomEnded) {
        endAiSessionSilently();
        teardownRoomChannel();
        setMessages([]);
        setEndedReason("left");
        setPhase("ended");
      } else {
        setMessages((prev) =>
          prev.map((m) => (m.id === msgId ? { ...m, delivery: "failed" } : m))
        );
        showBanner("error", e.message || "Unable to send message right now.");
      }
    } finally {
      if (isAi) {
        setPartnerTyping(false);
        aiAbortRef.current = null;
      }
      setSending(false);
    }
  };

  const handleSendMessage = async (e: React.FormEvent) => {
    e.preventDefault();
    const content = draft.trim();
    if (!content || phase !== "matched" || sending) return;
    await sendMessageWithId(content, createUuid(), false);
  };

  const handleDraftChange = (value: string) => {
    setDraft(value);
    if (phase !== "matched" || partner?.partnerType === "ai" || !chatConfig?.realtimeEnabled) return;
    if (value.trim() && !isTypingSentRef.current) {
      isTypingSentRef.current = true;
      void chatFetch("/api/chat/typing", { method: "POST", body: JSON.stringify({ isTyping: true }) }).catch(() => null);
    }
    if (typingTimeoutRef.current) clearTimeout(typingTimeoutRef.current);
    typingTimeoutRef.current = setTimeout(() => {
      if (isTypingSentRef.current) {
        isTypingSentRef.current = false;
        void chatFetch("/api/chat/typing", { method: "POST", body: JSON.stringify({ isTyping: false }) }).catch(() => null);
      }
    }, 1500);
  };

  const handleEndChat = async () => {
    const wasAi = partner?.partnerType === "ai";
    endAiSessionSilently();
    teardownRoomChannel();
    setMessages([]);
    setDraft("");
    setPartnerTyping(false);
    setPartnerReconnecting(false);
    setEndedReason("ended");
    setPhase("ended");
    if (!wasAi) {
      await chatFetch("/api/chat/end", { method: "POST", body: JSON.stringify({}) }).catch(() => null);
    }
  };

  const handleConfirmSwitchToHuman = async () => {
    const aiToken = aiTokenRef.current ?? undefined;
    setSwitchingToHuman(true);
    setSwitchConfirmOpen(false);
    cancelInFlightAi();
    aiTokenRef.current = null;
    setHumanAvailable(null);
    setPartnerTyping(false);
    setMessages([]);
    setDraft("");
    setWaitSeconds(0);
    aiRetryAfterRef.current = 0;

    try {
      const res = await chatFetch<SessionPayload>("/api/chat/ai/switch-human", {
        method: "POST",
        body: JSON.stringify({ aiToken, preferredLanguage: preferredLang }),
      });
      if (res.stats) setStats(res.stats);
      if (res.status === "matched" && res.partner) {
        applyMatchedState({
          partner: res.partner,
          channelName: res.channelName,
          senderTag: res.senderTag,
          messages: res.messages,
        });
      } else {
        setPhase("waiting");
      }
    } catch (err) {
      showBanner("error", (err as Error).message || "Unable to switch to human chat right now.");
      setPhase("lobby");
    } finally {
      setSwitchingToHuman(false);
    }
  };

  const handleNextPartner = async () => {
    setBanner(null);
    const wasAi = partner?.partnerType === "ai";
    endAiSessionSilently();
    teardownRoomChannel();
    setDraft("");
    setMessages([]);
    setPartnerTyping(false);
    setPartnerReconnecting(false);
    setEndedReason(null);
    setWaitSeconds(0);
    aiRetryAfterRef.current = 0;
    setPhase("waiting");

    try {
      const res = await chatFetch<SessionPayload>(wasAi ? "/api/chat/queue/join" : "/api/chat/next", {
        method: "POST",
        body: JSON.stringify({ preferredLanguage: preferredLang }),
      });
      if (res.stats) setStats(res.stats);
      if (typeof res.aiFallbackAfterSec === "number") setAiFallbackSec(res.aiFallbackAfterSec);
      if (res.status === "matched" && res.partner) {
        applyMatchedState({
          partner: res.partner,
          channelName: res.channelName,
          senderTag: res.senderTag,
          messages: res.messages,
        });
      }
    } catch (err) {
      showBanner("error", (err as Error).message || "Unable to find a new partner right now.");
      setPhase("lobby");
    }
  };

  const handleBlockUser = async () => {
    endAiSessionSilently();
    teardownRoomChannel();
    setDraft("");
    setMessages([]);
    setEndedReason("blocked");
    setPhase("ended");
    try {
      const res = await chatFetch<{ message?: string }>("/api/chat/block", {
        method: "POST",
        body: JSON.stringify({}),
      });
      showBanner("notice", res.message || copy.blockedNotice);
    } catch {
      showBanner("notice", copy.blockedNotice);
    }
  };

  const handleSubmitReport = async (e: React.FormEvent) => {
    e.preventDefault();
    const shouldBlock = reportAlsoBlock;
    const reason = reportReason;
    const details = reportDetails.trim();
    setReportOpen(false);
    setReportDetails("");

    try {
      const res = await chatFetch<{ message?: string }>("/api/chat/report", {
        method: "POST",
        body: JSON.stringify({ reason, details, alsoBlock: shouldBlock }),
      });
      if (shouldBlock) {
        teardownRoomChannel();
        setDraft("");
        setMessages([]);
        setEndedReason("blocked");
        setPhase("ended");
      }
      showBanner("notice", res.message || "Report submitted anonymously.");
    } catch (err) {
      showBanner("error", (err as Error).message || "Unable to submit report.");
    }
  };

  const handleLeave = () => {
    const token = sessionTokenRef.current;
    endAiSessionSilently();
    teardownAllChannels();
    sessionTokenRef.current = null;
    if (token) {
      void fetch("/api/chat/leave", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ sessionToken: token }),
        keepalive: true,
      }).catch(() => null);
    }
    onBackHome();
  };

  const partnerFlag = countryCodeToFlag(partner?.countryCode ?? null);
  const networkSubtitle = chatConfig?.realtimeEnabled
    ? copy.networkNoteRealtime
    : chatConfig?.supabaseSchemaReady
      ? copy.networkNoteSync
      : copy.networkNoteFallback;

  return (
    <section className="mx-auto w-full max-w-[1040px] flex-1 px-4 sm:px-6 py-5 sm:py-7">
      {/* Top Action Bar */}
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <button
          type="button"
          onClick={handleLeave}
          className="iq-card inline-flex items-center gap-2 rounded-full px-4 py-2 text-xs sm:text-sm font-bold text-[#0c2b8f] dark:text-sky-200 hover:brightness-105 transition"
        >
          <ArrowLeft className="h-4 w-4 rtl:rotate-180" />
          <span>{copy.backToSearch}</span>
        </button>

        <div className="flex flex-wrap items-center gap-2">
          <span className="iq-card inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-bold text-[#0c2b8f] dark:text-slate-100">
            <span className="h-2 w-2 rounded-full bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.9)]" />
            <span>{stats.onlineCount}</span>
            <span className="font-medium text-slate-600 dark:text-slate-300">{copy.onlineNow}</span>
          </span>
          {stats.waitingCount > 0 && (
            <span className="iq-card inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-semibold text-indigo-700 dark:text-cyan-200">
              <Clock className="h-3.5 w-3.5" />
              <span>
                {stats.waitingCount} {copy.waitingLabel}
              </span>
            </span>
          )}
        </div>
      </div>

      {/* Main Glass Card */}
      <div className="iq-card rounded-3xl overflow-hidden flex flex-col min-h-[540px] sm:min-h-[600px]">
        {/* Header Bar */}
        <div className="iq-assistant-header flex flex-wrap items-center justify-between gap-3 px-5 py-3.5 text-white">
          <div className="flex items-center gap-3 min-w-0">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-white/20 backdrop-blur-sm border border-white/30">
              <MessageCircle className="h-5 w-5 text-white" />
            </div>
            <div className="min-w-0">
              <h1 className="font-display text-base sm:text-lg font-extrabold leading-tight truncate">
                {copy.title}
              </h1>
              <p className="text-[11px] sm:text-xs text-white/85 flex items-center gap-1.5 truncate">
                <Globe className="h-3 w-3 shrink-0" />
                <span>{networkSubtitle}</span>
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 text-xs font-bold">
            {connState === "connected" ? (
              <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-400/20 border border-emerald-200/40 px-3 py-1 text-emerald-50">
                <Wifi className="h-3.5 w-3.5" />
                {copy.connected}
              </span>
            ) : connState === "reconnecting" || connState === "connecting" ? (
              <span className="inline-flex items-center gap-1.5 rounded-full bg-amber-400/25 border border-amber-200/40 px-3 py-1 text-amber-50">
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                {connState === "reconnecting" ? copy.reconnecting : copy.connecting}
              </span>
            ) : (
              <span className="inline-flex items-center gap-1.5 rounded-full bg-rose-400/25 border border-rose-200/40 px-3 py-1 text-rose-50">
                <WifiOff className="h-3.5 w-3.5" />
                {copy.offlineLabel}
              </span>
            )}
          </div>
        </div>

        {/* Transient Safety / Notice Banner */}
        {banner && (
          <div
            role="alert"
            className={`flex items-center justify-between gap-3 px-4 py-2.5 text-xs font-semibold border-b ${
              banner.kind === "error"
                ? "bg-rose-50 text-rose-800 border-rose-200 dark:bg-rose-950/60 dark:text-rose-200 dark:border-rose-800/60"
                : banner.kind === "warning"
                  ? "bg-amber-50 text-amber-800 border-amber-200 dark:bg-amber-950/60 dark:text-amber-200 dark:border-amber-800/60"
                  : "bg-emerald-50 text-emerald-800 border-emerald-200 dark:bg-emerald-950/60 dark:text-emerald-200 dark:border-emerald-800/60"
            }`}
          >
            <div className="flex items-center gap-2">
              {banner.kind === "notice" ? (
                <CheckCircle2 className="h-4 w-4 shrink-0" />
              ) : (
                <AlertTriangle className="h-4 w-4 shrink-0" />
              )}
              <span>{banner.text}</span>
            </div>
            <button type="button" onClick={() => setBanner(null)} className="rounded-full p-0.5 hover:bg-black/10" aria-label="Dismiss">
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        {/* Phase 1: Lobby */}
        {phase === "lobby" && (
          <div className="flex-1 flex flex-col items-center justify-center p-6 sm:p-10 text-center">
            <div className="relative mb-5">
              <div className="absolute -inset-2 rounded-full bg-gradient-to-tr from-cyan-400 via-blue-500 to-fuchsia-500 opacity-30 blur-lg" />
              <div className="relative flex h-20 w-20 items-center justify-center rounded-3xl bg-gradient-to-br from-[#2b4eff] via-[#7c3aed] to-[#ec4899] text-white shadow-xl">
                <Globe className="h-10 w-10" />
              </div>
            </div>

            <h2 className="font-display text-2xl sm:text-3xl font-extrabold text-[#0c2b8f] dark:text-white [text-wrap:balance]">
              {copy.title}
            </h2>
            <p className="mt-2 max-w-xl text-sm sm:text-base text-slate-600 dark:text-slate-300 leading-relaxed">
              {copy.subtitle}
            </p>

            {/* Privacy Highlights */}
            <div className="mt-6 grid w-full max-w-2xl grid-cols-1 sm:grid-cols-3 gap-3 text-start">
              <div className="rounded-2xl bg-blue-50/80 dark:bg-white/[0.05] border border-blue-200/70 dark:border-white/10 p-3.5 flex items-center gap-2.5">
                <ShieldCheck className="h-5 w-5 shrink-0 text-blue-600 dark:text-cyan-300" />
                <span className="text-xs font-bold text-[#0c1d52] dark:text-slate-100">{copy.noAccount}</span>
              </div>
              <div className="rounded-2xl bg-violet-50/80 dark:bg-white/[0.05] border border-violet-200/70 dark:border-white/10 p-3.5 flex items-center gap-2.5">
                <Trash2 className="h-5 w-5 shrink-0 text-violet-600 dark:text-fuchsia-300" />
                <span className="text-xs font-bold text-[#0c1d52] dark:text-slate-100">{copy.autoDelete}</span>
              </div>
              <div className="rounded-2xl bg-emerald-50/80 dark:bg-white/[0.05] border border-emerald-200/70 dark:border-white/10 p-3.5 flex items-center gap-2.5">
                <Sparkles className="h-5 w-5 shrink-0 text-emerald-600 dark:text-emerald-300" />
                <span className="text-xs font-bold text-[#0c1d52] dark:text-slate-100">{copy.realMatch}</span>
              </div>
            </div>

            {/* Preferred Language */}
            <div className="mt-6 w-full max-w-sm text-start">
              <label htmlFor="anon-chat-lang" className="block text-xs font-bold text-[#0c2b8f] dark:text-sky-200 mb-1.5">
                {copy.preferredLang}
              </label>
              <select
                id="anon-chat-lang"
                value={preferredLang}
                onChange={(e) => setPreferredLang(e.target.value as ChatLanguageOption)}
                className="w-full rounded-2xl border border-blue-200 dark:border-white/15 bg-white/90 dark:bg-slate-900/75 px-4 py-2.5 text-sm font-semibold text-[#0c1d52] dark:text-white focus:outline-none focus:ring-2 focus:ring-blue-500"
              >
                {LANG_OPTIONS.map((opt) => (
                  <option key={opt.code} value={opt.code}>
                    {opt.code === "any" ? `${copy.anyLanguage} (${opt.label})` : opt.label}
                  </option>
                ))}
              </select>
            </div>

            <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
              <button
                type="button"
                onClick={() => void handleStartChat()}
                className="iq-ai-btn inline-flex items-center gap-2.5 rounded-full px-8 py-3.5 text-sm sm:text-base font-extrabold text-white shadow-xl hover:brightness-110 transition-all cursor-pointer"
              >
                <MessageCircle className="h-5 w-5" />
                <span>{copy.startChat}</span>
              </button>
            </div>

            {selfInfo && (
              <p className="mt-4 text-xs text-slate-500 dark:text-slate-400">
                Session alias: <span className="font-bold text-slate-700 dark:text-slate-200">{selfInfo.alias}</span>{" "}
                · {selfInfo.countryLabel}
              </p>
            )}
          </div>
        )}

        {/* Phase 2: Human-First Waiting Queue with Server-Authoritative Countdown */}
        {phase === "waiting" && (
          <div className="flex-1 flex flex-col items-center justify-center p-6 sm:p-10 text-center">
            <div className="relative flex h-28 w-28 items-center justify-center mb-6">
              <span className="absolute inset-0 rounded-full border-2 border-cyan-400/50 animate-ping" />
              <span className="absolute inset-2 rounded-full border-2 border-violet-500/50 animate-pulse" />
              <div className="relative flex h-16 w-16 items-center justify-center rounded-full bg-gradient-to-br from-[#2b4eff] via-[#7c3aed] to-[#ec4899] text-white shadow-xl">
                {aiJoining ? (
                  <Bot className="h-8 w-8 animate-pulse" />
                ) : (
                  <Globe className="h-8 w-8 animate-spin" style={{ animationDuration: "8s" }} />
                )}
              </div>
            </div>

            <h2 className="font-display text-xl sm:text-2xl font-extrabold text-[#0c2b8f] dark:text-white">
              {aiJoining ? copy.aiJoining : copy.waitingTitle}
            </h2>
            <p className="mt-2 max-w-md text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
              {aiJoining
                ? copy.waitingDesc
                : copy.countdownHint.replace("{s}", String(Math.max(0, aiFallbackSec - waitSeconds)))}
            </p>

            <div className="mt-5 inline-flex items-center gap-2 rounded-full bg-blue-50 dark:bg-white/10 border border-blue-200/80 dark:border-white/15 px-4 py-1.5 text-xs font-bold text-[#0c2b8f] dark:text-cyan-200">
              <Clock className="h-3.5 w-3.5" />
              <span>
                {waitSeconds < aiFallbackSec
                  ? `${Math.max(0, aiFallbackSec - waitSeconds)}s`
                  : `${Math.floor(waitSeconds / 60)}:${String(waitSeconds % 60).padStart(2, "0")}`}
              </span>
            </div>

            <button
              type="button"
              onClick={() => void handleCancelWait()}
              className="mt-6 inline-flex items-center gap-2 rounded-full border border-slate-300 dark:border-white/20 bg-white/80 dark:bg-white/5 px-6 py-2.5 text-xs sm:text-sm font-bold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-white/10 transition"
            >
              <X className="h-4 w-4" />
              <span>{copy.cancel}</span>
            </button>
          </div>
        )}

        {/* Phase 3: Active 1-to-1 Chat (Human OR Transparent Iqraful AI Partner) */}
        {phase === "matched" && partner && (
          <div className="flex-1 flex flex-col min-h-0">
            <div className="flex flex-wrap items-center justify-between gap-2.5 border-b border-blue-200/60 dark:border-white/10 bg-white/75 dark:bg-slate-900/50 px-4 py-3">
              <div className="flex items-center gap-3 min-w-0">
                <div
                  className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl text-white font-display font-bold text-sm shadow-md ${
                    partner.partnerType === "ai"
                      ? "bg-gradient-to-br from-fuchsia-500 via-violet-600 to-cyan-500"
                      : "bg-gradient-to-br from-sky-500 via-indigo-600 to-fuchsia-600"
                  }`}
                >
                  {partner.partnerType === "ai" ? (
                    <Bot className="h-5 w-5" />
                  ) : (
                    partnerFlag || <Globe className="h-5 w-5" />
                  )}
                </div>
                <div className="min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="font-display text-sm sm:text-base font-extrabold text-[#0c1d52] dark:text-white truncate">
                      {partner.alias}
                    </span>
                    {partner.partnerType === "ai" ? (
                      <span className="inline-flex items-center gap-1 rounded-full bg-violet-100 dark:bg-violet-500/20 border border-violet-300/70 dark:border-violet-400/30 px-2 py-0.5 text-[11px] font-bold text-violet-800 dark:text-violet-200">
                        <Sparkles className="h-3 w-3" />
                        {copy.aiBadge}
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 rounded-full bg-blue-100/90 dark:bg-white/10 px-2 py-0.5 text-[11px] font-bold text-[#0c2b8f] dark:text-cyan-200">
                        <Globe className="h-3 w-3" />
                        {partner.countryLabel}
                      </span>
                    )}
                  </div>
                  <p className="text-[11px] font-semibold flex items-center gap-1.5 text-emerald-600 dark:text-emerald-300">
                    {partner.partnerType === "ai" ? (
                      <>
                        <span className="h-1.5 w-1.5 rounded-full bg-violet-500" />
                        <span className="text-violet-700 dark:text-violet-200">{copy.aiPartnerConnected}</span>
                        <span className="hidden sm:inline text-slate-400 dark:text-slate-500">·</span>
                        <span className="hidden sm:inline text-slate-500 dark:text-slate-400 font-medium">
                          {copy.aiBackgroundSearching}
                        </span>
                      </>
                    ) : partnerReconnecting ? (
                      <span className="text-amber-600 dark:text-amber-300 inline-flex items-center gap-1">
                        <Loader2 className="h-3 w-3 animate-spin" />
                        {copy.partnerReconnecting}
                      </span>
                    ) : (
                      <>
                        <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
                        <span>{copy.connected}</span>
                      </>
                    )}
                  </p>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                {partner.partnerType === "ai" && humanAvailable && (
                  <button
                    type="button"
                    onClick={() => setSwitchConfirmOpen(true)}
                    className="inline-flex items-center gap-1 rounded-full bg-gradient-to-r from-emerald-600 to-teal-600 px-3 py-1.5 text-[11px] sm:text-xs font-bold text-white shadow hover:brightness-110 transition"
                  >
                    <UserCheck className="h-3.5 w-3.5" />
                    <span>{copy.switchToHuman}</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => void handleNextPartner()}
                  className="inline-flex items-center gap-1 rounded-full bg-gradient-to-r from-blue-600 to-violet-600 px-3 py-1.5 text-[11px] sm:text-xs font-bold text-white shadow hover:brightness-110 transition"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  <span>{copy.nextPartner}</span>
                </button>
                <button
                  type="button"
                  onClick={() => void handleEndChat()}
                  className="inline-flex items-center gap-1 rounded-full border border-slate-300 dark:border-white/20 bg-white dark:bg-white/5 px-3 py-1.5 text-[11px] sm:text-xs font-bold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-white/10 transition"
                >
                  <UserX className="h-3.5 w-3.5" />
                  <span>{copy.endChat}</span>
                </button>
                {partner.partnerType !== "ai" && (
                  <>
                    <button
                      type="button"
                      onClick={() => void handleBlockUser()}
                      className="inline-flex items-center gap-1 rounded-full border border-amber-300/80 dark:border-amber-500/40 bg-amber-50 dark:bg-amber-950/40 px-2.5 py-1.5 text-[11px] sm:text-xs font-bold text-amber-800 dark:text-amber-200 hover:brightness-95 transition"
                      title={copy.block}
                    >
                      <Ban className="h-3.5 w-3.5" />
                      <span className="hidden sm:inline">{copy.block}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setReportOpen(true)}
                      className="inline-flex items-center gap-1 rounded-full border border-rose-300/80 dark:border-rose-500/40 bg-rose-50 dark:bg-rose-950/40 px-2.5 py-1.5 text-[11px] sm:text-xs font-bold text-rose-700 dark:text-rose-200 hover:brightness-95 transition"
                      title={copy.report}
                    >
                      <Flag className="h-3.5 w-3.5" />
                      <span className="hidden sm:inline">{copy.report}</span>
                    </button>
                  </>
                )}
                <button
                  type="button"
                  onClick={handleLeave}
                  className="inline-flex items-center gap-1 rounded-full border border-slate-300 dark:border-white/20 bg-white dark:bg-white/5 px-2.5 py-1.5 text-[11px] sm:text-xs font-bold text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-white/10 transition"
                  title={copy.leave}
                >
                  <LogOut className="h-3.5 w-3.5 rtl:rotate-180" />
                  <span className="hidden sm:inline">{copy.leave}</span>
                </button>
              </div>
            </div>

            {/* Connection lost inline banner */}
            {connState === "reconnecting" && (
              <div className="flex items-center gap-2 border-b border-amber-200 dark:border-amber-800/50 bg-amber-50 dark:bg-amber-950/40 px-4 py-2 text-xs font-semibold text-amber-800 dark:text-amber-200">
                <Loader2 className="h-3.5 w-3.5 animate-spin shrink-0" />
                <span>{copy.connectionLostBanner}</span>
              </div>
            )}

            {/* Background Human Partner Found notification (requires explicit user confirmation!) */}
            {partner.partnerType === "ai" && humanAvailable && (
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-emerald-200 dark:border-emerald-800/60 bg-emerald-50/90 dark:bg-emerald-950/45 px-4 py-2.5">
                <div className="flex items-center gap-2 text-xs font-semibold text-emerald-900 dark:text-emerald-100">
                  <UserCheck className="h-4 w-4 text-emerald-600 dark:text-emerald-300 shrink-0" />
                  <span>
                    <strong>{copy.humanFoundTitle}</strong>{" "}
                    {copy.humanFoundSub.replace("{c}", humanAvailable.countryLabel)}
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setSwitchConfirmOpen(true)}
                    disabled={switchingToHuman}
                    className="rounded-full bg-emerald-600 px-3 py-1 text-[11px] font-bold text-white hover:bg-emerald-700 transition"
                  >
                    {copy.switchToHuman}
                  </button>
                  <button
                    type="button"
                    onClick={() => setHumanAvailable(null)}
                    className="rounded-full border border-emerald-300 dark:border-emerald-700 px-2.5 py-1 text-[11px] font-semibold text-emerald-800 dark:text-emerald-200"
                  >
                    {copy.stayWithAi}
                  </button>
                </div>
              </div>
            )}

            <div className="flex-1 overflow-y-auto p-4 sm:p-5 space-y-3 max-h-[420px]">
              {messages.length === 0 && (
                <p className="text-center text-xs text-slate-500 dark:text-slate-400 py-8">
                  {copy.emptyRoomHint}
                </p>
              )}

              {messages.map((msg) => {
                if (msg.sender === "system") {
                  return (
                    <div key={msg.id} className="flex justify-center">
                      <span
                        className={`inline-flex items-center gap-1.5 rounded-full border px-3.5 py-1 text-[11px] font-semibold text-center ${
                          msg.partnerType === "ai"
                            ? "bg-violet-50/90 dark:bg-violet-950/35 border-violet-200/80 dark:border-violet-700/40 text-violet-800 dark:text-violet-200"
                            : "bg-blue-50/90 dark:bg-white/[0.07] border-blue-200/70 dark:border-white/10 text-slate-600 dark:text-slate-300"
                        }`}
                      >
                        {msg.partnerType === "ai" ? (
                          <Bot className="h-3.5 w-3.5 text-violet-600 dark:text-violet-300 shrink-0" />
                        ) : (
                          <ShieldCheck className="h-3.5 w-3.5 text-blue-600 dark:text-cyan-300 shrink-0" />
                        )}
                        <span>{msg.content}</span>
                      </span>
                    </div>
                  );
                }

                const isSelf = msg.sender === "self";
                return (
                  <div key={msg.id} className={`flex flex-col ${isSelf ? "items-end" : "items-start"}`}>
                    <div className="mb-1 flex items-center gap-1.5 px-1 text-[10px] font-semibold text-slate-500 dark:text-slate-400">
                      <span>{isSelf ? copy.youLabel : partner.alias}</span>
                      {!isSelf && msg.partnerType === "ai" && (
                        <span className="rounded bg-violet-100 dark:bg-violet-500/20 px-1 py-px text-[9px] font-bold text-violet-700 dark:text-violet-200">
                          {copy.aiBadge}
                        </span>
                      )}
                      <span>·</span>
                      <span>{formatTime(msg.createdAt)}</span>
                      {isSelf && msg.delivery === "sending" && (
                        <span className="inline-flex items-center gap-0.5 text-blue-600 dark:text-cyan-300">
                          · <Loader2 className="h-2.5 w-2.5 animate-spin" /> {copy.msgSending}
                        </span>
                      )}
                      {isSelf && msg.delivery === "sent" && (
                        <span className="inline-flex items-center gap-0.5 text-emerald-600 dark:text-emerald-300">
                          · <Check className="h-2.5 w-2.5" /> {copy.msgSent}
                        </span>
                      )}
                      {isSelf && msg.delivery === "failed" && (
                        <button
                          type="button"
                          onClick={() => void sendMessageWithId(msg.content, msg.id, true)}
                          className="inline-flex items-center gap-0.5 font-bold text-rose-600 dark:text-rose-400 hover:underline"
                        >
                          · {copy.msgFailedRetry}
                        </button>
                      )}
                    </div>
                    <div
                      className={`max-w-[82%] sm:max-w-[70%] rounded-2xl px-4 py-2.5 text-sm leading-relaxed whitespace-pre-wrap break-words shadow-sm ${
                        isSelf
                          ? msg.delivery === "failed"
                            ? "bg-rose-600 text-white rounded-ee-md"
                            : "bg-gradient-to-r from-[#2b4eff] via-[#5b3ff5] to-[#8b2ef5] text-white rounded-ee-md"
                          : msg.partnerType === "ai"
                            ? "bg-violet-50/95 dark:bg-violet-950/45 border border-violet-200/80 dark:border-violet-500/30 text-[#0c1d52] dark:text-slate-100 rounded-es-md"
                            : "bg-white/95 dark:bg-white/10 border border-blue-200/70 dark:border-white/15 text-[#0c1d52] dark:text-slate-100 rounded-es-md"
                      }`}
                    >
                      {msg.content}
                    </div>
                  </div>
                );
              })}

              {partnerTyping && (
                <div className="flex items-center gap-2 px-1 text-xs font-medium text-indigo-600 dark:text-cyan-300">
                  <span className="inline-flex gap-1">
                    <span className="h-1.5 w-1.5 rounded-full bg-current animate-bounce" />
                    <span className="h-1.5 w-1.5 rounded-full bg-current animate-bounce" style={{ animationDelay: "120ms" }} />
                    <span className="h-1.5 w-1.5 rounded-full bg-current animate-bounce" style={{ animationDelay: "240ms" }} />
                  </span>
                  <span>
                    {partner.alias} {partner.partnerType === "ai" ? copy.aiTyping : copy.typing}
                  </span>
                </div>
              )}

              <div ref={messagesEndRef} />
            </div>

            <form
              onSubmit={(e) => void handleSendMessage(e)}
              className="border-t border-blue-200/60 dark:border-white/10 bg-white/80 dark:bg-slate-900/55 p-3 sm:p-4"
            >
              <div className="flex items-center gap-2">
                <input
                  type="text"
                  value={draft}
                  onChange={(e) => handleDraftChange(e.target.value)}
                  maxLength={1000}
                  placeholder={copy.placeholder}
                  aria-label={copy.placeholder}
                  className="flex-1 rounded-full border border-blue-200 dark:border-white/15 bg-white dark:bg-slate-950/70 px-4 py-2.5 text-sm text-[#0c1d52] dark:text-white placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-500"
                />
                <button
                  type="submit"
                  disabled={!draft.trim() || sending}
                  className="iq-ai-btn inline-flex items-center gap-1.5 rounded-full px-5 py-2.5 text-xs sm:text-sm font-bold text-white disabled:opacity-50 disabled:cursor-not-allowed transition"
                >
                  {sending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4 rtl:rotate-180" />}
                  <span className="hidden sm:inline">{copy.send}</span>
                </button>
              </div>
              {draft.length >= 800 && (
                <p className="mt-1 text-end text-[11px] font-semibold text-amber-600 dark:text-amber-300">
                  {draft.length}/1000
                </p>
              )}
            </form>
          </div>
        )}

        {/* Phase 4: Ended / Partner Left */}
        {phase === "ended" && (
          <div className="flex-1 flex flex-col items-center justify-center p-6 sm:p-10 text-center">
            <div className="mb-4 flex h-16 w-16 items-center justify-center rounded-3xl bg-gradient-to-br from-slate-200 to-blue-100 dark:from-white/10 dark:to-white/5 text-[#0c2b8f] dark:text-cyan-200">
              {endedReason === "blocked" ? <Ban className="h-8 w-8" /> : <UserX className="h-8 w-8" />}
            </div>
            <h2 className="font-display text-xl sm:text-2xl font-extrabold text-[#0c2b8f] dark:text-white">
              {endedReason === "left"
                ? copy.partnerLeft
                : endedReason === "blocked"
                  ? copy.blockedNotice
                  : copy.youEnded}
            </h2>
            <p className="mt-2 max-w-md text-xs sm:text-sm text-slate-600 dark:text-slate-300">
              {copy.autoDelete}
            </p>
            <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
              <button
                type="button"
                onClick={() => void handleNextPartner()}
                className="iq-ai-btn inline-flex items-center gap-2 rounded-full px-7 py-3 text-sm font-extrabold text-white shadow-lg hover:brightness-110 transition"
              >
                <RefreshCw className="h-4 w-4" />
                <span>{copy.newChat}</span>
              </button>
              <button
                type="button"
                onClick={handleLeave}
                className="inline-flex items-center gap-2 rounded-full border border-slate-300 dark:border-white/20 bg-white dark:bg-white/5 px-6 py-3 text-sm font-bold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-white/10 transition"
              >
                <ArrowLeft className="h-4 w-4 rtl:rotate-180" />
                <span>{copy.backToSearch}</span>
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Switch to Human Confirmation Modal (never terminates AI chat without user consent) */}
      {switchConfirmOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/65 p-4 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
        >
          <div className="iq-card w-full max-w-sm rounded-3xl overflow-hidden">
            <div className="iq-assistant-header flex items-center justify-between px-5 py-3.5 text-white">
              <h2 className="font-display text-base font-bold flex items-center gap-2">
                <UserCheck className="h-4 w-4" />
                <span>{copy.switchConfirmTitle}</span>
              </h2>
              <button
                type="button"
                onClick={() => setSwitchConfirmOpen(false)}
                className="rounded-full p-1 hover:bg-white/20"
                aria-label="Close"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="p-5 space-y-4">
              <p className="text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
                {copy.switchConfirmDesc}
              </p>
              <div className="flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setSwitchConfirmOpen(false)}
                  className="rounded-full border border-slate-300 dark:border-white/20 px-4 py-2 text-xs font-bold text-slate-700 dark:text-slate-200"
                >
                  {copy.stayWithAi}
                </button>
                <button
                  type="button"
                  onClick={() => void handleConfirmSwitchToHuman()}
                  disabled={switchingToHuman}
                  className="rounded-full bg-gradient-to-r from-emerald-600 to-teal-600 px-5 py-2 text-xs font-bold text-white shadow hover:brightness-110 transition disabled:opacity-60"
                >
                  {switchingToHuman ? copy.connecting : copy.switchConfirmBtn}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Report Modal */}
      {reportOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/65 p-4 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
        >
          <form onSubmit={(e) => void handleSubmitReport(e)} className="iq-card w-full max-w-md rounded-3xl overflow-hidden">
            <div className="iq-features-header flex items-center justify-between px-5 py-3.5 text-white">
              <h2 className="font-display text-base font-bold flex items-center gap-2">
                <Flag className="h-4 w-4" />
                <span>{copy.reportTitle}</span>
              </h2>
              <button
                type="button"
                onClick={() => setReportOpen(false)}
                className="rounded-full p-1 hover:bg-white/20"
                aria-label="Close"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="p-5 space-y-4">
              <p className="text-xs text-slate-600 dark:text-slate-300">{copy.reportSubtitle}</p>
              <div className="space-y-2">
                {REPORT_REASONS.map((r) => (
                  <label
                    key={r.id}
                    className={`flex items-center gap-2.5 rounded-xl border px-3 py-2 text-xs sm:text-sm font-semibold cursor-pointer transition ${
                      reportReason === r.id
                        ? "border-blue-500 bg-blue-50 dark:bg-blue-950/50 text-[#0c2b8f] dark:text-cyan-200"
                        : "border-slate-200 dark:border-white/10 text-slate-700 dark:text-slate-200"
                    }`}
                  >
                    <input
                      type="radio"
                      name="report-reason"
                      checked={reportReason === r.id}
                      onChange={() => setReportReason(r.id)}
                    />
                    <span>{r.label}</span>
                  </label>
                ))}
              </div>
              <textarea
                value={reportDetails}
                onChange={(e) => setReportDetails(e.target.value)}
                maxLength={500}
                rows={3}
                placeholder={copy.reportDetails}
                className="w-full rounded-2xl border border-slate-200 dark:border-white/15 bg-white dark:bg-slate-900/70 px-3.5 py-2.5 text-sm text-[#0c1d52] dark:text-white focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
              <label className="flex items-center gap-2 text-xs font-semibold text-slate-700 dark:text-slate-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={reportAlsoBlock}
                  onChange={(e) => setReportAlsoBlock(e.target.checked)}
                />
                <span>{copy.alsoBlock}</span>
              </label>
              <div className="flex items-center justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => setReportOpen(false)}
                  className="rounded-full border border-slate-300 dark:border-white/20 px-4 py-2 text-xs font-bold text-slate-700 dark:text-slate-200"
                >
                  {copy.cancel}
                </button>
                <button
                  type="submit"
                  className="rounded-full bg-gradient-to-r from-rose-600 to-fuchsia-600 px-5 py-2 text-xs font-bold text-white shadow hover:brightness-110 transition"
                >
                  {copy.submitReport}
                </button>
              </div>
            </div>
          </form>
        </div>
      )}
    </section>
  );
}
