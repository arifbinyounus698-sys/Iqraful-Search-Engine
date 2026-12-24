import fs from "node:fs";
import path from "node:path";

const SITE_URL = "https://iqraful-search-engine-a2ws.vercel.app";
const DIST_DIR = path.resolve(import.meta.dirname, "..", "dist");
const BASE_HTML_PATH = path.join(DIST_DIR, "index.html");

if (!fs.existsSync(BASE_HTML_PATH)) {
  console.error("prerender-seo: dist/index.html not found. Run vite build first.");
  process.exit(1);
}

const baseHtml = fs.readFileSync(BASE_HTML_PATH, "utf8");

function replaceTag(html, regex, replacement) {
  return regex.test(html) ? html.replace(regex, replacement) : html;
}

function buildRouteHtml({ routePath, title, description, robots, heading, bodyParagraphs }) {
  const canonicalUrl = `${SITE_URL}${routePath}`;
  let html = baseHtml;

  html = replaceTag(html, /<title>[\s\S]*?<\/title>/, `<title>${title}</title>`);
  html = replaceTag(
    html,
    /<meta\s+name="description"\s+content="[^"]*"\s*\/>/,
    `<meta name="description" content="${description}" />`
  );
  html = replaceTag(
    html,
    /<meta\s+name="robots"\s+content="[^"]*"\s*\/>/,
    `<meta name="robots" content="${robots}" />`
  );
  html = replaceTag(
    html,
    /<link\s+rel="canonical"\s+href="[^"]*"\s*\/>/,
    `<link rel="canonical" href="${canonicalUrl}" />`
  );
  html = replaceTag(
    html,
    /<meta\s+property="og:title"\s+content="[^"]*"\s*\/>/,
    `<meta property="og:title" content="${title}" />`
  );
  html = replaceTag(
    html,
    /<meta\s+property="og:description"\s+content="[^"]*"\s*\/>/,
    `<meta property="og:description" content="${description}" />`
  );
  html = replaceTag(
    html,
    /<meta\s+property="og:url"\s+content="[^"]*"\s*\/>/,
    `<meta property="og:url" content="${canonicalUrl}" />`
  );
  html = replaceTag(
    html,
    /<meta\s+name="twitter:title"\s+content="[^"]*"\s*\/>/,
    `<meta name="twitter:title" content="${title}" />`
  );
  html = replaceTag(
    html,
    /<meta\s+name="twitter:description"\s+content="[^"]*"\s*\/>/,
    `<meta name="twitter:description" content="${description}" />`
  );

  // Replace progressive-enhancement fallback HTML inside #root so non-JS crawlers see route-specific content
  const fallbackMarkup = [
    `<div style="max-width:840px;margin:0 auto;padding:48px 20px;font-family:system-ui,-apple-system,sans-serif;line-height:1.6;">`,
    `<h1>${heading}</h1>`,
    ...bodyParagraphs.map((p) => `<p>${p}</p>`),
    `<nav aria-label="Primary links"><a href="/">Iqraful Home</a> · <a href="/tools">AI &amp; Search Tools</a></nav>`,
    `</div>`,
  ].join("");

  html = replaceTag(
    html,
    /<div id="root">[\s\S]*?<\/div>\s*<script type="module"/,
    `<div id="root">${fallbackMarkup}</div>\n    <script type="module"`
  );
  return html;
}

const ROUTES = [
  {
    outFile: "tools/index.html",
    routePath: "/tools",
    title: "AI & Search Tools — Iqraful Global AI Search Engine",
    description:
      "Explore Iqraful AI tools including AI Overview, Deep Research, Fact Check, Summarizer, Translator, Compare, Visual Search, Academic Papers, and Books.",
    robots: "index, follow, max-image-preview:large, max-snippet:-1",
    heading: "Iqraful AI & Search Tools",
    bodyParagraphs: [
      "Search Beyond Boundaries with specialized research and discovery tools built into Iqraful Global AI Search Engine.",
      "Use AI Overview, Deep Research, Fact Check, Document Summarization, Translation, Side-by-Side Comparison, Writing Help, Visual Camera Search, Live Voice, and global search across Web, Images, Videos, News, Academic Papers, Books, PDFs, Maps, and Shopping.",
    ],
  },
  {
    outFile: "dashboard/index.html",
    routePath: "/dashboard",
    title: "Dashboard — Iqraful",
    description: "Private user dashboard for saved searches, bookmarks, history, and preferences.",
    robots: "noindex, nofollow",
    heading: "Iqraful User Dashboard",
    bodyParagraphs: ["Sign in to manage your private saved searches, bookmarks, and preferences."],
  },
  {
    outFile: "admin/index.html",
    routePath: "/admin",
    title: "Admin — Iqraful",
    description: "Protected administrative control center.",
    robots: "noindex, nofollow",
    heading: "Iqraful Admin",
    bodyParagraphs: ["Authorized administrator access required."],
  },
  {
    outFile: "chat/index.html",
    routePath: "/chat",
    title: "Anonymous Global Chat — Iqraful",
    description: "Private real-time anonymous chat sessions.",
    robots: "noindex, nofollow",
    heading: "Iqraful Anonymous Global Chat",
    bodyParagraphs: ["Real-time anonymous chat sessions are not indexed by search engines."],
  },
  {
    outFile: "search/index.html",
    routePath: "/search",
    title: "Search Results — Iqraful AI Search Engine",
    description: "Live search results across web, AI answers, news, images, videos, academic papers, books, PDFs, and maps.",
    robots: "noindex, follow",
    heading: "Iqraful Search Results",
    bodyParagraphs: ["Search Beyond Boundaries across live web and research sources."],
  },
];

for (const r of ROUTES) {
  const targetPath = path.join(DIST_DIR, r.outFile);
  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  fs.writeFileSync(targetPath, buildRouteHtml(r), "utf8");
  console.log(`prerender-seo: generated dist/${r.outFile}`);
}
