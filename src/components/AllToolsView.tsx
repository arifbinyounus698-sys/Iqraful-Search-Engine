import {
  BookOpen,
  FileSearch,
  FileText,
  Globe,
  GraduationCap,
  Image as ImageIcon,
  Languages,
  MapPin,
  Newspaper,
  PenTool,
  Scale,
  ShieldCheck,
  ShoppingBag,
  Sparkles,
  Video,
} from "lucide-react";
import type { AiMode, SearchCategory } from "../types/search";

interface AllToolsViewProps {
  onLaunchAiTool: (mode: AiMode, samplePrompt: string) => void;
  onLaunchCategory: (cat: SearchCategory, sampleQuery?: string) => void;
}

const AI_TOOLS: Array<{ mode: AiMode; title: string; desc: string; sample: string; icon: typeof Sparkles; bg: string }> = [
  { mode: "overview", title: "AI Instant Overview", desc: "Direct answers synthesized from live web citations.", sample: "What is the Artemis program?", icon: Sparkles, bg: "from-violet-500 to-fuchsia-600" },
  { mode: "deep", title: "Deep Research", desc: "Multi-section analytical reports noting evidence and gaps.", sample: "Global outlook for green hydrogen energy", icon: FileSearch, bg: "from-sky-500 to-blue-600" },
  { mode: "factcheck", title: "Fact Checking", desc: "Separates confirmed evidence from disputed claims.", sample: "Fact check: Does lightning ever strike the same place twice?", icon: ShieldCheck, bg: "from-emerald-500 to-teal-600" },
  { mode: "summarize", title: "Article Summarizer", desc: "Concise TL;DR and key bullets from topics or URLs.", sample: "Summarize key findings of CRISPR gene editing", icon: FileText, bg: "from-rose-500 to-orange-500" },
  { mode: "compare", title: "Source Comparison", desc: "Structured comparison tables weighing strengths and trade-offs.", sample: "Compare solar, wind, and nuclear energy", icon: Scale, bg: "from-indigo-500 to-blue-600" },
  { mode: "translate", title: "Smart Translation", desc: "Context-aware multilingual translation across global scripts.", sample: "Translate 'Knowledge connects humanity' to Bengali, Arabic, Hindi, Urdu", icon: Languages, bg: "from-amber-400 to-orange-500" },
  { mode: "writing", title: "AI Writing Studio", desc: "Clear, factual drafts for essays, briefs, and summaries.", sample: "Draft a short introduction about global digital literacy", icon: PenTool, bg: "from-fuchsia-500 to-pink-600" },
];

const SEARCH_ENGINES: Array<{ cat: SearchCategory; title: string; desc: string; sample: string; icon: typeof Globe; bg: string }> = [
  { cat: "web", title: "Web Search", desc: "Multi-provider open web index and grounded citations.", sample: "Web standards W3C", icon: Globe, bg: "from-sky-400 to-blue-600" },
  { cat: "images", title: "Image Search", desc: "Wikimedia Commons, Unsplash, and Pixabay media search.", sample: "Mountain landscape", icon: ImageIcon, bg: "from-violet-500 to-indigo-600" },
  { cat: "videos", title: "Video Search", desc: "YouTube API & Internet Archive open video search.", sample: "Ocean science", icon: Video, bg: "from-rose-500 to-red-600" },
  { cat: "news", title: "World News", desc: "Real-time GDELT global news and RSS feeds.", sample: "", icon: Newspaper, bg: "from-blue-500 to-indigo-600" },
  { cat: "maps", title: "Maps & Places", desc: "Interactive OpenStreetMap Nominatim location explorer.", sample: "Istanbul Turkey", icon: MapPin, bg: "from-rose-400 to-red-500" },
  { cat: "academic", title: "Academic Papers", desc: "OpenAlex & Crossref research search with DOIs.", sample: "Climate adaptation", icon: GraduationCap, bg: "from-indigo-500 to-purple-700" },
  { cat: "books", title: "Books Search", desc: "Open Library catalog with authors, covers, and ISBN.", sample: "History of Science", icon: BookOpen, bg: "from-blue-400 to-blue-700" },
  { cat: "pdf", title: "PDF Documents", desc: "arXiv scientific preprints and Internet Archive PDFs.", sample: "Neural networks", icon: FileText, bg: "from-red-500 to-rose-700" },
  { cat: "shopping", title: "Shopping Discovery", desc: "Legitimate merchant links without fabricated pricing.", sample: "Ergonomic desk chair", icon: ShoppingBag, bg: "from-amber-400 to-orange-500" },
];

export function AllToolsView({ onLaunchAiTool, onLaunchCategory }: AllToolsViewProps) {
  return (
    <div className="mx-auto max-w-[1380px] px-4 sm:px-6 lg:px-8 py-8 space-y-8">
      <div className="max-w-2xl space-y-1.5">
        <h1 className="font-display text-3xl sm:text-4xl font-extrabold tracking-tight text-[#0c2b8f] dark:text-white">
          All <span className="iq-gradient-text">Iqraful Tools</span>
        </h1>
        <p className="text-sm sm:text-base font-medium text-[#1b2f6e] dark:text-slate-300">
          Launch any AI research workflow or specialized global search engine directly.
        </p>
      </div>

      <section className="iq-card rounded-2xl overflow-hidden">
        <div className="iq-assistant-header px-5 py-3 text-white flex items-center gap-2">
          <Sparkles className="h-4.5 w-4.5 text-amber-300" />
          <h2 className="font-display text-base font-bold">AI Research & Synthesis Tools</h2>
        </div>
        <div className="p-5 grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {AI_TOOLS.map(({ mode, title, desc, sample, icon: Icon, bg }) => (
            <button
              key={mode}
              type="button"
              onClick={() => onLaunchAiTool(mode, sample)}
              className="iq-tile group rounded-2xl p-4 text-start transition-all hover:-translate-y-0.5 flex items-start gap-3.5"
            >
              <span className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br ${bg} text-white shadow-md`}>
                <Icon className="h-5 w-5" />
              </span>
              <div className="min-w-0">
                <h3 className="font-display text-sm font-bold text-[#0c1d52] dark:text-white group-hover:text-blue-700 dark:group-hover:text-cyan-300">
                  {title}
                </h3>
                <p className="mt-1 text-xs leading-relaxed text-slate-600 dark:text-slate-300">{desc}</p>
              </div>
            </button>
          ))}
        </div>
      </section>

      <section className="iq-card rounded-2xl overflow-hidden">
        <div className="iq-features-header px-5 py-3 text-white flex items-center gap-2">
          <Globe className="h-4.5 w-4.5 text-cyan-200" />
          <h2 className="font-display text-base font-bold">Specialized Search Engines</h2>
        </div>
        <div className="p-5 grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {SEARCH_ENGINES.map(({ cat, title, desc, sample, icon: Icon, bg }) => (
            <button
              key={cat}
              type="button"
              onClick={() => onLaunchCategory(cat, sample)}
              className="iq-tile group rounded-2xl p-4 text-start transition-all hover:-translate-y-0.5 flex items-start gap-3.5"
            >
              <span className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br ${bg} text-white shadow-md`}>
                <Icon className="h-5 w-5" />
              </span>
              <div className="min-w-0">
                <h3 className="font-display text-sm font-bold text-[#0c1d52] dark:text-white group-hover:text-blue-700 dark:group-hover:text-cyan-300">
                  {title}
                </h3>
                <p className="mt-1 text-xs leading-relaxed text-slate-600 dark:text-slate-300">{desc}</p>
              </div>
            </button>
          ))}
        </div>
      </section>
    </div>
  );
}
