// Supabase Edge Function: portal-api
// Full cloud backend for Premium Gaming (Member Portal, Unified RBAC Auth,
// Cashier QR Lookup, POS, Shifts, Owner Studio, Per-Cashier Report, Branches,
// Branding/QRIS EMVCo, Fonnte WhatsApp, and Master Developer Panel).
import { createClient } from "jsr:@supabase/supabase-js@2";
import QRCode from "npm:qrcode@1.5.4";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const db = createClient(SUPABASE_URL, SERVICE_ROLE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});

const CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Authorization, Content-Type, X-Webhook-Secret",
};

const OWNER_ROLES = new Set(["developer", "owner", "admin"]);
const STAFF_ROLES = new Set(["developer", "owner", "admin", "supervisor", "cashier", "teknisi"]);
const SENSITIVE_SETTING_KEYS = new Set(["fonnte_token", "telegram_bot_token", "qris_webhook_secret"]);
const PBKDF2_ITERS = 120_000;
const DEFAULT_QRIS_STATIC =
  "00020101021126610016ID.CO.SHOPEE.WWW01189360091800245327800208245327800303UMI51440014ID.CO.QRIS.WWW0215ID10266707592280303UMI5204581653033605802ID5914Premium Gaming6013JAKARTA PUSAT61051061062070703A01630446A4";

// ---------- helpers ----------
const enc = new TextEncoder();

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...CORS_HEADERS, "Content-Type": "application/json; charset=utf-8" },
  });
}

function err(status: number, code: string, detail: string): Response {
  return json({ code, detail }, status);
}

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes).map((b) => b.toString(16).padStart(2, "0")).join("");
}

function fromHex(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

function b64urlEncode(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function b64urlDecode(s: string): Uint8Array {
  const pad = s.length % 4 === 0 ? "" : "=".repeat(4 - (s.length % 4));
  const raw = atob(s.replace(/-/g, "+").replace(/_/g, "/") + pad);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

function timingSafeEq(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function randHex(byteLen: number): string {
  const b = new Uint8Array(byteLen);
  crypto.getRandomValues(b);
  return toHex(b);
}

function nowIso(): string {
  return new Date().toISOString();
}

function computePrice(pricePerHour: number, minutes: number): number {
  if (minutes <= 0 || pricePerHour <= 0) return 0;
  return Math.round(((pricePerHour * minutes) / 60) / 100) * 100;
}

function normalizeWhatsapp(raw?: string | null): string | null {
  if (!raw) return null;
  let digits = raw.replace(/\D+/g, "");
  if (digits.startsWith("00")) digits = digits.slice(2);
  if (digits.startsWith("08")) digits = "62" + digits.slice(1);
  else if (digits.startsWith("8") && digits.length >= 9) digits = "62" + digits;
  if (!digits.startsWith("628") || digits.length < 10 || digits.length > 15) return null;
  return digits;
}

// ---------- EMVCo QRIS dynamic converter ----------
function crc16Ccitt(payload: string): string {
  let crc = 0xffff;
  for (let i = 0; i < payload.length; i++) {
    crc ^= payload.charCodeAt(i) << 8;
    for (let j = 0; j < 8; j++) {
      crc = (crc & 0x8000) ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
    }
  }
  return crc.toString(16).toUpperCase().padStart(4, "0");
}

function buildDynamicQris(staticPayload: string, amount?: number): string {
  const clean = (staticPayload || DEFAULT_QRIS_STATIC).trim();
  if (!amount || amount <= 0) return clean;
  const idx = clean.indexOf("6304");
  const body = idx >= 0 ? clean.slice(0, idx) : clean;
  const tags: Array<[string, string]> = [];
  let i = 0;
  while (i + 4 <= body.length) {
    const id = body.slice(i, i + 2);
    const len = parseInt(body.slice(i + 2, i + 4), 10);
    if (isNaN(len) || i + 4 + len > body.length) break;
    const val = body.slice(i + 4, i + 4 + len);
    i += 4 + len;
    if (id === "01") tags.push([id, "12"]);
    else if (id === "54" || id === "63") continue;
    else tags.push([id, val]);
  }
  const amtStr = String(Math.round(amount));
  const out: string[] = [];
  let inserted = false;
  for (const [k, v] of tags) {
    if (!inserted && parseInt(k, 10) > 54) {
      out.push(`54${String(amtStr.length).padStart(2, "0")}${amtStr}`);
      inserted = true;
    }
    out.push(`${k}${String(v.length).padStart(2, "0")}${v}`);
  }
  if (!inserted) out.push(`54${String(amtStr.length).padStart(2, "0")}${amtStr}`);
  const withoutCrc = out.join("") + "6304";
  return withoutCrc + crc16Ccitt(withoutCrc);
}

// ---------- Password hashing (compatible with Python FastAPI pbkdf2_sha256) ----------
async function hashPassword(password: string): Promise<string> {
  const salt = new Uint8Array(16);
  crypto.getRandomValues(salt);
  const key = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", salt, iterations: PBKDF2_ITERS, hash: "SHA-256" },
    key,
    256,
  );
  return `pbkdf2_sha256$${PBKDF2_ITERS}$${toHex(salt)}$${toHex(new Uint8Array(bits))}`;
}

async function verifyPassword(password: string, stored?: string | null): Promise<boolean> {
  if (!stored) return false;
  const parts = stored.split("$");
  if (parts.length !== 4 || parts[0] !== "pbkdf2_sha256") return false;
  const iters = parseInt(parts[1], 10);
  if (!iters || iters < 1000) return false;
  const salt = fromHex(parts[2]);
  const key = await crypto.subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", salt, iterations: iters, hash: "SHA-256" },
    key,
    256,
  );
  return timingSafeEq(toHex(new Uint8Array(bits)), parts[3]);
}

// ---------- JWT secret stored privately in app_settings (RLS locked) ----------
let cachedJwtSecret: string | null = null;
async function getJwtSecret(): Promise<string> {
  const envSec = Deno.env.get("PORTAL_JWT_SECRET");
  if (envSec) return envSec;
  if (cachedJwtSecret) return cachedJwtSecret;
  const { data } = await db.from("app_settings").select("value_json").eq("key", "portal_jwt_secret").maybeSingle();
  if (data?.value_json) {
    try {
      cachedJwtSecret = JSON.parse(data.value_json);
      if (cachedJwtSecret) return cachedJwtSecret;
    } catch { /* regenerate */ }
  }
  const gen = randHex(32);
  await db.from("app_settings").upsert({ key: "portal_jwt_secret", value_json: JSON.stringify(gen), updated_at: nowIso() });
  cachedJwtSecret = gen;
  return gen;
}

async function signJwt(user: Record<string, unknown>): Promise<string> {
  const secret = await getJwtSecret();
  const now = Math.floor(Date.now() / 1000);
  const header = b64urlEncode(enc.encode(JSON.stringify({ alg: "HS256", typ: "JWT" })));
  const payload = b64urlEncode(enc.encode(JSON.stringify({
    sub: String(user.id),
    username: user.username,
    role: user.role,
    iat: now,
    exp: now + 60 * 60 * 12,
    iss: "premium-gaming-supabase",
  })));
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(`${header}.${payload}`)));
  return `${header}.${payload}.${b64urlEncode(sig)}`;
}

async function verifyJwt(token: string): Promise<Record<string, unknown> | null> {
  try {
    const parts = token.split(".");
    if (parts.length !== 3) return null;
    const secret = await getJwtSecret();
    const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
    const ok = await crypto.subtle.verify("HMAC", key, b64urlDecode(parts[2]), enc.encode(`${parts[0]}.${parts[1]}`));
    if (!ok) return null;
    const payload = JSON.parse(new TextDecoder().decode(b64urlDecode(parts[1])));
    if (!payload.exp || payload.exp < Math.floor(Date.now() / 1000)) return null;
    return payload;
  } catch {
    return null;
  }
}

// ---------- settings & Fonnte WA ----------
async function getSetting(key: string, fallback: unknown = null): Promise<unknown> {
  const { data } = await db.from("app_settings").select("value_json").eq("key", key).maybeSingle();
  if (!data?.value_json) return fallback;
  try { return JSON.parse(data.value_json); } catch { return fallback; }
}

async function setSetting(key: string, value: unknown): Promise<void> {
  await db.from("app_settings").upsert({ key, value_json: JSON.stringify(value), updated_at: nowIso() });
}

async function sendFonnte(target: string, message: string, force = false): Promise<Record<string, unknown>> {
  const wa = normalizeWhatsapp(target);
  if (!wa) return { ok: false, skipped: true, reason: "invalid_whatsapp" };
  const enabled = Boolean(await getSetting("fonnte_enabled", false));
  const token = String((await getSetting("fonnte_token", "")) || "").trim();
  if (!token) return { ok: false, skipped: true, reason: "fonnte_token_empty" };
  if (!enabled && !force) return { ok: false, skipped: true, reason: "fonnte_disabled" };
  try {
    const res = await fetch("https://api.fonnte.com/send", {
      method: "POST",
      headers: { Authorization: token, "Content-Type": "application/json" },
      body: JSON.stringify({ target: wa, message, countryCode: "62" }),
    });
    const body = await res.json().catch(() => ({}));
    return { ok: res.ok && body.status !== false, status: res.status, response: body };
  } catch (e) {
    return { ok: false, reason: String(e) };
  }
}

// ---------- auth & serializers ----------
function userDict(u: Record<string, unknown>) {
  return {
    id: u.id,
    username: u.username,
    full_name: u.full_name,
    role: u.role,
    whatsapp: u.whatsapp,
    owner_id: u.owner_id,
    branch_id: u.branch_id,
    member_id: u.member_id,
    brand_name: u.brand_name,
    brand_logo_url: u.brand_logo_url,
    is_active: u.is_active,
    last_login_at: u.last_login_at,
  };
}

function memberDict(m: Record<string, unknown>) {
  return {
    id: m.id,
    kode: m.kode,
    nama: m.nama,
    hp: m.hp,
    email: m.email,
    saldo: m.saldo,
    poin: m.poin,
    stamp: m.stamp,
    tier: m.tier,
    discount_pct: m.discount_pct,
    saved_minutes: m.saved_minutes,
    saved_minutes_expires_at: m.saved_minutes_expires_at,
    is_active: m.is_active,
    qr_svg_url: `/api/public/qr?text=${encodeURIComponent(String(m.kode))}`,
  };
}

function pcToDict(p: Record<string, unknown>) {
  const nowMs = Date.now();
  const expMs = p.session_expires_at ? new Date(String(p.session_expires_at)).getTime() : 0;
  const active = p.status === "in_use" && (p.is_open_billing || expMs > nowMs);
  const remSec = active && !p.is_open_billing ? Math.max(0, Math.floor((expMs - nowMs) / 1000)) : 0;
  const cleanMs = p.cleaning_until ? new Date(String(p.cleaning_until)).getTime() : 0;
  return {
    id: p.id,
    identity: p.identity,
    name: p.name,
    device_type: p.device_type,
    branch_id: p.branch_id,
    kategori: p.kategori,
    default_tier_id: p.default_tier_id,
    status: active ? "in_use" : "available",
    online: true,
    is_cleaning: cleanMs > nowMs,
    remaining_seconds: remSec,
    is_hidden: p.is_hidden,
    tv_token: p.tv_token,
    plug_url: p.plug_url,
    session: active ? {
      id: p.id,
      pc_id: p.id,
      tier: p.active_tier || "Standard",
      tier_id: p.default_tier_id,
      started_at: p.session_started_at,
      expires_at: p.session_expires_at,
      remaining_seconds: remSec,
      total_minutes: p.session_minutes || 0,
      minutes_purchased: p.session_minutes || 0,
      minutes_added: 0,
      total_paid: p.session_total_paid || 0,
      cashier: p.session_cashier,
      member_id: p.session_member_id || null,
      member_name: p.session_member_name || null,
      is_open_billing: Boolean(p.is_open_billing),
      is_paused: Boolean(p.is_paused),
    } : null,
  };
}

