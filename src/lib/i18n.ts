import type { SearchCategory, SupportedLanguage } from "../types/search";

export const LANGUAGES: Array<{ code: SupportedLanguage; label: string; native: string; dir: "ltr" | "rtl"; speechCode: string }> = [
  { code: "en", label: "English", native: "English", dir: "ltr", speechCode: "en-US" },
  { code: "bn", label: "Bengali", native: "বাংলা", dir: "ltr", speechCode: "bn-BD" },
  { code: "ar", label: "Arabic", native: "العربية", dir: "rtl", speechCode: "ar-SA" },
  { code: "hi", label: "Hindi", native: "हिन्दी", dir: "ltr", speechCode: "hi-IN" },
  { code: "ur", label: "Urdu", native: "اردو", dir: "rtl", speechCode: "ur-PK" },
];

export interface TranslationPack {
  tagline: string;
  secondaryTagline: string;
  searchPlaceholder: string;
  searchBtn: string;
  aiSearchBtn: string;
  voiceSearch: string;
  visualSearch: string;
  nav: {
    home: string;
    allTools: string;
    aiSearch: string;
    images: string;
    videos: string;
    news: string;
    maps: string;
    more: string;
    signIn: string;
    createAccount: string;
    dashboard: string;
    admin: string;
    signOut: string;
  };
  categories: Record<SearchCategory, string>;
  sections: {
    assistantTitle: string;
    assistantSub: string;
    trendingNow: string;
    popularSearches: string;
    latestNews: string;
    featuresTitle: string;
    globalCategoriesTitle: string;
    aboutTitle: string;
    developedBy: string;
  };
}

