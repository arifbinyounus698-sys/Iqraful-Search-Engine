import fs from "fs";
import path from "path";

const EXPECTED_001_TABLES = [
  "profiles",
  "search_history",
  "saved_searches",
  "bookmarks",
  "ai_conversations",
  "ai_messages",
  "user_preferences",
  "search_feedback",
] as const;

const EXPECTED_002_TABLES = [
  "anon_chat_sessions",
  "anon_chat_rooms",
  "anon_chat_messages",
  "anon_chat_blocks",
  "anon_chat_reports",
] as const;

const EXPECTED_RPCS = [
  "match_anonymous_chat_session",
  "cleanup_expired_anonymous_chat",
] as const;

function extractProjectRef(supabaseUrl: string): string | null {
  try {
    const parsed = new URL(supabaseUrl.trim());
    const host = parsed.hostname; // e.g. <project-ref>.supabase.co
    const match = host.match(/^([a-z0-9]{15,30})\.supabase\.(co|in|red)$/i);
    return match ? match[1] : null;
  } catch {
    return null;
  }
}

async function runManagementQuery(
  projectRef: string,
  accessToken: string,
  query: string
): Promise<{ ok: boolean; status: number; rows?: Array<Record<string, unknown>>; error?: string }> {
  const endpoint = `https://api.supabase.com/v1/projects/${projectRef}/database/query`;
  const res = await fetch(endpoint, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ query }),
  });

  if (!res.ok) {
    const text = await res.text().catch(() => "");
    let message = `Management API returned HTTP ${res.status}`;
    try {
      const parsed = JSON.parse(text) as { message?: string; error?: string };
      if (parsed.message) message = parsed.message;
      else if (parsed.error) message = parsed.error;
    } catch {
      // Keep status message without exposing raw bodies
    }
    return { ok: false, status: res.status, error: message };
  }

  const data = (await res.json().catch(() => [])) as Array<Record<string, unknown>>;
  return { ok: true, status: res.status, rows: Array.isArray(data) ? data : [] };
}

export interface MigrationReport {
  ok: boolean;
  stepFailed?: string;
  error?: string;
  migration001: "applied" | "already_present" | "failed" | "skipped";
  migration002: "applied" | "already_present" | "failed" | "skipped";
  tablesFound: Record<string, boolean>;
  rlsEnabled: Record<string, boolean>;
  rpcsFound: Record<string, boolean>;
  indexesCount: number;
  policiesCount: number;
  realtimeColumnsReady: boolean;
  schemaReloaded: boolean;
}

