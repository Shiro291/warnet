// Supabase Edge Function: portal-api (v9.3 - Phase 0 strict CORS allowlist + saved_credit_rp anti cross-tier arbitrage)
import { createClient } from "jsr:@supabase/supabase-js@2";
import QRCode from "npm:qrcode@1.5.4";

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
    "Access-Control-Allow-Headers": "Authorization, Content-Type, X-Webhook-Secret",
    "Vary": "Origin",
  };
}
const CORS: Record<string, string> = corsFor();
const OWNER_ROLES = new Set(["developer", "owner", "admin"]);
const STAFF_ROLES = new Set(["developer", "owner", "admin", "supervisor", "cashier", "teknisi"]);
const SENSITIVE_KEYS = new Set(["fonnte_token", "fonnte_account_token", "kirimi_secret_key", "kirimi_api_key", "brevo_api_key", "resend_api_key", "telegram_bot_token", "qris_webhook_secret"]);
function getClientIp(req: Request): string {
  const cf = req.headers.get("cf-connecting-ip");
  if (cf) return cf.trim().slice(0, 64);
  const xff = req.headers.get("x-forwarded-for");
  if (xff) return xff.split(",")[0].trim().slice(0, 64);
  return (req.headers.get("x-real-ip") || "unknown").trim().slice(0, 64);
}
async function checkRate(bucket: string, limit: number, windowSeconds: number): Promise<Response | null> {
  const { data, error } = await db.rpc("check_rate_limit", { p_bucket: bucket, p_limit: limit, p_window_seconds: windowSeconds });
  if (error || !data) return null;
  if (!data.allowed) {
    return new Response(JSON.stringify({ code: "rate_limited", detail: `Terlalu banyak percobaan. Coba lagi dalam ${data.retry_after || 60} detik.` }), {
      status: 429, headers: { ...CORS, "Content-Type": "application/json; charset=utf-8", "Retry-After": String(data.retry_after || 60) },
    });
  }
  return null;
}
const validEmail = (e?: string | null) => !!e && e.trim().length <= 160 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e.trim());
const WEAK_PWS = new Set(["123456", "12345678", "password", "qwerty", "111111", "000000", "654321", "123123"]);
const PBKDF2_ITERS = 120_000;
const MAX_IMAGE_LEN = 1_048_576; // strictly <= 1 MB base64 data URL
const DEFAULT_QRIS = "00020101021126610016ID.CO.SHOPEE.WWW01189360091800245327800208245327800303UMI51440014ID.CO.QRIS.WWW0215ID10266707592280303UMI5204581653033605802ID5914Premium Gaming6013JAKARTA PUSAT61051061062070703A01630446A4";
const PUB_DEFAULT = "https://premiumgaming.vercel.app";
const enc = new TextEncoder();

const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { ...CORS, "Content-Type": "application/json; charset=utf-8" } });
const err = (status: number, code: string, detail: string) => json({ code, detail }, status);
const toHex = (b: Uint8Array) => Array.from(b).map((x) => x.toString(16).padStart(2, "0")).join("");
const fromHex = (h: string) => Uint8Array.from({ length: h.length / 2 }, (_, i) => parseInt(h.slice(i * 2, i * 2 + 2), 16));
const b64uEnc = (b: Uint8Array) => btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const b64uDec = (s: string) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/") + (s.length % 4 ? "=".repeat(4 - (s.length % 4)) : "")), (c) => c.charCodeAt(0));
const tsEq = (a: string, b: string) => { if (a.length !== b.length) return false; let d = 0; for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i); return d === 0; };
const randHex = (n: number) => { const b = new Uint8Array(n); crypto.getRandomValues(b); return toHex(b); };
const nowIso = () => new Date().toISOString();
const computePrice = (pph: number, m: number) => (m <= 0 || pph <= 0 ? 0 : Math.round(((pph * m) / 60) / 100) * 100);
const parsePosInt = (v: unknown, min: number, max: number): number | null => {
  const n = Number(v); return Number.isFinite(n) && Number.isInteger(n) && n >= min && n <= max ? n : null;
};
const isValidImageUrl = (v: string): boolean => {
  if (!v) return true;
  if (v.length > MAX_IMAGE_LEN) return false;
  return /^data:image\/(webp|jpeg|jpg|png);base64,[A-Za-z0-9+/=]+$/.test(v) || /^https?:\/\//i.test(v);
};
const detectConsole = (name: string, deviceType = "ps"): string => {
  const s = `${name}`.toLowerCase();
  if (s.includes("ps5") || s.includes("ps 5") || s.includes("playstation 5")) return "ps5";
  if (s.includes("ps4") || s.includes("ps 4") || s.includes("playstation 4")) return "ps4";
  if (s.includes("ps3") || s.includes("ps 3") || s.includes("playstation 3")) return "ps3";
  if (deviceType === "pc") return "pc";
  return s.includes("vip") ? "ps5" : "ps4";
};
const normWa = (raw?: string | null) => {
  if (!raw) return null;
  let d = raw.replace(/\D+/g, "");
  if (d.startsWith("00")) d = d.slice(2);
  if (d.startsWith("08")) d = "62" + d.slice(1);
  else if (d.startsWith("8") && d.length >= 9) d = "62" + d;
  return d.startsWith("628") && d.length >= 10 && d.length <= 15 ? d : null;
};

function crc16(payload: string): string {
  let c = 0xffff;
  for (let i = 0; i < payload.length; i++) {
    c ^= payload.charCodeAt(i) << 8;
    for (let j = 0; j < 8; j++) c = c & 0x8000 ? ((c << 1) ^ 0x1021) & 0xffff : (c << 1) & 0xffff;
  }
  return c.toString(16).toUpperCase().padStart(4, "0");
}
function dynamicQris(staticPayload: string, amount?: number, mode: "hybrid" | "dynamic" | "static" = "hybrid"): string {
  const clean = (staticPayload || DEFAULT_QRIS).trim();
  if (!amount || amount <= 0 || mode === "static") return clean;
  const idx = clean.indexOf("6304"), body = idx >= 0 ? clean.slice(0, idx) : clean;
  const tags: Array<[string, string]> = [];
  for (let i = 0; i + 4 <= body.length;) {
    const id = body.slice(i, i + 2), len = parseInt(body.slice(i + 2, i + 4), 10);
    if (isNaN(len) || i + 4 + len > body.length) break;
    const val = body.slice(i + 4, i + 4 + len); i += 4 + len;
    if (id === "01") tags.push([id, mode === "dynamic" ? "12" : "11"]);
    else if (id !== "54" && id !== "63") tags.push([id, val]);
  }
  const amt = String(Math.round(amount)), out: string[] = [];
  let ins = false;
  for (const [k, v] of tags) {
    if (!ins && parseInt(k, 10) > 54) { out.push(`54${String(amt.length).padStart(2, "0")}${amt}`); ins = true; }
    out.push(`${k}${String(v.length).padStart(2, "0")}${v}`);
  }
  if (!ins) out.push(`54${String(amt.length).padStart(2, "0")}${amt}`);
  const raw = out.join("") + "6304";
  return raw + crc16(raw);
}

