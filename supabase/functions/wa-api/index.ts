// Supabase Edge Function: wa-api (v1.2.0 - Phase 0 PII decrypt & mask on promo broadcast, race-free CORS allowlist, Fonnte-only active mode)
// Verified against official docs.fonnte.com via Context7 and kirimi.id/docs.
import { createClient } from "jsr:@supabase/supabase-js@2";

const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
  auth: { persistSession: false, autoRefreshToken: false },
});

const ALLOWED_ORIGINS = new Set([
  "https://premiumgaming.vercel.app",
  "http://localhost:3000",
  "http://localhost:5173",
  "http://127.0.0.1:3000",
  "http://127.0.0.1:8000",
  "https://dgmltfhweiisxadmvhpm.supabase.co",
]);
function corsFor(req?: Request): Record<string, string> {
  const origin = req?.headers.get("origin") || "";
  const ok = ALLOWED_ORIGINS.has(origin) || /^https:\/\/premium-?gaming-[a-z0-9-]+\.vercel\.app$/.test(origin) || /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin) || origin === "https://localhost" || origin === "capacitor://localhost";
  return {
    "Access-Control-Allow-Origin": ok ? origin : "https://premiumgaming.vercel.app",
    "Access-Control-Allow-Methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS",
    "Access-Control-Allow-Headers": "Authorization, Content-Type, X-Internal-Key",
    "Vary": "Origin",
  };
}
const CORS: Record<string, string> = corsFor();
async function piiDecMany(vals: Array<string | null | undefined>): Promise<Array<string | null>> {
  if (!vals.length) return [];
  const { data } = await db.rpc("pii_dec_many", { p_vals: vals.map((v) => v ?? null) });
  return Array.isArray(data) ? data.map((x) => (x == null ? null : String(x))) : vals.map((v) => (v ? String(v) : null));
}
function maskPhone(raw?: string | null): string {
  const d = String(raw || "").replace(/\D+/g, "");
  if (d.length < 6) return "***";
  return `${d.slice(0, 3)}***${d.slice(-3)}`;
}
const OWNER_ROLES = new Set(["developer", "owner", "admin"]);
const STAFF_ROLES = new Set(["developer", "owner", "admin", "supervisor", "cashier", "teknisi"]);
const PUB_DEFAULT = "https://premiumgaming.vercel.app";
const enc = new TextEncoder();

const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { ...CORS, "Content-Type": "application/json; charset=utf-8" } });
const err = (status: number, code: string, detail: string) => json({ code, detail }, status);
const b64uDec = (s: string) =>
  Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/") + (s.length % 4 ? "=".repeat(4 - (s.length % 4)) : "")), (c) => c.charCodeAt(0));
const rBody = async (req: Request): Promise<Record<string, unknown>> => { try { return await req.json(); } catch { return {}; } };
const getPath = (u: URL) => {
  let p = u.pathname;
  const idx = p.indexOf("/api/");
  p = idx >= 0 ? p.slice(idx) : p.endsWith("/api") ? "/api" : p.replace(/^\/functions\/v1\/wa-api/, "").replace(/^\/wa-api/, "") || "/";
  return p.length > 1 ? p.replace(/\/+$/, "") : p;
};
const normWa = (raw?: unknown): string | null => {
  if (!raw) return null;
  let d = String(raw).replace(/\D+/g, "");
  if (d.startsWith("00")) d = d.slice(2);
  if (d.startsWith("08")) d = "62" + d.slice(1);
  else if (d.startsWith("8") && d.length >= 9) d = "62" + d;
  return d.startsWith("628") && d.length >= 10 && d.length <= 15 ? d : null;
};