async function getBranding(): Promise<Record<string, unknown>> {
  const { data: b } = await db.from("app_branding").select("*").eq("id", 1).maybeSingle();
  const { data: branches } = await db.from("branches").select("*").eq("is_active", true).order("id");
  return {
    cafe_name: b?.cafe_name || "Premium Gaming",
    tagline: b?.tagline || "PS Rental",
    cafe_address: b?.cafe_address || "",
    cafe_phone: b?.cafe_phone || "",
    logo_url: b?.logo_url || "/static/logo.png",
    primary_color: b?.primary_color || "#00d4ff",
    accent_color: b?.accent_color || "#ff1fb3",
    qris_merchant_name: b?.qris_merchant_name || "PREMIUM GAMING - GAME",
    qris_nmid: b?.qris_nmid || "ID1026670759228",
    qris_static_payload: b?.qris_static_payload || DEFAULT_QRIS_STATIC,
    running_text: b?.running_text || "",
    public_url: b?.public_url || "https://premiumgaming.vercel.app",
    branches: branches || [],
  };
}

async function getCurrentUser(req: Request): Promise<Record<string, unknown> | null> {
  const auth = req.headers.get("authorization") || "";
  if (!auth.toLowerCase().startsWith("bearer ")) return null;
  const payload = await verifyJwt(auth.slice(7).trim());
  if (!payload?.sub) return null;
  const { data: user } = await db.from("users").select("*").eq("id", Number(payload.sub)).maybeSingle();
  if (!user || !user.is_active) return null;
  if (user.owner_id) {
    const { data: owner } = await db.from("users").select("is_active").eq("id", user.owner_id).maybeSingle();
    if (owner && !owner.is_active) return null;
  }
  return user;
}

async function requireRole(req: Request, allowed: "any" | "member" | "staff" | "owner" | "developer"): Promise<Record<string, unknown> | Response> {
  const u = await getCurrentUser(req);
  if (!u) return err(401, "unauthorized", "Sesi berakhir — silakan masuk kembali.");
  const r = String(u.role);
  if (allowed === "member" && r !== "member") return err(403, "forbidden", "Khusus akun member.");
  if (allowed === "staff" && !STAFF_ROLES.has(r)) return err(403, "forbidden", "Akses ditolak untuk akun member.");
  if (allowed === "owner" && !OWNER_ROLES.has(r)) return err(403, "forbidden", "Khusus pemilik (owner) / admin.");
  if (allowed === "developer" && r !== "developer") return err(403, "forbidden", "Khusus akun master developer.");
  return u;
}

async function readBody(req: Request): Promise<Record<string, unknown>> {
  try { return await req.json(); } catch { return {}; }
}

function getPath(url: URL): string {
  // Normalize /functions/v1/portal-api/api/... -> /api/...
  let p = url.pathname;
  const idx = p.indexOf("/api/");
  if (idx >= 0) p = p.slice(idx);
  else if (p.endsWith("/api")) p = "/api";
  else {
    const stripped = p.replace(/^\/functions\/v1\/portal-api/, "").replace(/^\/portal-api/, "");
    p = stripped || "/";
  }
  return p.length > 1 ? p.replace(/\/+$/, "") : p;
}

async function getTodaySummary() {
  const start = new Date();
  start.setUTCHours(0, 0, 0, 0);
  const { data: txs } = await db.from("transactions").select("amount_paid,duration_minutes,is_void").gte("sold_at", start.toISOString());
  const { data: sales } = await db.from("pos_sales").select("total").gte("sold_at", start.toISOString());
  const validTxs = (txs || []).filter((t) => !t.is_void);
  const sewaTotal = validTxs.reduce((a, t) => a + (t.amount_paid || 0), 0);
  const fnbTotal = (sales || []).reduce((a, s) => a + (s.total || 0), 0);
  return {
    total_amount: sewaTotal + fnbTotal,
    transaction_count: validTxs.length + (sales || []).length,
    session_count: validTxs.length,
    minutes_sold: validTxs.reduce((a, t) => a + (t.duration_minutes || 0), 0),
    fnb_amount: fnbTotal,
    fnb_count: (sales || []).length,
  };
}