export const TRANSLATIONS: Record<SupportedLanguage, TranslationPack> = {
  en: {
    tagline: "Search Beyond Boundaries.",
    secondaryTagline: "Explore the World with the Power of AI.",
    searchPlaceholder: "Search the web, research papers, images, news, or ask Iqraful AI...",
    searchBtn: "Search",
    aiSearchBtn: "AI Search",
    voiceSearch: "Voice Search",
    visualSearch: "Image & Camera Search",
    nav: {
      home: "Home",
      allTools: "All Tools",
      aiSearch: "AI Search",
      images: "Images",
      videos: "Videos",
      news: "News",
      maps: "Maps",
      more: "More",
      signIn: "Sign In",
      createAccount: "Create Account",
      dashboard: "Dashboard",
      admin: "Admin Center",
      signOut: "Sign Out",
    },
    categories: {
      web: "Web",
      ai: "AI Search",
      images: "Images",
      videos: "Videos",
      news: "News",
      maps: "Maps",
      academic: "Academic",
      books: "Books",
      pdf: "PDF",
      shopping: "Shopping",
    },
    sections: {
      assistantTitle: "Iqraful AI Assistant",
      assistantSub: "Live grounded synthesis, citations, fact-checking, summarization, and multilingual deep research.",
      trendingNow: "Trending Now",
      popularSearches: "Popular Searches",
      latestNews: "Latest News",
      featuresTitle: "Built for Global Discovery",
      globalCategoriesTitle: "Global Search Categories",
      aboutTitle: "About Iqraful",
      developedBy: "Developed by Arif Bin Younus",
    },
  },
  bn: {
    tagline: "সীমানার বাইরে অনুসন্ধান করুন।",
    secondaryTagline: "AI-এর শক্তিতে বিশ্বকে অন্বেষণ করুন।",
    searchPlaceholder: "ওয়েব, গবেষণা, ছবি, সংবাদ খুঁজুন অথবা Iqraful AI-কে প্রশ্ন করুন...",
    searchBtn: "অনুসন্ধান",
    aiSearchBtn: "AI সার্চ",
    voiceSearch: "ভয়েস সার্চ",
    visualSearch: "ছবি ও ক্যামেরা সার্চ",
    nav: {
      home: "হোম",
      allTools: "সব টুলস",
      aiSearch: "AI সার্চ",
      images: "ছবি",
      videos: "ভিডিও",
      news: "সংবাদ",
      maps: "ম্যাপ",
      more: "আরও",
      signIn: "সাইন ইন",
      createAccount: "অ্যাকাউন্ট খুলুন",
      dashboard: "ড্যাশবোর্ড",
      admin: "অ্যাডমিন সেন্টার",
      signOut: "সাইন আউট",
    },
    categories: {
      web: "ওয়েব",
      ai: "AI সার্চ",
      images: "ছবি",
      videos: "ভিডিও",
      news: "সংবাদ",
      maps: "ম্যাপ",
      academic: "একাডেমিক",
      books: "বই",
      pdf: "PDF",
      shopping: "শপিং",
    },
    sections: {
      assistantTitle: "Iqraful AI অ্যাসিস্ট্যান্ট",
      assistantSub: "লাইভ তথ্যসূত্রসহ বিশ্লেষণ, সারসংক্ষেপ, ফ্যাক্ট-চেক ও বহুভাষিক গভীর গবেষণা।",
      trendingNow: "এখন ট্রেন্ডিং",
      popularSearches: "জনপ্রিয় অনুসন্ধান",
      latestNews: "সর্বশেষ সংবাদ",
      featuresTitle: "বৈশ্বিক অনুসন্ধানের জন্য নির্মিত",
      globalCategoriesTitle: "বৈশ্বিক সার্চ বিভাগ",
      aboutTitle: "Iqraful সম্পর্কে",
      developedBy: "নির্মাতা: Arif Bin Younus",
    },
  },
  ar: {
    tagline: "ابحث بلا حدود.",
    secondaryTagline: "استكشف العالم بقوة الذكاء الاصطناعي.",
    searchPlaceholder: "ابحث في الويب والأبحاث والصور والأخبار أو اسأل Iqraful AI...",
    searchBtn: "بحث",
    aiSearchBtn: "بحث AI",
    voiceSearch: "بحث صوتي",
    visualSearch: "بحث بالصورة والكاميرا",
    nav: {
      home: "الرئيسية",
      allTools: "كل الأدوات",
      aiSearch: "بحث AI",
      images: "صور",
      videos: "فيديو",
      news: "أخبار",
      maps: "خرائط",
      more: "المزيد",
      signIn: "تسجيل الدخول",
      createAccount: "إنشاء حساب",
      dashboard: "لوحة التحكم",
      admin: "الإدارة",
      signOut: "تسجيل الخروج",
    },
    categories: {
      web: "الويب",
      ai: "بحث AI",
      images: "صور",
      videos: "فيديو",
      news: "أخبار",
      maps: "خرائط",
      academic: "أكاديمي",
      books: "كتب",
      pdf: "PDF",
      shopping: "تسوق",
    },
    sections: {
      assistantTitle: "مساعد Iqraful الذكي",
      assistantSub: "تحليل فوري موثق بالمصادر والتحقق من الحقائق والتلخيص والبحث المتعمق.",
      trendingNow: "الرائج الآن",
      popularSearches: "عمليات البحث الشائعة",
      latestNews: "أحدث الأخبار",
      featuresTitle: "مصمم للاكتشاف العالمي",
      globalCategoriesTitle: "فئات البحث العالمية",
      aboutTitle: "حول Iqraful",
      developedBy: "تطوير Arif Bin Younus",
    },
  },
  hi: {
    tagline: "सीमाओं से परे खोजें।",
    secondaryTagline: "AI की शक्ति से दुनिया को जानें।",
    searchPlaceholder: "वेब, शोध पत्र, चित्र, समाचार खोजें या Iqraful AI से पूछें...",
    searchBtn: "खोजें",
    aiSearchBtn: "AI खोज",
    voiceSearch: "वॉइस सर्च",
    visualSearch: "इमेज और कैमरा सर्च",
    nav: {
      home: "होम",
      allTools: "सभी टूल्स",
      aiSearch: "AI खोज",
      images: "चित्र",
      videos: "वीडियो",
      news: "समाचार",
      maps: "मानचित्र",
      more: "अधिक",
      signIn: "साइन इन",
      createAccount: "खाता बनाएं",
      dashboard: "डैशबोर्ड",
      admin: "एडमिन सेंटर",
      signOut: "साइन आउट",
    },
    categories: {
      web: "वेब",
      ai: "AI खोज",
      images: "चित्र",
      videos: "वीडियो",
      news: "समाचार",
      maps: "मानचित्र",
      academic: "शैक्षणिक",
      books: "पुस्तकें",
      pdf: "PDF",
      shopping: "शॉपिंग",
    },
    sections: {
      assistantTitle: "Iqraful AI असिस्टेंट",
      assistantSub: "स्रोत-आधारित विश्लेषण, सारांश, तथ्य-जांच और बहुभाषी गहन शोध।",
      trendingNow: "अभी ट्रेंडिंग",
      popularSearches: "लोकप्रिय खोजें",
      latestNews: "ताज़ा समाचार",
      featuresTitle: "वैश्विक खोज के लिए निर्मित",
      globalCategoriesTitle: "वैश्विक खोज श्रेणियाँ",
      aboutTitle: "Iqraful के बारे में",
      developedBy: "डेवलपर: Arif Bin Younus",
    },
  },
  ur: {
    tagline: "حدود سے باہر تلاش کریں۔",
    secondaryTagline: "AI کی طاقت سے دنیا کو دریافت کریں۔",
    searchPlaceholder: "ویب، تحقیق، تصاویر، خبریں تلاش کریں یا Iqraful AI سے پوچھیں...",
    searchBtn: "تلاش",
    aiSearchBtn: "AI تلاش",
    voiceSearch: "آواز سے تلاش",
    visualSearch: "تصویر اور کیمرہ تلاش",
    nav: {
      home: "ہوم",
      allTools: "تمام ٹولز",
      aiSearch: "AI تلاش",
      images: "تصاویر",
      videos: "ویڈیوز",
      news: "خبریں",
      maps: "نقشے",
      more: "مزید",
      signIn: "سائن ان",
      createAccount: "اکاؤنٹ بنائیں",
      dashboard: "ڈیش بورڈ",
      admin: "ایڈمن سینٹر",
      signOut: "سائن آؤٹ",
    },
    categories: {
      web: "ویب",
      ai: "AI تلاش",
      images: "تصاویر",
      videos: "ویڈیوز",
      news: "خبریں",
      maps: "نقشے",
      academic: "تعلیمی",
      books: "کتب",
      pdf: "PDF",
      shopping: "شاپنگ",
    },
    sections: {
      assistantTitle: "Iqraful AI اسسٹنٹ",
      assistantSub: "مستند حوالوں کے ساتھ تجزیہ، خلاصہ، حقائق کی جانچ اور کثیر لسانی تحقیق۔",
      trendingNow: "ابھی ٹرینڈنگ",
      popularSearches: "مقبول تلاشیں",
      latestNews: "تازہ ترین خبریں",
      featuresTitle: "عالمی تلاش کے لیے تیار کردہ",
      globalCategoriesTitle: "عالمی تلاش کے زمرے",
      aboutTitle: "Iqraful کے بارے میں",
      developedBy: "تیار کردہ: Arif Bin Younus",
    },
  },
};

export function getDirection(lang: SupportedLanguage): "ltr" | "rtl" {
  return LANGUAGES.find((l) => l.code === lang)?.dir ?? "ltr";
}

export function getSpeechLang(lang: SupportedLanguage): string {
  return LANGUAGES.find((l) => l.code === lang)?.speechCode ?? "en-US";
}