async function getSet(k: string, fb: unknown = null) {
  const { data } = await db.from("app_settings").select("value_json").eq("key", k).maybeSingle();
  if (!data?.value_json) return fb;
  try { return JSON.parse(data.value_json); } catch { return data.value_json; }
}
async function setSet(k: string, val: unknown) {
  await db.from("app_settings").upsert({ key: k, value_json: JSON.stringify(val), updated_at: new Date().toISOString() }, { onConflict: "key" });
}
async function envOrSet(envName: string, setKey: string, fb = ""): Promise<string> {
  const e = Deno.env.get(envName);
  if (e && e.trim()) return e.trim();
  const s = await getSet(setKey, fb);
  return s == null ? fb : String(s).trim();
}
async function getBrand() {
  const { data: b } = await db.from("app_branding").select("*").eq("id", 1).maybeSingle();
  return {
    cafe_name: b?.cafe_name || "Premium Gaming",
    cafe_phone: b?.cafe_phone || "082366644402",
    public_url: b?.public_url || PUB_DEFAULT,
  };
}
let cachedSec: string | null = null;
async function jwtSecret(): Promise<string | null> {
  const e = Deno.env.get("PORTAL_JWT_SECRET"); if (e) return e;
  if (cachedSec) return cachedSec;
  const { data } = await db.from("app_settings").select("value_json").eq("key", "portal_jwt_secret").maybeSingle();
  if (data?.value_json) { try { cachedSec = JSON.parse(data.value_json); return cachedSec; } catch { /* noop */ } }
  return null;
}
async function verifyJwt(tok: string): Promise<Record<string, unknown> | null> {
  try {
    const p = tok.split("."); if (p.length !== 3) return null;
    const sec = await jwtSecret(); if (!sec) return null;
    const k = await crypto.subtle.importKey("raw", enc.encode(sec), { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
    if (!(await crypto.subtle.verify("HMAC", k, b64uDec(p[2]), enc.encode(`${p[0]}.${p[1]}`)))) return null;
    const pl = JSON.parse(new TextDecoder().decode(b64uDec(p[1])));
    return pl.exp && pl.exp >= Math.floor(Date.now() / 1000) ? pl : null;
  } catch { return null; }
}
function isInternalServiceCall(req: Request): boolean {
  const srk = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
  if (!srk) return false;
  const a = req.headers.get("authorization") || "";
  const x = req.headers.get("x-internal-key") || "";
  return x === srk || (a.toLowerCase().startsWith("bearer ") && a.slice(7).trim() === srk);
}
async function reqRole(req: Request, role: "staff" | "owner") {
  const a = req.headers.get("authorization") || "";
  if (!a.toLowerCase().startsWith("bearer ")) return err(401, "unauthorized", "Sesi berakhir - silakan masuk kembali.");
  const pl = await verifyJwt(a.slice(7).trim()); if (!pl?.sub) return err(401, "unauthorized", "Sesi berakhir - silakan masuk kembali.");
  const { data: u } = await db.from("users").select("id,username,full_name,role,is_active").eq("id", Number(pl.sub)).maybeSingle();
  if (!u || !u.is_active) return err(401, "unauthorized", "Akun tidak aktif.");
  if (role === "staff" && !STAFF_ROLES.has(String(u.role))) return err(403, "forbidden", "Akses ditolak.");
  if (role === "owner" && !OWNER_ROLES.has(String(u.role))) return err(403, "forbidden", "Khusus pemilik (owner) / admin.");
  return u;
}
async function recordAudit(actor: string, action: string, target?: string | null, detail?: string | null) {
  try { await db.from("audit_logs").insert({ actor, action, target: target ?? null, detail: detail ?? null, risk_points: 0 }); } catch { /* noop */ }
}
async function logWa(entry: Record<string, unknown>) {
  try { await db.from("wa_logs").insert(entry); } catch { /* noop */ }
}

interface WaConfig {
  enabled: boolean;
  providerOrder: string[];
  senderPhone: string;
  kirimiUserCode: string;
  kirimiSecret: string;
  kirimiApiKey: string;
  kirimiDeviceId: string;
  fonnteAccountToken: string;
  fonnteDeviceToken: string;
  fonnteEnabled: boolean;
}
async function loadWaConfig(): Promise<WaConfig> {
  const [waEn, orderRaw, sender, kUser, kSec, kApi, kDev, fAcc, fDev, fEn] = await Promise.all([
    getSet("wa_enabled", true),
    envOrSet("WA_PROVIDER_ORDER", "wa_provider_order", "fonnte"),
    envOrSet("WA_SENDER_PHONE", "wa_sender_phone", "6282366644402"),
    envOrSet("KIRIMI_USER_CODE", "kirimi_user_code", ""),
    envOrSet("KIRIMI_SECRET_KEY", "kirimi_secret_key", ""),
    envOrSet("KIRIMI_API_KEY", "kirimi_api_key", ""),
    envOrSet("KIRIMI_DEVICE_ID", "kirimi_device_id", ""),
    envOrSet("FONNTE_ACCOUNT_TOKEN", "fonnte_account_token", ""),
    envOrSet("FONNTE_DEVICE_TOKEN", "fonnte_token", ""),
    getSet("fonnte_enabled", true),
  ]);
  // DB setting takes explicit priority when owner switches to fonnte-only; fall back to env var only if DB unset
  const dbOrder = await getSet("wa_provider_order", "");
  const effectiveOrder = (typeof dbOrder === "string" && dbOrder.trim()) ? dbOrder.trim() : (orderRaw || "fonnte");
  const parsedOrder: string[] = String(effectiveOrder).split(",").map((x: string) => x.trim().toLowerCase()).filter((x: string) => x === "kirimi" || x === "fonnte");
  const providerOrder: string[] = parsedOrder.length ? Array.from(new Set(parsedOrder)) : ["fonnte"];
  return {
    enabled: waEn !== false,
    providerOrder,
    senderPhone: sender,
    kirimiUserCode: kUser,
    kirimiSecret: kSec || kApi, // api.kirimi.id accepts both secret key and krm_ api key as `secret`
    kirimiApiKey: kApi,
    kirimiDeviceId: kDev,
    fonnteAccountToken: fAcc,
    fonnteDeviceToken: fDev,
    fonnteEnabled: fEn !== false,
  };
}

function renderTpl(tpl: string, vars: Record<string, unknown>): string {
  return tpl.replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (_, k) => (vars[k] == null ? "" : String(vars[k])));
}

// Verified live against https://api.kirimi.id/v1/user-info and /v1/list-devices
async function probeKirimi(cfg: WaConfig) {
  if (!cfg.kirimiUserCode || !cfg.kirimiSecret) {
    return { configured: false, ready: false, reason: "credentials_missing", active_devices: 0, devices: [] as Array<Record<string, unknown>>, saldo: 0, stats: null };
  }
  try {
    const [uiRes, ldRes] = await Promise.all([
      fetch("https://api.kirimi.id/v1/user-info", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ user_code: cfg.kirimiUserCode, secret: cfg.kirimiSecret }),
      }),
      fetch("https://api.kirimi.id/v1/list-devices", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ user_code: cfg.kirimiUserCode, secret: cfg.kirimiSecret, page: 1, limit: 10 }),
      }),
    ]);
    const ui = await uiRes.json().catch(() => ({}));
    const ld = await ldRes.json().catch(() => ({}));
    const rawDevs: Array<Record<string, unknown>> = Array.isArray(ld?.data?.devices) ? ld.data.devices : (Array.isArray(ld?.data) ? ld.data : []);
    const devices = rawDevs.map((d) => ({
      device_id: d.device_id || d.id || "",
      phone: d.phone || d.nomor || d.number || "",
      name: d.name || d.label || "",
      status: String(d.status || d.connection_status || "unknown").toLowerCase(),
      expired_at: d.expired_at || d.expired || null,
    }));
    const activeDev = devices.find((d) => ["connected", "connect", "active", "open", "ready"].includes(d.status)) || null;
    const configuredDev = cfg.kirimiDeviceId ? devices.find((d) => String(d.device_id) === cfg.kirimiDeviceId) : null;
    const chosenDevId = String((configuredDev || activeDev || {}).device_id || cfg.kirimiDeviceId || "");
    const activeCount = Number(ui?.data?.devices?.active || (activeDev ? 1 : 0));
    const ready = Boolean(ui?.success && activeCount > 0 && chosenDevId);
    return {
      configured: true,
      ready,
      reason: ready ? "ok" : (devices.length === 0 ? "no_device_subscribed" : "device_disconnected"),
      user_code: cfg.kirimiUserCode,
      account_name: ui?.data?.name || null,
      phone: ui?.data?.phone || null,
      saldo: Number(ui?.data?.saldo || 0),
      kuota_ai: Number(ui?.data?.kuota_ai || 0),
      devices_summary: ui?.data?.devices || { total: devices.length, active: activeCount, expired: 0 },
      stats: ui?.data?.stats || null,
      active_device_id: chosenDevId || null,
      devices,
      media_supported: true,
      rate_limit_note: "300 req / 10 menit (/v1/send-message), tanpa batas bulanan pada paket Lite+ (Rp29rb/bln, tidak ada free tier)",
    };
  } catch (e) {
    return { configured: true, ready: false, reason: "network_error", error: String(e), active_devices: 0, devices: [] };
  }
}