async function hashPw(pw: string): Promise<string> {
  const salt = new Uint8Array(16); crypto.getRandomValues(salt);
  const k = await crypto.subtle.importKey("raw", enc.encode(pw), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", salt, iterations: PBKDF2_ITERS, hash: "SHA-256" }, k, 256);
  return `pbkdf2_sha256$${PBKDF2_ITERS}$${toHex(salt)}$${toHex(new Uint8Array(bits))}`;
}
async function verifyPw(pw: string, stored?: string | null): Promise<boolean> {
  if (!stored) return false;
  const p = stored.split("$"); if (p.length !== 4 || p[0] !== "pbkdf2_sha256") return false;
  const it = parseInt(p[1], 10); if (!it || it < 1000) return false;
  const k = await crypto.subtle.importKey("raw", enc.encode(pw), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", salt: fromHex(p[2]), iterations: it, hash: "SHA-256" }, k, 256);
  return tsEq(toHex(new Uint8Array(bits)), p[3]);
}

let cachedSec: string | null = null;
async function jwtSecret(): Promise<string> {
  const e = Deno.env.get("PORTAL_JWT_SECRET"); if (e) return e;
  if (cachedSec) return cachedSec;
  const { data } = await db.from("app_settings").select("value_json").eq("key", "portal_jwt_secret").maybeSingle();
  if (data?.value_json) { try { cachedSec = JSON.parse(data.value_json); if (cachedSec) return cachedSec; } catch { /* noop */ } }
  const g = randHex(32);
  await db.from("app_settings").upsert({ key: "portal_jwt_secret", value_json: JSON.stringify(g), updated_at: nowIso() });
  return (cachedSec = g);
}
async function signJwt(u: Record<string, unknown>) {
  const sec = await jwtSecret(), now = Math.floor(Date.now() / 1000);
  const h = b64uEnc(enc.encode(JSON.stringify({ alg: "HS256", typ: "JWT" })));
  const p = b64uEnc(enc.encode(JSON.stringify({ sub: String(u.id), username: u.username, role: u.role, iat: now, exp: now + 43200, iss: "premium-gaming-supabase" })));
  const k = await crypto.subtle.importKey("raw", enc.encode(sec), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", k, enc.encode(`${h}.${p}`)));
  return `${h}.${p}.${b64uEnc(sig)}`;
}
async function verifyJwt(tok: string): Promise<Record<string, unknown> | null> {
  try {
    const p = tok.split("."); if (p.length !== 3) return null;
    const k = await crypto.subtle.importKey("raw", enc.encode(await jwtSecret()), { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
    if (!(await crypto.subtle.verify("HMAC", k, b64uDec(p[2]), enc.encode(`${p[0]}.${p[1]}`)))) return null;
    const pl = JSON.parse(new TextDecoder().decode(b64uDec(p[1])));
    return pl.exp && pl.exp >= Math.floor(Date.now() / 1000) ? pl : null;
  } catch { return null; }
}

const getSet = async (k: string, fb: unknown = null) => {
  const { data } = await db.from("app_settings").select("value_json").eq("key", k).maybeSingle();
  if (!data?.value_json) return fb;
  try { return JSON.parse(data.value_json); } catch { return fb; }
};
const setSet = (k: string, v: unknown) => db.from("app_settings").upsert({ key: k, value_json: JSON.stringify(v), updated_at: nowIso() });
async function piiDec(val?: unknown): Promise<string | null> {
  if (val == null || val === "") return null;
  const s = String(val);
  if (!s.startsWith("enc:v1:")) return s;
  const { data } = await db.rpc("pii_dec", { p_cipher: s });
  return data == null ? null : String(data);
}
async function piiDecMany(vals: Array<string | null | undefined>): Promise<Array<string | null>> {
  if (!vals.length) return [];
  const { data } = await db.rpc("pii_dec_many", { p_vals: vals.map((v) => v ?? null) });
  return Array.isArray(data) ? data.map((x) => (x == null ? null : String(x))) : vals.map((v) => (v ? String(v) : null));
}
async function piiHash(val?: unknown): Promise<string | null> {
  if (val == null || val === "") return null;
  const { data } = await db.rpc("pii_hash", { p_norm: String(val).trim().toLowerCase() });
  return data == null ? null : String(data);
}
async function decUser(u: Record<string, unknown> | null): Promise<Record<string, unknown> | null> {
  if (!u) return null;
  const [wa, em, totp] = await Promise.all([piiDec(u.whatsapp), piiDec(u.email), piiDec(u.totp_secret)]);
  return { ...u, whatsapp: wa, email: em, totp_secret: totp };
}
async function decMember(m: Record<string, unknown>, exposePii: boolean): Promise<Record<string, unknown>> {
  const hasWa = Boolean(m.hp);
  if (!exposePii) return { ...m, hp: null, email: null, has_wa: hasWa };
  const [hp, em] = await Promise.all([piiDec(m.hp), piiDec(m.email)]);
  return { ...m, hp, email: em, has_wa: Boolean(hp) };
}

async function sendWaHub(target: string, templateSlug: string, vars: Record<string, unknown>, fallbackMsg: string, force = false) {
  const wa = normWa(target); if (!wa) return { ok: false, skipped: true, reason: "invalid_whatsapp" };
  const supaUrl = Deno.env.get("SUPABASE_URL") || "";
  const srk = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
  if (supaUrl && srk) {
    try {
      const r = await fetch(`${supaUrl}/functions/v1/wa-api/api/wa/send`, {
        method: "POST",
        headers: { Authorization: `Bearer ${srk}`, "Content-Type": "application/json" },
        body: JSON.stringify({ receiver: wa, template_slug: templateSlug, vars, force }),
      });
      if (r.ok) return await r.json().catch(() => ({ ok: false }));
    } catch { /* fall through */ }
  }
  const en = Boolean(await getSet("fonnte_enabled", false));
  const tok = String(Deno.env.get("FONNTE_DEVICE_TOKEN") || (await getSet("fonnte_token", "")) || "").trim();
  if (!tok) return { ok: false, skipped: true, reason: "wa_provider_not_ready" };
  if (!en && !force) return { ok: false, skipped: true, reason: "fonnte_disabled" };
  try {
    const r = await fetch("https://api.fonnte.com/send", { method: "POST", headers: { Authorization: tok, "Content-Type": "application/json" }, body: JSON.stringify({ target: wa, message: fallbackMsg, countryCode: "62" }) });
    const b = await r.json().catch(() => ({}));
    return { ok: r.ok && b.status !== false, status: r.status, response: b };
  } catch (e) { return { ok: false, reason: String(e) }; }
}
async function sendFonnte(target: string, message: string, force = false) {
  return sendWaHub(target, "", {}, message, force);
}

const uDict = (u: Record<string, unknown>) => ({
  id: u.id, username: u.username, full_name: u.full_name, role: u.role, whatsapp: u.whatsapp,
  owner_id: u.owner_id, branch_id: u.branch_id, member_id: u.member_id, brand_name: u.brand_name,
  brand_logo_url: u.brand_logo_url, is_active: u.is_active, last_login_at: u.last_login_at,
});
const mDict = (m: Record<string, unknown>) => ({
  id: m.id, kode: m.kode, nama: m.nama, hp: m.hp ?? null, email: m.email ?? null,
  has_wa: m.has_wa !== undefined ? Boolean(m.has_wa) : Boolean(m.hp),
  saldo: m.saldo, poin: m.poin,
  stamp: m.stamp, tier: m.tier, discount_pct: m.discount_pct, saved_minutes: m.saved_minutes,
  saved_minutes_expires_at: m.saved_minutes_expires_at, is_active: m.is_active,
  qr_svg_url: `/api/public/qr?text=${encodeURIComponent(String(m.kode))}`,
});
const pcDict = (p: Record<string, unknown>) => {
  const now = Date.now(), exp = p.session_expires_at ? new Date(String(p.session_expires_at)).getTime() : 0;
  const active = p.status === "in_use" && (Boolean(p.is_open_billing) || exp > now);
  const rem = active && !p.is_open_billing ? Math.max(0, Math.floor((exp - now) / 1000)) : 0;
  const cln = p.cleaning_until ? new Date(String(p.cleaning_until)).getTime() : 0;
  const cModel = String(p.console_model || detectConsole(String(p.name || ""), String(p.device_type || "ps")));
  return {
    id: p.id, identity: p.identity, name: p.name, device_type: p.device_type,
    console_model: cModel, console_detect_mode: String(p.console_detect_mode || "auto"),
    branch_id: p.branch_id, kategori: p.kategori, default_tier_id: p.default_tier_id,
    status: active ? "in_use" : "available", online: true, is_cleaning: cln > now,
    remaining_seconds: rem, is_hidden: p.is_hidden, tv_token: p.tv_token, plug_url: p.plug_url,
    session: active ? {
      id: p.id, pc_id: p.id, tier: p.active_tier || cModel.toUpperCase(), tier_id: p.default_tier_id,
      started_at: p.session_started_at, expires_at: p.session_expires_at, remaining_seconds: rem,
      total_minutes: p.session_minutes || 0, minutes_purchased: p.session_minutes || 0, minutes_added: 0,
      total_paid: p.session_total_paid || 0, cashier: p.session_cashier,
      member_id: p.session_member_id || null, member_name: p.session_member_name || null,
      is_open_billing: Boolean(p.is_open_billing), is_paused: Boolean(p.is_paused),
    } : null,
  };
};
async function findTierForConsole(model: string) {
  const { data } = await db.from("pricing").select("*").ilike("tier_name", model.toUpperCase()).eq("is_active", true).maybeSingle();
  return data || null;
}
async function getBrand() {
  const [{ data: b }, { data: branches }] = await Promise.all([
    db.from("app_branding").select("*").eq("id", 1).maybeSingle(),
    db.from("branches").select("*").eq("is_active", true).order("id"),
  ]);
  return {
    cafe_name: b?.cafe_name || "Premium Gaming", tagline: b?.tagline || "PS Rental",
    cafe_address: b?.cafe_address || "", cafe_phone: b?.cafe_phone || "",
    logo_url: b?.logo_url || "/static/logo.png", primary_color: b?.primary_color || "#0ea5e9",
    accent_color: b?.accent_color || "#ec4899", qris_merchant_name: b?.qris_merchant_name || "PREMIUM GAMING - GAME",
    qris_nmid: b?.qris_nmid || "ID1026670759228", qris_static_payload: b?.qris_static_payload || DEFAULT_QRIS,
    running_text: b?.running_text || "", public_url: b?.public_url || PUB_DEFAULT, branches: branches || [],
  };
}
const invoiceUrl = (pubUrl: string, tok: string) => `${pubUrl.replace(/\/+$/, "")}/invoice/${tok}`;
async function curUser(req: Request) {
  const a = req.headers.get("authorization") || "";
  if (!a.toLowerCase().startsWith("bearer ")) return null;
  const pl = await verifyJwt(a.slice(7).trim()); if (!pl?.sub) return null;
  const { data: u } = await db.from("users").select("*").eq("id", Number(pl.sub)).maybeSingle();
  if (!u || !u.is_active) return null;
  if (u.owner_id) {
    const { data: o } = await db.from("users").select("is_active").eq("id", u.owner_id).maybeSingle();
    if (o && !o.is_active) return null;
  }
  return await decUser(u);
}
async function reqRole(req: Request, role: "any" | "member" | "staff" | "owner" | "developer") {
  const u = await curUser(req); if (!u) return err(401, "unauthorized", "Sesi berakhir - silakan masuk kembali.");
  const r = String(u.role);
  if (role === "member" && r !== "member") return err(403, "forbidden", "Khusus akun member.");
  if (role === "staff" && !STAFF_ROLES.has(r)) return err(403, "forbidden", "Akses ditolak untuk akun member.");
  if (role === "owner" && !OWNER_ROLES.has(r)) return err(403, "forbidden", "Khusus pemilik (owner) / admin.");
  if (role === "developer" && r !== "developer") return err(403, "forbidden", "Khusus akun master developer.");
  return u;
}
const rBody = async (req: Request): Promise<Record<string, unknown>> => { try { return await req.json(); } catch { return {}; } };
const getPath = (u: URL) => {
  let p = u.pathname;
  const idx = p.indexOf("/api/");
  p = idx >= 0 ? p.slice(idx) : p.endsWith("/api") ? "/api" : p.replace(/^\/functions\/v1\/portal-api/, "").replace(/^\/portal-api/, "") || "/";
  return p.length > 1 ? p.replace(/\/+$/, "") : p;
};
const isGenericKasir = (u?: unknown) => /^kasir[\s_-]?[12]$/i.test(String(u || "").trim());
const DEFAULT_POINTS_CFG = { enabled: true, rate_pct: 10, start_at: "2027-01-05T17:00:00+00:00", active_now: false, value_per_point_rp: 1, universal_time_rate_rp: 20000 };
async function getPointsConfig() {
  try {
    const { data, error } = await db.rpc("member_points_config");
    if (!error && data && typeof data === "object") return data as Record<string, unknown>;
  } catch { /* fallback below */ }
  return DEFAULT_POINTS_CFG;
}
async function awardPoints(memberId: unknown, amountPaid: number, ref: string, actor: string): Promise<number> {
  const mid = Number(memberId || 0), amt = Math.floor(Number(amountPaid) || 0);
  if (!mid || amt <= 0) return 0;
  try {
    const { data, error } = await db.rpc("award_member_points_if_active", { p_member_id: mid, p_amount_paid: amt, p_ref: ref.slice(0, 120), p_actor: actor.slice(0, 64) });
    return error ? 0 : Math.max(0, Number(data || 0));
  } catch { return 0; }
}
const isNonCashPay = (pm: unknown) => { const s = String(pm || "").toLowerCase(); return s === "free" || s === "poin"; };
async function buildShiftReport(sh: Record<string, unknown>) {
  const [txsR, salesR, expsR, br, openerR] = await Promise.all([
    db.from("transactions").select("id,pc_name,kind,tier,duration_minutes,amount_paid,discount_amount,pay_method,cashier,note,is_void,sold_at").eq("shift_id", sh.id).order("sold_at", { ascending: true }),
    db.from("pos_sales").select("id,pay_method,seat,note,total,cashier,sold_at,pos_sale_items(nama,qty,harga,subtotal)").eq("shift_id", sh.id).order("sold_at", { ascending: true }),
    db.from("expenses").select("id,kategori,jumlah,keterangan,sumber,status,created_by,created_at").eq("shift_id", sh.id).order("created_at", { ascending: true }),
    getBrand(),
    sh.opened_by ? db.from("users").select("username,full_name").eq("id", Number(sh.opened_by)).maybeSingle() : Promise.resolve({ data: null }),
  ]);
  const allTx = txsR.data || [];
  const validTx = allTx.filter((t) => !t.is_void);
  const freeTx = validTx.filter((t) => String(t.pay_method || "").toLowerCase() === "free");
  const paidTx = validTx.filter((t) => !isNonCashPay(t.pay_method));
  const allSales = salesR.data || [];
  const freeSales = allSales.filter((s) => String(s.pay_method || "").toLowerCase() === "free");
  const paidSales = allSales.filter((s) => !isNonCashPay(s.pay_method));
  const activeExps = (expsR.data || []).filter((e) => e.status === "aktif");
  const st = paidTx.filter((t) => t.pay_method === "tunai").reduce((a, t) => a + (t.amount_paid || 0), 0);
  const sq = paidTx.filter((t) => t.pay_method === "qris").reduce((a, t) => a + (t.amount_paid || 0), 0);
  const ft = paidSales.filter((s) => s.pay_method === "tunai").reduce((a, s) => a + (s.total || 0), 0);
  const fq = paidSales.filter((s) => s.pay_method === "qris").reduce((a, s) => a + (s.total || 0), 0);
  const pl = activeExps.filter((e) => e.sumber === "laci").reduce((a, e) => a + (e.jumlah || 0), 0);
  const pr = activeExps.filter((e) => e.sumber !== "laci").reduce((a, e) => a + (e.jumlah || 0), 0);
  const paidMin = paidTx.reduce((a, t) => a + (t.duration_minutes || 0), 0);
  const freeMin = freeTx.reduce((a, t) => a + (t.duration_minutes || 0), 0);
  const kasAwal = Number(sh.kas_awal || 0);
  const seh = kasAwal + st + ft - pl;
  return {
    ...sh,
    cafe_name: br.cafe_name,
    cafe_phone: br.cafe_phone || "",
    opened_by_username: openerR?.data?.username || null,
    opened_by_name: openerR?.data?.full_name || openerR?.data?.username || null,
    sewa_tunai: st, sewa_qris: sq, sewa_count: paidTx.length, sewa_minutes: paidMin,
    sewa_free_count: freeTx.length, sewa_free_minutes: freeMin,
    fnb_tunai: ft, fnb_qris: fq, fnb_count: paidSales.length, fnb_free_count: freeSales.length,
    pengeluaran_laci: pl, pengeluaran_rekening: pr,
    kas_seharusnya: seh,
    transactions: validTx,
    pos_sales: allSales.map((s) => ({ ...s, items: s.pos_sale_items || [] })),
    expenses: activeExps,
  };
}
function wibDayBounds(dateStr?: string | null) {
  const clean = dateStr && /^\d{4}-\d{2}-\d{2}$/.test(dateStr.trim()) ? dateStr.trim() : null;
  const ymd = clean || new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10);
  const startIso = new Date(`${ymd}T00:00:00+07:00`).toISOString();
  const endIso = new Date(`${ymd}T23:59:59.999+07:00`).toISOString();
  return { ymd, startIso, endIso };
}
function voucherStatus(v: Record<string, unknown>, nowMs = Date.now()): string {
  if (!v.is_active) return "inactive";
  if (v.starts_at && new Date(String(v.starts_at)).getTime() > nowMs) return "upcoming";
  if (v.expires_at && new Date(String(v.expires_at)).getTime() <= nowMs) return "expired";
  if (v.kuota != null && Number(v.terpakai || 0) >= Number(v.kuota)) return "exhausted";
  return "active";
}
async function evalAutoPromos(paidMins: number, tierName?: string | null, consoleModel?: string | null) {
  if (paidMins <= 0) return { bonus_minutes: 0, bonus_items: [] as Array<Record<string, unknown>>, discount_auto: 0, matched_promos: [] as Array<Record<string, unknown>> };
  const nowMs = Date.now();
  const { data: rows } = await db.from("vouchers").select("*").eq("is_active", true).eq("auto_apply", true).order("id", { ascending: true });
  const active = (rows || []).filter((v) => voucherStatus(v, nowMs) === "active" && Number(v.min_minutes || 0) > 0 && paidMins >= Number(v.min_minutes));
  if (!active.length) return { bonus_minutes: 0, bonus_items: [] as Array<Record<string, unknown>>, discount_auto: 0, matched_promos: [] as Array<Record<string, unknown>> };
  const prodIds = active.map((v) => v.bonus_product_id).filter(Boolean).map(Number);
  const prodMap = new Map<number, Record<string, unknown>>();
  if (prodIds.length) {
    const { data: prods } = await db.from("products").select("id,nama,harga,stok,is_active").in("id", prodIds);
    for (const p of prods || []) prodMap.set(Number(p.id), p);
  }
  const tn = String(tierName || "").toLowerCase(), cm = String(consoleModel || "").toLowerCase();
  let bonusMinutes = 0, discountAuto = 0;
  const bonusItems: Array<Record<string, unknown>> = [];
  const matched: Array<Record<string, unknown>> = [];
  for (const v of active) {
    const df = String(v.device_filter || "all").toLowerCase();
    if (df !== "all" && !tn.includes(df) && !cm.includes(df)) continue;
    const minM = Number(v.min_minutes || 0);
    const reps = v.kelipatan ? Math.max(1, Math.floor(paidMins / minM)) : 1;
    const jenis = String(v.jenis || "bonus_menit").toLowerCase();
    let addedMin = 0, addedItem: Record<string, unknown> | null = null, addedDisc = 0;
    const bmEach = Number(v.bonus_minutes || (jenis === "bonus_menit" || jenis === "gratis_menit" ? v.nilai : 0) || 0);
    if (bmEach > 0) {
      addedMin = bmEach * reps;
      bonusMinutes += addedMin;
    }
    if (v.bonus_product_id) {
      const pr = prodMap.get(Number(v.bonus_product_id));
      const qtyEach = Math.max(1, Number(v.bonus_product_qty || 1));
      const qtyTot = qtyEach * reps;
      if (pr && pr.is_active && (pr.stok === null || Number(pr.stok) >= qtyTot)) {
        addedItem = { voucher_id: v.id, kode: v.kode, nama: v.nama, product_id: pr.id, product_nama: pr.nama, qty: qtyTot, harga: pr.harga };
        bonusItems.push(addedItem);
      }
    }
    if (jenis === "nominal" && Number(v.nilai || 0) > 0) {
      addedDisc = Number(v.nilai) * reps;
      discountAuto += addedDisc;
    }
    if (addedMin > 0 || addedItem || addedDisc > 0) {
      matched.push({
        id: v.id, kode: v.kode, nama: v.nama, jenis, reps,
        bonus_minutes: addedMin, bonus_item: addedItem ? `${addedItem.qty}x ${addedItem.product_nama}` : null,
        discount_auto: addedDisc, terpakai: Number(v.terpakai || 0), expires_at: v.expires_at,
      });
    }
  }
  return { bonus_minutes: bonusMinutes, bonus_items: bonusItems, discount_auto: discountAuto, matched_promos: matched };
}
async function applyAutoPromosToTx(opts: {
  pc: Record<string, unknown>; sessId?: number | null; tierName: string; expIso: string;
  shiftId?: number | null; cashier: string; memberId?: number | null;
  promo: { bonus_minutes: number; bonus_items: Array<Record<string, unknown>>; matched_promos: Array<Record<string, unknown>> };
}) {
  const { pc, sessId, tierName, expIso, shiftId, cashier, memberId, promo } = opts;
  let bonusTx = null;
  if (promo.bonus_minutes > 0) {
    const labels = promo.matched_promos.filter((m) => Number(m.bonus_minutes) > 0).map((m) => `${m.kode} (${m.nama})`);
    bonusTx = (await db.from("transactions").insert({
      pc_id: pc.id, pc_name: pc.name, session_id: sessId || null, kind: "bonus",
      tier: tierName || "PS", price_per_hour: 0, start_time: nowIso(), end_time: expIso,
      duration_minutes: promo.bonus_minutes, amount_paid: 0, discount_amount: 0,
      pay_method: "free", shift_id: shiftId || null, cashier,
      note: `Promo: ${labels.join(", ")}`.slice(0, 250), member_id: memberId || null, receipt_token: randHex(12),
    }).select().single()).data;
  }
  const bonusSales: Array<Record<string, unknown>> = [];
  for (const bi of promo.bonus_items) {
    const { data: sale } = await db.from("pos_sales").insert({
      shift_id: shiftId || null, pay_method: "free", seat: String(pc.name),
      note: `Promo: ${bi.kode} (${bi.nama})`.slice(0, 250), total: 0, cashier, receipt_token: randHex(12),
    }).select().single();
    if (sale) {
      await db.from("pos_sale_items").insert({
        sale_id: sale.id, product_id: bi.product_id,
        nama: `${bi.product_nama} (BONUS)`, harga: 0, qty: bi.qty, subtotal: 0,
      });
      bonusSales.push(sale);
    }
    const { data: pr } = await db.from("products").select("stok").eq("id", Number(bi.product_id)).maybeSingle();
    if (pr && pr.stok !== null) {
      await db.from("products").update({ stok: Math.max(0, Number(pr.stok) - Number(bi.qty)) }).eq("id", Number(bi.product_id));
    }
  }
  for (const m of promo.matched_promos) {
    await db.from("vouchers").update({ terpakai: Number(m.terpakai || 0) + 1 }).eq("id", Number(m.id));
  }
  return { bonus_tx: bonusTx, bonus_sales: bonusSales };
}
async function todaySum(dateStr?: string | null) {
  const { startIso, endIso } = wibDayBounds(dateStr);
  const [{ data: txs }, { data: sales }] = await Promise.all([
    db.from("transactions").select("amount_paid,duration_minutes,is_void,pay_method,kind").gte("sold_at", startIso).lte("sold_at", endIso),
    db.from("pos_sales").select("total,pay_method").gte("sold_at", startIso).lte("sold_at", endIso),
  ]);
  const v = (txs || []).filter((t) => !t.is_void);
  const paidTx = v.filter((t) => !isNonCashPay(t.pay_method));
  const freeTx = v.filter((t) => String(t.pay_method || "").toLowerCase() === "free");
  const paidSales = (sales || []).filter((x) => !isNonCashPay(x.pay_method));
  const sewa = paidTx.reduce((a, t) => a + (t.amount_paid || 0), 0);
  const fnb = paidSales.reduce((a, x) => a + (x.total || 0), 0);
  return {
    total_amount: sewa + fnb, transaction_count: paidTx.length + paidSales.length,
    session_count: paidTx.length, minutes_sold: paidTx.reduce((a, t) => a + (t.duration_minutes || 0), 0),
    free_count: freeTx.length, free_minutes: freeTx.reduce((a, t) => a + (t.duration_minutes || 0), 0),
    fnb_amount: fnb, fnb_count: paidSales.length,
  };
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
    if (path === "/api/health" && method === "GET") {
      const { count } = await db.from("pcs").select("*", { count: "exact", head: true });
      return json({ status: "ok", backend: "supabase", version: "cloud-1.9.3-phase0", server_time: nowIso(), pcs_total: count || 0 });
    }
    if (path === "/api/platform/branding" && method === "GET") {
      const { qris_static_payload: _, ...pub } = await getBrand();
      return json(pub);
    }

    const invM = path.match(/^\/api\/public\/invoice\/([a-fA-F0-9]{12,64})$/);
    if (invM && method === "GET") {
      const invLim = await checkRate(`inv:ip:${getClientIp(req)}`, 30, 60);
      if (invLim) return invLim;
      const tok = invM[1], b = await getBrand();
      const { data: tx } = await db.from("transactions").select("*").eq("receipt_token", tok).maybeSingle();
      if (tx) {
        return json({
          type: "session", invoice_no: `PG-S${String(tx.id).padStart(5, "0")}`,
          kind_label: tx.kind === "saved_minutes" ? "Pakai Sisa Waktu" : tx.kind === "add_time" ? "Tambah Waktu" : "Sewa Unit",
          cafe_name: b.cafe_name, tagline: b.tagline, cafe_address: b.cafe_address, cafe_phone: b.cafe_phone,
          logo_url: b.logo_url, qris_merchant_name: b.qris_merchant_name, qris_nmid: b.qris_nmid,
          unit_name: tx.pc_name, pay_method: tx.pay_method, cashier: tx.cashier,
          sold_at: tx.sold_at, is_void: Boolean(tx.is_void), discount_amount: tx.discount_amount || 0,
          total: tx.amount_paid || 0, note: tx.note || null,
          items: [{ nama: `${tx.pc_name} (${tx.tier || "PS"})`, detail: `${tx.duration_minutes || 0} menit${tx.price_per_hour ? ` · Rp${Number(tx.price_per_hour).toLocaleString("id-ID")}/jam` : ""}`, qty: `${tx.duration_minutes || 0}m`, subtotal: tx.amount_paid || 0 }],
        });
      }
      const { data: sale } = await db.from("pos_sales").select("*, pos_sale_items(*)").eq("receipt_token", tok).maybeSingle();
      if (sale) {
        return json({
          type: "fnb", invoice_no: `PG-F${String(sale.id).padStart(5, "0")}`, kind_label: "Makanan & Minuman",
          cafe_name: b.cafe_name, tagline: b.tagline, cafe_address: b.cafe_address, cafe_phone: b.cafe_phone,
          logo_url: b.logo_url, qris_merchant_name: b.qris_merchant_name, qris_nmid: b.qris_nmid,
          unit_name: sale.seat || "Kasir", pay_method: sale.pay_method, cashier: sale.cashier,
          sold_at: sale.sold_at, is_void: false, discount_amount: 0,
          total: sale.total || 0, note: sale.note || null,
          items: (sale.pos_sale_items || []).map((i: Record<string, unknown>) => ({ nama: i.nama, detail: `@ Rp${Number(i.harga || 0).toLocaleString("id-ID")}`, qty: i.qty, subtotal: i.subtotal })),
        });
      }
      return err(404, "invoice_not_found", "Struk tidak ditemukan atau link salah.");
    }

    if (path === "/api/public/qr" && method === "GET") {
      const text = (url.searchParams.get("text") || "").slice(0, 512);
      if (!text) return err(422, "empty_text", "Missing text");
      const svg = await QRCode.toString(text, { type: "svg", margin: 2, width: 256 });
      return new Response(svg, { headers: { ...CORS, "Content-Type": "image/svg+xml", "Cache-Control": "public, max-age=86400" } });
    }
    if (path === "/api/public/qris-payload" && method === "GET") {
      const amt = Math.max(0, Math.round(Number(url.searchParams.get("amount") || 0))), b = await getBrand();
      return json({ merchant_name: b.qris_merchant_name, nmid: b.qris_nmid, amount: amt, is_dynamic: amt > 0, payload: dynamicQris(String(b.qris_static_payload), amt > 0 ? amt : undefined) });
    }
    if (path === "/api/public/qris-svg" && method === "GET") {
      const amt = Math.max(0, Math.round(Number(url.searchParams.get("amount") || 0))), b = await getBrand();
      const svg = await QRCode.toString(dynamicQris(String(b.qris_static_payload), amt > 0 ? amt : undefined), { type: "svg", margin: 2, width: 320 });
      return new Response(svg, { headers: { ...CORS, "Content-Type": "image/svg+xml", "Cache-Control": "no-store" } });
    }
    if (path === "/api/public/billboard" && method === "GET") {
      const [b, pcsR, tiersR, qR, tR, vR, pR] = await Promise.all([
        getBrand(), db.from("pcs").select("*").eq("is_hidden", false).order("sort_order").order("id"),
        db.from("pricing").select("*").eq("is_active", true).order("sort_order"),
        db.from("lounge_queues").select("id").in("status", ["antre", "ditahan"]),
        db.from("tournaments").select("slug,nama,game,status,hadiah").in("status", ["pendaftaran", "berjalan"]),
        db.from("vouchers").select("*").eq("is_active", true).eq("auto_apply", true).order("id"),
        db.from("products").select("id,nama").eq("is_active", true),
      ]);
      const pName = new Map((pR.data || []).map((x) => [Number(x.id), x.nama]));
      const promos = (vR.data || []).filter((v) => voucherStatus(v) === "active").map((v) => ({
        kode: v.kode, nama: v.nama, jenis: v.jenis, min_minutes: v.min_minutes || 0,
        bonus_minutes: v.bonus_minutes || 0, bonus_product_id: v.bonus_product_id || null,
        bonus_product_nama: v.bonus_product_id ? (pName.get(Number(v.bonus_product_id)) || null) : null,
        bonus_product_qty: v.bonus_product_qty || 1, kelipatan: Boolean(v.kelipatan),
        device_filter: v.device_filter || "all", expires_at: v.expires_at || null,
      }));
      return json({
        cafe_name: b.cafe_name, running_text: b.running_text, logo_url: b.logo_url,
        qris_merchant_name: b.qris_merchant_name, qris_nmid: b.qris_nmid,
        pcs: (pcsR.data || []).map((p) => { const d = pcDict(p); return { id: d.id, name: d.name, device_type: d.device_type, console_model: d.console_model, status: d.status, kategori: d.kategori, is_cleaning: d.is_cleaning, remaining_seconds: d.remaining_seconds }; }),
        tiers: tiersR.data || [], promos, slides: [], tournaments: tR.data || [], queue_count: (qR.data || []).length, server_time: nowIso(),
      });
    }
    if (path === "/api/public/booking" && method === "POST") {
      const body = await rBody(req);
      if (String(body.website || "").trim()) return err(400, "bot_detected", "Permintaan ditolak.");
      const rl = await checkRate(`booking:ip:${getClientIp(req)}`, 5, 900);
      if (rl) return rl;
      const cname = String(body.customer_name || "").trim().slice(0, 80);
      const chp = String(body.customer_hp || "").trim().slice(0, 24);
      if (cname.length < 2 || chp.replace(/\D+/g, "").length < 8) return err(422, "invalid_booking", "Nama dan nomor WhatsApp wajib valid.");
      const kode = `BK-${randHex(3).toUpperCase()}`;
      const dur = parsePosInt(body.duration_minutes ?? 60, 30, 480); if (dur === null) return err(422, "invalid_duration", "Durasi booking 30-480 menit.");
      const { data, error } = await db.from("bookings").insert({ kode, customer_name: cname, customer_hp: chp, device_type: body.device_type === "pc" ? "pc" : "ps", duration_minutes: dur, note: body.note ? String(body.note).trim().slice(0, 240) : null }).select().single();
      if (error) return err(400, "booking_error", "Gagal menyimpan booking.");
      await db.from("notifications").insert({ category: "booking", severity: "info", title: `Booking Baru (${kode})`, body: `${data.customer_name} (${data.device_type})`, link_tab: "ops" });
      return json({ kode: data.kode, status: data.status, start_at: data.start_at }, 201);
    }
    if (path === "/api/public/queue" && method === "POST") {
      const body = await rBody(req);
      if (String(body.website || "").trim()) return err(400, "bot_detected", "Permintaan ditolak.");
      const rl = await checkRate(`queue:ip:${getClientIp(req)}`, 5, 900);
      if (rl) return rl;
      const cname = String(body.customer_name || "").trim().slice(0, 80);
      if (cname.length < 2) return err(422, "invalid_name", "Nama minimal 2 karakter.");
      const { data, error } = await db.from("lounge_queues").insert({ customer_name: cname, customer_hp: body.customer_hp ? String(body.customer_hp).trim().slice(0, 24) : null, device_type: body.device_type === "pc" ? "pc" : "ps" }).select().single();
      if (error) return err(400, "queue_error", "Gagal masuk antrean.");
      return json({ queue: data }, 201);
    }

    // Auth (rate-limited + blocks 2FA bypass!)
    if (path === "/api/auth/login" && method === "POST") {
      const ip = getClientIp(req);
      const ipLim = await checkRate(`login:ip:${ip}`, 10, 900);
      if (ipLim) return ipLim;
      const body = await rBody(req), ident = String(body.username || "").trim(), pw = String(body.password || "");
      if (!ident || !pw) return err(401, "invalid_credentials", "Masukkan username/WA dan password.");
      const idLim = await checkRate(`login:id:${ident.toLowerCase().slice(0, 64)}`, 8, 900);
      if (idLim) return idLim;
      const wa = normWa(ident);
      let user = (await db.from("users").select("*").ilike("username", ident).maybeSingle()).data;
      if (!user && wa) {
        const waH = await piiHash(wa);
        if (waH) user = (await db.from("users").select("*").eq("whatsapp_hash", waH).maybeSingle()).data;
      }
      if (!user && ident.toUpperCase().startsWith("MBR-")) {
        const mbr = (await db.from("members").select("id").ilike("kode", ident).maybeSingle()).data;
        if (mbr) user = (await db.from("users").select("*").eq("member_id", mbr.id).maybeSingle()).data;
      }
      if (!user || !user.is_active || !(await verifyPw(pw, String(user.password_hash)))) return err(401, "wrong_credentials", "Username / WhatsApp atau password salah.");
      user = await decUser(user);
      if (!user) return err(401, "wrong_credentials", "Username / WhatsApp atau password salah.");
      if (user.owner_id) {
        const ow = (await db.from("users").select("is_active").eq("id", user.owner_id).maybeSingle()).data;
        if (ow && !ow.is_active) return err(403, "owner_locked", "Akses pemilik rental ini sedang ditutup oleh developer.");
      }
      // Prevent legacy login endpoint from bypassing 2FA!
      if (user.twofa_enabled) {
        return err(403, "twofa_required", "Akun ini mengaktifkan verifikasi 2 langkah (2FA). Silakan login melalui halaman utama (/login).");
      }
      await db.from("users").update({ last_login_at: nowIso() }).eq("id", user.id);
      return json({ access_token: await signJwt(user), token_type: "bearer", user: uDict(user) });
    }
    if (path === "/api/auth/register-member" && method === "POST") {
      const body = await rBody(req);
      // Anti-bot honeypot: real browsers keep `website` empty
      if (String(body.website || "").trim()) return err(400, "bot_detected", "Permintaan pendaftaran ditolak.");
      const ip = getClientIp(req);
      const ipLim = await checkRate(`reg:ip:${ip}`, 3, 3600);
      if (ipLim) return ipLim;
      const nama = String(body.nama || "").trim().slice(0, 80);
      const pw = String(body.password || "");
      const wa = normWa(String(body.whatsapp || ""));
      const email = body.email ? String(body.email).trim().toLowerCase() : "";
      if (nama.length < 2) return err(422, "invalid_name", "Nama minimal 2 karakter.");
      if (!wa) return err(422, "invalid_whatsapp", "Masukkan nomor WhatsApp yang valid (contoh: 081234567890).");
      if (email && !validEmail(email)) return err(422, "invalid_email", "Format email/Gmail tidak valid.");
      if (pw.length < 6) return err(422, "weak_password", "Password minimal 6 karakter.");
      if (WEAK_PWS.has(pw.toLowerCase()) || pw === wa || pw === String(body.whatsapp || "").trim()) {
        return err(422, "weak_password", "Password terlalu mudah ditebak. Gunakan kombinasi huruf dan angka.");
      }
      const waLim = await checkRate(`reg:wa:${wa}`, 2, 86400);
      if (waLim) return waLim;
      if (email) {
        const emLim = await checkRate(`reg:em:${email}`, 2, 86400);
        if (emLim) return emLim;
        const emH = await piiHash(email);
        if (emH && (await db.from("users").select("id").eq("email_hash", emH).maybeSingle()).data) {
          return err(409, "email_taken", "Email ini sudah terdaftar. Silakan masuk.");
        }
      }
      const waH = await piiHash(wa);
      if (waH && (await db.from("users").select("id").eq("whatsapp_hash", waH).maybeSingle()).data) return err(409, "whatsapp_taken", "Nomor WhatsApp ini sudah terdaftar. Silakan masuk.");
      const kode = `MBR-${randHex(3).toUpperCase()}`;
      const { data: mbrRaw, error: mE } = await db.from("members").insert({ kode, nama, hp: wa, email: email || null, tier: "Reguler", discount_pct: 0, saldo: 0, saved_minutes: 0 }).select().single();
      if (mE) return err(400, "member_create_failed", "Gagal membuat profil member.");
      const { data: uRaw, error: uE } = await db.from("users").insert({ username: kode, full_name: nama, whatsapp: wa, email: email || null, role: "member", branch_id: body.branch_id ? Number(body.branch_id) : null, member_id: mbrRaw.id, password_hash: await hashPw(pw), is_active: true }).select().single();
      if (uE) return err(400, "user_create_failed", "Gagal membuat akun login.");
      const u = (await decUser(uRaw)) || uRaw;
      const mbr = await decMember(mbrRaw, true);
      await db.from("member_mutasi").insert({ member_id: mbrRaw.id, jenis: "daftar", jumlah: 0, saldo_akhir: 0, keterangan: "Pendaftaran member gratis via web (saldo & waktu awal 0)", created_by: kode });
      await db.from("notifications").insert({ category: "member", severity: "info", title: `Member Baru: ${nama}`, body: `Kode ${kode} · WA tersimpan aman`, link_tab: "members" });
      const b = await getBrand();
      const waRes = await sendWaHub(
        wa, "welcome_member",
        { nama, username: u.username, kode_member: kode, whatsapp: wa },
        `Halo *${nama}* (@${u.username})!\n\nTerima kasih sudah daftar member *${b.cafe_name}*.\nKode Member: *${kode}*\nLogin pakai WA atau kode member: ${u.username}\n\nPesan otomatis (tidak ada auto-reply). Selamat bermain!`,
      );
      return json({ access_token: await signJwt(u), token_type: "bearer", user: uDict(u), member: mDict(mbr), whatsapp_notification: waRes }, 201);
    }
    if (path === "/api/meta" && method === "GET") {
      const u = await reqRole(req, "any"); if (u instanceof Response) return u;
      const b = await getBrand();
      return json({ cafe_name: b.cafe_name, tagline: b.tagline, logo_url: b.logo_url, currency_symbol: "Rp", currency_thousands_sep: ".", pricing_round_to: 100, timezone: "Asia/Jakarta", user: uDict(u), server_time: nowIso() });
    }
    if (path === "/api/auth/change-password" && method === "POST") {
      const u = await reqRole(req, "any"); if (u instanceof Response) return u;
      const body = await rBody(req);
      if (!(await verifyPw(String(body.current_password || ""), String(u.password_hash)))) return err(400, "wrong_password", "Password lama tidak sesuai.");
      if (String(body.new_password || "").length < 6) return err(422, "weak_password", "Password baru minimal 6 karakter.");
      await db.from("users").update({ password_hash: await hashPw(String(body.new_password || "")) }).eq("id", u.id);
      return json({ status: "ok" });
    }

    // TV Kiosk & Atomic Phone-Scan-TV Auto-Login (with rotating QR nonce!)
    const rotateTvNonce = async (pcId: number) => {
      const nonce = randHex(6);
      const expIso = new Date(Date.now() + 5 * 60_000).toISOString();
      await db.from("pcs").update({ tv_qr_nonce: nonce, tv_qr_expires_at: expIso }).eq("id", pcId);
      return { nonce, expIso };
    };
    const tvStM = path.match(/^\/api\/tv\/([a-zA-Z0-9_-]+)\/status$/);
    if (tvStM && method === "GET") {
      const token = tvStM[1];
      const { data: pc } = await db.from("pcs").select("*").eq("tv_token", token).maybeSingle();
      if (!pc || pc.is_hidden) return err(404, "tv_unknown", "QR / Token TV tidak ditemukan.");
      const b = await getBrand(), d = pcDict(pc), now = Date.now();
      let nonce = String(pc.tv_qr_nonce || "");
      let qrExpIso = pc.tv_qr_expires_at ? String(pc.tv_qr_expires_at) : "";
      if (!nonce || !qrExpIso || new Date(qrExpIso).getTime() <= now) {
        const rot = await rotateTvNonce(Number(pc.id));
        nonce = rot.nonce; qrExpIso = rot.expIso;
      }
      const exp = pc.session_expires_at ? new Date(String(pc.session_expires_at)).getTime() : 0;
      const ended = pc.status !== "in_use" && exp > 0 && exp <= now && now - exp < 1800_000;
      const layar = d.is_cleaning ? "dibersihkan" : d.status === "in_use" ? "berjalan" : ended ? "habis" : "siaga";
      const playUrl = `${String(b.public_url || PUB_DEFAULT).replace(/\/+$/, "")}/play/${encodeURIComponent(token)}?n=${encodeURIComponent(nonce)}`;
      return json({
        unit: d.name, pc_id: d.id, device_type: d.device_type, console_model: d.console_model, tv_token: token, cafe_name: b.cafe_name,
        logo_url: b.logo_url, running_text: b.running_text || "", layar, sisa_detik: d.remaining_seconds,
        elapsed_seconds: d.session?.started_at ? Math.max(0, Math.floor((now - new Date(String(d.session.started_at)).getTime()) / 1000)) : 0,
        is_paused: Boolean(d.session?.is_paused), is_open_billing: Boolean(d.session?.is_open_billing),
        member_id: pc.session_member_id || null, member_name: pc.session_member_name || null,
        sesi: d.session ? { tier: d.session.tier, member_name: pc.session_member_name || null } : null,
        pengaturan: { ambang_menit: 5 }, play_url: playUrl, qr_nonce: nonce, qr_expires_at: qrExpIso,
        qr_svg_url: `/api/public/qr?text=${encodeURIComponent(playUrl)}`,
        qris_merchant_name: b.qris_merchant_name, qris_nmid: b.qris_nmid, slides: [], server_time: nowIso(),
      });
    }
    const tvCallM = path.match(/^\/api\/tv\/([a-zA-Z0-9_-]+)\/panggil$/);
    if (tvCallM && method === "POST") {
      const callLim = await checkRate(`tvcall:${tvCallM[1]}`, 1, 60);
      if (callLim) return callLim;
      const { data: pc } = await db.from("pcs").select("id,name,is_hidden").eq("tv_token", tvCallM[1]).maybeSingle();
      if (!pc || pc.is_hidden) return err(404, "tv_unknown", "TV tidak ditemukan.");
      await db.from("notifications").insert({ category: "tv", severity: "warn", title: `Panggilan dari ${pc.name}`, body: "Pelanggan menekan tombol Panggil Kasir di layar TV.", link_tab: "grid" });
      return json({ status: "ok" });
    }
    const tvInM = path.match(/^\/api\/tv\/([a-zA-Z0-9_-]+)\/checkin$/);
    if (tvInM && method === "POST") {
      const u = await reqRole(req, "member"); if (u instanceof Response) return u;
      const token = tvInM[1], body = await rBody(req), reqPay = String(body.pay_method || "auto");
      const { data: tiers } = await db.from("pricing").select("*").eq("is_active", true).order("sort_order");
      const { data: mBase } = await db.from("members").select("*").eq("id", u.member_id).maybeSingle();
      if (!mBase || !mBase.is_active) return err(404, "member_not_found", "Profil member tidak ditemukan.");
      const { data: pcCur } = await db.from("pcs").select("id,status,session_member_id,tv_qr_nonce,tv_qr_expires_at").eq("tv_token", token).maybeSingle();
      if (!pcCur) return err(404, "tv_unknown", "Unit TV tidak ditemukan.");
      const alreadyOwn = pcCur.status === "in_use" && pcCur.session_member_id === u.member_id;
      if (!alreadyOwn && pcCur.tv_qr_nonce) {
        const reqNonce = String(body.nonce || "").trim();
        const expMs = pcCur.tv_qr_expires_at ? new Date(String(pcCur.tv_qr_expires_at)).getTime() : 0;
        if (!reqNonce || !tsEq(reqNonce, String(pcCur.tv_qr_nonce)) || (expMs > 0 && expMs < Date.now())) {
          return err(409, "qr_expired", "QR di layar TV sudah berganti atau kadaluarsa. Scan ulang QR terbaru di TV.");
        }
      }
      if (reqPay === "saldo") {
        const mins = parsePosInt(body.minutes, 60, 1440);
        if (mins === null) return err(422, "invalid_minutes", "Durasi minimal 1 jam (60 sampai 1440 menit).");
        const tid = body.tier_id ? parsePosInt(body.tier_id, 1, 999999) : null;
        const { data: res, error: rpcErr } = await db.rpc("tv_checkin_saldo_atomic", { p_tv_token: token, p_user_id: Number(u.id), p_member_id: Number(u.member_id), p_minutes: mins, p_tier_id: tid });
        if (rpcErr) return err(500, "rpc_error", rpcErr.message);
        if (!res?.ok) return err(Number(res?.status || 400), String(res?.code || "checkin_failed"), String(res?.detail || "Gagal memulai sesi."));
        if (res.result === "started") await rotateTvNonce(Number(pcCur.id));
        return json({ status: res.result, pay_method: "saldo", minutes_used: res.minutes_used || 0, amount_paid: res.amount_paid || 0, points_earned: Number(res.points_earned || 0), remaining_seconds: res.remaining_seconds || 0, expires_at: res.expires_at, unit: { id: res.pc_id, name: res.pc_name, device_type: res.device_type, tv_token: token }, member: mDict({ ...mBase, saved_minutes: res.saved_minutes, saldo: res.saldo, poin: res.poin }), tiers: tiers || [] }, res.result === "started" ? 201 : 200);
      }
      if (body.minutes !== undefined && body.minutes !== null && body.minutes !== "") {
        if (parsePosInt(body.minutes, 1, 1440) === null) return err(422, "invalid_minutes", "Durasi harus bilangan bulat positif (1-1440 menit).");
      }
      const { data: res, error: rpcErr } = await db.rpc("tv_checkin_saved_atomic", { p_tv_token: token, p_user_id: Number(u.id), p_member_id: Number(u.member_id), p_req_minutes: body.minutes ? Number(body.minutes) : 0 });
      if (rpcErr) return err(500, "rpc_error", rpcErr.message);
      if (!res?.ok) return err(Number(res?.status || 400), String(res?.code || "checkin_failed"), String(res?.detail || "Gagal login TV."));
      if (res.result === "started") await rotateTvNonce(Number(pcCur.id));
      return json({ status: res.result, pay_method: res.pay_method || "saved_minutes", minutes_used: res.minutes_used || 0, amount_paid: 0, remaining_seconds: res.remaining_seconds || 0, expires_at: res.expires_at || null, unit: { id: res.pc_id, name: res.pc_name, device_type: res.device_type, tv_token: token, default_tier_id: res.default_tier_id || null }, member: mDict({ ...mBase, saved_minutes: res.saved_minutes, saldo: res.saldo, poin: res.poin }), tiers: tiers || [] }, res.result === "started" ? 201 : 200);
    }
    const tvOutM = path.match(/^\/api\/tv\/([a-zA-Z0-9_-]+)\/checkout$/);
    if (tvOutM && method === "POST") {
      const u = await reqRole(req, "member"); if (u instanceof Response) return u;
      const { data: mBase } = await db.from("members").select("*").eq("id", u.member_id).maybeSingle();
      const { data: res, error: rpcErr } = await db.rpc("tv_checkout_atomic", { p_tv_token: tvOutM[1], p_member_id: Number(u.member_id) });
      if (rpcErr) return err(500, "rpc_error", rpcErr.message);
      if (!res?.ok) return err(Number(res?.status || 400), String(res?.code || "checkout_failed"), String(res?.detail || "Gagal mengakhiri sesi."));
      if (res.pc_id) await rotateTvNonce(Number(res.pc_id));
      return json({ status: "checked_out", saved_back_minutes: res.saved_back_minutes || 0, member: mBase ? mDict({ ...mBase, saved_minutes: res.saved_minutes, saldo: res.saldo, poin: res.poin }) : null });
    }

    // Member Portal
    if (path === "/api/member/me" && method === "GET") {
      const u = await reqRole(req, "member"); if (u instanceof Response) return u;
      const { data: m } = await db.from("members").select("*").eq("id", u.member_id).maybeSingle();
      if (!m || !m.is_active) return err(404, "member_not_found", "Profil member tidak ditemukan.");
      const [mut, ord, pointsCfg] = await Promise.all([
        db.from("member_mutasi").select("*").eq("member_id", m.id).order("created_at", { ascending: false }).limit(40),
        db.from("self_orders").select("*").eq("member_id", m.id).order("created_at", { ascending: false }).limit(30),
        getPointsConfig(),
      ]);
      return json({ member: mDict(await decMember(m, true)), mutasi: mut.data || [], orders: (ord.data || []).map((o) => ({ ...o, items: o.items_json ? JSON.parse(o.items_json) : [] })), points_program: pointsCfg });
    }
    if (path === "/api/member/live" && method === "GET") {
      const u = await reqRole(req, "member"); if (u instanceof Response) return u;
      const [b, pcsR, tiersR, prodR, uniqOn, autoOn, pointsCfg] = await Promise.all([
        getBrand(), db.from("pcs").select("*").eq("is_hidden", false).order("sort_order").order("id"),
        db.from("pricing").select("*").eq("is_active", true).order("sort_order"),
        db.from("products").select("id,nama,kategori,deskripsi,harga,stok,sort_order,image_url").eq("is_active", true).order("sort_order").order("nama"),
        getSet("qris_unique_code_enabled", false),
        getSet("qris_auto_verify_enabled", false),
        getPointsConfig(),
      ]);
      return json({
        cafe_name: b.cafe_name, running_text: b.running_text, qris_merchant_name: b.qris_merchant_name, qris_nmid: b.qris_nmid, branches: b.branches,
        qris_unique_code_enabled: Boolean(uniqOn), qris_auto_verify_enabled: Boolean(autoOn), points_program: pointsCfg,
        units: (pcsR.data || []).map((p) => { const d = pcDict(p); return { id: d.id, name: d.name, device_type: d.device_type, console_model: d.console_model, kategori: d.kategori, branch_id: d.branch_id, status: d.status, is_cleaning: d.is_cleaning, remaining_seconds: d.remaining_seconds, is_open_billing: Boolean(d.session?.is_open_billing), is_paused: Boolean(d.session?.is_paused), tier: d.session?.tier || null, default_tier_id: d.default_tier_id }; }),
        tiers: tiersR.data || [], products: (prodR.data || []).map((pr) => ({ ...pr, available: pr.stok === null || pr.stok > 0 })), server_time: nowIso(),
      });
    }
    if (path === "/api/member/order" && method === "POST") {
      const u = await reqRole(req, "member"); if (u instanceof Response) return u;
      const body = await rBody(req);
      const { data: m } = await db.from("members").select("*").eq("id", u.member_id).maybeSingle();
      if (!m || !m.is_active) return err(404, "member_not_found", "Member tidak ditemukan.");
      const { data: pc } = await db.from("pcs").select("*").eq("id", Number(body.pc_id)).maybeSingle();
      if (!pc || pc.is_hidden) return err(404, "pc_hidden", "Unit tidak tersedia.");
      const oType = String(body.order_type || "session"), pay = String(body.pay_method || "qris_unik");
      if (!["qris_unik", "saldo", "saved_minutes", "tunai"].includes(pay)) return err(422, "invalid_method", "Metode bayar tidak valid.");
      const tid = body.tier_id ? Number(body.tier_id) : pc.default_tier_id;
      let mins = 0, base = 0; const itemsSnap: Array<Record<string, unknown>> = [];
      if (oType === "session" || oType === "extend") {
        const pm = parsePosInt(body.minutes, 60, 1440); if (pm === null) return err(422, "invalid_minutes", "Durasi minimal 1 jam (60-1440 menit).");
        mins = pm;
        if (pay === "saved_minutes") {
          const { data: t } = await db.from("pricing").select("*").eq("id", tid).maybeSingle(); if (!t) return err(422, "tier_required", "Pilih paket tarif terlebih dahulu.");
          if (Number(m.saved_credit_rp || 0) <= 0 && Number(m.saved_minutes || 0) < mins) return err(409, "saved_minutes_insufficient", `Sisa waktu tersimpan Anda hanya ${m.saved_minutes} menit.`);
        }
        else {
          const { data: t } = await db.from("pricing").select("*").eq("id", tid).maybeSingle(); if (!t) return err(422, "tier_required", "Pilih paket tarif terlebih dahulu.");
          base = computePrice(t.price_per_hour, mins); if (m.discount_pct > 0) base = Math.max(0, base - Math.round((base * m.discount_pct) / 100));
        }
      } else if (oType === "fnb") {
        if (pay === "saved_minutes") return err(422, "invalid_method", "Sisa waktu tidak bisa dipakai untuk F&B.");
        const items = Array.isArray(body.items) ? body.items : []; if (!items.length) return err(422, "empty_items", "Pilih minimal 1 menu F&B.");
        for (const it of items) {
          const qty = parsePosInt(it?.qty, 1, 100); if (qty === null) return err(422, "invalid_qty", "Jumlah item F&B harus positif (1-100).");
          const { data: pr } = await db.from("products").select("*").eq("id", Number(it.product_id)).maybeSingle();
          if (!pr || !pr.is_active) return err(404, "product_not_found", "Produk tidak ditemukan.");
          if (pr.stok !== null && pr.stok < qty) return err(409, "stock_insufficient", `Stok ${pr.nama} tidak cukup.`);
          const itemNote = String(it?.note || "").trim().slice(0, 160);
          base += pr.harga * qty;
          itemsSnap.push({ product_id: pr.id, nama: pr.nama, qty, harga: pr.harga, subtotal: pr.harga * qty, ...(itemNote ? { note: itemNote } : {}) });
        }
      } else return err(422, "invalid_order_type", "Jenis pesanan tidak valid.");
      if (pay === "saldo" && m.saldo < base) return err(409, "saldo_insufficient", `Saldo member kurang (tersisa Rp${m.saldo.toLocaleString("id-ID")}).`);
      if (pay === "saldo" || pay === "saved_minutes") {
        const code = `ORD-${randHex(3).toUpperCase()}`, b = await getBrand(), rTok = randHex(12), invUrl = invoiceUrl(String(b.public_url), rTok);
        const { data: wRes, error: wErr } = await db.rpc("member_order_wallet_atomic", {
          p_member_id: Number(m.id), p_pc_id: Number(pc.id), p_order_type: oType, p_pay_method: pay,
          p_tier_id: tid ? Number(tid) : null, p_minutes: oType === "fnb" ? 0 : mins,
          p_items: itemsSnap, p_order_code: code, p_receipt_token: rTok, p_actor: "member-portal",
        });
        if (wErr) { console.error("wallet order rpc:", wErr); return err(500, "rpc_error", "Gagal memproses pembayaran wallet."); }
        if (!wRes?.ok) return err(Number(wRes?.status || 400), String(wRes?.code || "order_failed"), String(wRes?.detail || "Gagal memproses pesanan."));
        const { data: done } = await db.from("self_orders").select("*").eq("id", Number(wRes.order_id)).maybeSingle();
        const finalBase = Number(wRes.base_amount || 0);
        const finalItems = Array.isArray(wRes.items) ? wRes.items : itemsSnap;
        const mHpDec = await piiDec(m.hp);
        if (mHpDec) await sendWaHub(mHpDec, oType === "fnb" ? "invoice_fnb" : "invoice_session", { nama: m.nama, username: u.username || m.kode, unit: pc.name, seat: pc.name, tier: oType === "fnb" ? "F&B" : "Member", durasi: `${mins} menit`, bonus_line: "", items: code, total: finalBase.toLocaleString("id-ID"), metode: pay.toUpperCase(), invoice_url: invUrl }, `Halo ${m.nama} (@${u.username || m.kode})!\n*Struk ${b.cafe_name} (${code})*\nUnit: ${pc.name}\nTotal: Rp${finalBase.toLocaleString("id-ID")} (${pay})\n\nUnduh struk:\n${invUrl}`);
        return json({ order: { ...(done || { id: wRes.order_id, order_code: code, status: "approved", pay_method: pay, total_amount: finalBase }), items: finalItems }, invoice_url: invUrl, auto_approved: true, points_earned: Number(wRes.points_earned || 0), member: mDict(await decMember({ ...m, saldo: wRes.saldo, saved_minutes: wRes.saved_minutes, saved_credit_rp: wRes.saved_credit_rp ?? m.saved_credit_rp ?? 0, poin: wRes.poin }, true)) }, 201);
      }
      const useUnique = Boolean(await getSet("qris_unique_code_enabled", false));
      let uniq = 0;
      if (pay === "qris_unik" && base > 0 && useUnique) {
        const { data: activePend } = await db.from("self_orders").select("total_amount").eq("status", "pending").eq("pay_method", "qris_unik").gt("expires_at", nowIso());
        const usedAmounts = new Set((activePend || []).map((r) => Number(r.total_amount)));
        for (let c = 1; c <= 99; c++) { if (!usedAmounts.has(base + c)) { uniq = c; break; } }
      }
      const total = base + uniq, code = `ORD-${randHex(3).toUpperCase()}`, b = await getBrand();
      const { data: ord, error: oE } = await db.from("self_orders").insert({ order_code: code, pc_id: pc.id, pc_name: pc.name, order_type: oType, tier_id: tid || null, minutes: oType === "fnb" ? 0 : mins, items_json: itemsSnap.length ? JSON.stringify(itemsSnap) : null, base_amount: base, unique_code: uniq, total_amount: total, pay_method: pay, member_id: m.id, status: "pending", expires_at: new Date(Date.now() + 900_000).toISOString() }).select().single();
      if (oE) return err(400, "order_failed", oE.message);
      await db.from("notifications").insert({ category: "order", severity: "info", title: `Order Member ${m.nama} (${code})`, body: `${pc.name} · ${oType} · Rp${total.toLocaleString("id-ID")}`, link_tab: "ops" });
      return json({ order: { ...ord, items: itemsSnap }, auto_approved: false, qris_payload: pay === "qris_unik" && total > 0 ? dynamicQris(String(b.qris_static_payload), total) : null }, 201);
    }
    const canM = path.match(/^\/api\/member\/orders\/(\d+)\/cancel$/);
    if (canM && method === "POST") {
      const u = await reqRole(req, "member"); if (u instanceof Response) return u;
      const { data: o } = await db.from("self_orders").select("*").eq("id", Number(canM[1])).eq("member_id", u.member_id).eq("status", "pending").maybeSingle();
      if (!o) return err(404, "not_found", "Order pending tidak ditemukan.");
      return json({ order: (await db.from("self_orders").update({ status: "rejected", approved_by: "member", resolved_at: nowIso() }).eq("id", o.id).select().single()).data });
    }

    if (path === "/api/members/lookup" && method === "GET") {
      const u = await reqRole(req, "staff"); if (u instanceof Response) return u;
      const isOw = OWNER_ROLES.has(String(u.role));
      const q = (url.searchParams.get("code") || "").trim(); if (!q) return err(422, "empty_code", "Masukkan kode atau nomor WA member.");
      let m = (await db.from("members").select("*").ilike("kode", q).maybeSingle()).data;
      if (!m) {
        const wa = normWa(q);
        if (wa) {
          const hpH = await piiHash(wa);
          if (hpH) m = (await db.from("members").select("*").eq("hp_hash", hpH).maybeSingle()).data;
        }
      }
      if (!m) m = (await db.from("members").select("*").ilike("nama", `%${q}%`).limit(1).maybeSingle()).data;
      if (!m) return err(404, "member_not_found", `Member '${q}' tidak ditemukan.`);
      return json({ member: mDict(await decMember(m, isOw)), mutasi: (await db.from("member_mutasi").select("*").eq("member_id", m.id).order("created_at", { ascending: false }).limit(10)).data || [] });
    }

    // PCs & Sessions
    if (path === "/api/pcs" && method === "GET") {
      const u = await reqRole(req, "staff"); if (u instanceof Response) return u;
      const [pcsR, tiersR, today, b] = await Promise.all([db.from("pcs").select("*").eq("is_hidden", false).order("sort_order").order("id"), db.from("pricing").select("*").eq("is_active", true).order("sort_order"), todaySum(), getBrand()]);
      return json({ pcs: (pcsR.data || []).map(pcDict), tiers: tiersR.data || [], today, server_time: nowIso(), meta: { cafe_name: b.cafe_name, currency_symbol: "Rp", currency_thousands_sep: ".", pricing_round_to: 100, timezone: "Asia/Jakarta" } });
    }
    if (path === "/api/pcs" && method === "POST") {
      const u = await reqRole(req, "staff"); if (u instanceof Response) return u;
      const body = await rBody(req), name = String(body.name || "").trim(), dt = String(body.device_type || "ps");
      const reqModel = body.console_model ? String(body.console_model).toLowerCase() : "";
      const cModel = ["ps3", "ps4", "ps5", "pc", "tv"].includes(reqModel) ? reqModel : detectConsole(name, dt);
      const autoTier = body.default_tier_id ? Number(body.default_tier_id) : (await findTierForConsole(cModel))?.id || null;
      const { data, error } = await db.from("pcs").insert({ identity: `${dt}-${name.toLowerCase().replace(/\s+/g, "-")}-${randHex(3)}`, name, device_type: dt, console_model: cModel, console_detect_mode: reqModel ? "manual" : "auto", default_tier_id: autoTier, status: "available", tv_token: randHex(8) }).select().single();
      return error ? err(400, "pc_error", error.message) : json({ pc: pcDict(data) }, 201);
    }
    const pcPatchM = path.match(/^\/api\/pcs\/(\d+)$/);
    if (pcPatchM && method === "PATCH") {
      const u = await reqRole(req, "staff"); if (u instanceof Response) return u;
      const pcId = Number(pcPatchM[1]), b = await rBody(req);
      const { data: cur } = await db.from("pcs").select("*").eq("id", pcId).maybeSingle();
      if (!cur) return err(404, "pc_not_found", "Unit tidak ditemukan.");
      const upd: Record<string, unknown> = { updated_at: nowIso() };
      for (const k of ["name", "kategori", "plug_url", "catatan", "is_hidden"]) if (b[k] !== undefined) upd[k] = b[k];
      if (b.console_model !== undefined || b.console_detect_mode === "auto") {
        const mode = b.console_detect_mode === "auto" ? "auto" : "manual";
        const cm = mode === "auto" ? detectConsole(String(b.name ?? cur.name), String(cur.device_type || "ps")) : String(b.console_model || "ps4").toLowerCase();
        if (!["ps3", "ps4", "ps5", "pc", "tv"].includes(cm)) return err(422, "invalid_console", "Pilih PS3, PS4, PS5, PC, atau TV.");
        upd.console_model = cm; upd.console_detect_mode = mode;
        const matched = await findTierForConsole(cm); if (matched && b.default_tier_id === undefined) upd.default_tier_id = matched.id;
      }
      if (b.default_tier_id !== undefined) upd.default_tier_id = b.default_tier_id ? Number(b.default_tier_id) : null;
      const { data, error } = await db.from("pcs").update(upd).eq("id", pcId).select().single();
      return error ? err(400, "pc_error", error.message) : json({ pc: pcDict(data) });
    }
    if (path === "/api/pcs/bulk" && method === "POST") {
      const u = await reqRole(req, "staff"); if (u instanceof Response) return u;
      const body = await rBody(req), pref = String(body.name || "PS").trim(), cnt = Math.max(1, Math.min(50, Number(body.count) || 1)), dt = String(body.device_type || "ps");
      const reqM = body.console_model ? String(body.console_model).toLowerCase() : "";
      const cm = ["ps3", "ps4", "ps5", "pc", "tv"].includes(reqM) ? reqM : detectConsole(pref, dt);
      const tId = body.default_tier_id ? Number(body.default_tier_id) : (await findTierForConsole(cm))?.id || null;
      const rows = Array.from({ length: cnt }, (_, i) => ({ identity: `${dt}-${pref.toLowerCase().replace(/\s+/g, "-")}-${i + 1}-${randHex(2)}`, name: `${pref} ${String(i + 1).padStart(2, "0")}`, device_type: dt, console_model: cm, console_detect_mode: reqM ? "manual" : "auto", default_tier_id: tId, status: "available", sort_order: i + 1, tv_token: randHex(8) }));
      await db.from("pcs").insert(rows);
      return json({ created: cnt, names: rows.map((r) => r.name) }, 201);
    }

    const ssM = path.match(/^\/api\/pcs\/(\d+)\/sessions$/);
    if (ssM && method === "POST") {
      const u = await reqRole(req, "staff"); if (u instanceof Response) return u;
      const body = await rBody(req), { data: pc } = await db.from("pcs").select("*").eq("id", Number(ssM[1])).maybeSingle();
      if (!pc) return err(404, "pc_not_found", "Unit tidak ditemukan.");
      const useS = Math.max(0, Math.floor(Number(body.use_saved_minutes) || 0)), mins = Math.max(0, Math.floor(Number(body.minutes) || 0));
      const tid = body.tier_id ? Number(body.tier_id) : pc.default_tier_id;
      const tier = tid ? (await db.from("pricing").select("*").eq("id", tid).maybeSingle()).data : null;
      const pay = String(body.pay_method || "tunai").toLowerCase();
      const applyPromo = pay !== "free" && !body.is_open_billing && body.apply_promo !== false && mins > 0;
      const promo = applyPromo ? await evalAutoPromos(mins, tier?.tier_name, pc.console_model) : { bonus_minutes: 0, bonus_items: [], discount_auto: 0, matched_promos: [] };
      const totM = mins + useS + promo.bonus_minutes;
      const manualDisc = Math.max(0, Math.floor(Number(body.discount_amount) || 0));
      const disc = pay === "free" ? 0 : (manualDisc > 0 ? manualDisc : promo.discount_auto);
      const amt = pay === "free" ? 0 : Math.max(0, (mins > 0 && tier ? computePrice(tier.price_per_hour, mins) : 0) - disc);
      let mName: string | null = null, mWa: string | null = null;
      if (body.member_id) {
        const { data: m } = await db.from("members").select("*").eq("id", Number(body.member_id)).maybeSingle();
        if (!m) return err(404, "member_not_found", "Member tidak ditemukan.");
        mName = m.nama; mWa = normWa(await piiDec(m.hp));
        if (useS > 0) {
          const curCredit = Number(m.saved_credit_rp || 0);
          const curSaved = Number(m.saved_minutes || 0);
          const rate = Number(tier?.price_per_hour || 0);
          if (curCredit > 0 && rate > 0) {
            const needRp = computePrice(rate, useS);
            if (curCredit < needRp) {
              const maxEq = Math.floor((curCredit * 60) / rate);
              return err(409, "saved_credit_insufficient", `Kredit waktu tersimpan Rp${curCredit.toLocaleString("id-ID")} tidak cukup untuk ${useS}m ${tier?.tier_name || ""} (butuh Rp${needRp.toLocaleString("id-ID")} — setara ${maxEq}m).`);
            }
            const nextCredit = Math.max(0, curCredit - needRp);
            const nextSaved = nextCredit === 0 ? 0 : Math.max(0, Math.floor((nextCredit / curCredit) * Math.max(1, curSaved)));
            const { data: dM } = await db.from("members").update({ saved_minutes: nextSaved, saved_credit_rp: nextCredit, updated_at: nowIso() }).eq("id", m.id).gte("saved_credit_rp", needRp).select().maybeSingle();
            if (!dM) return err(409, "saved_credit_insufficient", "Kredit waktu tersimpan member tidak cukup.");
            await db.from("member_mutasi").insert({ member_id: m.id, jenis: "pakai_waktu", jumlah: -useS, saldo_akhir: dM.saldo, keterangan: `Pakai ${useS}m di ${pc.name} (kredit Rp${needRp.toLocaleString("id-ID")})`, created_by: u.username });
          } else {
            const { data: dM } = await db.from("members").update({ saved_minutes: curSaved - useS, updated_at: nowIso() }).eq("id", m.id).gte("saved_minutes", useS).select().maybeSingle();
            if (!dM) return err(409, "saved_minutes_insufficient", "Sisa waktu member tidak cukup.");
            await db.from("member_mutasi").insert({ member_id: m.id, jenis: "pakai_waktu", jumlah: -useS, saldo_akhir: dM.saldo, keterangan: `Pakai ${useS}m di ${pc.name}`, created_by: u.username });
          }
        }
        if (pay === "saldo" && amt > 0) { const { data: dM } = await db.from("members").update({ saldo: m.saldo - amt }).eq("id", m.id).gte("saldo", amt).select().maybeSingle(); if (!dM) return err(409, "saldo_insufficient", "Saldo member tidak cukup."); await db.from("member_mutasi").insert({ member_id: m.id, jenis: "pakai_saldo", jumlah: -amt, saldo_akhir: dM.saldo, keterangan: `Bayar sesi ${pc.name}`, created_by: u.username }); }
      }
      const rTok = randHex(12), b = await getBrand(), invUrl = invoiceUrl(String(b.public_url), rTok);
      const expIso = body.is_open_billing ? new Date(Date.now() + 86400_000).toISOString() : new Date(Date.now() + totM * 60_000).toISOString();
      const { data: sh } = await db.from("shifts").select("id").eq("status", "buka").order("id", { ascending: false }).limit(1).maybeSingle();
      // Close any stale active sessions on this unit so session history stays clean
      await db.from("sessions").update({ status: "ended", ended_at: nowIso(), end_reason: "replaced" }).eq("pc_id", pc.id).eq("status", "active");
      const tierName = tier?.tier_name || String(pc.console_model || "PS").toUpperCase();
      const { data: sess } = await db.from("sessions").insert({ pc_id: pc.id, tier_id: tier?.id || null, tier_name: tierName, status: "active", started_at: nowIso(), expires_at: expIso, minutes_purchased: totM, total_paid: amt, created_by: u.id, cashier: u.username, is_open_billing: Boolean(body.is_open_billing), member_id: body.member_id ? Number(body.member_id) : null }).select().single();
      const { data: tx } = await db.from("transactions").insert({ pc_id: pc.id, pc_name: pc.name, session_id: sess?.id || null, kind: useS > 0 && mins === 0 ? "saved_minutes" : "sale", tier: tierName, price_per_hour: pay === "free" ? 0 : (tier?.price_per_hour || 0), start_time: nowIso(), end_time: expIso, duration_minutes: mins + useS, amount_paid: amt, discount_amount: disc, pay_method: pay, shift_id: sh?.id || null, cashier: u.username, note: body.note ? String(body.note) : null, member_id: body.member_id ? Number(body.member_id) : null, receipt_token: rTok }).select().single();
      if (promo.matched_promos.length) {
        await applyAutoPromosToTx({ pc, sessId: sess?.id || null, tierName, expIso, shiftId: sh?.id || null, cashier: String(u.username), memberId: body.member_id ? Number(body.member_id) : null, promo });
      }
      await db.from("pcs").update({ status: "in_use", active_tier: tierName, session_started_at: nowIso(), session_expires_at: expIso, session_cashier: u.username, session_minutes: totM, session_total_paid: amt, session_member_id: body.member_id ? Number(body.member_id) : null, session_member_name: mName, is_open_billing: Boolean(body.is_open_billing), is_paused: false }).eq("id", pc.id);
      const pointsEarned = (body.member_id && amt > 0 && !["free", "saved_minutes", "poin"].includes(pay))
        ? await awardPoints(body.member_id, amt, tx?.id ? `TX-${tx.id}` : `SES-${sess?.id || Date.now()}`, String(u.username))
        : 0;
      if (mWa) await sendFonnte(mWa, `*Struk ${b.cafe_name}*\nUnit: ${pc.name} (${tierName})\nDurasi: ${mins + useS} mnt${promo.bonus_minutes ? ` (+${promo.bonus_minutes} mnt GRATIS)` : ""}\nTotal: Rp${amt.toLocaleString("id-ID")} (${pay})\n\nUnduh struk:\n${invUrl}`);
      return json({ session: sess, transaction: tx, invoice_url: invUrl, bonus_minutes: promo.bonus_minutes, bonus_items: promo.bonus_items, applied_promos: promo.matched_promos, points_earned: pointsEarned }, 201);
    }

    const mvPrevM = path.match(/^\/api\/sessions\/(\d+)\/move-preview$/);
    if (mvPrevM && method === "GET") {
      const u = await reqRole(req, "staff"); if (u instanceof Response) return u;
      const fromId = Number(mvPrevM[1]), toId = Number(url.searchParams.get("to_pc_id") || 0);
      const [{ data: from }, { data: to }, { data: tiers }] = await Promise.all([db.from("pcs").select("*").eq("id", fromId).maybeSingle(), db.from("pcs").select("*").eq("id", toId).maybeSingle(), db.from("pricing").select("*").eq("is_active", true)]);
      if (!from || !to) return err(404, "pc_not_found", "Unit tidak ditemukan.");
      const findT = (name?: string | null, id?: number | null) => (tiers || []).find((t) => name && t.tier_name.toUpperCase() === name.toUpperCase()) || (tiers || []).find((t) => id && t.id === id) || null;
      const tf = findT(from.active_tier, from.default_tier_id), tt = findT(null, to.default_tier_id);
      const rFrom = tf?.price_per_hour || 0, rTo = tt?.price_per_hour || rFrom;
      const remSec = from.session_expires_at ? Math.max(0, (new Date(String(from.session_expires_at)).getTime() - Date.now()) / 1000) : 0;
      const valRp = (remSec / 3600) * rFrom;
      const convSec = rFrom > 0 && rTo > 0 ? valRp / (rTo / 3600) : remSec;
      return json({ from_name: from.name, to_name: to.name, from_tier: tf?.tier_name || String(from.console_model || "PS").toUpperCase(), to_tier: tt?.tier_name || String(to.console_model || "PS").toUpperCase(), rate_from: rFrom, rate_to: rTo, old_remaining_seconds: remSec, new_remaining_seconds: convSec, preserved_value_rp: Math.round(valRp), default_auto_convert: Boolean(await getSet("auto_convert_time", true)) });
    }
    const esM = path.match(/^\/api\/sessions\/(\d+)\/(end|extend|pause|resume|bonus|save-time|move)$/);
    if (esM && method === "POST") {
      const u = await reqRole(req, "staff"); if (u instanceof Response) return u;
      const body = await rBody(req), act = esM[2], sid = Number(esM[1]);
      if (act === "move") {
        const toId = parsePosInt(body.to_pc_id, 1, 999999); if (toId === null) return err(422, "invalid_target", "Pilih unit tujuan.");
        const autoConv = body.convert_time !== undefined ? Boolean(body.convert_time) : Boolean(await getSet("auto_convert_time", true));
        const { data: res, error: rpcErr } = await db.rpc("move_session_atomic", { p_from_pc_id: sid, p_to_pc_id: toId, p_auto_convert: autoConv, p_actor: String(u.username) });
        if (rpcErr) return err(500, "rpc_error", rpcErr.message);
        if (!res?.ok) return err(Number(res?.status || 400), String(res?.code || "move_failed"), String(res?.detail || "Gagal pindah unit."));
        return json(res);
      }
      const { data: pc } = await db.from("pcs").select("*").eq("id", sid).maybeSingle(); if (!pc) return err(404, "not_found", "Sesi/unit tidak ditemukan.");
      if (act === "end") { await db.from("pcs").update({ status: "available", session_expires_at: null, session_minutes: 0, session_total_paid: 0, session_member_id: null, session_member_name: null, is_paused: false, is_open_billing: false }).eq("id", pc.id); await db.from("sessions").update({ status: "ended", ended_at: nowIso(), end_reason: "admin_lock" }).eq("pc_id", pc.id).eq("status", "active"); return json({ status: "ended" }); }
      if (act === "extend") {
        const addM = parsePosInt(body.minutes ?? 30, 1, 1440); if (addM === null) return err(422, "invalid_minutes", "Menit tambahan 1-1440.");
        const ce = pc.session_expires_at ? new Date(pc.session_expires_at).getTime() : Date.now();
        const { data: allTiers } = await db.from("pricing").select("*").eq("is_active", true);
        const tier = (allTiers || []).find((t) => pc.active_tier && String(t.tier_name).toUpperCase() === String(pc.active_tier).toUpperCase())
          || (allTiers || []).find((t) => pc.default_tier_id && t.id === pc.default_tier_id)
          || null;
        const tierName = tier?.tier_name || String(pc.active_tier || pc.console_model || "PS").toUpperCase();
        const pay = String(body.pay_method || "tunai").toLowerCase();
        const applyPromo = pay !== "free" && body.apply_promo !== false;
        const promo = applyPromo ? await evalAutoPromos(addM, tierName, pc.console_model) : { bonus_minutes: 0, bonus_items: [], discount_auto: 0, matched_promos: [] };
        const amt = pay === "free" ? 0 : Math.max(0, (tier ? computePrice(tier.price_per_hour, addM) : 0) - promo.discount_auto);
        const totalAddM = addM + promo.bonus_minutes;
        const newExpIso = new Date(Math.max(Date.now(), ce) + totalAddM * 60_000).toISOString();
        const rTok = randHex(12), b = await getBrand();
        const { data: sh } = await db.from("shifts").select("id").eq("status", "buka").order("id", { ascending: false }).limit(1).maybeSingle();
        await db.from("pcs").update({ session_expires_at: newExpIso, session_minutes: (pc.session_minutes || 0) + totalAddM, session_total_paid: (pc.session_total_paid || 0) + amt }).eq("id", pc.id);
        const { data: actSess } = await db.from("sessions").select("id,minutes_added,total_paid").eq("pc_id", pc.id).eq("status", "active").order("id", { ascending: false }).limit(1).maybeSingle();
        if (actSess) {
          await db.from("sessions").update({ expires_at: newExpIso, minutes_added: (actSess.minutes_added || 0) + totalAddM, total_paid: (actSess.total_paid || 0) + amt }).eq("id", actSess.id);
        }
        const { data: tx } = await db.from("transactions").insert({
          pc_id: pc.id, pc_name: pc.name, session_id: actSess?.id || null, kind: "add_time",
          tier: tierName, price_per_hour: pay === "free" ? 0 : (tier?.price_per_hour || 0),
          duration_minutes: addM, amount_paid: amt, discount_amount: pay === "free" ? 0 : promo.discount_auto,
          pay_method: pay, shift_id: sh?.id || null, cashier: u.username,
          note: body.note ? String(body.note) : null, member_id: pc.session_member_id || null, receipt_token: rTok,
        }).select().single();
        if (promo.matched_promos.length) {
          await applyAutoPromosToTx({ pc, sessId: actSess?.id || null, tierName, expIso: newExpIso, shiftId: sh?.id || null, cashier: String(u.username), memberId: pc.session_member_id || null, promo });
        }
        const pointsEarned = (pc.session_member_id && amt > 0 && !["free", "saved_minutes", "poin"].includes(pay))
          ? await awardPoints(pc.session_member_id, amt, tx?.id ? `TX-${tx.id}` : `EXT-${pc.id}-${Date.now()}`, String(u.username))
          : 0;
        return json({ transaction: tx, invoice_url: invoiceUrl(String(b.public_url), rTok), delivered: true, bonus_minutes: promo.bonus_minutes, bonus_items: promo.bonus_items, applied_promos: promo.matched_promos, points_earned: pointsEarned });
      }
      if (act === "pause" || act === "resume") { await db.from("pcs").update({ is_paused: act === "pause" }).eq("id", pc.id); return json({ status: act === "pause" ? "paused" : "resumed" }); }
      if (act === "bonus") { const bm = parsePosInt(body.minutes ?? 10, 1, 240); if (bm === null) return err(422, "invalid_minutes", "Bonus 1–240 menit."); await db.from("pcs").update({ session_expires_at: new Date((pc.session_expires_at ? new Date(pc.session_expires_at).getTime() : Date.now()) + bm * 60_000).toISOString() }).eq("id", pc.id); return json({ status: "ok" }); }
      if (act === "save-time") {
        const remM = pc.session_expires_at ? Math.max(0, Math.floor((new Date(pc.session_expires_at).getTime() - Date.now()) / 60_000)) : 0;
        if (remM < 1) return err(422, "no_remaining_time", "Tidak ada sisa waktu untuk disimpan.");
        const { data: m } = await db.from("members").select("*").eq("id", Number(body.member_id)).maybeSingle(); if (!m) return err(404, "member_not_found", "Member tidak ditemukan.");
        const { data: actSess } = await db.from("sessions").select("id,tier_id,total_paid").eq("pc_id", pc.id).eq("status", "active").order("id", { ascending: false }).limit(1).maybeSingle();
        const { data: lastTx } = await db.from("transactions").select("pay_method").eq("pc_id", pc.id).eq("is_void", false).order("id", { ascending: false }).limit(1).maybeSingle();
        let tierRate = 0;
        const tId = actSess?.tier_id || pc.default_tier_id;
        if (tId) {
          const { data: tr } = await db.from("pricing").select("price_per_hour").eq("id", Number(tId)).maybeSingle();
          tierRate = Number(tr?.price_per_hour || 0);
        }
        if (tierRate <= 0 && pc.active_tier) {
          const { data: tr2 } = await db.from("pricing").select("price_per_hour").ilike("tier_name", String(pc.active_tier)).eq("is_active", true).limit(1).maybeSingle();
          tierRate = Number(tr2?.price_per_hour || 0);
        }
        const paid = Number(pc.session_total_paid || actSess?.total_paid || 0);
        const isPureFree = paid <= 0 && String(lastTx?.pay_method || "").toLowerCase() === "free";
        let creditRp = isPureFree || tierRate <= 0 ? 0 : computePrice(tierRate, remM);
        if (paid > 0 && creditRp > paid) creditRp = paid;
        const nextSaved = Number(m.saved_minutes || 0) + remM;
        const nextCredit = Number(m.saved_credit_rp || 0) + creditRp;
        await db.from("members").update({ saved_minutes: nextSaved, saved_credit_rp: nextCredit, updated_at: nowIso() }).eq("id", m.id);
        await db.from("member_mutasi").insert({ member_id: m.id, jenis: "simpan_waktu", jumlah: remM, saldo_akhir: m.saldo, keterangan: `Simpan ${remM}m dari ${pc.name}${creditRp > 0 ? ` (kredit Rp${creditRp.toLocaleString("id-ID")})` : ""}`, created_by: u.username });
        await db.from("pcs").update({ status: "available", session_expires_at: null, session_minutes: 0, session_total_paid: 0, session_member_id: null, session_member_name: null, is_paused: false, is_open_billing: false }).eq("id", pc.id);
        await db.from("sessions").update({ status: "ended", ended_at: nowIso(), end_reason: "saved_to_member" }).eq("pc_id", pc.id).eq("status", "active");
        return json({ saved_minutes: remM, saved_credit_rp: creditRp, member_saved_total: nextSaved, member_saved_credit_rp: nextCredit });
      }
    }

    // Pricing & Products (with image_url + normal_price_per_hour)
    if (path === "/api/pricing" && method === "GET") { const u = await reqRole(req, "staff"); if (u instanceof Response) return u; return json({ tiers: (await db.from("pricing").select("*").order("sort_order")).data || [] }); }
    const prM = path.match(/^\/api\/pricing\/(\d+)$/);
    if (prM && method === "PATCH") {
      const u = await reqRole(req, "owner"); if (u instanceof Response) return u; const b = await rBody(req), upd: Record<string, unknown> = { updated_at: nowIso() };
      for (const k of ["tier_name", "price_per_hour", "normal_price_per_hour", "is_active", "note"]) if (b[k] !== undefined) upd[k] = b[k];
      return json({ tier: (await db.from("pricing").update(upd).eq("id", Number(prM[1])).select().single()).data });
    }
    if (path === "/api/pricing/quote" && method === "GET") {
      const u = await reqRole(req, "staff"); if (u instanceof Response) return u;
      const mins = Math.max(1, Math.min(1440, Number(url.searchParams.get("minutes") || 60))), tid = Number(url.searchParams.get("tier_id") || 0);
      const pay = String(url.searchParams.get("pay_method") || "tunai").toLowerCase();
      const cModel = url.searchParams.get("console_model") || "";
      const t = tid ? (await db.from("pricing").select("*").eq("id", tid).maybeSingle()).data : null;
      const baseAmt = pay === "free" ? 0 : (t ? computePrice(t.price_per_hour, mins) : 0);
      const promo = pay === "free" ? { bonus_minutes: 0, bonus_items: [], discount_auto: 0, matched_promos: [] } : await evalAutoPromos(mins, t?.tier_name, cModel);
      return json({
        tier: t?.tier_name || "PS", minutes: mins, amount: Math.max(0, baseAmt - promo.discount_auto), base_amount: baseAmt,
        promo_preview: { bonus_minutes: promo.bonus_minutes, bonus_items: promo.bonus_items, discount_auto: promo.discount_auto, matched_promos: promo.matched_promos, total_minutes: mins + promo.bonus_minutes },
      });
    }
    if (path === "/api/products" && method === "GET") {
      const u = await reqRole(req, "staff"); if (u instanceof Response) return u;
      return json({ products: (await db.from("products").select("*").eq("is_active", true).order("sort_order").order("id")).data || [] });
    }
    if (path === "/api/products" && method === "POST") {
      const u = await reqRole(req, "owner"); if (u instanceof Response) return u; const b = await rBody(req);
      const imgUrl = b.image_url ? String(b.image_url).trim() : null;
      if (imgUrl && !isValidImageUrl(imgUrl)) return err(422, "invalid_image", "Foto menu harus WebP/JPG/PNG dan maksimal 1 MB.");
      const { data, error } = await db.from("products").insert({
        nama: String(b.nama || "").trim(), harga: Math.max(0, Math.floor(Number(b.harga) || 0)),
        kategori: b.kategori ? String(b.kategori) : null, image_url: imgUrl,
        deskripsi: b.deskripsi ? String(b.deskripsi).trim().slice(0, 400) : null,
        stok: b.stok == null || b.stok === "" ? null : Math.max(0, Math.floor(Number(b.stok))),
      }).select().single();
      return error ? err(400, "product_error", error.message) : json({ product: data }, 201);
    }
    const pImgM = path.match(/^\/api\/products\/(\d+)\/image$/);
    if (pImgM && method === "POST") {
      const u = await reqRole(req, "owner"); if (u instanceof Response) return u;
      const b = await rBody(req), imgUrl = String(b.data_url || b.image_url || "").trim();
      if (imgUrl && !isValidImageUrl(imgUrl)) return err(422, "invalid_image", "Foto menu harus WebP/JPG/PNG dan maksimal 1 MB.");
      const { data, error } = await db.from("products").update({ image_url: imgUrl || null, updated_at: nowIso() }).eq("id", Number(pImgM[1])).select().single();
      return error ? err(400, "product_error", error.message) : json({ product: data });
    }
    const pM = path.match(/^\/api\/products\/(\d+)$/);
    if (pM && method === "PATCH") {
      const u = await reqRole(req, "owner"); if (u instanceof Response) return u; const b = await rBody(req), upd: Record<string, unknown> = { updated_at: nowIso() };
      for (const k of ["nama", "kategori", "harga", "stok", "is_active"]) if (b[k] !== undefined) upd[k] = b[k];
      if (b.deskripsi !== undefined) upd.deskripsi = b.deskripsi ? String(b.deskripsi).trim().slice(0, 400) : null;
      if (b.image_url !== undefined) {
        const imgUrl = b.image_url ? String(b.image_url).trim() : null;
        if (imgUrl && !isValidImageUrl(imgUrl)) return err(422, "invalid_image", "Foto menu harus WebP/JPG/PNG dan maksimal 1 MB.");
        upd.image_url = imgUrl;
      }
      const { data, error } = await db.from("products").update(upd).eq("id", Number(pM[1])).select().single();
      return error ? err(400, "product_error", error.message) : json({ product: data });
    }
    if (pM && method === "DELETE") { const u = await reqRole(req, "owner"); if (u instanceof Response) return u; await db.from("products").update({ is_active: false }).eq("id", Number(pM[1])); return new Response(null, { status: 204, headers: CORS }); }
    if (path === "/api/pos/sales" && method === "GET") {
      const u = await reqRole(req, "staff"); if (u instanceof Response) return u;
      const [{ data }, b] = await Promise.all([db.from("pos_sales").select("*, pos_sale_items(*)").order("sold_at", { ascending: false }).limit(20), getBrand()]);
      return json({ sales: (data || []).map((s) => ({ ...s, items: s.pos_sale_items || [], invoice_url: s.receipt_token ? invoiceUrl(String(b.public_url), s.receipt_token) : null })) });
    }
    if (path === "/api/pos/sale" && method === "POST") {
      const u = await reqRole(req, "staff"); if (u instanceof Response) return u; const b = await rBody(req);
      const payMethod = String(b.pay_method || "tunai").toLowerCase();
      const { data: sh } = await db.from("shifts").select("id").eq("status", "buka").order("id", { ascending: false }).limit(1).maybeSingle();
      if (!sh && payMethod === "tunai") {
        const pol = String((await getSet("cash_no_shift_policy", "require_shift")) || "require_shift");
        if (pol !== "warn_only") {
          return err(409, "shift_required", "Belum ada shift kas aktif. Buka shift dulu sebelum menerima pembayaran tunai, supaya uang laci tercatat rapi.");
        }
      }
      let total = 0; const lines: Array<Record<string, unknown>> = [];
      for (const it of Array.isArray(b.items) ? b.items : []) {
        const qty = parsePosInt(it?.qty, 1, 100); if (qty === null) return err(422, "invalid_qty", "Jumlah item harus positif (1–100).");
        const { data: pr } = await db.from("products").select("*").eq("id", Number(it.product_id)).maybeSingle(); if (!pr) continue;
        total += pr.harga * qty;
        lines.push({ product_id: pr.id, nama: pr.nama, harga: pr.harga, qty, subtotal: pr.harga * qty });
        if (pr.stok !== null) await db.from("products").update({ stok: Math.max(0, pr.stok - qty) }).eq("id", pr.id);
      }
      const rTok = randHex(12), br = await getBrand(), invUrl = invoiceUrl(String(br.public_url), rTok);
      const memId = b.member_id ? parsePosInt(b.member_id, 1, 9999999) : null;
      const { data: sale } = await db.from("pos_sales").insert({ shift_id: sh?.id || null, pay_method: payMethod, seat: b.seat ? String(b.seat) : null, total, cashier: u.username, receipt_token: rTok, member_id: memId }).select().single();
      if (sale && lines.length) await db.from("pos_sale_items").insert(lines.map((l) => ({ ...l, sale_id: sale.id })));
      return json({ sale: { ...sale, items: lines }, invoice_url: invUrl }, 201);
    }

    // Remaining routes (Members, Shifts, Orders, Expenses, Notifications, Settings, Owner Studio, Developer)
    if (path === "/api/members" && method === "GET") {
      const u = await reqRole(req, "staff"); if (u instanceof Response) return u;
      const isOw = OWNER_ROLES.has(String(u.role));
      const rows = (await db.from("members").select("*").order("id", { ascending: false })).data || [];
      if (!isOw || !rows.length) return json({ members: rows.map((m) => mDict({ ...m, hp: null, email: null, has_wa: Boolean(m.hp) })) });
      const [hps, ems] = await Promise.all([piiDecMany(rows.map((m) => m.hp)), piiDecMany(rows.map((m) => m.email))]);
      return json({ members: rows.map((m, i) => mDict({ ...m, hp: hps[i], email: ems[i], has_wa: Boolean(m.hp) })) });
    }
    if (path === "/api/members" && method === "POST") {
      const u = await reqRole(req, "staff"); if (u instanceof Response) return u; const b = await rBody(req);
      const isOw = OWNER_ROLES.has(String(u.role));
      const { data, error } = await db.from("members").insert({ kode: `MBR-${randHex(3).toUpperCase()}`, nama: String(b.nama || "").trim(), hp: b.hp ? (normWa(String(b.hp)) || String(b.hp)) : null, tier: String(b.tier || "Reguler"), discount_pct: Math.max(0, Math.min(100, Number(b.discount_pct) || 0)) }).select().single();
      return error ? err(400, "member_error", error.message) : json({ member: mDict(await decMember(data, isOw)) }, 201);
    }
    const tpM = path.match(/^\/api\/members\/(\d+)\/topup$/);
    if (tpM && method === "POST") {
      const u = await reqRole(req, "staff"); if (u instanceof Response) return u;
      const mid = Number(tpM[1]), amt = parsePosInt((await rBody(req)).amount, 100, 50_000_000);
      if (amt === null) return err(422, "invalid_amount", "Nominal top-up Rp100–Rp50.000.000.");
      const { data: m } = await db.from("members").select("*").eq("id", mid).maybeSingle(); if (!m) return err(404, "not_found", "Member tidak ditemukan.");
      await db.from("members").update({ saldo: m.saldo + amt }).eq("id", mid);
      await db.from("member_mutasi").insert({ member_id: mid, jenis: "topup", jumlah: amt, saldo_akhir: m.saldo + amt, keterangan: "Top-up saldo kasir", created_by: u.username });
      return json({ saldo: m.saldo + amt });
    }
    if (path === "/api/shifts/active" && method === "GET") {
      const u = await reqRole(req, "staff"); if (u instanceof Response) return u;
      const { data: sh } = await db.from("shifts").select("*").eq("status", "buka").order("id", { ascending: false }).limit(1).maybeSingle();
      if (!sh) return json({ shift: null });
      const rep = await buildShiftReport(sh);
      return json({ shift: rep });
    }
    if (path === "/api/shifts" && method === "POST") {
      const u = await reqRole(req, "staff"); if (u instanceof Response) return u;
      const { data: openSh } = await db.from("shifts").select("id,opened_by").eq("status", "buka").order("id", { ascending: false }).limit(1).maybeSingle();
      if (openSh) return err(409, "shift_already_open", `Shift #${openSh.id} masih aktif. Tutup dulu sebelum membuka shift baru.`);
      const b = await rBody(req);
      return json({ shift: (await db.from("shifts").insert({ opened_by: u.id, kas_awal: Math.max(0, Math.floor(Number(b.kas_awal) || 0)), status: "buka" }).select().single()).data }, 201);
    }
    if (path === "/api/shifts" && method === "GET") {
      const u = await reqRole(req, "staff"); if (u instanceof Response) return u;
      const [{ data: list }, { data: us }] = await Promise.all([
        db.from("shifts").select("*").order("id", { ascending: false }).limit(20),
        db.from("users").select("id,username,full_name"),
      ]);
      const uMap = new Map((us || []).map((x) => [Number(x.id), x.username]));
      return json({ shifts: (list || []).map((s) => ({ ...s, opened_by_username: s.opened_by ? (uMap.get(Number(s.opened_by)) || null) : null })) });
    }
    const srM = path.match(/^\/api\/shifts\/(\d+)\/report$/);
    if (srM && method === "GET") {
      const u = await reqRole(req, "staff"); if (u instanceof Response) return u;
      const { data: sh } = await db.from("shifts").select("*").eq("id", Number(srM[1])).maybeSingle();
      if (!sh) return err(404, "shift_not_found", "Shift tidak ditemukan.");
      return json({ shift: await buildShiftReport(sh) });
    }
    const scM = path.match(/^\/api\/shifts\/(\d+)\/tutup$/);
    if (scM && method === "POST") {
      const u = await reqRole(req, "staff"); if (u instanceof Response) return u; const b = await rBody(req);
      if (isGenericKasir(u.username)) {
        return err(409, "rename_required", "Wajib ganti username dari kasir1/kasir2 ke nama asli sebelum tutup shift.");
      }
      const { data: sh } = await db.from("shifts").select("*").eq("id", Number(scM[1])).maybeSingle();
      if (!sh || sh.status !== "buka") return err(404, "shift_not_open", "Shift aktif tidak ditemukan.");
      if (Number(sh.opened_by) !== Number(u.id) && !OWNER_ROLES.has(String(u.role))) {
        return err(403, "not_shift_owner", `Hanya pembuka Shift #${sh.id} atau owner yang dapat menutup shift ini.`);
      }
      const pre = await buildShiftReport(sh);
      const seh = Number(pre.kas_seharusnya || 0);
      const fis = Math.max(0, Math.floor(Number(b.kas_fisik) || 0)), sel = fis - seh, dit = Math.max(0, Math.min(Math.floor(Number(b.kas_ditinggal) || 0), fis));
      const { data: cl } = await db.from("shifts").update({ status: "tutup", closed_at: nowIso(), kas_fisik: fis, kas_seharusnya: seh, selisih: sel, kas_ditinggal: dit, setoran: fis - dit, catatan: b.catatan ? String(b.catatan) : null, closed_by: u.username }).eq("id", sh.id).select().single();
      const freeLine = pre.sewa_free_count || pre.fnb_free_count ? `\nGratis/Bonus: ${pre.sewa_free_count} sesi (${pre.sewa_free_minutes} mnt), ${pre.fnb_free_count} item F&B` : "";
      const waText = `*TUTUP KAS - ${pre.cafe_name} (Shift #${sh.id})*\nKasir: ${u.full_name || u.username} (@${u.username})\nSewa Tunai: Rp${pre.sewa_tunai.toLocaleString("id-ID")} | QRIS: Rp${pre.sewa_qris.toLocaleString("id-ID")}\nF&B Tunai: Rp${pre.fnb_tunai.toLocaleString("id-ID")} | QRIS: Rp${pre.fnb_qris.toLocaleString("id-ID")}\nPengeluaran Laci: Rp${pre.pengeluaran_laci.toLocaleString("id-ID")}${freeLine}\nSeharusnya di laci: Rp${seh.toLocaleString("id-ID")}\nFisik dihitung: Rp${fis.toLocaleString("id-ID")}\nSelisih: Rp${sel.toLocaleString("id-ID")}\nDitinggal: Rp${dit.toLocaleString("id-ID")} | Setoran: Rp${(fis - dit).toLocaleString("id-ID")}`;
      return json({
        ...pre, ...cl,
        closed_by_name: u.full_name || u.username,
        wa_text: waText,
      });
    }
    if (path === "/api/self-orders" && method === "GET") { const u = await reqRole(req, "staff"); if (u instanceof Response) return u; const { data } = await db.from("self_orders").select("*").order("created_at", { ascending: false }).limit(100); return json({ orders: (data || []).map((o) => ({ ...o, items: o.items_json ? JSON.parse(o.items_json) : [] })) }); }
    const oaM = path.match(/^\/api\/self-orders\/(\d+)\/(approve|reject)$/);
    if (oaM && method === "POST") {
      const u = await reqRole(req, "staff"); if (u instanceof Response) return u;
      const { data: o } = await db.from("self_orders").select("*").eq("id", Number(oaM[1])).eq("status", "pending").maybeSingle();
      if (!o) return err(404, "not_found", "Order pending tidak ditemukan.");
      if (oaM[2] === "reject") return json({ order: (await db.from("self_orders").update({ status: "rejected", approved_by: `manual:${u.username}`, resolved_at: nowIso() }).eq("id", o.id).select().single()).data });
      const rTok = randHex(12), br = await getBrand(), invUrl = invoiceUrl(String(br.public_url), rTok);
      const { data: sh } = await db.from("shifts").select("id").eq("status", "buka").order("id", { ascending: false }).limit(1).maybeSingle();
      let pointsEarned = 0;
      if (o.order_type === "fnb") {
        const items = o.items_json ? JSON.parse(o.items_json) : [];
        const { data: sale } = await db.from("pos_sales").insert({ shift_id: sh?.id || null, pay_method: o.pay_method === "qris_unik" ? "qris" : o.pay_method, seat: o.pc_name, note: o.order_code, total: o.base_amount, cashier: u.username, receipt_token: rTok, member_id: o.member_id || null }).select().single();
        if (sale && items.length) await db.from("pos_sale_items").insert(items.map((i: Record<string, unknown>) => ({ sale_id: sale.id, product_id: i.product_id, nama: i.nama, harga: i.harga, qty: i.qty, subtotal: i.subtotal })));
      } else if (o.pc_id) {
        const { data: pc } = await db.from("pcs").select("*").eq("id", o.pc_id).maybeSingle();
        if (pc) {
          const ce = pc.session_expires_at ? new Date(pc.session_expires_at).getTime() : 0, bm = pc.status === "in_use" && ce > Date.now() ? ce : Date.now();
          let mName: string | null = pc.session_member_name || null;
          if (o.member_id && !mName) { const { data: m } = await db.from("members").select("nama").eq("id", o.member_id).maybeSingle(); mName = m?.nama || null; }
          await db.from("pcs").update({ status: "in_use", session_started_at: pc.status === "in_use" && ce > Date.now() ? pc.session_started_at : nowIso(), session_expires_at: new Date(bm + o.minutes * 60_000).toISOString(), session_cashier: u.username, session_minutes: (pc.status === "in_use" && ce > Date.now() ? (pc.session_minutes || 0) : 0) + o.minutes, session_total_paid: (pc.status === "in_use" && ce > Date.now() ? (pc.session_total_paid || 0) : 0) + (o.base_amount || 0), session_member_id: o.member_id || pc.session_member_id, session_member_name: mName }).eq("id", pc.id);
          await db.from("transactions").insert({ pc_id: pc.id, pc_name: pc.name, kind: "sale", tier: "Order", duration_minutes: o.minutes, amount_paid: o.base_amount, pay_method: o.pay_method === "qris_unik" ? "qris" : o.pay_method, shift_id: sh?.id || null, cashier: u.username, note: o.order_code, member_id: o.member_id, receipt_token: rTok });
          const pmLow = String(o.pay_method || "").toLowerCase();
          if (o.member_id && Number(o.base_amount || 0) > 0 && !["free", "saved_minutes", "poin"].includes(pmLow)) {
            pointsEarned = await awardPoints(o.member_id, Number(o.base_amount), `ORD-${o.order_code}`, String(u.username));
          }
        }
      }
      return json({ order: (await db.from("self_orders").update({ status: "approved", approved_by: `manual:${u.username}`, resolved_at: nowIso() }).eq("id", o.id).select().single()).data, invoice_url: invUrl, points_earned: pointsEarned });
    }
    if (path === "/api/expenses" && method === "GET") { const u = await reqRole(req, "staff"); if (u instanceof Response) return u; return json({ expenses: (await db.from("expenses").select("*").order("created_at", { ascending: false }).limit(50)).data || [] }); }
    if (path === "/api/expenses" && method === "POST") {
      const u = await reqRole(req, "staff"); if (u instanceof Response) return u; const b = await rBody(req);
      const { data: sh } = await db.from("shifts").select("id").eq("status", "buka").order("id", { ascending: false }).limit(1).maybeSingle();
      return json({ expense: (await db.from("expenses").insert({ shift_id: sh?.id || null, kategori: String(b.kategori || "operasional"), jumlah: Math.max(0, Math.floor(Number(b.jumlah) || 0)), keterangan: b.keterangan ? String(b.keterangan) : null, sumber: String(b.sumber || "laci"), created_by: u.username }).select().single()).data }, 201);
    }
    if (path === "/api/transactions" && method === "GET") {
      const u = await reqRole(req, "staff"); if (u instanceof Response) return u;
      const lim = Math.max(1, Math.min(500, Number(url.searchParams.get("limit") || 200)));
      const dateStr = url.searchParams.get("date");
      const pcId = url.searchParams.get("pc_id");
      const kind = String(url.searchParams.get("kind") || "").toLowerCase();
      let q = db.from("transactions").select("*").order("sold_at", { ascending: false }).limit(lim);
      if (dateStr && /^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
        const { startIso, endIso } = wibDayBounds(dateStr);
        q = q.gte("sold_at", startIso).lte("sold_at", endIso);
      }
      if (pcId) q = q.eq("pc_id", Number(pcId));
      if (kind === "free") q = q.eq("pay_method", "free");
      else if (["sale", "add_time", "bonus", "saved_minutes"].includes(kind)) q = q.eq("kind", kind);
      const [{ data }, b] = await Promise.all([q, getBrand()]);
      const items = (data || []).map((t) => ({ ...t, invoice_url: t.receipt_token ? invoiceUrl(String(b.public_url), t.receipt_token) : null }));
      return json({ items, total: items.length });
    }
    if (path === "/api/notifications" && method === "GET") { const u = await reqRole(req, "staff"); if (u instanceof Response) return u; const { data } = await db.from("notifications").select("*").order("created_at", { ascending: false }).limit(40); return json({ notifications: data || [], unread: (data || []).filter((n) => !n.is_read).length }); }
    if (path === "/api/notifications/read-all" && method === "POST") { const u = await reqRole(req, "staff"); if (u instanceof Response) return u; await db.from("notifications").update({ is_read: true }).eq("is_read", false); return json({ status: "ok" }); }
    if (path === "/api/settings" && method === "GET") {
      const u = await reqRole(req, "staff"); if (u instanceof Response) return u;
      const [b, sR] = await Promise.all([getBrand(), db.from("app_settings").select("*")]);
      const out: Record<string, unknown> = { ...b, auto_convert_time: true };
      for (const row of sR.data || []) {
        if (row.key === "portal_jwt_secret") continue;
        let v: unknown; try { v = JSON.parse(row.value_json); } catch { v = row.value_json; }
        out[row.key] = SENSITIVE_KEYS.has(row.key) && v ? "********" : v;
      }
      return json({ settings: out });
    }
    if (path === "/api/settings" && method === "PUT") {
      const u = await reqRole(req, "owner"); if (u instanceof Response) return u; const b = await rBody(req);
      for (const [k, v] of Object.entries(b)) if (k !== "portal_jwt_secret" && !(SENSITIVE_KEYS.has(k) && v === "********")) await setSet(k, v);
      return json({ status: "ok" });
    }

    if (path === "/api/platform/branding" && method === "PUT") {
      const u = await reqRole(req, "owner"); if (u instanceof Response) return u; const b = await rBody(req), upd: Record<string, unknown> = { updated_at: nowIso() };
      for (const k of ["cafe_name", "tagline", "cafe_address", "cafe_phone", "logo_url", "primary_color", "accent_color", "qris_merchant_name", "qris_nmid", "qris_static_payload", "public_url", "running_text"]) if (b[k] != null) upd[k] = b[k];
      if (Object.keys(upd).length > 1) await db.from("app_branding").update(upd).eq("id", 1);
      if (b.fonnte_enabled !== undefined) await setSet("fonnte_enabled", Boolean(b.fonnte_enabled));
      if (typeof b.fonnte_token === "string" && b.fonnte_token !== "********") await setSet("fonnte_token", b.fonnte_token.trim());
      return json(await getBrand());
    }
    if (path === "/api/platform/logo" && method === "POST") {
      const u = await reqRole(req, "owner"); if (u instanceof Response) return u;
      const du = String((await rBody(req)).data_url || "").trim();
      if (!isValidImageUrl(du)) return err(422, "invalid_image", "Gambar harus PNG/JPG/WebP < 1 MB.");
      await db.from("app_branding").update({ logo_url: du, updated_at: nowIso() }).eq("id", 1);
      return json({ logo_url: du });
    }
    if (path === "/api/platform/fonnte/status" && method === "GET") { const u = await reqRole(req, "owner"); if (u instanceof Response) return u; return json({ enabled: Boolean(await getSet("fonnte_enabled", false)), configured: Boolean(String((await getSet("fonnte_token", "")) || "").trim()) }); }
    if (path === "/api/platform/fonnte/test" && method === "POST") { const u = await reqRole(req, "owner"); if (u instanceof Response) return u; const b = await rBody(req), br = await getBrand(); return json(await sendFonnte(String(b.whatsapp || ""), String(b.message || `Test pesan WhatsApp dari *${br.cafe_name}* via Fonnte!`), true)); }
    if (path === "/api/platform/branches" && method === "GET") { const u = await reqRole(req, "staff"); if (u instanceof Response) return u; return json({ branches: (await db.from("branches").select("*").order("id")).data || [] }); }
    if (path === "/api/platform/branches" && method === "POST") {
      const u = await reqRole(req, "owner"); if (u instanceof Response) return u; const b = await rBody(req);
      const { data, error } = await db.from("branches").insert({ owner_id: u.id, kode: String(b.kode || "").trim().toUpperCase(), nama: String(b.nama || "").trim(), alamat: b.alamat || null, whatsapp: b.whatsapp ? normWa(String(b.whatsapp)) : null }).select().single();
      return error ? err(409, "branch_exists", error.message) : json({ branch: data }, 201);
    }
    const brM = path.match(/^\/api\/platform\/branches\/(\d+)$/);
    if (brM && method === "PATCH") {
      const u = await reqRole(req, "owner"); if (u instanceof Response) return u;
      const bid = Number(brM[1]), b = await rBody(req);
      const { data: target } = await db.from("branches").select("id,owner_id").eq("id", bid).maybeSingle();
      if (!target) return err(404, "not_found", "Cabang tidak ditemukan.");
      if (u.role !== "developer" && target.owner_id && Number(target.owner_id) !== Number(u.id)) return err(403, "forbidden", "Cabang bukan milik akun Anda.");
      const upd: Record<string, unknown> = {};
      if (typeof b.kode === "string" && b.kode.trim()) upd.kode = b.kode.trim().toUpperCase().slice(0, 24);
      if (typeof b.nama === "string" && b.nama.trim()) upd.nama = b.nama.trim().slice(0, 80);
      if (b.alamat !== undefined) upd.alamat = b.alamat ? String(b.alamat).trim().slice(0, 200) : null;
      if (b.whatsapp !== undefined) upd.whatsapp = b.whatsapp ? normWa(String(b.whatsapp)) : null;
      if (b.is_active !== undefined) upd.is_active = Boolean(b.is_active);
      return json({ branch: (await db.from("branches").update(upd).eq("id", bid).select().single()).data });
    }
    if (brM && method === "DELETE") {
      const u = await reqRole(req, "owner"); if (u instanceof Response) return u;
      const bid = Number(brM[1]);
      const { data: target } = await db.from("branches").select("id,owner_id").eq("id", bid).maybeSingle();
      if (!target) return err(404, "not_found", "Cabang tidak ditemukan.");
      if (u.role !== "developer" && target.owner_id && Number(target.owner_id) !== Number(u.id)) return err(403, "forbidden", "Cabang bukan milik akun Anda.");
      await db.from("branches").delete().eq("id", bid);
      return new Response(null, { status: 204, headers: CORS });
    }
    if (path === "/api/platform/staff" && method === "GET") {
      const u = await reqRole(req, "owner"); if (u instanceof Response) return u;
      let q = db.from("users").select("*").not("role", "in", "(developer,member)").order("id");
      if (u.role !== "developer") q = q.neq("role", "owner");
      const rows = (await q).data || [];
      const was = await piiDecMany(rows.map((x) => x.whatsapp));
      return json({ staff: rows.map((x, i) => uDict({ ...x, whatsapp: was[i] })) });
    }
    if (path === "/api/platform/staff" && method === "POST") {
      const u = await reqRole(req, "owner"); if (u instanceof Response) return u; const b = await rBody(req);
      if (String(b.password || "").length < 6) return err(422, "weak_password", "Password minimal 6 karakter.");
      const role = ["cashier", "supervisor", "teknisi"].includes(String(b.role)) ? String(b.role) : "cashier";
      const { data, error } = await db.from("users").insert({ username: String(b.username || "").trim(), full_name: b.full_name || null, role, whatsapp: b.whatsapp ? normWa(String(b.whatsapp)) : null, branch_id: b.branch_id ? Number(b.branch_id) : null, owner_id: u.id, password_hash: await hashPw(String(b.password || "")), is_active: true }).select().single();
      return error ? err(409, "username_taken", error.message) : json({ staff: uDict((await decUser(data)) || data) }, 201);
    }
    const sfM = path.match(/^\/api\/platform\/staff\/(\d+)$/);
    if (sfM && method === "PATCH") {
      const u = await reqRole(req, "owner"); if (u instanceof Response) return u;
      const targetId = Number(sfM[1]);
      const { data: target } = await db.from("users").select("id,role,owner_id").eq("id", targetId).maybeSingle();
      if (!target) return err(404, "not_found", "Akun staf tidak ditemukan.");
      // Prevent owner/admin from escalating privileges or modifying developer/other owner accounts (IDOR + privesc fix!)
      if (u.role !== "developer") {
        if (["developer", "owner", "admin", "member"].includes(String(target.role))) {
          return err(403, "forbidden", "Tidak diizinkan mengubah akun ini.");
        }
        if (target.owner_id && Number(target.owner_id) !== Number(u.id)) {
          return err(403, "forbidden", "Staf ini bukan bagian dari akun owner Anda.");
        }
      }
      const b = await rBody(req), upd: Record<string, unknown> = {};
      if (b.full_name !== undefined) upd.full_name = b.full_name ? String(b.full_name).trim().slice(0, 80) : null;
      if (b.role !== undefined) {
        const nextRole = String(b.role);
        if (!["cashier", "supervisor", "teknisi"].includes(nextRole)) return err(422, "invalid_role", "Peran staf hanya cashier, supervisor, atau teknisi.");
        upd.role = nextRole;
      }
      if (b.branch_id !== undefined) upd.branch_id = b.branch_id ? Number(b.branch_id) : null;
      if (b.is_active !== undefined) upd.is_active = Boolean(b.is_active);
      if (b.new_password) { if (String(b.new_password).length < 6) return err(422, "weak_password", "Password minimal 6 karakter."); upd.password_hash = await hashPw(String(b.new_password)); }
      const rawUpd = (await db.from("users").update(upd).eq("id", targetId).select().single()).data;
      return json({ staff: uDict((await decUser(rawUpd)) || rawUpd) });
    }
    if (path === "/api/platform/cashier-report" && method === "GET") {
      const u = await reqRole(req, "owner"); if (u instanceof Response) return u;
      const fd = url.searchParams.get("from_date"), td = url.searchParams.get("to_date");
      let tQ = db.from("transactions").select("*"), pQ = db.from("pos_sales").select("*"), eQ = db.from("expenses").select("*"), sQ = db.from("shifts").select("*");
      if (fd) { const s = `${fd}T00:00:00Z`; tQ = tQ.gte("sold_at", s); pQ = pQ.gte("sold_at", s); eQ = eQ.gte("created_at", s); sQ = sQ.gte("opened_at", s); }
      if (td) { const e = `${td}T23:59:59Z`; tQ = tQ.lte("sold_at", e); pQ = pQ.lte("sold_at", e); eQ = eQ.lte("created_at", e); sQ = sQ.lte("opened_at", e); }
      const [txs, sales, exps, shifts] = await Promise.all([tQ, pQ, eQ, sQ]);
      const map = new Map<string, Record<string, number | string>>();
      const bk = (n: string | null) => { const k = (n || "system").trim() || "system"; if (!map.has(k)) map.set(k, { cashier: k, sewa_count: 0, sewa_total: 0, fnb_count: 0, fnb_total: 0, free_count: 0, free_minutes: 0, tunai: 0, qris: 0, transfer: 0, saldo: 0, pengeluaran: 0, void_count: 0, shift_count: 0, selisih_total: 0, risk_score: 0, grand_total: 0 }); return map.get(k)!; };
      for (const t of txs.data || []) { const b = bk(t.cashier); if (t.is_void) { (b.void_count as number)++; continue; } const pm = String(t.pay_method || "").toLowerCase(); if (pm === "poin") continue; if (pm === "free") { (b.free_count as number)++; b.free_minutes = (b.free_minutes as number) + (t.duration_minutes || 0); continue; } (b.sewa_count as number)++; b.sewa_total = (b.sewa_total as number) + (t.amount_paid || 0); if (["tunai", "qris", "transfer", "saldo"].includes(pm)) b[pm] = (b[pm] as number) + (t.amount_paid || 0); b.grand_total = (b.sewa_total as number) + (b.fnb_total as number); }
      for (const s of sales.data || []) { const b = bk(s.cashier); const pm = String(s.pay_method || "").toLowerCase(); if (pm === "poin") continue; if (pm === "free") { (b.free_count as number)++; continue; } (b.fnb_count as number)++; b.fnb_total = (b.fnb_total as number) + (s.total || 0); if (["tunai", "qris", "transfer", "saldo"].includes(pm)) b[pm] = (b[pm] as number) + (s.total || 0); b.grand_total = (b.sewa_total as number) + (b.fnb_total as number); }
      for (const e of exps.data || []) if (e.status === "aktif") bk(e.created_by).pengeluaran = (bk(e.created_by).pengeluaran as number) + (e.jumlah || 0);
      for (const sh of shifts.data || []) if (sh.closed_by) { const b = bk(sh.closed_by); (b.shift_count as number)++; b.selisih_total = (b.selisih_total as number) + (sh.selisih || 0); }
      const rows = Array.from(map.values()).sort((a, b) => Number(b.grand_total) - Number(a.grand_total));
      return json({ cashiers: rows, totals: { sewa_total: rows.reduce((a, r) => a + Number(r.sewa_total), 0), fnb_total: rows.reduce((a, r) => a + Number(r.fnb_total), 0), grand_total: rows.reduce((a, r) => a + Number(r.grand_total), 0), pengeluaran: rows.reduce((a, r) => a + Number(r.pengeluaran), 0) } });
    }
    if (path === "/api/developer/owners" && method === "GET") {
      const u = await reqRole(req, "developer"); if (u instanceof Response) return u;
      const [owR, allU, allB] = await Promise.all([db.from("users").select("*").in("role", ["owner", "admin"]).order("id"), db.from("users").select("owner_id"), db.from("branches").select("owner_id")]);
      const ows = owR.data || [];
      const was = await piiDecMany(ows.map((o) => o.whatsapp));
      return json({ owners: ows.map((o, i) => ({ ...uDict({ ...o, whatsapp: was[i] }), cashier_count: (allU.data || []).filter((x) => x.owner_id === o.id).length, branch_count: (allB.data || []).filter((x) => x.owner_id === o.id).length })) });
    }
    if (path === "/api/developer/owners" && method === "POST") {
      const u = await reqRole(req, "developer"); if (u instanceof Response) return u; const b = await rBody(req);
      if (String(b.password || "").length < 6) return err(422, "weak_password", "Password minimal 6 karakter.");
      const { data, error } = await db.from("users").insert({ username: String(b.username || "").trim(), full_name: b.full_name || null, role: "owner", brand_name: b.brand_name || null, brand_logo_url: b.brand_logo_url || null, whatsapp: b.whatsapp ? normWa(String(b.whatsapp)) : null, password_hash: await hashPw(String(b.password || "")), is_active: true }).select().single();
      if (error) return err(409, "username_taken", error.message);
      if (b.brand_name) await db.from("app_branding").update({ cafe_name: String(b.brand_name) }).eq("id", 1);
      return json({ owner: uDict((await decUser(data)) || data) }, 201);
    }
    const doM = path.match(/^\/api\/developer\/owners\/(\d+)$/);
    if (doM && method === "PATCH") {
      const u = await reqRole(req, "developer"); if (u instanceof Response) return u; const b = await rBody(req), upd: Record<string, unknown> = {};
      for (const k of ["full_name", "brand_name", "brand_logo_url", "is_active"]) if (b[k] !== undefined) upd[k] = b[k];
      if (b.new_password) { if (String(b.new_password).length < 6) return err(422, "weak_password", "Password minimal 6 karakter."); upd.password_hash = await hashPw(String(b.new_password)); }
      const rawOw = (await db.from("users").update(upd).eq("id", Number(doM[1])).select().single()).data;
      return json({ owner: uDict((await decUser(rawOw)) || rawOw) });
    }
    if (path === "/api/developer/system" && method === "GET") {
      const u = await reqRole(req, "developer"); if (u instanceof Response) return u;
      const [ow, st, mb, br, un, ord] = await Promise.all([db.from("users").select("id", { count: "exact", head: true }).in("role", ["owner", "admin"]), db.from("users").select("id", { count: "exact", head: true }).in("role", ["cashier", "supervisor", "teknisi"]), db.from("members").select("id", { count: "exact", head: true }), db.from("branches").select("id", { count: "exact", head: true }), db.from("pcs").select("id", { count: "exact", head: true }), db.from("self_orders").select("id", { count: "exact", head: true }).eq("status", "pending")]);
      return json({ owners: ow.count || 0, staff: st.count || 0, members: mb.count || 0, branches: br.count || 0, units: un.count || 0, pending_orders: ord.count || 0, fonnte_configured: Boolean(String((await getSet("fonnte_token", "")) || "").trim()) });
    }

    if (path === "/api/vouchers" && method === "GET") {
      const u = await reqRole(req, "staff"); if (u instanceof Response) return u;
      const [vR, pR] = await Promise.all([
        db.from("vouchers").select("*").order("is_active", { ascending: false }).order("id", { ascending: false }),
        db.from("products").select("id,nama,harga"),
      ]);
      const pMap = new Map<number, { id: number; nama: string; harga: number }>((pR.data || []).map((p: { id: number; nama: string; harga: number }) => [Number(p.id), p]));
      const vouchers = (vR.data || []).map((v: Record<string, unknown>) => ({
        ...v,
        bonus_product_nama: v.bonus_product_id ? (pMap.get(Number(v.bonus_product_id))?.nama || null) : null,
        status: voucherStatus(v),
      }));
      return json({ vouchers });
    }
    if (path === "/api/accessories" && method === "GET") { const u = await reqRole(req, "staff"); if (u instanceof Response) return u; return json({ accessories: [] }); }
    if (path === "/api/bookings" && method === "GET") {
      const u = await reqRole(req, "staff"); if (u instanceof Response) return u;
      const isOw = OWNER_ROLES.has(String(u.role));
      const rows = (await db.from("bookings").select("*").order("created_at", { ascending: false })).data || [];
      if (!isOw || !rows.length) return json({ bookings: rows.map((r) => ({ ...r, customer_hp: null, has_wa: Boolean(r.customer_hp) })) });
      const hps = await piiDecMany(rows.map((r) => r.customer_hp));
      return json({ bookings: rows.map((r, i) => ({ ...r, customer_hp: hps[i], has_wa: Boolean(r.customer_hp) })) });
    }
    if (path === "/api/queue" && method === "GET") {
      const u = await reqRole(req, "staff"); if (u instanceof Response) return u;
      const isOw = OWNER_ROLES.has(String(u.role));
      const rows = (await db.from("lounge_queues").select("*").order("created_at")).data || [];
      if (!isOw || !rows.length) return json({ queue: rows.map((r) => ({ ...r, customer_hp: null, has_wa: Boolean(r.customer_hp) })) });
      const hps = await piiDecMany(rows.map((r) => r.customer_hp));
      return json({ queue: rows.map((r, i) => ({ ...r, customer_hp: hps[i], has_wa: Boolean(r.customer_hp) })) });
    }
    if (path === "/api/tournaments" && method === "GET") { const u = await reqRole(req, "staff"); if (u instanceof Response) return u; return json({ tournaments: (await db.from("tournaments").select("*")).data || [] }); }
    if (path === "/api/reports/daily" && method === "GET") { const u = await reqRole(req, "staff"); if (u instanceof Response) return u; const qDate = url.searchParams.get("date"), { ymd } = wibDayBounds(qDate), t = await todaySum(qDate); return json({ date: ymd, ...t, grand_total: t.total_amount, by_tier: [], by_pc: [], by_hour: Array(24).fill(0), timezone: "Asia/Jakarta" }); }
    if (path === "/api/reports/series" && method === "GET") { const u = await reqRole(req, "staff"); if (u instanceof Response) return u; return json({ days: [], total: 0 }); }
    if (path === "/api/network/info" && method === "GET") { const u = await reqRole(req, "staff"); if (u instanceof Response) return u; const b = await getBrand(), pub = String(b.public_url || PUB_DEFAULT).replace(/\/+$/, ""); return json({ dashboard_url: pub, billboard_url: `${pub}/billboard`, booking_url: `${pub}/booking`, tv_kiosk_url: `${pub}/tv` }); }

    return err(404, "not_found", `Endpoint ${method} ${path} belum tersedia di cloud API.`);
  } catch (e) { console.error("portal-api error:", e); return err(500, "internal_error", "Terjadi kesalahan internal server."); }
  };
  return applyCors(await handle());
});