// ---------- main handler ----------
Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS_HEADERS });
  const url = new URL(req.url);
  const path = getPath(url);
  const method = req.method;

  try {
    // Health
    if (path === "/api/health" && method === "GET") {
      const { count } = await db.from("pcs").select("*", { count: "exact", head: true });
      return json({ status: "ok", backend: "supabase", version: "cloud-1.0", server_time: nowIso(), pcs_total: count || 0 });
    }

    // Public branding
    if (path === "/api/platform/branding" && method === "GET") {
      const b = await getBranding();
      const { qris_static_payload: _omit, ...pub } = b;
      return json(pub);
    }

    // Public QR SVG & Dynamic EMVCo QRIS
    if (path === "/api/public/qr" && method === "GET") {
      const text = (url.searchParams.get("text") || "").slice(0, 512);
      if (!text) return err(422, "empty_text", "Missing text parameter");
      const svg = await QRCode.toString(text, { type: "svg", margin: 2, width: 256 });
      return new Response(svg, { headers: { ...CORS_HEADERS, "Content-Type": "image/svg+xml", "Cache-Control": "public, max-age=86400" } });
    }
    if (path === "/api/public/qris-payload" && method === "GET") {
      const amt = Math.max(0, Math.round(Number(url.searchParams.get("amount") || 0)));
      const b = await getBranding();
      const payload = buildDynamicQris(String(b.qris_static_payload || DEFAULT_QRIS_STATIC), amt > 0 ? amt : undefined);
      return json({ merchant_name: b.qris_merchant_name, nmid: b.qris_nmid, amount: amt, is_dynamic: amt > 0, payload });
    }
    if (path === "/api/public/qris-svg" && method === "GET") {
      const amt = Math.max(0, Math.round(Number(url.searchParams.get("amount") || 0)));
      const b = await getBranding();
      const payload = buildDynamicQris(String(b.qris_static_payload || DEFAULT_QRIS_STATIC), amt > 0 ? amt : undefined);
      const svg = await QRCode.toString(payload, { type: "svg", margin: 2, width: 320 });
      return new Response(svg, { headers: { ...CORS_HEADERS, "Content-Type": "image/svg+xml", "Cache-Control": "no-store" } });
    }

    // Public billboard
    if (path === "/api/public/billboard" && method === "GET") {
      const [b, pcsRes, tiersRes, qRes, tRes] = await Promise.all([
        getBranding(),
        db.from("pcs").select("*").eq("is_hidden", false).order("sort_order").order("id"),
        db.from("pricing").select("*").eq("is_active", true).order("sort_order"),
        db.from("lounge_queues").select("id").in("status", ["antre", "ditahan"]),
        db.from("tournaments").select("slug,nama,game,status,hadiah").in("status", ["pendaftaran", "berjalan"]),
      ]);
      return json({
        cafe_name: b.cafe_name,
        running_text: b.running_text,
        logo_url: b.logo_url,
        qris_merchant_name: b.qris_merchant_name,
        qris_nmid: b.qris_nmid,
        pcs: (pcsRes.data || []).map((p) => {
          const d = pcToDict(p);
          return { id: d.id, name: d.name, device_type: d.device_type, status: d.status, kategori: d.kategori, is_cleaning: d.is_cleaning, remaining_seconds: d.remaining_seconds };
        }),
        tiers: tiersRes.data || [],
        slides: [],
        tournaments: tRes.data || [],
        queue_count: (qRes.data || []).length,
        server_time: nowIso(),
      });
    }

    if (path === "/api/public/booking" && method === "POST") {
      const body = await readBody(req);
      const kode = `BK-${randHex(3).toUpperCase()}`;
      const { data, error } = await db.from("bookings").insert({
        kode,
        customer_name: String(body.customer_name || "").trim(),
        customer_hp: String(body.customer_hp || "").trim(),
        device_type: String(body.device_type || "ps"),
        duration_minutes: Math.max(30, Math.min(480, Number(body.duration_minutes) || 60)),
        note: body.note ? String(body.note) : null,
      }).select().single();
      if (error) return err(400, "booking_error", error.message);
      await db.from("notifications").insert({ category: "booking", severity: "info", title: `Booking Baru (${kode})`, body: `${data.customer_name} (${data.device_type})`, link_tab: "ops" });
      return json({ kode: data.kode, status: data.status, start_at: data.start_at }, 201);
    }

    if (path === "/api/public/queue" && method === "POST") {
      const body = await readBody(req);
      const { data, error } = await db.from("lounge_queues").insert({
        customer_name: String(body.customer_name || "").trim(),
        customer_hp: body.customer_hp ? String(body.customer_hp) : null,
        device_type: String(body.device_type || "ps"),
      }).select().single();
      if (error) return err(400, "queue_error", error.message);
      return json({ queue: data }, 201);
    }

    // ---------- Auth ----------
    if (path === "/api/auth/login" && method === "POST") {
      const body = await readBody(req);
      const ident = String(body.username || "").trim();
      const pw = String(body.password || "");
      if (!ident || !pw) return err(401, "invalid_credentials", "Masukkan username/WA dan password.");
      const wa = normalizeWhatsapp(ident);
      let user: Record<string, unknown> | null = null;
      const { data: byUser } = await db.from("users").select("*").ilike("username", ident).maybeSingle();
      user = byUser;
      if (!user && wa) {
        const { data: byWa } = await db.from("users").select("*").eq("whatsapp", wa).maybeSingle();
        user = byWa;
      }
      if (!user && ident.toUpperCase().startsWith("MBR-")) {
        const { data: mbr } = await db.from("members").select("id").ilike("kode", ident).maybeSingle();
        if (mbr) {
          const { data: byMbr } = await db.from("users").select("*").eq("member_id", mbr.id).maybeSingle();
          user = byMbr;
        }
      }
      if (!user || !user.is_active || !(await verifyPassword(pw, String(user.password_hash)))) {
        return err(401, "wrong_credentials", "Username / WhatsApp atau password salah.");
      }
      if (user.owner_id) {
        const { data: owner } = await db.from("users").select("is_active").eq("id", user.owner_id).maybeSingle();
        if (owner && !owner.is_active) return err(403, "owner_locked", "Akses pemilik rental ini sedang ditutup oleh developer.");
      }
      await db.from("users").update({ last_login_at: nowIso() }).eq("id", user.id);
      return json({ access_token: await signJwt(user), token_type: "bearer", user: userDict(user) });
    }

    if (path === "/api/auth/register-member" && method === "POST") {
      const body = await readBody(req);
      const nama = String(body.nama || "").trim();
      const pw = String(body.password || "");
      const wa = normalizeWhatsapp(String(body.whatsapp || ""));
      if (nama.length < 2) return err(422, "invalid_name", "Nama minimal 2 karakter.");
      if (!wa) return err(422, "invalid_whatsapp", "Masukkan nomor WhatsApp yang valid (contoh: 081234567890).");
      if (pw.length < 6) return err(422, "weak_password", "Password minimal 6 karakter.");
      const { data: dup } = await db.from("users").select("id").or(`username.eq.${wa},whatsapp.eq.${wa}`).maybeSingle();
      if (dup) return err(409, "whatsapp_taken", "Nomor WhatsApp ini sudah terdaftar. Silakan masuk.");

      const kode = `MBR-${randHex(3).toUpperCase()}`;
      const { data: mbr, error: mErr } = await db.from("members").insert({
        kode, nama, hp: wa, email: body.email ? String(body.email) : null, tier: "Reguler", discount_pct: 0, saldo: 0, saved_minutes: 0,
      }).select().single();
      if (mErr) return err(400, "member_create_failed", mErr.message);

      const { data: u, error: uErr } = await db.from("users").insert({
        username: wa, full_name: nama, whatsapp: wa, role: "member",
        branch_id: body.branch_id ? Number(body.branch_id) : null,
        member_id: mbr.id, password_hash: await hashPassword(pw), is_active: true,
      }).select().single();
      if (uErr) return err(400, "user_create_failed", uErr.message);

      await db.from("member_mutasi").insert({ member_id: mbr.id, jenis: "daftar", jumlah: 0, saldo_akhir: 0, keterangan: "Pendaftaran member gratis via web", created_by: wa });
      await db.from("notifications").insert({ category: "member", severity: "info", title: `Member Baru: ${nama}`, body: `Kode ${kode} · WA ${wa}`, link_tab: "members" });

      const b = await getBranding();
      const waRes = await sendFonnte(wa, `Halo ${nama}! Selamat datang di ${b.cafe_name}.\nKode Member: *${kode}*\nLogin pakai nomor WA: ${wa}\nTunjukkan QR Member di kasir untuk pakai sisa waktu / saldo Anda.`);
      return json({ access_token: await signJwt(u), token_type: "bearer", user: userDict(u), member: memberDict(mbr), whatsapp_notification: waRes }, 201);
    }

    if (path === "/api/meta" && method === "GET") {
      const u = await requireRole(req, "any");
      if (u instanceof Response) return u;
      const b = await getBranding();
      return json({
        cafe_name: b.cafe_name, tagline: b.tagline, logo_url: b.logo_url,
        currency_symbol: "Rp", currency_thousands_sep: ".", pricing_round_to: 100, timezone: "Asia/Jakarta",
        user: userDict(u), server_time: nowIso(),
      });
    }

    if (path === "/api/auth/change-password" && method === "POST") {
      const u = await requireRole(req, "any");
      if (u instanceof Response) return u;
      const body = await readBody(req);
      if (!(await verifyPassword(String(body.current_password || ""), String(u.password_hash)))) {
        return err(400, "wrong_password", "Password lama tidak sesuai.");
      }
      await db.from("users").update({ password_hash: await hashPassword(String(body.new_password || "")) }).eq("id", u.id);
      return json({ status: "ok" });
    }

    // ---------- Member Portal ----------
    if (path === "/api/member/me" && method === "GET") {
      const u = await requireRole(req, "member");
      if (u instanceof Response) return u;
      const { data: m } = await db.from("members").select("*").eq("id", u.member_id).maybeSingle();
      if (!m || !m.is_active) return err(404, "member_not_found", "Profil member tidak ditemukan.");
      const [mut, ord] = await Promise.all([
        db.from("member_mutasi").select("*").eq("member_id", m.id).order("created_at", { ascending: false }).limit(40),
        db.from("self_orders").select("*").eq("member_id", m.id).order("created_at", { ascending: false }).limit(30),
      ]);
      return json({
        member: memberDict(m),
        mutasi: mut.data || [],
        orders: (ord.data || []).map((o) => ({ ...o, items: o.items_json ? JSON.parse(o.items_json) : [] })),
      });
    }

    if (path === "/api/member/live" && method === "GET") {
      const u = await requireRole(req, "member");
      if (u instanceof Response) return u;
      const [b, pcsRes, tiersRes, prodRes] = await Promise.all([
        getBranding(),
        db.from("pcs").select("*").eq("is_hidden", false).order("sort_order").order("id"),
        db.from("pricing").select("*").eq("is_active", true).order("sort_order"),
        db.from("products").select("id,nama,kategori,harga,stok,sort_order").eq("is_active", true).order("sort_order").order("nama"),
      ]);
      return json({
        cafe_name: b.cafe_name, running_text: b.running_text,
        qris_merchant_name: b.qris_merchant_name, qris_nmid: b.qris_nmid,
        branches: b.branches,
        units: (pcsRes.data || []).map((p) => {
          const d = pcToDict(p);
          return {
            id: d.id, name: d.name, device_type: d.device_type, kategori: d.kategori, branch_id: d.branch_id,
            status: d.status, is_cleaning: d.is_cleaning, remaining_seconds: d.remaining_seconds,
            is_open_billing: Boolean(d.session?.is_open_billing), is_paused: Boolean(d.session?.is_paused),
            tier: d.session?.tier || null, default_tier_id: d.default_tier_id,
          };
        }),
        tiers: tiersRes.data || [],
        products: (prodRes.data || []).map((pr) => ({ ...pr, available: pr.stok === null || pr.stok > 0 })),
        server_time: nowIso(),
      });
    }

    if (path === "/api/member/order" && method === "POST") {
      const u = await requireRole(req, "member");
      if (u instanceof Response) return u;
      const body = await readBody(req);
      const { data: m } = await db.from("members").select("*").eq("id", u.member_id).maybeSingle();
      if (!m || !m.is_active) return err(404, "member_not_found", "Member tidak ditemukan.");
      const { data: pc } = await db.from("pcs").select("*").eq("id", Number(body.pc_id)).maybeSingle();
      if (!pc || pc.is_hidden) return err(404, "pc_hidden", "Unit tidak tersedia.");

      const orderType = String(body.order_type || "session");
      const payMethod = String(body.pay_method || "qris_unik");
      const mins = Math.max(0, Math.min(1440, Number(body.minutes) || 0));
      let tierId = body.tier_id ? Number(body.tier_id) : pc.default_tier_id;
      let baseAmount = 0;
      const itemsSnap: Array<Record<string, unknown>> = [];

      if (orderType === "session" || orderType === "extend") {
        if (mins < 1) return err(422, "invalid_minutes", "Durasi minimal 1 menit.");
        if (payMethod === "saved_minutes") {
          if (m.saved_minutes < mins) return err(409, "saved_minutes_insufficient", `Sisa waktu tersimpan Anda hanya ${m.saved_minutes} menit.`);
          baseAmount = 0;
        } else {
          const { data: tier } = await db.from("pricing").select("*").eq("id", tierId).maybeSingle();
          if (!tier) return err(422, "tier_required", "Pilih paket tarif terlebih dahulu.");
          let raw = computePrice(tier.price_per_hour, mins);
          if (m.discount_pct > 0) raw = Math.max(0, raw - Math.round((raw * m.discount_pct) / 100));
          baseAmount = raw;
        }
      } else {
        if (payMethod === "saved_minutes") return err(422, "invalid_method", "Sisa waktu tidak bisa dipakai untuk F&B.");
        const items = Array.isArray(body.items) ? body.items : [];
        if (!items.length) return err(422, "empty_items", "Pilih minimal 1 menu F&B.");
        for (const it of items) {
          const { data: pr } = await db.from("products").select("*").eq("id", Number(it.product_id)).maybeSingle();
          const qty = Math.max(1, Number(it.qty) || 1);
          if (!pr || !pr.is_active) return err(404, "product_not_found", "Produk tidak ditemukan.");
          if (pr.stok !== null && pr.stok < qty) return err(409, "stock_insufficient", `Stok ${pr.nama} tidak cukup.`);
          const sub = pr.harga * qty;
          baseAmount += sub;
          itemsSnap.push({ product_id: pr.id, nama: pr.nama, qty, harga: pr.harga, subtotal: sub });
        }
      }

      if (payMethod === "saldo" && m.saldo < baseAmount) {
        return err(409, "saldo_insufficient", `Saldo member kurang (tersisa Rp${m.saldo.toLocaleString("id-ID")}).`);
      }

      let uniqueCode = 0;
      let totalAmount = baseAmount;
      if (payMethod === "qris_unik" && baseAmount > 0) {
        uniqueCode = 100 + Math.floor(Math.random() * 899);
        totalAmount = baseAmount + uniqueCode;
      }

      const orderCode = `ORD-${randHex(3).toUpperCase()}`;
      const { data: order, error: oErr } = await db.from("self_orders").insert({
        order_code: orderCode, pc_id: pc.id, pc_name: pc.name, order_type: orderType,
        tier_id: tierId || null, minutes: orderType === "fnb" ? 0 : mins,
        items_json: itemsSnap.length ? JSON.stringify(itemsSnap) : null,
        base_amount: baseAmount, unique_code: uniqueCode, total_amount: totalAmount,
        pay_method: payMethod, member_id: m.id, status: "pending",
        expires_at: new Date(Date.now() + 15 * 60_000).toISOString(),
      }).select().single();
      if (oErr) return err(400, "order_failed", oErr.message);

      if (payMethod === "saldo" || payMethod === "saved_minutes") {
        let updatedMember = m;
        if (orderType === "fnb") {
          await db.from("members").update({ saldo: m.saldo - baseAmount }).eq("id", m.id);
          await db.from("member_mutasi").insert({ member_id: m.id, jenis: "pakai_saldo", jumlah: -baseAmount, saldo_akhir: m.saldo - baseAmount, keterangan: `Pesan F&B ${orderCode} (${pc.name})`, created_by: m.kode });
          const { data: sale } = await db.from("pos_sales").insert({ pay_method: "saldo", seat: pc.name, note: `Order ${orderCode}`, total: baseAmount, cashier: "member-portal" }).select().single();
          if (sale) {
            await db.from("pos_sale_items").insert(itemsSnap.map((i) => ({ sale_id: sale.id, product_id: i.product_id, nama: i.nama, harga: i.harga, qty: i.qty, subtotal: i.subtotal })));
          }
          for (const it of itemsSnap) {
            const { data: pr } = await db.from("products").select("stok").eq("id", Number(it.product_id)).maybeSingle();
            if (pr && pr.stok !== null) await db.from("products").update({ stok: Math.max(0, pr.stok - Number(it.qty)) }).eq("id", Number(it.product_id));
          }
          updatedMember = { ...m, saldo: m.saldo - baseAmount };
        } else {
          if (payMethod === "saved_minutes") {
            await db.from("members").update({ saved_minutes: m.saved_minutes - mins }).eq("id", m.id);
            await db.from("member_mutasi").insert({ member_id: m.id, jenis: "pakai_waktu", jumlah: -mins, saldo_akhir: m.saldo, keterangan: `Pakai ${mins}m di ${pc.name} (${orderCode})`, created_by: m.kode });
            updatedMember = { ...m, saved_minutes: m.saved_minutes - mins };
          } else {
            await db.from("members").update({ saldo: m.saldo - baseAmount }).eq("id", m.id);
            await db.from("member_mutasi").insert({ member_id: m.id, jenis: "pakai_saldo", jumlah: -baseAmount, saldo_akhir: m.saldo - baseAmount, keterangan: `Bayar ${mins}m di ${pc.name} (${orderCode})`, created_by: m.kode });
            updatedMember = { ...m, saldo: m.saldo - baseAmount };
          }
          const nowMs = Date.now();
          const curExpMs = pc.session_expires_at ? new Date(pc.session_expires_at).getTime() : 0;
          const baseStartMs = pc.status === "in_use" && curExpMs > nowMs ? curExpMs : nowMs;
          const newExp = new Date(baseStartMs + mins * 60_000).toISOString();
          await db.from("pcs").update({
            status: "in_use",
            session_started_at: pc.status === "in_use" && curExpMs > nowMs ? pc.session_started_at : nowIso(),
            session_expires_at: newExp,
            session_minutes: (pc.status === "in_use" && curExpMs > nowMs ? (pc.session_minutes || 0) : 0) + mins,
            session_total_paid: (pc.status === "in_use" && curExpMs > nowMs ? (pc.session_total_paid || 0) : 0) + baseAmount,
            session_cashier: m.kode,
            session_member_id: m.id,
            session_member_name: m.nama,
          }).eq("id", pc.id);
          await db.from("transactions").insert({
            pc_id: pc.id, pc_name: pc.name, kind: payMethod === "saved_minutes" ? "saved_minutes" : "sale",
            tier: payMethod === "saved_minutes" ? "Saved" : "Member",
            duration_minutes: mins, amount_paid: baseAmount, pay_method: payMethod,
            cashier: "member-portal", note: orderCode, member_id: m.id,
          });
        }
        const { data: done } = await db.from("self_orders").update({ status: "approved", approved_by: `${payMethod}:${m.kode}`, resolved_at: nowIso() }).eq("id", order.id).select().single();
        if (m.hp) await sendFonnte(m.hp, `*Struk Order ${orderCode}*\nUnit: ${pc.name}\nTotal: Rp${totalAmount.toLocaleString("id-ID")} (${payMethod})`);
        return json({ order: { ...done, items: itemsSnap }, auto_approved: true, member: memberDict(updatedMember) }, 201);
      }

      await db.from("notifications").insert({ category: "order", severity: "info", title: `Order Member ${m.nama} (${orderCode})`, body: `${pc.name} · ${orderType} · Rp${totalAmount.toLocaleString("id-ID")}`, link_tab: "ops" });
      const b = await getBranding();
      const qrisPayload = payMethod === "qris_unik" && totalAmount > 0 ? buildDynamicQris(String(b.qris_static_payload || DEFAULT_QRIS_STATIC), totalAmount) : null;
      return json({ order: { ...order, items: itemsSnap }, auto_approved: false, qris_payload: qrisPayload }, 201);
    }

    const cancelMatch = path.match(/^\/api\/member\/orders\/(\d+)\/cancel$/);
    if (cancelMatch && method === "POST") {
      const u = await requireRole(req, "member");
      if (u instanceof Response) return u;
      const oid = Number(cancelMatch[1]);
      const { data: o } = await db.from("self_orders").select("*").eq("id", oid).eq("member_id", u.member_id).eq("status", "pending").maybeSingle();
      if (!o) return err(404, "not_found", "Order pending tidak ditemukan.");
      const { data: upd } = await db.from("self_orders").update({ status: "rejected", approved_by: "member", resolved_at: nowIso() }).eq("id", oid).select().single();
      return json({ order: upd });
    }

    // ---------- TV Kiosk & Phone-Scan-TV Auto-Login ----------
    const tvStatusMatch = path.match(/^\/api\/tv\/([a-zA-Z0-9_-]+)\/status$/);
    if (tvStatusMatch && method === "GET") {
      const token = tvStatusMatch[1];
      const { data: pc } = await db.from("pcs").select("*").eq("tv_token", token).maybeSingle();
      if (!pc || pc.is_hidden) return err(404, "tv_unknown", "QR / Token TV tidak ditemukan.");
      const b = await getBranding();
      const d = pcToDict(pc);
      const nowMs = Date.now();
      const expMs = pc.session_expires_at ? new Date(String(pc.session_expires_at)).getTime() : 0;
      const recentlyEnded = pc.status !== "in_use" && expMs > 0 && expMs <= nowMs && (nowMs - expMs) < 30 * 60_000;
      const layar = d.is_cleaning ? "dibersihkan" : d.status === "in_use" ? "berjalan" : recentlyEnded ? "habis" : "siaga";
      const pubUrl = String(b.public_url || "https://premiumgaming.vercel.app").replace(/\/+$/, "");
      const playUrl = `${pubUrl}/play/${encodeURIComponent(token)}`;
      return json({
        unit: d.name,
        pc_id: d.id,
        device_type: d.device_type,
        tv_token: token,
        cafe_name: b.cafe_name,
        logo_url: b.logo_url,
        running_text: b.running_text || "",
        layar,
        sisa_detik: d.remaining_seconds,
        elapsed_seconds: d.session?.started_at ? Math.max(0, Math.floor((nowMs - new Date(String(d.session.started_at)).getTime()) / 1000)) : 0,
        is_paused: Boolean(d.session?.is_paused),
        is_open_billing: Boolean(d.session?.is_open_billing),
        member_id: pc.session_member_id || null,
        member_name: pc.session_member_name || null,
        sesi: d.session ? { tier: d.session.tier, member_name: pc.session_member_name || null } : null,
        pengaturan: { ambang_menit: 5 },
        play_url: playUrl,
        qr_svg_url: `/api/public/qr?text=${encodeURIComponent(playUrl)}`,
        qris_merchant_name: b.qris_merchant_name,
        qris_nmid: b.qris_nmid,
        slides: [],
        server_time: nowIso(),
      });
    }

    const tvCallMatch = path.match(/^\/api\/tv\/([a-zA-Z0-9_-]+)\/panggil$/);
    if (tvCallMatch && method === "POST") {
      const token = tvCallMatch[1];
      const { data: pc } = await db.from("pcs").select("id,name,is_hidden").eq("tv_token", token).maybeSingle();
      if (!pc || pc.is_hidden) return err(404, "tv_unknown", "TV tidak ditemukan.");
      await db.from("notifications").insert({ category: "tv", severity: "warn", title: `Panggilan dari ${pc.name}`, body: "Pelanggan menekan tombol Panggil Kasir di layar TV.", link_tab: "grid" });
      return json({ status: "ok" });
    }

    const tvCheckinMatch = path.match(/^\/api\/tv\/([a-zA-Z0-9_-]+)\/checkin$/);
    if (tvCheckinMatch && method === "POST") {
      const u = await requireRole(req, "member");
      if (u instanceof Response) return u;
      const token = tvCheckinMatch[1];
      const body = await readBody(req);
      const { data: pc } = await db.from("pcs").select("*").eq("tv_token", token).maybeSingle();
      if (!pc || pc.is_hidden) return err(404, "tv_unknown", "Unit TV tidak ditemukan.");
      const { data: m } = await db.from("members").select("*").eq("id", u.member_id).maybeSingle();
      if (!m || !m.is_active) return err(404, "member_not_found", "Profil member tidak ditemukan.");
      const { data: tiers } = await db.from("pricing").select("*").eq("is_active", true).order("sort_order");
      const nowMs = Date.now();
      const d = pcToDict(pc);

      // Already logged in on this TV by this exact member — idempotent return!
      if (d.status === "in_use" && pc.session_member_id === m.id) {
        return json({
          status: "already_active",
          unit: { id: pc.id, name: pc.name, device_type: pc.device_type, tv_token: token },
          member: memberDict(m),
          remaining_seconds: d.remaining_seconds,
          expires_at: pc.session_expires_at,
          tiers: tiers || [],
        });
      }

      // Occupied by someone else
      if (d.status === "in_use") {
        return err(409, "unit_busy", `${pc.name} sedang dipakai pemain lain (sisa ${Math.ceil(d.remaining_seconds / 60)} menit).`);
      }

      // Optional explicit paid start via member saldo when requested
      const requestedPay = String(body.pay_method || "auto");
      const reqMins = Number(body.minutes) || 0;
      if (requestedPay === "saldo" && reqMins >= 1) {
        const tierId = body.tier_id ? Number(body.tier_id) : pc.default_tier_id;
        const { data: tier } = tierId ? await db.from("pricing").select("*").eq("id", tierId).maybeSingle() : { data: (tiers && tiers[0]) || null };
        if (!tier) return err(422, "tier_required", "Paket tarif tidak tersedia.");
        let cost = computePrice(tier.price_per_hour, reqMins);
        if (m.discount_pct > 0) cost = Math.max(0, cost - Math.round((cost * m.discount_pct) / 100));
        if (m.saldo < cost) return err(409, "saldo_insufficient", `Saldo member kurang (tersisa Rp${m.saldo.toLocaleString("id-ID")}).`);
        const newSaldo = m.saldo - cost;
        const expIso = new Date(nowMs + reqMins * 60_000).toISOString();
        await db.from("members").update({ saldo: newSaldo }).eq("id", m.id);
        await db.from("member_mutasi").insert({ member_id: m.id, jenis: "pakai_saldo", jumlah: -cost, saldo_akhir: newSaldo, keterangan: `Scan TV ${pc.name} — ${reqMins}m`, created_by: m.kode });
        const { data: sess } = await db.from("sessions").insert({
          pc_id: pc.id, tier_id: tier.id, tier_name: tier.tier_name, status: "active",
          started_at: nowIso(), expires_at: expIso, minutes_purchased: reqMins, total_paid: cost,
          created_by: u.id, cashier: "tv-qr", member_id: m.id,
        }).select().single();
        await db.from("transactions").insert({
          pc_id: pc.id, pc_name: pc.name, session_id: sess?.id || null, kind: "sale", tier: tier.tier_name,
          price_per_hour: tier.price_per_hour, start_time: nowIso(), end_time: expIso,
          duration_minutes: reqMins, amount_paid: cost, pay_method: "saldo", cashier: "tv-qr", note: `TV QR ${m.kode}`, member_id: m.id,
        });
        await db.from("pcs").update({
          status: "in_use", active_tier: tier.tier_name, session_started_at: nowIso(), session_expires_at: expIso,
          session_cashier: m.kode, session_minutes: reqMins, session_total_paid: cost,
          session_member_id: m.id, session_member_name: m.nama, is_open_billing: false, is_paused: false,
        }).eq("id", pc.id);
        return json({
          status: "started", pay_method: "saldo", minutes_used: reqMins, amount_paid: cost,
          remaining_seconds: reqMins * 60, expires_at: expIso,
          unit: { id: pc.id, name: pc.name, device_type: pc.device_type, tv_token: token },
          member: memberDict({ ...m, saldo: newSaldo }), tiers: tiers || [],
        }, 201);
      }

      // Default automatic flow: if member has saved_minutes > 0, login & start TV immediately!
      if (m.saved_minutes > 0) {
        const useMins = reqMins > 0 ? Math.min(reqMins, m.saved_minutes) : m.saved_minutes;
        const leftSaved = m.saved_minutes - useMins;
        const expIso = new Date(nowMs + useMins * 60_000).toISOString();
        await db.from("members").update({ saved_minutes: leftSaved }).eq("id", m.id);
        await db.from("member_mutasi").insert({
          member_id: m.id, jenis: "pakai_waktu", jumlah: -useMins, saldo_akhir: m.saldo,
          keterangan: `Auto login TV ${pc.name} (scan QR)`, created_by: m.kode,
        });
        const { data: sess } = await db.from("sessions").insert({
          pc_id: pc.id, tier_id: pc.default_tier_id || null, tier_name: "Member", status: "active",
          started_at: nowIso(), expires_at: expIso, minutes_purchased: useMins, total_paid: 0,
          created_by: u.id, cashier: "tv-qr", member_id: m.id,
        }).select().single();
        await db.from("transactions").insert({
          pc_id: pc.id, pc_name: pc.name, session_id: sess?.id || null, kind: "saved_minutes", tier: "Member",
          price_per_hour: 0, start_time: nowIso(), end_time: expIso,
          duration_minutes: useMins, amount_paid: 0, pay_method: "saved_minutes",
          cashier: "tv-qr", note: `TV QR ${m.kode}`, member_id: m.id,
        });
        await db.from("pcs").update({
          status: "in_use", active_tier: "Member", session_started_at: nowIso(), session_expires_at: expIso,
          session_cashier: m.kode, session_minutes: useMins, session_total_paid: 0,
          session_member_id: m.id, session_member_name: m.nama, is_open_billing: false, is_paused: false,
        }).eq("id", pc.id);
        await db.from("notifications").insert({ category: "member", severity: "info", title: `${m.nama} Login ke ${pc.name}`, body: `Scan QR TV · pakai ${useMins} mnt tersimpan`, link_tab: "grid" });
        return json({
          status: "started", pay_method: "saved_minutes", minutes_used: useMins, amount_paid: 0,
          remaining_seconds: useMins * 60, expires_at: expIso,
          unit: { id: pc.id, name: pc.name, device_type: pc.device_type, tv_token: token },
          member: memberDict({ ...m, saved_minutes: leftSaved }), tiers: tiers || [],
        }, 201);
      }

      // Member has 0 saved_minutes -> prompt quick start with Saldo / QRIS
      return json({
        status: "needs_time",
        unit: { id: pc.id, name: pc.name, device_type: pc.device_type, tv_token: token, default_tier_id: pc.default_tier_id },
        member: memberDict(m),
        tiers: tiers || [],
      });
    }

    const tvCheckoutMatch = path.match(/^\/api\/tv\/([a-zA-Z0-9_-]+)\/checkout$/);
    if (tvCheckoutMatch && method === "POST") {
      const u = await requireRole(req, "member");
      if (u instanceof Response) return u;
      const token = tvCheckoutMatch[1];
      const { data: pc } = await db.from("pcs").select("*").eq("tv_token", token).maybeSingle();
      if (!pc) return err(404, "tv_unknown", "Unit TV tidak ditemukan.");
      if (pc.status !== "in_use" || pc.session_member_id !== u.member_id) {
        return err(403, "not_your_session", "Sesi di TV ini bukan milik akun Anda.");
      }
      const remSec = pc.session_expires_at ? Math.max(0, Math.floor((new Date(String(pc.session_expires_at)).getTime() - Date.now()) / 1000)) : 0;
      const saveMin = Math.floor(remSec / 60);
      const { data: m } = await db.from("members").select("*").eq("id", u.member_id).maybeSingle();
      let newSaved = m?.saved_minutes || 0;
      if (m && saveMin > 0) {
        newSaved = m.saved_minutes + saveMin;
        await db.from("members").update({ saved_minutes: newSaved }).eq("id", m.id);
        await db.from("member_mutasi").insert({
          member_id: m.id, jenis: "simpan_waktu", jumlah: saveMin, saldo_akhir: m.saldo,
          keterangan: `Keluar TV ${pc.name} — sisa ${saveMin}m disimpan kembali`, created_by: m.kode,
        });
      }
      await db.from("pcs").update({
        status: "available", session_expires_at: null, session_minutes: 0, session_total_paid: 0,
        session_member_id: null, session_member_name: null, is_paused: false, is_open_billing: false,
      }).eq("id", pc.id);
      await db.from("sessions").update({ status: "ended", ended_at: nowIso(), end_reason: "member_checkout" }).eq("pc_id", pc.id).eq("status", "active");
      return json({ status: "checked_out", saved_back_minutes: saveMin, member: m ? memberDict({ ...m, saved_minutes: newSaved }) : null });
    }

    // ---------- Staff: Member QR Lookup ----------
    if (path === "/api/members/lookup" && method === "GET") {
      const u = await requireRole(req, "staff");
      if (u instanceof Response) return u;
      const q = (url.searchParams.get("code") || "").trim();
      if (!q) return err(422, "empty_code", "Masukkan kode atau nomor WA member.");
      let { data: m } = await db.from("members").select("*").ilike("kode", q).maybeSingle();
      if (!m) {
        const wa = normalizeWhatsapp(q);
        if (wa) m = (await db.from("members").select("*").eq("hp", wa).maybeSingle()).data;
      }
      if (!m) m = (await db.from("members").select("*").ilike("nama", `%${q}%`).limit(1).maybeSingle()).data;
      if (!m) return err(404, "member_not_found", `Member '${q}' tidak ditemukan.`);
      const { data: mut } = await db.from("member_mutasi").select("*").eq("member_id", m.id).order("created_at", { ascending: false }).limit(10);
      return json({ member: memberDict(m), mutasi: mut || [] });
    }

    // ---------- Staff: PCs / Units & Sessions ----------
    if (path === "/api/pcs" && method === "GET") {
      const u = await requireRole(req, "staff");
      if (u instanceof Response) return u;
      const [pcsRes, tiersRes, today, b] = await Promise.all([
        db.from("pcs").select("*").eq("is_hidden", false).order("sort_order").order("id"),
        db.from("pricing").select("*").eq("is_active", true).order("sort_order"),
        getTodaySummary(),
        getBranding(),
      ]);
      return json({
        pcs: (pcsRes.data || []).map(pcToDict),
        tiers: tiersRes.data || [],
        today,
        server_time: nowIso(),
        meta: { cafe_name: b.cafe_name, currency_symbol: "Rp", currency_thousands_sep: ".", pricing_round_to: 100, timezone: "Asia/Jakarta" },
      });
    }

    if (path === "/api/pcs" && method === "POST") {
      const u = await requireRole(req, "staff");
      if (u instanceof Response) return u;
      const body = await readBody(req);
      const name = String(body.name || "").trim();
      const dtype = String(body.device_type || "ps");
      const { data, error } = await db.from("pcs").insert({
        identity: `${dtype}-${name.toLowerCase().replace(/\s+/g, "-")}-${randHex(3)}`,
        name, device_type: dtype, default_tier_id: body.default_tier_id ? Number(body.default_tier_id) : null, status: "available", tv_token: randHex(8),
      }).select().single();
      if (error) return err(400, "pc_error", error.message);
      return json({ pc: pcToDict(data) }, 201);
    }

    if (path === "/api/pcs/bulk" && method === "POST") {
      const u = await requireRole(req, "staff");
      if (u instanceof Response) return u;
      const body = await readBody(req);
      const prefix = String(body.name || "PS").trim();
      const count = Math.max(1, Math.min(50, Number(body.count) || 1));
      const dtype = String(body.device_type || "ps");
      const rows = Array.from({ length: count }, (_, i) => ({
        identity: `${dtype}-${prefix.toLowerCase().replace(/\s+/g, "-")}-${i + 1}-${randHex(2)}`,
        name: `${prefix} ${String(i + 1).padStart(2, "0")}`,
        device_type: dtype, status: "available", sort_order: i + 1, tv_token: randHex(8),
      }));
      await db.from("pcs").insert(rows);
      return json({ created: count, names: rows.map((r) => r.name) }, 201);
    }

    const startSessMatch = path.match(/^\/api\/pcs\/(\d+)\/sessions$/);
    if (startSessMatch && method === "POST") {
      const u = await requireRole(req, "staff");
      if (u instanceof Response) return u;
      const pcId = Number(startSessMatch[1]);
      const body = await readBody(req);
      const { data: pc } = await db.from("pcs").select("*").eq("id", pcId).maybeSingle();
      if (!pc) return err(404, "pc_not_found", "Unit tidak ditemukan.");
      const useSaved = Math.max(0, Number(body.use_saved_minutes) || 0);
      const mins = Math.max(0, Number(body.minutes) || 0);
      const totalMins = mins + useSaved;
      const tierId = body.tier_id ? Number(body.tier_id) : pc.default_tier_id;
      const { data: tier } = tierId ? await db.from("pricing").select("*").eq("id", tierId).maybeSingle() : { data: null };
      const payMethod = String(body.pay_method || "tunai");
      let amount = mins > 0 && tier ? computePrice(tier.price_per_hour, mins) : 0;
      amount = Math.max(0, amount - (Number(body.discount_amount) || 0));

      if (body.member_id) {
        const { data: m } = await db.from("members").select("*").eq("id", Number(body.member_id)).maybeSingle();
        if (!m) return err(404, "member_not_found", "Member tidak ditemukan.");
        if (useSaved > 0) {
          if (m.saved_minutes < useSaved) return err(409, "saved_minutes_insufficient", "Sisa waktu member tidak cukup.");
          await db.from("members").update({ saved_minutes: m.saved_minutes - useSaved }).eq("id", m.id);
          await db.from("member_mutasi").insert({ member_id: m.id, jenis: "pakai_waktu", jumlah: -useSaved, saldo_akhir: m.saldo, keterangan: `Pakai ${useSaved}m di ${pc.name}`, created_by: u.username });
        }
        if (payMethod === "saldo" && amount > 0) {
          if (m.saldo < amount) return err(409, "saldo_insufficient", "Saldo member tidak cukup.");
          await db.from("members").update({ saldo: m.saldo - amount }).eq("id", m.id);
          await db.from("member_mutasi").insert({ member_id: m.id, jenis: "pakai_saldo", jumlah: -amount, saldo_akhir: m.saldo - amount, keterangan: `Bayar sesi ${pc.name}`, created_by: u.username });
        }
      }

      const expIso = body.is_open_billing ? new Date(Date.now() + 86400_000).toISOString() : new Date(Date.now() + totalMins * 60_000).toISOString();
      const { data: activeSh } = await db.from("shifts").select("id").eq("status", "buka").order("id", { ascending: false }).limit(1).maybeSingle();
      const { data: sess } = await db.from("sessions").insert({
        pc_id: pc.id, tier_id: tier?.id || null, tier_name: tier?.tier_name || "Free", status: "active",
        started_at: nowIso(), expires_at: expIso, minutes_purchased: totalMins, total_paid: amount,
        created_by: u.id, cashier: u.username, is_open_billing: Boolean(body.is_open_billing),
        member_id: body.member_id ? Number(body.member_id) : null,
      }).select().single();
      const { data: tx } = await db.from("transactions").insert({
        pc_id: pc.id, pc_name: pc.name, session_id: sess?.id || null,
        kind: useSaved > 0 && mins === 0 ? "saved_minutes" : "sale", tier: tier?.tier_name || "Free",
        price_per_hour: tier?.price_per_hour || 0, start_time: nowIso(), end_time: expIso,
        duration_minutes: totalMins, amount_paid: amount, pay_method: payMethod,
        shift_id: activeSh?.id || null, cashier: u.username, note: body.note ? String(body.note) : null,
        member_id: body.member_id ? Number(body.member_id) : null,
      }).select().single();
      await db.from("pcs").update({
        status: "in_use", active_tier: tier?.tier_name || "Free", session_started_at: nowIso(),
        session_expires_at: expIso, session_cashier: u.username, session_minutes: totalMins, session_total_paid: amount,
        is_open_billing: Boolean(body.is_open_billing), is_paused: false,
      }).eq("id", pc.id);
      return json({ session: sess, transaction: tx }, 201);
    }

    const endSessMatch = path.match(/^\/api\/sessions\/(\d+)\/(end|extend|pause|resume|bonus|save-time)$/);
    if (endSessMatch && method === "POST") {
      const u = await requireRole(req, "staff");
      if (u instanceof Response) return u;
      const sid = Number(endSessMatch[1]);
      const action = endSessMatch[2];
      const body = await readBody(req);
      // In cloud mode pc.id doubles as session id from pcToDict
      const { data: pc } = await db.from("pcs").select("*").eq("id", sid).maybeSingle();
      if (!pc) return err(404, "not_found", "Sesi/unit tidak ditemukan.");
      if (action === "end") {
        await db.from("pcs").update({ status: "available", session_expires_at: null, session_minutes: 0, session_total_paid: 0, session_member_id: null, session_member_name: null, is_paused: false, is_open_billing: false }).eq("id", pc.id);
        await db.from("sessions").update({ status: "ended", ended_at: nowIso(), end_reason: "admin_lock" }).eq("pc_id", pc.id).eq("status", "active");
        return json({ status: "ended" });
      }
      if (action === "extend") {
        const addM = Math.max(1, Number(body.minutes) || 30);
        const curExp = pc.session_expires_at ? new Date(pc.session_expires_at).getTime() : Date.now();
        const newExp = new Date(Math.max(Date.now(), curExp) + addM * 60_000).toISOString();
        const { data: tier } = pc.default_tier_id ? await db.from("pricing").select("*").eq("id", pc.default_tier_id).maybeSingle() : { data: null };
        const amt = tier ? computePrice(tier.price_per_hour, addM) : 0;
        await db.from("pcs").update({ session_expires_at: newExp, session_minutes: (pc.session_minutes || 0) + addM, session_total_paid: (pc.session_total_paid || 0) + amt }).eq("id", pc.id);
        const { data: tx } = await db.from("transactions").insert({ pc_id: pc.id, pc_name: pc.name, kind: "add_time", tier: tier?.tier_name || "Standard", duration_minutes: addM, amount_paid: amt, pay_method: String(body.pay_method || "tunai"), cashier: u.username }).select().single();
        return json({ transaction: tx, delivered: true });
      }
      if (action === "pause") {
        await db.from("pcs").update({ is_paused: true }).eq("id", pc.id);
        return json({ status: "paused" });
      }
      if (action === "resume") {
        await db.from("pcs").update({ is_paused: false }).eq("id", pc.id);
        return json({ status: "resumed" });
      }
      if (action === "bonus") {
        const bm = Math.max(1, Number(body.minutes) || 10);
        const curExp = pc.session_expires_at ? new Date(pc.session_expires_at).getTime() : Date.now();
        await db.from("pcs").update({ session_expires_at: new Date(curExp + bm * 60_000).toISOString() }).eq("id", pc.id);
        return json({ status: "ok" });
      }
      if (action === "save-time") {
        const remMin = pc.session_expires_at ? Math.max(0, Math.floor((new Date(pc.session_expires_at).getTime() - Date.now()) / 60_000)) : 0;
        const { data: m } = await db.from("members").select("*").eq("id", Number(body.member_id)).maybeSingle();
        if (!m) return err(404, "member_not_found", "Member tidak ditemukan.");
        await db.from("members").update({ saved_minutes: m.saved_minutes + remMin }).eq("id", m.id);
        await db.from("member_mutasi").insert({ member_id: m.id, jenis: "simpan_waktu", jumlah: remMin, saldo_akhir: m.saldo, keterangan: `Simpan ${remMin}m dari ${pc.name}`, created_by: u.username });
        await db.from("pcs").update({ status: "available", session_expires_at: null, session_minutes: 0, session_total_paid: 0, session_member_id: null, session_member_name: null }).eq("id", pc.id);
        return json({ saved_minutes: remMin, member_saved_total: m.saved_minutes + remMin });
      }
    }

    // ---------- Pricing, Products, POS, Members, Shifts, Expenses, Orders ----------
    if (path === "/api/pricing" && method === "GET") {
      const u = await requireRole(req, "staff");
      if (u instanceof Response) return u;
      const { data } = await db.from("pricing").select("*").order("sort_order");
      return json({ tiers: data || [] });
    }
    if (path === "/api/pricing/quote" && method === "GET") {
      const u = await requireRole(req, "staff");
      if (u instanceof Response) return u;
      const mins = Math.max(1, Number(url.searchParams.get("minutes") || 60));
      const tid = Number(url.searchParams.get("tier_id") || 0);
      const { data: t } = tid ? await db.from("pricing").select("*").eq("id", tid).maybeSingle() : { data: null };
      return json({ tier: t?.tier_name || "Free", minutes: mins, amount: t ? computePrice(t.price_per_hour, mins) : 0 });
    }
    if (path === "/api/products" && method === "GET") {
      const u = await requireRole(req, "staff");
      if (u instanceof Response) return u;
      const { data } = await db.from("products").select("*").order("sort_order").order("id");
      return json({ products: data || [] });
    }
    if (path === "/api/products" && method === "POST") {
      const u = await requireRole(req, "owner");
      if (u instanceof Response) return u;
      const body = await readBody(req);
      const { data, error } = await db.from("products").insert({
        nama: String(body.nama || "").trim(), harga: Number(body.harga) || 0,
        kategori: body.kategori ? String(body.kategori) : null,
        stok: body.stok === null || body.stok === undefined || body.stok === "" ? null : Number(body.stok),
      }).select().single();
      if (error) return err(400, "product_error", error.message);
      return json({ product: data }, 201);
    }
    const prodMatch = path.match(/^\/api\/products\/(\d+)$/);
    if (prodMatch && method === "PATCH") {
      const u = await requireRole(req, "owner");
      if (u instanceof Response) return u;
      const body = await readBody(req);
      const upd: Record<string, unknown> = {};
      for (const k of ["nama", "kategori", "harga", "stok", "is_active"]) if (body[k] !== undefined) upd[k] = body[k];
      const { data, error } = await db.from("products").update(upd).eq("id", Number(prodMatch[1])).select().single();
      if (error) return err(400, "product_error", error.message);
      return json({ product: data });
    }
    if (prodMatch && method === "DELETE") {
      const u = await requireRole(req, "owner");
      if (u instanceof Response) return u;
      await db.from("products").update({ is_active: false }).eq("id", Number(prodMatch[1]));
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }
    if (path === "/api/pos/sales" && method === "GET") {
      const u = await requireRole(req, "staff");
      if (u instanceof Response) return u;
      const { data: sales } = await db.from("pos_sales").select("*, pos_sale_items(*)").order("sold_at", { ascending: false }).limit(20);
      return json({ sales: (sales || []).map((s) => ({ ...s, items: s.pos_sale_items || [] })) });
    }
    if (path === "/api/pos/sale" && method === "POST") {
      const u = await requireRole(req, "staff");
      if (u instanceof Response) return u;
      const body = await readBody(req);
      const items = Array.isArray(body.items) ? body.items : [];
      let total = 0;
      const lines: Array<Record<string, unknown>> = [];
      for (const it of items) {
        const { data: pr } = await db.from("products").select("*").eq("id", Number(it.product_id)).maybeSingle();
        if (!pr) continue;
        const qty = Math.max(1, Number(it.qty) || 1);
        total += pr.harga * qty;
        lines.push({ product_id: pr.id, nama: pr.nama, harga: pr.harga, qty, subtotal: pr.harga * qty });
        if (pr.stok !== null) await db.from("products").update({ stok: Math.max(0, pr.stok - qty) }).eq("id", pr.id);
      }
      const { data: sh } = await db.from("shifts").select("id").eq("status", "buka").order("id", { ascending: false }).limit(1).maybeSingle();
      const { data: sale } = await db.from("pos_sales").insert({
        shift_id: sh?.id || null, pay_method: String(body.pay_method || "tunai"),
        seat: body.seat ? String(body.seat) : null, total, cashier: u.username,
      }).select().single();
      if (sale && lines.length) await db.from("pos_sale_items").insert(lines.map((l) => ({ ...l, sale_id: sale.id })));
      return json({ sale: { ...sale, items: lines } }, 201);
    }

    if (path === "/api/members" && method === "GET") {
      const u = await requireRole(req, "staff");
      if (u instanceof Response) return u;
      const { data } = await db.from("members").select("*").order("id", { ascending: false });
      return json({ members: (data || []).map(memberDict) });
    }
    if (path === "/api/members" && method === "POST") {
      const u = await requireRole(req, "staff");
      if (u instanceof Response) return u;
      const body = await readBody(req);
      const { data, error } = await db.from("members").insert({
        kode: `MBR-${randHex(3).toUpperCase()}`, nama: String(body.nama || "").trim(),
        hp: body.hp ? (normalizeWhatsapp(String(body.hp)) || String(body.hp)) : null,
        tier: String(body.tier || "Reguler"), discount_pct: Number(body.discount_pct) || 0,
      }).select().single();
      if (error) return err(400, "member_error", error.message);
      return json({ member: memberDict(data) }, 201);
    }
    const topupMatch = path.match(/^\/api\/members\/(\d+)\/topup$/);
    if (topupMatch && method === "POST") {
      const u = await requireRole(req, "staff");
      if (u instanceof Response) return u;
      const mid = Number(topupMatch[1]);
      const amt = Math.max(1, Number((await readBody(req)).amount) || 0);
      const { data: m } = await db.from("members").select("*").eq("id", mid).maybeSingle();
      if (!m) return err(404, "not_found", "Member tidak ditemukan.");
      await db.from("members").update({ saldo: m.saldo + amt }).eq("id", mid);
      await db.from("member_mutasi").insert({ member_id: mid, jenis: "topup", jumlah: amt, saldo_akhir: m.saldo + amt, keterangan: "Top-up saldo kasir", created_by: u.username });
      return json({ saldo: m.saldo + amt });
    }

    if (path === "/api/shifts/active" && method === "GET") {
      const u = await requireRole(req, "staff");
      if (u instanceof Response) return u;
      const { data: sh } = await db.from("shifts").select("*").eq("status", "buka").order("id", { ascending: false }).limit(1).maybeSingle();
      if (!sh) return json({ shift: null });
      const [txs, sales, exps] = await Promise.all([
        db.from("transactions").select("pay_method,amount_paid,duration_minutes").eq("shift_id", sh.id),
        db.from("pos_sales").select("pay_method,total").eq("shift_id", sh.id),
        db.from("expenses").select("jumlah,sumber").eq("shift_id", sh.id).eq("status", "aktif"),
      ]);
      const sewa_tunai = (txs.data || []).filter((t) => t.pay_method === "tunai").reduce((a, t) => a + t.amount_paid, 0);
      const sewa_qris = (txs.data || []).filter((t) => t.pay_method === "qris").reduce((a, t) => a + t.amount_paid, 0);
      const fnb_tunai = (sales.data || []).filter((s) => s.pay_method === "tunai").reduce((a, s) => a + s.total, 0);
      const fnb_qris = (sales.data || []).filter((s) => s.pay_method === "qris").reduce((a, s) => a + s.total, 0);
      const peng_laci = (exps.data || []).filter((e) => e.sumber === "laci").reduce((a, e) => a + e.jumlah, 0);
      const peng_rek = (exps.data || []).filter((e) => e.sumber !== "laci").reduce((a, e) => a + e.jumlah, 0);
      return json({
        shift: {
          ...sh, sewa_tunai, sewa_qris, sewa_count: (txs.data || []).length,
          sewa_minutes: (txs.data || []).reduce((a, t) => a + (t.duration_minutes || 0), 0),
          fnb_tunai, fnb_qris, fnb_count: (sales.data || []).length,
          pengeluaran_laci: peng_laci, pengeluaran_rekening: peng_rek,
          kas_seharusnya: (sh.kas_awal || 0) + sewa_tunai + fnb_tunai - peng_laci,
        },
      });
    }
    if (path === "/api/shifts" && method === "POST") {
      const u = await requireRole(req, "staff");
      if (u instanceof Response) return u;
      const body = await readBody(req);
      const { data } = await db.from("shifts").insert({ opened_by: u.id, kas_awal: Math.max(0, Number(body.kas_awal) || 0), status: "buka" }).select().single();
      return json({ shift: data }, 201);
    }
    if (path === "/api/shifts" && method === "GET") {
      const u = await requireRole(req, "staff");
      if (u instanceof Response) return u;
      const { data } = await db.from("shifts").select("*").order("id", { ascending: false }).limit(20);
      return json({ shifts: data || [] });
    }
    const shiftCloseMatch = path.match(/^\/api\/shifts\/(\d+)\/tutup$/);
    if (shiftCloseMatch && method === "POST") {
      const u = await requireRole(req, "staff");
      if (u instanceof Response) return u;
      const shId = Number(shiftCloseMatch[1]);
      const body = await readBody(req);
      const { data: sh } = await db.from("shifts").select("*").eq("id", shId).maybeSingle();
      if (!sh || sh.status !== "buka") return err(404, "shift_not_open", "Shift aktif tidak ditemukan.");
      const [txs, sales, exps] = await Promise.all([
        db.from("transactions").select("pay_method,amount_paid,duration_minutes").eq("shift_id", sh.id),
        db.from("pos_sales").select("pay_method,total").eq("shift_id", sh.id),
        db.from("expenses").select("jumlah,sumber").eq("shift_id", sh.id).eq("status", "aktif"),
      ]);
      const sewa_tunai = (txs.data || []).filter((t) => t.pay_method === "tunai").reduce((a, t) => a + t.amount_paid, 0);
      const sewa_qris = (txs.data || []).filter((t) => t.pay_method === "qris").reduce((a, t) => a + t.amount_paid, 0);
      const fnb_tunai = (sales.data || []).filter((s) => s.pay_method === "tunai").reduce((a, s) => a + s.total, 0);
      const fnb_qris = (sales.data || []).filter((s) => s.pay_method === "qris").reduce((a, s) => a + s.total, 0);
      const peng_laci = (exps.data || []).filter((e) => e.sumber === "laci").reduce((a, e) => a + e.jumlah, 0);
      const peng_rek = (exps.data || []).filter((e) => e.sumber !== "laci").reduce((a, e) => a + e.jumlah, 0);
      const seharusnya = (sh.kas_awal || 0) + sewa_tunai + fnb_tunai - peng_laci;
      const fisik = Math.max(0, Number(body.kas_fisik) || 0);
      const selisih = fisik - seharusnya;
      const ditinggal = Math.max(0, Math.min(Number(body.kas_ditinggal) || 0, fisik));
      const { data: closed } = await db.from("shifts").update({
        status: "tutup", closed_at: nowIso(), kas_fisik: fisik, kas_seharusnya: seharusnya,
        selisih, kas_ditinggal: ditinggal, setoran: fisik - ditinggal,
        catatan: body.catatan ? String(body.catatan) : null, closed_by: u.username,
      }).eq("id", sh.id).select().single();
      return json({
        ...closed, sewa_tunai, sewa_qris, sewa_count: (txs.data || []).length,
        sewa_minutes: (txs.data || []).reduce((a, t) => a + (t.duration_minutes || 0), 0),
        fnb_tunai, fnb_qris, fnb_count: (sales.data || []).length,
        pengeluaran_laci: peng_laci, pengeluaran_rekening: peng_rek,
        wa_text: `*TUTUP KAS - Shift #${sh.id}*\nKasir: ${u.username}\nSeharusnya: Rp${seharusnya.toLocaleString("id-ID")}\nFisik: Rp${fisik.toLocaleString("id-ID")}\nSelisih: Rp${selisih.toLocaleString("id-ID")}\nSetoran: Rp${(fisik - ditinggal).toLocaleString("id-ID")}`,
      });
    }

    if (path === "/api/self-orders" && method === "GET") {
      const u = await requireRole(req, "staff");
      if (u instanceof Response) return u;
      const { data } = await db.from("self_orders").select("*").order("created_at", { ascending: false }).limit(100);
      return json({ orders: (data || []).map((o) => ({ ...o, items: o.items_json ? JSON.parse(o.items_json) : [] })) });
    }
    const ordActMatch = path.match(/^\/api\/self-orders\/(\d+)\/(approve|reject)$/);
    if (ordActMatch && method === "POST") {
      const u = await requireRole(req, "staff");
      if (u instanceof Response) return u;
      const oid = Number(ordActMatch[1]);
      const { data: o } = await db.from("self_orders").select("*").eq("id", oid).eq("status", "pending").maybeSingle();
      if (!o) return err(404, "not_found", "Order pending tidak ditemukan.");
      if (ordActMatch[2] === "reject") {
        const { data: upd } = await db.from("self_orders").update({ status: "rejected", approved_by: `manual:${u.username}`, resolved_at: nowIso() }).eq("id", oid).select().single();
        return json({ order: upd });
      }
      if (o.order_type === "fnb") {
        const items = o.items_json ? JSON.parse(o.items_json) : [];
        const { data: sale } = await db.from("pos_sales").insert({ pay_method: o.pay_method === "qris_unik" ? "qris" : o.pay_method, seat: o.pc_name, note: o.order_code, total: o.base_amount, cashier: u.username }).select().single();
        if (sale && items.length) await db.from("pos_sale_items").insert(items.map((i: Record<string, unknown>) => ({ sale_id: sale.id, product_id: i.product_id, nama: i.nama, harga: i.harga, qty: i.qty, subtotal: i.subtotal })));
      } else if (o.pc_id) {
        const { data: pc } = await db.from("pcs").select("*").eq("id", o.pc_id).maybeSingle();
        if (pc) {
          const curExp = pc.session_expires_at ? new Date(pc.session_expires_at).getTime() : 0;
          const baseMs = pc.status === "in_use" && curExp > Date.now() ? curExp : Date.now();
          await db.from("pcs").update({ status: "in_use", session_started_at: pc.status === "in_use" && curExp > Date.now() ? pc.session_started_at : nowIso(), session_expires_at: new Date(baseMs + o.minutes * 60_000).toISOString(), session_cashier: u.username, session_minutes: (pc.session_minutes || 0) + o.minutes }).eq("id", pc.id);
          await db.from("transactions").insert({ pc_id: pc.id, pc_name: pc.name, kind: "sale", tier: "Order", duration_minutes: o.minutes, amount_paid: o.base_amount, pay_method: o.pay_method === "qris_unik" ? "qris" : o.pay_method, cashier: u.username, note: o.order_code, member_id: o.member_id });
        }
      }
      const { data: done } = await db.from("self_orders").update({ status: "approved", approved_by: `manual:${u.username}`, resolved_at: nowIso() }).eq("id", oid).select().single();
      return json({ order: done });
    }

    if (path === "/api/expenses" && method === "GET") {
      const u = await requireRole(req, "staff");
      if (u instanceof Response) return u;
      const { data } = await db.from("expenses").select("*").order("created_at", { ascending: false }).limit(50);
      return json({ expenses: data || [] });
    }
    if (path === "/api/expenses" && method === "POST") {
      const u = await requireRole(req, "staff");
      if (u instanceof Response) return u;
      const body = await readBody(req);
      const { data: sh } = await db.from("shifts").select("id").eq("status", "buka").order("id", { ascending: false }).limit(1).maybeSingle();
      const { data } = await db.from("expenses").insert({ shift_id: sh?.id || null, kategori: String(body.kategori || "operasional"), jumlah: Number(body.jumlah) || 0, keterangan: body.keterangan ? String(body.keterangan) : null, sumber: String(body.sumber || "laci"), created_by: u.username }).select().single();
      return json({ expense: data }, 201);
    }

    if (path === "/api/transactions" && method === "GET") {
      const u = await requireRole(req, "staff");
      if (u instanceof Response) return u;
      const { data } = await db.from("transactions").select("*").order("sold_at", { ascending: false }).limit(200);
      return json({ items: data || [], total: (data || []).length });
    }
    if (path === "/api/notifications" && method === "GET") {
      const u = await requireRole(req, "staff");
      if (u instanceof Response) return u;
      const { data } = await db.from("notifications").select("*").order("created_at", { ascending: false }).limit(40);
      return json({ notifications: data || [], unread: (data || []).filter((n) => !n.is_read).length });
    }
    if (path === "/api/notifications/read-all" && method === "POST") {
      const u = await requireRole(req, "staff");
      if (u instanceof Response) return u;
      await db.from("notifications").update({ is_read: true }).eq("is_read", false);
      return json({ status: "ok" });
    }

    if (path === "/api/settings" && method === "GET") {
      const u = await requireRole(req, "staff");
      if (u instanceof Response) return u;
      const [b, sRows] = await Promise.all([getBranding(), db.from("app_settings").select("*")]);
      const out: Record<string, unknown> = { ...b };
      for (const row of sRows.data || []) {
        if (row.key === "portal_jwt_secret") continue;
        let val: unknown;
        try { val = JSON.parse(row.value_json); } catch { val = row.value_json; }
        out[row.key] = SENSITIVE_SETTING_KEYS.has(row.key) && !OWNER_ROLES.has(String(u.role)) && val ? "********" : val;
      }
      return json({ settings: out });
    }
    if (path === "/api/settings" && method === "PUT") {
      const u = await requireRole(req, "owner");
      if (u instanceof Response) return u;
      const body = await readBody(req);
      for (const [k, v] of Object.entries(body)) {
        if (k === "portal_jwt_secret" || (SENSITIVE_SETTING_KEYS.has(k) && v === "********")) continue;
        await setSetting(k, v);
      }
      return json({ status: "ok" });
    }

    // ---------- Owner Studio ----------
    if (path === "/api/platform/branding" && method === "PUT") {
      const u = await requireRole(req, "owner");
      if (u instanceof Response) return u;
      const body = await readBody(req);
      const bUpdates: Record<string, unknown> = { updated_at: nowIso() };
      for (const k of ["cafe_name", "tagline", "cafe_address", "cafe_phone", "logo_url", "primary_color", "accent_color", "qris_merchant_name", "qris_nmid", "qris_static_payload", "public_url", "running_text"]) {
        if (body[k] !== undefined && body[k] !== null) bUpdates[k] = body[k];
      }
      if (Object.keys(bUpdates).length > 1) await db.from("app_branding").update(bUpdates).eq("id", 1);
      if (body.fonnte_enabled !== undefined) await setSetting("fonnte_enabled", Boolean(body.fonnte_enabled));
      if (typeof body.fonnte_token === "string" && body.fonnte_token !== "********") await setSetting("fonnte_token", body.fonnte_token.trim());
      return json(await getBranding());
    }
    if (path === "/api/platform/logo" && method === "POST") {
      const u = await requireRole(req, "owner");
      if (u instanceof Response) return u;
      const dataUrl = String((await readBody(req)).data_url || "").trim();
      if (!dataUrl.startsWith("data:image/") || dataUrl.length > 1_500_000) return err(422, "invalid_image", "Gambar harus PNG/JPG/WebP < 1 MB.");
      await db.from("app_branding").update({ logo_url: dataUrl, updated_at: nowIso() }).eq("id", 1);
      return json({ logo_url: dataUrl });
    }
    if (path === "/api/platform/fonnte/status" && method === "GET") {
      const u = await requireRole(req, "owner");
      if (u instanceof Response) return u;
      return json({ enabled: Boolean(await getSetting("fonnte_enabled", false)), configured: Boolean(String((await getSetting("fonnte_token", "")) || "").trim()) });
    }
    if (path === "/api/platform/fonnte/test" && method === "POST") {
      const u = await requireRole(req, "owner");
      if (u instanceof Response) return u;
      const body = await readBody(req);
      const b = await getBranding();
      return json(await sendFonnte(String(body.whatsapp || ""), String(body.message || `Test pesan WhatsApp dari *${b.cafe_name}* via Fonnte!`), true));
    }

    if (path === "/api/platform/branches" && method === "GET") {
      const u = await requireRole(req, "staff");
      if (u instanceof Response) return u;
      const { data } = await db.from("branches").select("*").order("id");
      return json({ branches: data || [] });
    }
    if (path === "/api/platform/branches" && method === "POST") {
      const u = await requireRole(req, "owner");
      if (u instanceof Response) return u;
      const body = await readBody(req);
      const { data, error } = await db.from("branches").insert({
        owner_id: u.id, kode: String(body.kode || "").trim().toUpperCase(),
        nama: String(body.nama || "").trim(), alamat: body.alamat || null,
        whatsapp: body.whatsapp ? normalizeWhatsapp(String(body.whatsapp)) : null,
      }).select().single();
      if (error) return err(409, "branch_exists", error.message);
      return json({ branch: data }, 201);
    }
    const brMatch = path.match(/^\/api\/platform\/branches\/(\d+)$/);
    if (brMatch && method === "PATCH") {
      const u = await requireRole(req, "owner");
      if (u instanceof Response) return u;
      const { data } = await db.from("branches").update(await readBody(req)).eq("id", Number(brMatch[1])).select().single();
      return json({ branch: data });
    }
    if (brMatch && method === "DELETE") {
      const u = await requireRole(req, "owner");
      if (u instanceof Response) return u;
      await db.from("branches").delete().eq("id", Number(brMatch[1]));
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    if (path === "/api/platform/staff" && method === "GET") {
      const u = await requireRole(req, "owner");
      if (u instanceof Response) return u;
      let q = db.from("users").select("*").not("role", "in", "(developer,member)").order("id");
      if (u.role !== "developer") q = q.neq("role", "owner");
      const { data } = await q;
      return json({ staff: (data || []).map(userDict) });
    }
    if (path === "/api/platform/staff" && method === "POST") {
      const u = await requireRole(req, "owner");
      if (u instanceof Response) return u;
      const body = await readBody(req);
      const role = ["cashier", "supervisor", "teknisi"].includes(String(body.role)) ? String(body.role) : "cashier";
      const { data, error } = await db.from("users").insert({
        username: String(body.username || "").trim(),
        full_name: body.full_name || null, role,
        whatsapp: body.whatsapp ? normalizeWhatsapp(String(body.whatsapp)) : null,
        branch_id: body.branch_id ? Number(body.branch_id) : null,
        owner_id: u.id, password_hash: await hashPassword(String(body.password || "")), is_active: true,
      }).select().single();
      if (error) return err(409, "username_taken", error.message);
      return json({ staff: userDict(data) }, 201);
    }
    const staffMatch = path.match(/^\/api\/platform\/staff\/(\d+)$/);
    if (staffMatch && method === "PATCH") {
      const u = await requireRole(req, "owner");
      if (u instanceof Response) return u;
      const body = await readBody(req);
      const upd: Record<string, unknown> = {};
      for (const k of ["full_name", "role", "branch_id", "is_active"]) if (body[k] !== undefined) upd[k] = body[k];
      if (body.new_password) upd.password_hash = await hashPassword(String(body.new_password));
      const { data } = await db.from("users").update(upd).eq("id", Number(staffMatch[1])).select().single();
      return json({ staff: userDict(data) });
    }

    if (path === "/api/platform/cashier-report" && method === "GET") {
      const u = await requireRole(req, "owner");
      if (u instanceof Response) return u;
      const fd = url.searchParams.get("from_date");
      const td = url.searchParams.get("to_date");
      let txQ = db.from("transactions").select("*");
      let posQ = db.from("pos_sales").select("*");
      let expQ = db.from("expenses").select("*");
      let shQ = db.from("shifts").select("*");
      if (fd) {
        const s = `${fd}T00:00:00Z`;
        txQ = txQ.gte("sold_at", s); posQ = posQ.gte("sold_at", s); expQ = expQ.gte("created_at", s); shQ = shQ.gte("opened_at", s);
      }
      if (td) {
        const e = `${td}T23:59:59Z`;
        txQ = txQ.lte("sold_at", e); posQ = posQ.lte("sold_at", e); expQ = expQ.lte("created_at", e); shQ = shQ.lte("opened_at", e);
      }
      const [txs, sales, exps, shifts] = await Promise.all([txQ, posQ, expQ, shQ]);
      const map = new Map<string, Record<string, number | string>>();
      const bucket = (name: string | null) => {
        const k = (name || "system").trim() || "system";
        if (!map.has(k)) {
          map.set(k, { cashier: k, sewa_count: 0, sewa_total: 0, fnb_count: 0, fnb_total: 0, tunai: 0, qris: 0, transfer: 0, saldo: 0, pengeluaran: 0, void_count: 0, shift_count: 0, selisih_total: 0, risk_score: 0, grand_total: 0 });
        }
        return map.get(k)!;
      };
      for (const t of txs.data || []) {
        const b = bucket(t.cashier);
        if (t.is_void) { (b.void_count as number)++; continue; }
        (b.sewa_count as number)++;
        b.sewa_total = (b.sewa_total as number) + (t.amount_paid || 0);
        if (["tunai", "qris", "transfer", "saldo"].includes(t.pay_method)) b[t.pay_method] = (b[t.pay_method] as number) + (t.amount_paid || 0);
        b.grand_total = (b.sewa_total as number) + (b.fnb_total as number);
      }
      for (const s of sales.data || []) {
        const b = bucket(s.cashier);
        (b.fnb_count as number)++;
        b.fnb_total = (b.fnb_total as number) + (s.total || 0);
        if (["tunai", "qris", "transfer", "saldo"].includes(s.pay_method)) b[s.pay_method] = (b[s.pay_method] as number) + (s.total || 0);
        b.grand_total = (b.sewa_total as number) + (b.fnb_total as number);
      }
      for (const e of exps.data || []) if (e.status === "aktif") bucket(e.created_by).pengeluaran = (bucket(e.created_by).pengeluaran as number) + (e.jumlah || 0);
      for (const sh of shifts.data || []) if (sh.closed_by) { const b = bucket(sh.closed_by); (b.shift_count as number)++; b.selisih_total = (b.selisih_total as number) + (sh.selisih || 0); }
      const rows = Array.from(map.values()).sort((a, b) => Number(b.grand_total) - Number(a.grand_total));
      return json({
        cashiers: rows,
        totals: {
          sewa_total: rows.reduce((a, r) => a + Number(r.sewa_total), 0),
          fnb_total: rows.reduce((a, r) => a + Number(r.fnb_total), 0),
          grand_total: rows.reduce((a, r) => a + Number(r.grand_total), 0),
          pengeluaran: rows.reduce((a, r) => a + Number(r.pengeluaran), 0),
        },
      });
    }

    // ---------- Master Developer Panel ----------
    if (path === "/api/developer/owners" && method === "GET") {
      const u = await requireRole(req, "developer");
      if (u instanceof Response) return u;
      const [owRes, allU, allB] = await Promise.all([
        db.from("users").select("*").in("role", ["owner", "admin"]).order("id"),
        db.from("users").select("owner_id"),
        db.from("branches").select("owner_id"),
      ]);
      const owners = (owRes.data || []).map((o) => ({
        ...userDict(o),
        cashier_count: (allU.data || []).filter((x) => x.owner_id === o.id).length,
        branch_count: (allB.data || []).filter((x) => x.owner_id === o.id).length,
      }));
      return json({ owners });
    }
    if (path === "/api/developer/owners" && method === "POST") {
      const u = await requireRole(req, "developer");
      if (u instanceof Response) return u;
      const body = await readBody(req);
      const { data, error } = await db.from("users").insert({
        username: String(body.username || "").trim(),
        full_name: body.full_name || null, role: "owner",
        brand_name: body.brand_name || null, brand_logo_url: body.brand_logo_url || null,
        whatsapp: body.whatsapp ? normalizeWhatsapp(String(body.whatsapp)) : null,
        password_hash: await hashPassword(String(body.password || "")), is_active: true,
      }).select().single();
      if (error) return err(409, "username_taken", error.message);
      if (body.brand_name) await db.from("app_branding").update({ cafe_name: String(body.brand_name) }).eq("id", 1);
      return json({ owner: userDict(data) }, 201);
    }
    const devOwnMatch = path.match(/^\/api\/developer\/owners\/(\d+)$/);
    if (devOwnMatch && method === "PATCH") {
      const u = await requireRole(req, "developer");
      if (u instanceof Response) return u;
      const body = await readBody(req);
      const upd: Record<string, unknown> = {};
      for (const k of ["full_name", "brand_name", "brand_logo_url", "is_active"]) if (body[k] !== undefined) upd[k] = body[k];
      if (body.new_password) upd.password_hash = await hashPassword(String(body.new_password));
      const { data } = await db.from("users").update(upd).eq("id", Number(devOwnMatch[1])).select().single();
      return json({ owner: userDict(data) });
    }
    if (path === "/api/developer/system" && method === "GET") {
      const u = await requireRole(req, "developer");
      if (u instanceof Response) return u;
      const [ow, st, mb, br, un, ord] = await Promise.all([
        db.from("users").select("id", { count: "exact", head: true }).in("role", ["owner", "admin"]),
        db.from("users").select("id", { count: "exact", head: true }).in("role", ["cashier", "supervisor", "teknisi"]),
        db.from("members").select("id", { count: "exact", head: true }),
        db.from("branches").select("id", { count: "exact", head: true }),
        db.from("pcs").select("id", { count: "exact", head: true }),
        db.from("self_orders").select("id", { count: "exact", head: true }).eq("status", "pending"),
      ]);
      const tok = String((await getSetting("fonnte_token", "")) || "").trim();
      return json({ owners: ow.count || 0, staff: st.count || 0, members: mb.count || 0, branches: br.count || 0, units: un.count || 0, pending_orders: ord.count || 0, fonnte_configured: Boolean(tok) });
    }

    // Minimal stubs for secondary tabs so Vercel never 404s
    if (path === "/api/vouchers" && method === "GET") {
      const u = await requireRole(req, "staff"); if (u instanceof Response) return u;
      return json({ vouchers: (await db.from("vouchers").select("*")).data || [] });
    }
    if (path === "/api/accessories" && method === "GET") {
      const u = await requireRole(req, "staff"); if (u instanceof Response) return u;
      return json({ accessories: [] });
    }
    if (path === "/api/bookings" && method === "GET") {
      const u = await requireRole(req, "staff"); if (u instanceof Response) return u;
      return json({ bookings: (await db.from("bookings").select("*").order("created_at", { ascending: false })).data || [] });
    }
    if (path === "/api/queue" && method === "GET") {
      const u = await requireRole(req, "staff"); if (u instanceof Response) return u;
      return json({ queue: (await db.from("lounge_queues").select("*").order("created_at")).data || [] });
    }
    if (path === "/api/tournaments" && method === "GET") {
      const u = await requireRole(req, "staff"); if (u instanceof Response) return u;
      return json({ tournaments: (await db.from("tournaments").select("*")).data || [] });
    }
    if (path === "/api/reports/daily" && method === "GET") {
      const u = await requireRole(req, "staff"); if (u instanceof Response) return u;
      const t = await getTodaySummary();
      return json({ date: nowIso().slice(0, 10), ...t, grand_total: t.total_amount, by_tier: [], by_pc: [], by_hour: Array(24).fill(0), timezone: "Asia/Jakarta" });
    }
    if (path === "/api/reports/series" && method === "GET") {
      const u = await requireRole(req, "staff"); if (u instanceof Response) return u;
      return json({ days: [], total: 0 });
    }
    if (path === "/api/network/info" && method === "GET") {
      const u = await requireRole(req, "staff"); if (u instanceof Response) return u;
      const b = await getBranding();
      const pub = String(b.public_url || "https://premiumgaming.vercel.app").replace(/\/+$/, "");
      return json({ dashboard_url: pub, billboard_url: `${pub}/billboard`, booking_url: `${pub}/booking`, tv_kiosk_url: `${pub}/tv` });
    }

    return err(404, "not_found", `Endpoint ${method} ${path} belum tersedia di cloud API.`);
  } catch (e) {
    console.error("portal-api error:", e);
    return err(500, "internal_error", String(e));
  }
});