export async function inspectAndApplySupabaseMigrations(): Promise<MigrationReport> {
  const supabaseUrl = process.env.SUPABASE_URL?.trim() || "";
  const accessToken = process.env.SUPABASE_ACCESS_TOKEN?.trim() || "";

  const baseReport: MigrationReport = {
    ok: false,
    migration001: "skipped",
    migration002: "skipped",
    tablesFound: {},
    rlsEnabled: {},
    rpcsFound: {},
    indexesCount: 0,
    policiesCount: 0,
    realtimeColumnsReady: false,
    schemaReloaded: false,
  };

  if (!supabaseUrl) {
    return { ...baseReport, stepFailed: "env", error: "SUPABASE_URL is not configured." };
  }
  if (!accessToken) {
    return { ...baseReport, stepFailed: "auth", error: "SUPABASE_ACCESS_TOKEN is not configured in Secrets." };
  }

  const projectRef = extractProjectRef(supabaseUrl);
  if (!projectRef) {
    return { ...baseReport, stepFailed: "project_ref", error: "Could not derive Supabase project ref from SUPABASE_URL." };
  }

  // 1. Inspect existing tables (non-destructive read)
  const inspectTablesSql = `
    select tablename, rowsecurity
    from pg_tables
    where schemaname = 'public'
    order by tablename;
  `;
  const existingRes = await runManagementQuery(projectRef, accessToken, inspectTablesSql);
  if (!existingRes.ok) {
    return {
      ...baseReport,
      stepFailed: "inspect",
      error: existingRes.error || "Management API query authorization failed.",
    };
  }

  const existingSet = new Set((existingRes.rows ?? []).map((r) => String(r.tablename)));
  const all001Present = EXPECTED_001_TABLES.every((t) => existingSet.has(t));
  const all002Present = EXPECTED_002_TABLES.every((t) => existingSet.has(t));

  // 2. Apply 001_initial_schema.sql safely if any 001 table is missing
  if (all001Present) {
    baseReport.migration001 = "already_present";
  } else {
    const sql001Path = path.resolve(process.cwd(), "supabase/migrations/001_initial_schema.sql");
    const sql001 = fs.readFileSync(sql001Path, "utf8");
    const res001 = await runManagementQuery(projectRef, accessToken, sql001);
    if (!res001.ok) {
      return {
        ...baseReport,
        migration001: "failed",
        stepFailed: "001_initial_schema.sql",
        error: res001.error,
      };
    }
    baseReport.migration001 = "applied";
  }

  // 3. Apply 002_anonymous_chat.sql (fully idempotent; includes inbox_channel & channel_secret)
  const sql002Path = path.resolve(process.cwd(), "supabase/migrations/002_anonymous_chat.sql");
  const sql002 = fs.readFileSync(sql002Path, "utf8");
  const res002 = await runManagementQuery(projectRef, accessToken, sql002);
  if (!res002.ok) {
    return {
      ...baseReport,
      migration002: "failed",
      stepFailed: "002_anonymous_chat.sql",
      error: res002.error,
    };
  }
  baseReport.migration002 = all002Present ? "already_present" : "applied";

  // 4. Reload PostgREST schema cache so new tables & RPCs are immediately visible
  const reloadRes = await runManagementQuery(projectRef, accessToken, `notify pgrst, 'reload schema';`);
  baseReport.schemaReloaded = reloadRes.ok;

  // 5. Verify all 13 tables, RLS status, both RPCs, columns, indexes, and policies
  const verifyTablesRes = await runManagementQuery(projectRef, accessToken, inspectTablesSql);
  const tableRows = verifyTablesRes.rows ?? [];
  for (const name of [...EXPECTED_001_TABLES, ...EXPECTED_002_TABLES]) {
    const match = tableRows.find((r) => String(r.tablename) === name);
    baseReport.tablesFound[name] = Boolean(match);
    baseReport.rlsEnabled[name] = Boolean(match?.rowsecurity);
  }

  const verifyRpcsRes = await runManagementQuery(
    projectRef,
    accessToken,
    `select proname from pg_proc p join pg_namespace n on p.pronamespace = n.oid where n.nspname = 'public' and proname in ('match_anonymous_chat_session', 'cleanup_expired_anonymous_chat');`
  );
  const rpcSet = new Set((verifyRpcsRes.rows ?? []).map((r) => String(r.proname)));
  for (const fn of EXPECTED_RPCS) {
    baseReport.rpcsFound[fn] = rpcSet.has(fn);
  }

  const colsRes = await runManagementQuery(
    projectRef,
    accessToken,
    `select table_name, column_name from information_schema.columns where table_schema = 'public' and ((table_name = 'anon_chat_sessions' and column_name = 'inbox_channel') or (table_name = 'anon_chat_rooms' and column_name = 'channel_secret'));`
  );
  baseReport.realtimeColumnsReady = (colsRes.rows ?? []).length === 2;

  const idxRes = await runManagementQuery(
    projectRef,
    accessToken,
    `select count(*)::int as cnt from pg_indexes where schemaname = 'public' and (tablename = any(array['profiles','search_history','saved_searches','bookmarks','ai_conversations','ai_messages','user_preferences','search_feedback','anon_chat_sessions','anon_chat_rooms','anon_chat_messages','anon_chat_blocks','anon_chat_reports']));`
  );
  baseReport.indexesCount = Number(idxRes.rows?.[0]?.cnt ?? 0);

  const polRes = await runManagementQuery(
    projectRef,
    accessToken,
    `select count(*)::int as cnt from pg_policies where schemaname = 'public';`
  );
  baseReport.policiesCount = Number(polRes.rows?.[0]?.cnt ?? 0);

  const allTablesOk = Object.values(baseReport.tablesFound).every(Boolean);
  const allRlsOk = Object.values(baseReport.rlsEnabled).every(Boolean);
  const allRpcsOk = Object.values(baseReport.rpcsFound).every(Boolean);
  baseReport.ok = allTablesOk && allRlsOk && allRpcsOk && baseReport.realtimeColumnsReady;

  return baseReport;
}