// Verified live against https://api.fonnte.com/device & /get-devices (Context7 /websites/fonnte)
async function probeFonnte(cfg: WaConfig) {
  if (!cfg.fonnteDeviceToken && !cfg.fonnteAccountToken) {
    return { configured: false, ready: false, reason: "credentials_missing" };
  }
  try {
    let dev: Record<string, unknown> = {};
    if (cfg.fonnteDeviceToken) {
      const r = await fetch("https://api.fonnte.com/device", { method: "POST", headers: { Authorization: cfg.fonnteDeviceToken } });
      dev = await r.json().catch(() => ({}));
    }
    let accSummary: Record<string, unknown> | null = null;
    if (cfg.fonnteAccountToken) {
      const r2 = await fetch("https://api.fonnte.com/get-devices", { method: "POST", headers: { Authorization: cfg.fonnteAccountToken } });
      const d2 = await r2.json().catch(() => ({}));
      if (d2?.status) accSummary = { devices: Number(d2.devices || 0), connected: Number(d2.connected || 0), deposit: Number(d2.deposit || 0) };
    }
    const statusStr = String(dev.device_status || "disconnect").toLowerCase();
    const hasQuotaField = dev.quota != null && dev.quota !== "";
    const quotaLeft = hasQuotaField ? Number(dev.quota) : null;
    const connected = statusStr === "connect" || statusStr === "connected";
    const ready = Boolean(dev.status && cfg.fonnteEnabled && connected && (quotaLeft == null || quotaLeft > 0));
    return {
      configured: Boolean(cfg.fonnteDeviceToken),
      account_token_configured: Boolean(cfg.fonnteAccountToken),
      ready,
      reason: ready ? "ok" : (!connected ? "device_disconnected" : (quotaLeft != null && quotaLeft <= 0) ? "quota_exhausted" : "disabled"),
      device: dev.device || null,
      name: dev.name || null,
      device_status: statusStr,
      package: dev.package || "Free",
      quota_remaining: quotaLeft != null && Number.isFinite(quotaLeft) ? quotaLeft : null,
      messages_sent: Number(dev.messages || 0),
      attachment_supported: Boolean(dev.attachment),
      expired: dev.expired || null,
      account: accSummary,
    };
  } catch (e) {
    return { configured: Boolean(cfg.fonnteDeviceToken), ready: false, reason: "network_error", error: String(e) };
  }
}

