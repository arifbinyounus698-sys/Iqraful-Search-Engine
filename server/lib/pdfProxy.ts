import dns from "dns/promises";
import net from "net";
import { isSafeHttpUrl } from "./gemini.ts";

const MAX_PDF_BYTES = 15 * 1024 * 1024; // 15 MB hard cap
const MAX_REDIRECTS = 5;
const FETCH_TIMEOUT_MS = 15_000;
const PDF_UA = "IqrafulGlobalSearch/1.0 (+https://iqraful.search; Arif Bin Younus)";

// Hosts that host public open-access academic PDFs / books and are commonly linked from Iqraful results.
// Other public HTTPS hosts are still checked with strict DNS + private IP blocking so no internal address can ever be fetched.
const ARCHIVE_METADATA_HOST = "archive.org";

function isPrivateIpv4(ip: string): boolean {
  const parts = ip.split(".").map((p) => Number(p));
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) return true;
  const [a, b] = parts;
  if (a === 0 || a === 10 || a === 127) return true; // 0.0.0.0/8, 10.0.0.0/8, 127.0.0.0/8
  if (a === 169 && b === 254) return true; // link-local / cloud metadata 169.254.0.0/16
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
  if (a === 192 && b === 168) return true; // 192.168.0.0/16
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 100.64.0.0/10
  if (a >= 224) return true; // multicast / reserved
  return false;
}

function isPrivateIpv6(ip: string): boolean {
  const lower = ip.toLowerCase();
  if (lower === "::1" || lower === "::" || lower === "0:0:0:0:0:0:0:1") return true;
  if (lower.startsWith("fc") || lower.startsWith("fd")) return true; // ULA fc00::/7
  if (lower.startsWith("fe80:") || lower.startsWith("fe9") || lower.startsWith("fea") || lower.startsWith("feb")) return true; // link-local
  if (lower.startsWith("::ffff:")) {
    const mapped = lower.slice(7);
    if (net.isIPv4(mapped)) return isPrivateIpv4(mapped);
  }
  return false;
}

function isBlockedIp(ip: string): boolean {
  const family = net.isIP(ip);
  if (family === 4) return isPrivateIpv4(ip);
  if (family === 6) return isPrivateIpv6(ip);
  return true;
}

async function assertPublicHttpUrl(rawUrl: string): Promise<URL> {
  if (!isSafeHttpUrl(rawUrl)) {
    throw new Error("Only http and https URLs are supported.");
  }
  const parsed = new URL(rawUrl);
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (!host || host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal")) {
    throw new Error("Access to local or internal hosts is not permitted.");
  }
  if (parsed.username || parsed.password) {
    throw new Error("URLs containing credentials are not permitted.");
  }

  // Direct IP literal check
  if (net.isIP(host)) {
    if (isBlockedIp(host)) {
      throw new Error("Access to private or reserved IP ranges is not permitted.");
    }
    return parsed;
  }

  // Resolve all DNS addresses and reject any private/reserved/metadata IP
  const records = await dns.lookup(host, { all: true, verbatim: true });
  if (!records || records.length === 0) {
    throw new Error("Unable to resolve document host.");
  }
  for (const rec of records) {
    if (isBlockedIp(rec.address)) {
      throw new Error("Access to private or internal network addresses is not permitted.");
    }
  }
  return parsed;
}

async function fetchWithSafeRedirects(initialUrl: string, accept: string, timeoutMs = FETCH_TIMEOUT_MS): Promise<Response> {
  let currentUrl = initialUrl;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const safeUrl = await assertPublicHttpUrl(currentUrl);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let res: Response;
    try {
      res = await fetch(safeUrl.toString(), {
        method: "GET",
        redirect: "manual",
        signal: controller.signal,
        headers: {
          "User-Agent": PDF_UA,
          Accept: accept,
        },
      });
    } finally {
      clearTimeout(timer);
    }

    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get("location");
      if (!location) {
        throw new Error("Upstream redirect was missing a destination.");
      }
      currentUrl = new URL(location, safeUrl.toString()).toString();
      continue;
    }

    return res;
  }
  throw new Error("Too many redirects while loading document.");
}

async function readStreamWithLimit(res: Response, maxBytes: number): Promise<Buffer> {
  const lenHeader = Number(res.headers.get("content-length") ?? "0");
  if (lenHeader > maxBytes) {
    throw new Error("This PDF exceeds the 15 MB in-browser preview limit.");
  }

  if (!res.body) {
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > maxBytes) {
      throw new Error("This PDF exceeds the 15 MB in-browser preview limit.");
    }
    return buf;
  }

  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel();
          throw new Error("This PDF exceeds the 15 MB in-browser preview limit.");
        }
        chunks.push(value);
      }
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks);
}

