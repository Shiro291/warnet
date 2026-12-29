// Shared JWT auth, RBAC, PII helpers, and settings access for ArenaOS Edge Functions
import { b64uDec, enc, errRes, nowIso } from "./http.ts";

export const OWNER_ROLES = new Set(["developer", "owner", "admin"]);
export const STAFF_ROLES = new Set(["developer", "owner", "admin", "supervisor", "cashier", "teknisi"]);

// deno-lint-ignore no-explicit-any
export type SupaClient = any;

export function createEdgeHelpers(db: SupaClient, getCors: () => Record<string, string>) {
  let cachedSec: string | null = null;

  async function jwtSecret(): Promise<string | null> {
    const e = Deno.env.get("PORTAL_JWT_SECRET");
    if (e) return e;
    if (cachedSec) return cachedSec;
    const { data } = await db.from("app_settings").select("value_json").eq("key", "portal_jwt_secret").maybeSingle();
    if (data?.value_json) {
      try { cachedSec = JSON.parse(data.value_json); return cachedSec; } catch { /* noop */ }
    }
    return null;
  }

  async function verifyJwt(tok: string): Promise<Record<string, unknown> | null> {
    try {
      const p = tok.split(".");
      if (p.length !== 3) return null;
      const sec = await jwtSecret();
      if (!sec) return null;
      const k = await crypto.subtle.importKey("raw", enc.encode(sec), { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
      if (!(await crypto.subtle.verify("HMAC", k, b64uDec(p[2]), enc.encode(`${p[0]}.${p[1]}`)))) return null;
      const pl = JSON.parse(new TextDecoder().decode(b64uDec(p[1])));
      return pl.exp && pl.exp >= Math.floor(Date.now() / 1000) ? pl : null;
    } catch { return null; }
  }

  async function reqRole(req: Request, role: "any" | "member" | "staff" | "owner") {
    const cors = getCors();
    const a = req.headers.get("authorization") || "";
    if (!a.toLowerCase().startsWith("bearer ")) return errRes(401, "unauthorized", "Sesi berakhir - silakan masuk kembali.", cors);
    const pl = await verifyJwt(a.slice(7).trim());
    if (!pl?.sub) return errRes(401, "unauthorized", "Sesi berakhir - silakan masuk kembali.", cors);
    const { data: u } = await db.from("users").select("id,username,full_name,role,member_id,is_active,branch_id").eq("id", Number(pl.sub)).maybeSingle();
    if (!u || !u.is_active) return errRes(401, "unauthorized", "Akun tidak aktif.", cors);
    const r = String(u.role || "");
    if (role === "member" && r !== "member") return errRes(403, "forbidden", "Khusus akun member.", cors);
    if (role === "staff" && !STAFF_ROLES.has(r)) return errRes(403, "forbidden", "Akses ditolak.", cors);
    if (role === "owner" && !OWNER_ROLES.has(r)) return errRes(403, "forbidden", "Khusus pemilik (owner) / admin.", cors);
    return u;
  }

  async function getSet<T = unknown>(key: string, fallback: T): Promise<T> {
    const { data } = await db.from("app_settings").select("value_json").eq("key", key).maybeSingle();
    if (!data?.value_json) return fallback;
    try { return JSON.parse(data.value_json) as T; } catch { return data.value_json as T; }
  }

  async function setSet(key: string, val: unknown): Promise<void> {
    await db.from("app_settings").upsert({ key, value_json: JSON.stringify(val), updated_at: nowIso() }, { onConflict: "key" });
  }

  async function piiDec(val?: unknown): Promise<string | null> {
    if (val == null || val === "") return null;
    const s = String(val);
    if (!s.startsWith("enc:v1:")) return s;
    const { data } = await db.rpc("pii_dec", { p_cipher: s });
    return data == null ? null : String(data);
  }

  async function piiEnc(val?: unknown): Promise<string | null> {
    if (val == null || val === "") return null;
    const { data } = await db.rpc("pii_enc", { p_plain: String(val) });
    return data == null ? null : String(data);
  }

  async function piiDecMany(vals: Array<string | null | undefined>): Promise<Array<string | null>> {
    if (!vals.length) return [];
    const { data } = await db.rpc("pii_dec_many", { p_vals: vals.map((v) => v ?? null) });
    return Array.isArray(data) ? data.map((x) => (x == null ? null : String(x))) : vals.map((v) => (v ? String(v) : null));
  }

  async function recordAudit(actor: string, action: string, target?: string | null, detail?: string | null, riskPoints = 0) {
    try {
      await db.from("audit_logs").insert({ actor, action, target: target ?? null, detail: detail ?? null, risk_points: riskPoints });
    } catch { /* noop */ }
  }

  async function logError(source: string, message: string, meta: Record<string, unknown> = {}, route?: string, code?: string, actor?: string, level: "warn" | "error" | "critical" = "error") {
    try {
      await db.from("error_logs").insert({
        source: source.slice(0, 60),
        level,
        route: route ? route.slice(0, 120) : null,
        code: code ? code.slice(0, 60) : null,
        message: message.slice(0, 500),
        meta,
        actor: actor ? actor.slice(0, 80) : null,
      });
    } catch { /* noop */ }
  }

  async function checkRate(bucket: string, limit: number, windowSeconds: number): Promise<Response | null> {
    const { data, error } = await db.rpc("check_rate_limit", { p_bucket: bucket, p_limit: limit, p_window_seconds: windowSeconds });
    if (error || !data) return null;
    if (!data.allowed) {
      return new Response(JSON.stringify({ code: "rate_limited", detail: `Terlalu banyak percobaan. Coba lagi dalam ${data.retry_after || 60} detik.` }), {
        status: 429,
        headers: { ...getCors(), "Content-Type": "application/json; charset=utf-8", "Retry-After": String(data.retry_after || 60) },
      });
    }
    return null;
  }

  return { jwtSecret, verifyJwt, reqRole, getSet, setSet, piiDec, piiEnc, piiDecMany, recordAudit, logError, checkRate };
}