const QUOTA_OR_CONN_RE = /quota|kuota|limit|habis|expired|disconnect|device|plan|saldo|inactive|not connected|rate|unauthorized|429/i;

async function sendViaKirimi(cfg: WaConfig, receiver: string, message: string, mediaUrl?: string | null, fileName?: string | null) {
  if (!cfg.kirimiUserCode || !cfg.kirimiSecret) {
    return { ok: false, fallbackEligible: true, reason: "kirimi_credentials_missing", status: "skipped", httpStatus: 0 };
  }
  let deviceId = cfg.kirimiDeviceId;
  if (!deviceId) {
    const pr = await probeKirimi(cfg);
    if (!pr.ready || !pr.active_device_id) {
      return { ok: false, fallbackEligible: true, reason: `kirimi_${pr.reason || "no_device"}`, status: pr.reason === "no_device_subscribed" ? "skipped" : "quota_exhausted", httpStatus: 0 };
    }
    deviceId = String(pr.active_device_id);
  }
  const payload: Record<string, unknown> = {
    user_code: cfg.kirimiUserCode,
    secret: cfg.kirimiSecret,
    device_id: deviceId,
    receiver,
    message,
  };
  if (mediaUrl && /^https?:\/\//i.test(mediaUrl)) {
    payload.media_url = mediaUrl;
    if (fileName) payload.fileName = fileName;
  }
  try {
    const r = await fetch("https://api.kirimi.id/v1/send-message", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload),
    });
    const d = await r.json().catch(() => ({}));
    // Per official kirimi.id/docs: always verify `success` boolean, not just HTTP status
    if (r.ok && d.success === true) {
      return { ok: true, fallbackEligible: false, status: "sent", httpStatus: r.status, response: d, hasMedia: Boolean(payload.media_url) };
    }
    const msg = String(d.message || d?.data?.code || `HTTP ${r.status}`);
    const isQuota = r.status === 429 || QUOTA_OR_CONN_RE.test(msg);
    return { ok: false, fallbackEligible: true, reason: `kirimi_${isQuota ? "quota_or_conn" : "err"}: ${msg}`.slice(0, 180), status: isQuota ? "quota_exhausted" : "failed", httpStatus: r.status, response: d };
  } catch (e) {
    return { ok: false, fallbackEligible: true, reason: `kirimi_net: ${String(e)}`.slice(0, 180), status: "failed", httpStatus: 0 };
  }
}