/**
 * Resolves common academic/book landing URLs (like arXiv /abs/ or Internet Archive /details/)
 * to a direct downloadable PDF URL when publicly available.
 */
export async function resolveCandidatePdfUrl(rawUrl: string): Promise<string> {
  const parsed = await assertPublicHttpUrl(rawUrl);
  const host = parsed.hostname.toLowerCase();

  // arXiv abstract -> direct PDF URL
  if (host === "arxiv.org" || host === "export.arxiv.org") {
    const absMatch = parsed.pathname.match(/^\/abs\/([^?#]+)/i);
    if (absMatch) {
      return `https://arxiv.org/pdf/${absMatch[1]}.pdf`;
    }
    if (parsed.pathname.startsWith("/pdf/") && !parsed.pathname.endsWith(".pdf")) {
      return `https://arxiv.org${parsed.pathname}.pdf`;
    }
  }

  // Internet Archive item details page -> lookup public PDF file in metadata API
  if (host === ARCHIVE_METADATA_HOST || host === `www.${ARCHIVE_METADATA_HOST}`) {
    const detailsMatch = parsed.pathname.match(/^\/details\/([^/?#]+)/i);
    if (detailsMatch) {
      const identifier = detailsMatch[1];
      const metaUrl = `https://archive.org/metadata/${encodeURIComponent(identifier)}`;
      const metaRes = await fetchWithSafeRedirects(metaUrl, "application/json", 8000);
      if (!metaRes.ok) {
        throw new Error("Unable to locate a downloadable PDF on Internet Archive.");
      }
      const metaJson = (await metaRes.json()) as {
        files?: Array<{ name?: string; format?: string; source?: string; private?: string }>;
      };
      const pdfFile = (metaJson.files ?? []).find((f) => {
        if (!f.name || f.private === "true") return false;
        const lower = f.name.toLowerCase();
        return lower.endsWith(".pdf") && !lower.includes("_encrypted");
      });
      if (!pdfFile?.name) {
        throw new Error(
          "This Internet Archive item does not provide a public direct PDF (it may be borrow-only or another format). You can open the original page or upload your own PDF."
        );
      }
      return `https://archive.org/download/${encodeURIComponent(identifier)}/${pdfFile.name
        .split("/")
        .map(encodeURIComponent)
        .join("/")}`;
    }
  }

  // Open Library work/edition page does not host raw PDFs directly
  if (host === "openlibrary.org" || host === "www.openlibrary.org") {
    throw new Error(
      "Open Library provides book metadata and lending links rather than direct PDFs. Open the original link to check availability, or upload a local PDF to read and summarize."
    );
  }

  return parsed.toString();
}

export async function fetchVerifiedPdfBuffer(rawUrl: string): Promise<{
  buffer: Buffer;
  resolvedUrl: string;
  filename: string;
}> {
  const candidateUrl = await resolveCandidatePdfUrl(rawUrl);
  const res = await fetchWithSafeRedirects(candidateUrl, "application/pdf,application/octet-stream;q=0.9,*/*;q=0.2");
  if (!res.ok) {
    throw new Error(
      res.status === 403 || res.status === 401
        ? "The publisher restricts automated PDF loading. Open the original link in a new tab or upload a local copy."
        : `Could not load PDF from source (HTTP ${res.status}).`
    );
  }

  const buffer = await readStreamWithLimit(res, MAX_PDF_BYTES);
  if (buffer.length < 5) {
    throw new Error("The source returned an empty file.");
  }

  // Verify actual PDF magic header (%PDF-) to avoid proxying HTML error pages or scripts
  const headerProbe = buffer.subarray(0, 1024).toString("latin1");
  if (!headerProbe.includes("%PDF-")) {
    throw new Error(
      "This link did not return a direct PDF document (it may be a publisher landing page). Open the original link or upload a local PDF."
    );
  }

  let filename = "document.pdf";
  try {
    const parsed = new URL(candidateUrl);
    const lastSeg = decodeURIComponent(parsed.pathname.split("/").filter(Boolean).pop() || "document.pdf");
    const safeName = lastSeg.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 80);
    filename = safeName.toLowerCase().endsWith(".pdf") ? safeName : `${safeName}.pdf`;
  } catch {
    filename = "document.pdf";
  }

  return { buffer, resolvedUrl: candidateUrl, filename };
}