async function sendViaFonnte(cfg: WaConfig, target: string, message: string) {
  if (!cfg.fonnteDeviceToken) return { ok: false, reason: "fonnte_token_missing", status: "skipped", httpStatus: 0 };
  if (!cfg.fonnteEnabled) return { ok: false, reason: "fonnte_disabled", status: "skipped", httpStatus: 0 };
  try {
    // Check live quota/status before sending to avoid wasting requests on disconnected/empty devices
    const devR = await fetch("https://api.fonnte.com/device", { method: "POST", headers: { Authorization: cfg.fonnteDeviceToken } });
    const dev = await devR.json().catch(() => ({}));
    if (dev?.status) {
      const ds = String(dev.device_status || "").toLowerCase();
      if (ds !== "connect" && ds !== "connected") {
        return { ok: false, reason: "fonnte_disconnected (scan QR di dashboard fonnte.com untuk 082366644402)", status: "skipped", httpStatus: devR.status };
      }
      if (dev.quota != null && dev.quota !== "" && Number(dev.quota) <= 0) {
        return { ok: false, reason: "fonnte_quota_exhausted", status: "quota_exhausted", httpStatus: devR.status };
      }
    }
    // Per Context7 docs.fonnte.com: Authorization header WITHOUT Bearer prefix; Free tier = text + link only (no url/file!)
    const r = await fetch("https://api.fonnte.com/send", {
      method: "POST",
      headers: { Authorization: cfg.fonnteDeviceToken, "Content-Type": "application/json" },
      body: JSON.stringify({ target, message, countryCode: "62" }),
    });
    const d = await r.json().catch(() => ({}));
    if (r.ok && d.status === true) {
      return { ok: true, status: "sent", httpStatus: r.status, response: d, hasMedia: false };
    }
    const reason = String(d.reason || d.detail || `HTTP ${r.status}`);
    return { ok: false, reason: `fonnte_err: ${reason}`.slice(0, 180), status: QUOTA_OR_CONN_RE.test(reason) ? "quota_exhausted" : "failed", httpStatus: r.status, response: d };
  } catch (e) {
    return { ok: false, reason: `fonnte_net: ${String(e)}`.slice(0, 180), status: "failed", httpStatus: 0 };
  }
}

async function sendWaSmart(opts: {
  receiver: string;
  templateSlug?: string | null;
  vars?: Record<string, unknown>;
  messageKirimi?: string;
  messageFonnte?: string;
  mediaUrl?: string | null;
  fileName?: string | null;
  force?: boolean;
}) {
  const wa = normWa(opts.receiver);
  if (!wa) return { ok: false, reason: "invalid_whatsapp" };
  const cfg = await loadWaConfig();
  if (!cfg.enabled && !opts.force) return { ok: false, skipped: true, reason: "wa_disabled" };
  const brand = await getBrand();
  const vars: Record<string, unknown> = {
    cafe_name: brand.cafe_name,
    nama: "Player",
    username: wa,
    portal_url: `${String(brand.public_url).replace(/\/+$/, "")}/member`,
    ...(opts.vars || {}),
  };
  if (!vars.username) vars.username = String(vars.nama || wa);

  let msgKirimi = opts.messageKirimi || opts.messageFonnte || "";
  let msgFonnte = opts.messageFonnte || opts.messageKirimi || "";
  let mediaUrl = opts.mediaUrl || null;
  if (opts.templateSlug) {
    const { data: tpl } = await db.from("wa_templates").select("*").eq("slug", opts.templateSlug).maybeSingle();
    if (tpl && tpl.is_active) {
      if (!msgKirimi) msgKirimi = renderTpl(String(tpl.body_kirimi), vars);
      if (!msgFonnte) msgFonnte = renderTpl(String(tpl.body_fonnte), vars);
      if (!mediaUrl && tpl.media_url) mediaUrl = String(tpl.media_url);
    }
  }
  if (!msgKirimi && !msgFonnte) return { ok: false, reason: "empty_message" };

  let fallbackFrom: string | null = null;
  let lastReason = "no_provider_configured";
  for (const prov of cfg.providerOrder) {
    if (prov === "kirimi") {
      const res = await sendViaKirimi(cfg, wa, msgKirimi, mediaUrl, opts.fileName);
      await logWa({
        provider: "kirimi", template_slug: opts.templateSlug || null, receiver: wa,
        has_media: Boolean(res.hasMedia), status: res.status, fallback_from: fallbackFrom,
        http_status: res.httpStatus || null, response_summary: res.ok ? "sent" : res.reason,
      });
      if (res.ok) return { ok: true, provider: "kirimi", fallback_from: fallbackFrom, has_media: res.hasMedia, response: res.response };
      lastReason = res.reason || "kirimi_failed";
      fallbackFrom = "kirimi";
      if (!res.fallbackEligible) break;
    } else if (prov === "fonnte") {
      const res = await sendViaFonnte(cfg, wa, msgFonnte);
      await logWa({
        provider: "fonnte", template_slug: opts.templateSlug || null, receiver: wa,
        has_media: false, status: res.status, fallback_from: fallbackFrom,
        http_status: res.httpStatus || null, response_summary: res.ok ? "sent" : res.reason,
      });
      if (res.ok) return { ok: true, provider: "fonnte", fallback_from: fallbackFrom, has_media: false, response: res.response };
      lastReason = res.reason || "fonnte_failed";
      fallbackFrom = "fonnte";
    }
  }
  return { ok: false, reason: lastReason, fallback_from: fallbackFrom };
}

Deno.serve(async (req: Request) => {
  const reqCors = corsFor(req);
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: reqCors });
  const applyCors = (res: Response) => {
    const h = new Headers(res.headers);
    for (const [k, v] of Object.entries(reqCors)) h.set(k, v);
    return new Response(res.body, { status: res.status, statusText: res.statusText, headers: h });
  };
  const handle = async (): Promise<Response> => {
  const url = new URL(req.url), path = getPath(url), method = req.method;
  try {
    if (path === "/api/health" && method === "GET") return json({ status: "ok", backend: "wa-api", version: "1.2.0", auto_reply: false });

    // Internal / staff send endpoint (Kirimi first -> Fonnte link-only fallback)
    if (path === "/api/wa/send" && method === "POST") {
      const internal = isInternalServiceCall(req);
      if (!internal) {
        const u = await reqRole(req, "staff"); if (u instanceof Response) return u;
      }
      const b = await rBody(req);
      const res = await sendWaSmart({
        receiver: String(b.receiver || b.target || b.whatsapp || ""),
        templateSlug: b.template_slug ? String(b.template_slug) : null,
        vars: (b.vars && typeof b.vars === "object") ? (b.vars as Record<string, unknown>) : {},
        messageKirimi: b.message_kirimi ? String(b.message_kirimi) : (b.message ? String(b.message) : ""),
        messageFonnte: b.message_fonnte ? String(b.message_fonnte) : (b.message ? String(b.message) : ""),
        mediaUrl: b.media_url ? String(b.media_url) : null,
        fileName: b.file_name ? String(b.file_name) : null,
        force: Boolean(b.force),
      });
      return json(res, 200);
    }

    // Owner status overview (live Kirimi + live Fonnte + masked keys + recent logs)
    if ((path === "/api/wa/status" || path === "/api/platform/fonnte/status") && method === "GET") {
      const u = await reqRole(req, "owner"); if (u instanceof Response) return u;
      const cfg = await loadWaConfig();
      const kirimiActiveInOrder = cfg.providerOrder.includes("kirimi");
      const [kirimi, fonnte, logsR, tplR] = await Promise.all([
        kirimiActiveInOrder ? probeKirimi(cfg) : Promise.resolve({ configured: Boolean(cfg.kirimiUserCode && cfg.kirimiSecret), ready: false, reason: "disabled_paid_only", user_code: cfg.kirimiUserCode || null, active_devices: 0, devices: [], devices_summary: { total: 0, active: 0, expired: 0 }, saldo: 0, media_supported: true }),
        probeFonnte(cfg),
        db.from("wa_logs").select("*").order("created_at", { ascending: false }).limit(20),
        db.from("wa_templates").select("slug,nama,is_active").order("id"),
      ]);
      const missing: string[] = [];
      if (kirimiActiveInOrder && !kirimi.ready) {
        if (!kirimi.configured) missing.push("Isi kredensial Kirimi.id");
        else if (kirimi.reason === "no_device_subscribed") missing.push("Kirimi.id belum punya device aktif (tidak ada free tier; langganan mulai Lite Rp29.000/bln)");
        else missing.push("Scan QR perangkat Kirimi.id agar terhubung");
      }
      if (cfg.providerOrder.includes("fonnte") && !fonnte.ready) {
        if (!fonnte.configured) missing.push("Isi Device Token Fonnte");
        else if (fonnte.reason === "device_disconnected") missing.push("Fonnte device 6282366644402 masih disconnect (scan QR di dashboard fonnte.com)");
        else if (fonnte.reason === "quota_exhausted") missing.push("Kuota Fonnte habis");
      }
      return json({
        enabled: cfg.enabled,
        mode: kirimiActiveInOrder ? "hybrid" : "fonnte_only",
        auto_reply: false,
        configured: Boolean(kirimi.configured || fonnte.configured),
        provider_order: cfg.providerOrder,
        sender_phone: cfg.senderPhone,
        kirimi: { ...kirimi, device_id_override: cfg.kirimiDeviceId || "", secret_masked: cfg.kirimiSecret ? "********" : "", api_key_masked: cfg.kirimiApiKey ? "********" : "" },
        fonnte: { ...fonnte, enabled: cfg.fonnteEnabled, device_token_masked: cfg.fonnteDeviceToken ? "********" : "", account_token_masked: cfg.fonnteAccountToken ? "********" : "" },
        missing,
        templates_count: (tplR.data || []).length,
        recent_logs: logsR.data || [],
      });
    }

    if (path === "/api/wa/config" && method === "POST") {
      const u = await reqRole(req, "owner"); if (u instanceof Response) return u;
      const b = await rBody(req);
      if (b.wa_enabled !== undefined) await setSet("wa_enabled", Boolean(b.wa_enabled));
      if (b.fonnte_enabled !== undefined) await setSet("fonnte_enabled", Boolean(b.fonnte_enabled));
      if (typeof b.wa_provider_order === "string") {
        const clean: string[] = b.wa_provider_order.split(",").map((x: string) => x.trim().toLowerCase()).filter((x: string) => x === "kirimi" || x === "fonnte");
        if (clean.length) await setSet("wa_provider_order", Array.from(new Set(clean)).join(","));
      }
      if (b.wa_sender_phone !== undefined) {
        const wa = normWa(b.wa_sender_phone);
        if (wa) {
          const localPhone = "0" + wa.slice(2);
          await setSet("wa_sender_phone", wa);
          await db.from("app_branding").update({ cafe_phone: localPhone }).eq("id", 1);
          const rc = await getSet("thermal_receipt_cfg", null);
          if (rc && typeof rc === "object") await setSet("thermal_receipt_cfg", { ...(rc as Record<string, unknown>), whatsapp: localPhone });
        }
      }
      if (typeof b.kirimi_device_id === "string") await setSet("kirimi_device_id", b.kirimi_device_id.trim());
      if (typeof b.kirimi_user_code === "string" && b.kirimi_user_code.trim() && b.kirimi_user_code !== "********") await setSet("kirimi_user_code", b.kirimi_user_code.trim());
      if (typeof b.kirimi_secret_key === "string" && b.kirimi_secret_key.trim() && b.kirimi_secret_key !== "********") await setSet("kirimi_secret_key", b.kirimi_secret_key.trim());
      if (typeof b.kirimi_api_key === "string" && b.kirimi_api_key.trim() && b.kirimi_api_key !== "********") await setSet("kirimi_api_key", b.kirimi_api_key.trim());
      if (typeof b.fonnte_token === "string" && b.fonnte_token.trim() && b.fonnte_token !== "********") await setSet("fonnte_token", b.fonnte_token.trim());
      if (typeof b.fonnte_account_token === "string" && b.fonnte_account_token.trim() && b.fonnte_account_token !== "********") await setSet("fonnte_account_token", b.fonnte_account_token.trim());
      await recordAudit(String(u.username), "wa_config_update", "WhatsApp Gateway", "Konfigurasi Kirimi/Fonnte diperbarui");
      return json({ status: "saved" });
    }

    if (path === "/api/wa/templates" && method === "GET") {
      const u = await reqRole(req, "staff"); if (u instanceof Response) return u;
      const { data } = await db.from("wa_templates").select("*").order("id");
      return json({ templates: data || [] });
    }
    const tplM = path.match(/^\/api\/wa\/templates\/([a-z0-9_]+)$/);
    if (tplM && method === "PATCH") {
      const u = await reqRole(req, "owner"); if (u instanceof Response) return u;
      const b = await rBody(req), upd: Record<string, unknown> = { updated_at: new Date().toISOString(), updated_by: String(u.username) };
      if (typeof b.nama === "string" && b.nama.trim()) upd.nama = b.nama.trim().slice(0, 100);
      if (typeof b.body_kirimi === "string") upd.body_kirimi = b.body_kirimi.slice(0, 3000);
      if (typeof b.body_fonnte === "string") upd.body_fonnte = b.body_fonnte.slice(0, 3000);
      if (b.media_url !== undefined) upd.media_url = b.media_url ? String(b.media_url).trim().slice(0, 500) : null;
      if (b.is_active !== undefined) upd.is_active = Boolean(b.is_active);
      const { data, error } = await db.from("wa_templates").update(upd).eq("slug", tplM[1]).select().single();
      if (error) return err(400, "template_error", error.message);
      await recordAudit(String(u.username), "wa_template_update", tplM[1], "Template pesan WA diperbarui");
      return json({ template: data });
    }

    if ((path === "/api/wa/test" || path === "/api/platform/fonnte/test") && method === "POST") {
      const u = await reqRole(req, "owner"); if (u instanceof Response) return u;
      const b = await rBody(req), br = await getBrand();
      const target = String(b.whatsapp || b.receiver || b.target || "");
      const slug = b.template_slug ? String(b.template_slug) : "";
      const customMsg = b.message ? String(b.message) : "";
      const res = await sendWaSmart({
        receiver: target,
        templateSlug: slug || null,
        vars: {
          nama: "Test User", username: "test_user", kode_member: "PG-TEST", unit: "PS5 01", tier: "PS5",
          durasi: "2 jam", bonus_line: "\nBonus: +30 menit GRATIS", total: "40.000", metode: "TUNAI",
          seat: "PS5 01", items: "Sosis x2", promo_judul: "Main 2 Jam Gratis 30 Menit",
          promo_detail: "Berlaku untuk PS4 & PS5! Main 2, 4, atau 6 jam dapat bonus (+30 menit per 2 jam).", berlaku_sampai: "5 Januari 2027",
          invoice_url: `${String(br.public_url).replace(/\/+$/, "")}/invoice/demo`, code: "123456",
        },
        messageKirimi: slug ? undefined : (customMsg || `Tes kirim WA dari *${br.cafe_name}* via Fonnte (tanpa auto-reply).`),
        messageFonnte: slug ? undefined : (customMsg || `Tes kirim WA dari *${br.cafe_name}* via Fonnte (tanpa auto-reply).`),
        mediaUrl: b.media_url ? String(b.media_url) : null,
        force: true,
      });
      return json(res, 200);
    }

    if (path === "/api/wa/send-promo" && method === "POST") {
      const u = await reqRole(req, "owner"); if (u instanceof Response) return u;
      const b = await rBody(req);
      const promoJudul = String(b.promo_judul || "").trim();
      const promoDetail = String(b.promo_detail || "").trim();
      const berlaku = String(b.berlaku_sampai || "selama persediaan ada").trim();
      const mediaUrl = b.media_url ? String(b.media_url).trim() : null;
      if (!promoJudul || !promoDetail) return err(422, "invalid_promo", "Judul dan detail promo wajib diisi.");
      let targets: Array<{ nama: string; hp: string }> = [];
      if (b.whatsapp) {
        targets = [{ nama: String(b.nama || "Pelanggan"), hp: String(b.whatsapp) }];
      } else {
        const { data: mems } = await db.from("members").select("nama,hp").not("hp", "is", null).limit(50);
        const rawList = (mems || []).filter((m: { hp?: string | null }) => Boolean(m.hp));
        const decHps = await piiDecMany(rawList.map((m: { hp: string }) => m.hp));
        targets = rawList
          .map((m: { nama: string; hp: string }, i: number) => ({ nama: m.nama, hp: decHps[i] || "" }))
          .filter((t) => Boolean(normWa(t.hp)));
      }
      if (!targets.length) return err(404, "no_targets", "Tidak ada nomor tujuan member.");
      const results = [];
      for (const t of targets.slice(0, 20)) {
        const r = await sendWaSmart({
          receiver: t.hp, templateSlug: "promo_bonus",
          vars: { nama: t.nama, promo_judul: promoJudul, promo_detail: promoDetail, berlaku_sampai: berlaku },
          mediaUrl,
        });
        results.push({ hp: maskPhone(t.hp), ok: r.ok, provider: (r as Record<string, unknown>).provider || null, reason: (r as Record<string, unknown>).reason || null });
      }
      return json({ sent: results.filter((x) => x.ok).length, failed: results.filter((x) => !x.ok).length, results });
    }

    return err(404, "not_found", `Endpoint ${method} ${path} belum tersedia di wa-api.`);
  } catch (e) { console.error("wa-api error:", e); return err(500, "internal_error", "Terjadi kesalahan internal server."); }
  };
  return applyCors(await handle());
});
