// Supabase Edge Function: auth-api (v1.3.0 - race-free CORS, escaped email HTML, Google rate limit, _shared helpers)
import { createClient } from "jsr:@supabase/supabase-js@2";
import { corsFor, withCors } from "../_shared/cors.ts";
import { b64uDec, enc, fetchWithTimeout, getApiPath, getClientIp, nowIso, randHex, rBody, toHex, tsEq } from "../_shared/http.ts";
import { normWa } from "../_shared/money.ts";

const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
  auth: { persistSession: false, autoRefreshToken: false },
});

const CORS: Record<string, string> = corsFor();
const escHtml = (v: unknown): string =>
  String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c] || c));
async function piiDec(val?: unknown): Promise<string | null> {
  if (val == null || val === "") return null;
  const s = String(val);
  if (!s.startsWith("enc:v1:")) return s;
  const { data } = await db.rpc("pii_dec", { p_cipher: s });
  return data == null ? null : String(data);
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
const OWNER_ROLES = new Set(["developer", "owner", "admin"]);
const PBKDF2_ITERS = 120_000;
const B32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { ...CORS, "Content-Type": "application/json; charset=utf-8" } });
const err = (status: number, code: string, detail: string) => json({ code, detail }, status);
const fromHex = (h: string) => Uint8Array.from({ length: h.length / 2 }, (_, i) => parseInt(h.slice(i * 2, i * 2 + 2), 16));
const b64uEnc = (b: Uint8Array) => btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const randOtp = () => { const b = new Uint32Array(1); crypto.getRandomValues(b); return String(100000 + (b[0] % 900000)); };
const validEmail = (e?: string | null) => !!e && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e.trim());

async function sha256Hex(s: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", enc.encode(s));
  return toHex(new Uint8Array(buf));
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

// RFC 6238 TOTP (Google Authenticator / Authy)
function base32Encode(bytes: Uint8Array): string {
  let out = "", bits = 0, val = 0;
  for (const b of bytes) {
    val = (val << 8) | b; bits += 8;
    while (bits >= 5) { out += B32[(val >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += B32[(val << (5 - bits)) & 31];
  return out;
}
function base32Decode(s: string): Uint8Array<ArrayBuffer> {
  const clean = s.toUpperCase().replace(/[^A-Z2-7]/g, "");
  let bits = 0, val = 0; const out: number[] = [];
  for (const ch of clean) {
    val = (val << 5) | B32.indexOf(ch); bits += 5;
    if (bits >= 8) { out.push((val >>> (bits - 8)) & 255); bits -= 8; }
  }
  const buf = new ArrayBuffer(out.length);
  const view = new Uint8Array(buf);
  for (let i = 0; i < out.length; i++) view[i] = out[i];
  return view;
}
async function totpCode(secret: string, stepOffset = 0): Promise<string> {
  const key = await crypto.subtle.importKey("raw", base32Decode(secret), { name: "HMAC", hash: "SHA-1" }, false, ["sign"]);
  const counter = Math.floor(Date.now() / 1000 / 30) + stepOffset;
  const buf = new ArrayBuffer(8);
  new DataView(buf).setUint32(4, counter, false);
  const h = new Uint8Array(await crypto.subtle.sign("HMAC", key, buf));
  const off = h[h.length - 1] & 0x0f;
  const num = (((h[off] & 0x7f) << 24) | ((h[off + 1] & 0xff) << 16) | ((h[off + 2] & 0xff) << 8) | (h[off + 3] & 0xff)) % 1_000_000;
  return String(num).padStart(6, "0");
}
async function verifyTotp(secret: string, code: string): Promise<boolean> {
  const c = String(code || "").trim();
  if (!/^\d{6}$/.test(c)) return false;
  for (const off of [-1, 0, 1]) if (tsEq(await totpCode(secret, off), c)) return true;
  return false;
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
async function signJwt(u: Record<string, unknown>, ttl = 43200, purpose = "auth") {
  const sec = await jwtSecret(), now = Math.floor(Date.now() / 1000);
  const h = b64uEnc(enc.encode(JSON.stringify({ alg: "HS256", typ: "JWT" })));
  const p = b64uEnc(enc.encode(JSON.stringify({ sub: String(u.id), username: u.username, role: u.role, purpose, iat: now, exp: now + ttl, iss: "premium-gaming-supabase" })));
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
const getPath = (u: URL) => getApiPath(u, "auth-api");
const uDict = (u: Record<string, unknown>) => ({
  id: u.id, username: u.username, full_name: u.full_name, role: u.role,
  whatsapp: u.whatsapp, email: u.email, email_verified: Boolean(u.email_verified),
  google_linked: Boolean(u.google_sub), twofa_enabled: Boolean(u.twofa_enabled),
  twofa_method: String(u.twofa_method || "none"), owner_id: u.owner_id,
  branch_id: u.branch_id, member_id: u.member_id, is_active: u.is_active,
});
async function curUser(req: Request) {
  const a = req.headers.get("authorization") || "";
  if (!a.toLowerCase().startsWith("bearer ")) return null;
  const pl = await verifyJwt(a.slice(7).trim()); if (!pl?.sub || pl.purpose === "2fa_pending") return null;
  const { data: u } = await db.from("users").select("*").eq("id", Number(pl.sub)).maybeSingle();
  if (!u || !u.is_active) return null;
  if (u.owner_id) {
    const { data: o } = await db.from("users").select("is_active").eq("id", u.owner_id).maybeSingle();
    if (o && !o.is_active) return null;
  }
  return await decUser(u);
}

async function sendWaHub(target: string, templateSlug: string, vars: Record<string, unknown>, fallbackMsg: string) {
  const wa = normWa(target); if (!wa) return { ok: false, skipped: true, reason: "invalid_whatsapp" };
  const supaUrl = Deno.env.get("SUPABASE_URL") || "";
  const srk = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
  if (supaUrl && srk) {
    try {
      const r = await fetchWithTimeout(`${supaUrl}/functions/v1/wa-api/api/wa/send`, {
        method: "POST",
        headers: { Authorization: `Bearer ${srk}`, "Content-Type": "application/json" },
        body: JSON.stringify({ receiver: wa, template_slug: templateSlug, vars }),
      }, 9000);
      if (r.ok) {
        const d = await r.json().catch(() => ({}));
        if (d.ok || d.reason) return d;
      }
    } catch { /* fall through to direct fonnte */ }
  }
  const tok = String(Deno.env.get("FONNTE_DEVICE_TOKEN") || (await getSet("fonnte_token", "")) || "").trim();
  if (!tok) return { ok: false, skipped: true, reason: "wa_provider_not_ready" };
  try {
    const r = await fetchWithTimeout("https://api.fonnte.com/send", { method: "POST", headers: { Authorization: tok, "Content-Type": "application/json" }, body: JSON.stringify({ target: wa, message: fallbackMsg, countryCode: "62" }) }, 9000);
    const b = await r.json().catch(() => ({}));
    return { ok: r.ok && b.status !== false, response: b };
  } catch (e) { return { ok: false, reason: String(e) }; }
}
async function sendWaOtp(target: string, code: string, purposeText: string, fallbackMsg: string, nama = "Player", username = "") {
  return sendWaHub(target, "otp_2fa", { code, tujuan: purposeText, nama, username: username || nama }, fallbackMsg);
}

// Free email delivery via Brevo (300/day free) or Resend (100/day, 3,000/mo free)
async function sendEmail(to: string, subject: string, html: string) {
  const resendKey = String((await getSet("resend_api_key", "")) || Deno.env.get("RESEND_API_KEY") || "").trim();
  const brevoKey = String((await getSet("brevo_api_key", "")) || Deno.env.get("BREVO_API_KEY") || "").trim();
  const fromEmail = String((await getSet("email_from", "")) || "onboarding@resend.dev").trim();
  const fromName = "Premium Gaming";
  if (brevoKey) {
    const r = await fetchWithTimeout("https://api.brevo.com/v3/smtp/email", {
      method: "POST",
      headers: { "api-key": brevoKey, "Content-Type": "application/json" },
      body: JSON.stringify({ sender: { name: fromName, email: fromEmail }, to: [{ email: to }], subject, htmlContent: html }),
    }, 9000);
    const b = await r.json().catch(() => ({}));
    return { ok: r.ok, provider: "brevo", response: b };
  }
  if (resendKey) {
    const r = await fetchWithTimeout("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${resendKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({ from: `${fromName} <${fromEmail}>`, to: [to], subject, html }),
    }, 9000);
    const b = await r.json().catch(() => ({}));
    return { ok: r.ok, provider: "resend", response: b };
  }
  return { ok: false, skipped: true, reason: "email_provider_not_configured" };
}

function renderOtpEmailHtml(cafeName: string, username: string, code: string, purposeLabel: string): string {
  const cName = escHtml(cafeName), uName = escHtml(username), otp = escHtml(code), purp = escHtml(purposeLabel);
  return `<!doctype html><html lang="id"><body style="margin:0;padding:24px;background:#09090d;font-family:Arial,sans-serif;color:#ededf2;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:480px;margin:0 auto;background:#111117;border:1px solid #242432;border-radius:14px;overflow:hidden;">
    <tr><td style="padding:20px 24px;border-bottom:1px solid #242432;background:#171721;"><div style="font-size:18px;font-weight:700;color:#0ea5e9;">${cName}</div><div style="font-size:12px;color:#9898aa;">Verifikasi Keamanan Akun (2FA)</div></td></tr>
    <tr><td style="padding:24px;text-align:center;">
      <div style="font-size:14px;margin-bottom:14px;">Halo <b>${uName}</b>, gunakan kode berikut untuk ${purp}:</div>
      <div style="display:inline-block;padding:14px 28px;background:#09090d;border:1px solid #0ea5e9;border-radius:10px;font-family:monospace;font-size:32px;font-weight:700;letter-spacing:8px;color:#0ea5e9;">${otp}</div>
      <p style="font-size:12.5px;color:#9898aa;margin:18px 0 0;">Berlaku <b>10 menit</b>. Jangan bagikan kode ini kepada siapa pun.</p>
    </td></tr>
    <tr><td style="padding:12px 24px;border-top:1px solid #242432;font-size:11px;color:#6e6e82;text-align:center;">${cName} · ArenaOS</td></tr>
  </table></body></html>`;
}
function renderInvoiceEmailHtml(opts: { cafeName: string; customerName: string; invoiceNo: string; unitName: string; detail: string; payMethod: string; soldAt: string; totalRp: string; invoiceUrl: string }): string {
  const safeUrl = /^https?:\/\//i.test(opts.invoiceUrl) ? escHtml(opts.invoiceUrl) : "https://premiumgaming.vercel.app";
  const cName = escHtml(opts.cafeName);
  return `<!doctype html><html lang="id"><body style="margin:0;padding:24px;background:#09090d;font-family:Arial,sans-serif;color:#ededf2;">
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:520px;margin:0 auto;background:#111117;border:1px solid #242432;border-radius:14px;overflow:hidden;">
    <tr><td style="padding:20px 24px;border-bottom:1px solid #242432;background:#171721;"><div style="font-size:18px;font-weight:700;color:#0ea5e9;">${cName}</div><div style="font-size:12px;color:#9898aa;">Struk Digital / Invoice Resmi</div></td></tr>
    <tr><td style="padding:22px 24px;">
      <div style="font-size:14px;margin-bottom:12px;">Halo <b>${escHtml(opts.customerName)}</b>, terima kasih telah bermain di ${cName}.</div>
      <table width="100%" cellspacing="0" cellpadding="6" style="font-size:13px;background:#09090d;border:1px solid #242432;border-radius:10px;margin-bottom:16px;">
        <tr><td style="color:#9898aa;">No. Struk</td><td align="right" style="font-weight:600;">${escHtml(opts.invoiceNo)}</td></tr>
        <tr><td style="color:#9898aa;">Unit / Meja</td><td align="right">${escHtml(opts.unitName)}</td></tr>
        <tr><td style="color:#9898aa;">Detail</td><td align="right">${escHtml(opts.detail)}</td></tr>
        <tr><td style="color:#9898aa;">Metode Bayar</td><td align="right">${escHtml(opts.payMethod)}</td></tr>
        <tr><td style="color:#9898aa;">Waktu</td><td align="right">${escHtml(opts.soldAt)}</td></tr>
        <tr><td style="border-top:1px solid #242432;padding-top:10px;font-weight:700;">Total</td><td align="right" style="border-top:1px solid #242432;padding-top:10px;font-size:18px;font-weight:700;color:#22c55e;">${escHtml(opts.totalRp)}</td></tr>
      </table>
      <div style="text-align:center;margin:18px 0 8px;"><a href="${safeUrl}" style="display:inline-block;padding:12px 22px;background:#0ea5e9;color:#04121d;text-decoration:none;border-radius:8px;font-weight:700;font-size:14px;">Unduh Struk Digital</a></div>
      <div style="font-size:11px;color:#6e6e82;text-align:center;">Link: <a href="${safeUrl}" style="color:#0ea5e9;word-break:break-all;">${safeUrl}</a></div>
    </td></tr>
    <tr><td style="padding:12px 24px;border-top:1px solid #242432;font-size:11px;color:#6e6e82;text-align:center;">${cName} · ArenaOS</td></tr>
  </table></body></html>`;
}

async function createOtp(userId: number, channel: "whatsapp" | "email" | "login_2fa", purpose: string) {
  const code = randOtp();
  const codeHash = await sha256Hex(`${userId}:${code}`);
  const exp = new Date(Date.now() + 10 * 60_000).toISOString();
  await db.from("auth_otps").insert({ user_id: userId, channel, purpose, code_hash: codeHash, expires_at: exp });
  return code;
}
async function verifyOtp(userId: number, code: string, purpose?: string): Promise<boolean> {
  const c = String(code || "").trim();
  if (!/^\d{6}$/.test(c)) return false;
  let q = db.from("auth_otps").select("*").eq("user_id", userId).is("used_at", null).gte("expires_at", nowIso()).order("created_at", { ascending: false }).limit(5);
  if (purpose) q = q.eq("purpose", purpose);
  const { data: rows } = await q;
  const h = await sha256Hex(`${userId}:${c}`);
  for (const row of rows || []) {
    if ((row.attempts || 0) >= 5) continue;
    if (tsEq(row.code_hash, h)) {
      await db.from("auth_otps").update({ used_at: nowIso() }).eq("id", row.id);
      return true;
    }
    await db.from("auth_otps").update({ attempts: (row.attempts || 0) + 1 }).eq("id", row.id);
  }
  return false;
}

Deno.serve(async (req: Request) => {
  const reqCors = corsFor(req);
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: reqCors });
  const handle = async (): Promise<Response> => {
  const url = new URL(req.url), path = getPath(url), method = req.method;
  const ip = getClientIp(req);
  try {
    if (path === "/api/health" && method === "GET") return json({ status: "ok", backend: "auth-api", version: "1.3.0" });

    // Public auth config (Google Client ID + whether email provider is ready)
    if (path === "/api/auth/providers" && method === "GET") {
      const gcid = String((await getSet("google_client_id", "")) || "").trim();
      const emailReady = Boolean(String((await getSet("brevo_api_key", "")) || (await getSet("resend_api_key", "")) || "").trim());
      const waReady = Boolean(String(Deno.env.get("FONNTE_DEVICE_TOKEN") || (await getSet("fonnte_token", "")) || "").trim());
      return json({ google_enabled: Boolean(gcid), google_client_id: gcid || null, email_enabled: emailReady, whatsapp_enabled: waReady });
    }

    // Enhanced Login with 2FA challenge support + brute-force rate limit (IP & identifier)
    if (path === "/api/auth/login-v2" && method === "POST") {
      const ipLim = await checkRate(`login:ip:${ip}`, 10, 900);
      if (ipLim) return ipLim;
      const b = await rBody(req), ident = String(b.username || "").trim(), pw = String(b.password || "");
      if (!ident || !pw) return err(401, "invalid_credentials", "Masukkan username/email/WA dan password.");
      const idLim = await checkRate(`login:id:${ident.toLowerCase().slice(0, 64)}`, 8, 900);
      if (idLim) return idLim;
      const wa = normWa(ident);
      let user = (await db.from("users").select("*").ilike("username", ident).maybeSingle()).data;
      if (!user && ident.includes("@")) {
        const emH = await piiHash(ident.toLowerCase());
        if (emH) user = (await db.from("users").select("*").eq("email_hash", emH).maybeSingle()).data;
      }
      if (!user && wa) {
        const waH = await piiHash(wa);
        if (waH) user = (await db.from("users").select("*").eq("whatsapp_hash", waH).maybeSingle()).data;
      }
      if (!user && ident.toUpperCase().startsWith("MBR-")) {
        const mbr = (await db.from("members").select("id").ilike("kode", ident).maybeSingle()).data;
        if (mbr) user = (await db.from("users").select("*").eq("member_id", mbr.id).maybeSingle()).data;
      }
      if (!user || !user.is_active || !(await verifyPw(pw, String(user.password_hash)))) {
        return err(401, "wrong_credentials", "Username / email / WA atau password salah.");
      }
      user = await decUser(user);
      if (!user) return err(401, "wrong_credentials", "Username / email / WA atau password salah.");
      if (user.owner_id) {
        const ow = (await db.from("users").select("is_active").eq("id", user.owner_id).maybeSingle()).data;
        if (ow && !ow.is_active) return err(403, "owner_locked", "Akses pemilik rental ini sedang ditutup oleh developer.");
      }
      if (user.twofa_enabled) {
        const meth = String(user.twofa_method || "totp");
        const tempToken = await signJwt(user, 300, "2fa_pending");
        if (meth === "whatsapp" && user.whatsapp) {
          const code = await createOtp(user.id, "login_2fa", "login_2fa");
          await sendWaOtp(String(user.whatsapp), code, "login ke akun Anda", `Halo ${user.full_name || user.username} (@${user.username}),\nKode verifikasi login (2FA) Premium Gaming Anda: *${code}*\nBerlaku 10 menit. Jangan bagikan ke siapa pun.`, String(user.full_name || user.username), String(user.username || ""));
        } else if (meth === "email" && user.email) {
          const code = await createOtp(user.id, "login_2fa", "login_2fa");
          await sendEmail(String(user.email), "Kode Verifikasi Login (2FA) - Premium Gaming", renderOtpEmailHtml("Premium Gaming", String(user.full_name || user.username), code, "login ke akun Anda"));
        }
        return json({ requires_2fa: true, method: meth, temp_token: tempToken, masked_target: meth === "whatsapp" ? `***${String(user.whatsapp || "").slice(-4)}` : meth === "email" ? String(user.email || "").replace(/(^..).*(@.*)/, "$1***$2") : "Aplikasi Authenticator" });
      }
      await db.from("users").update({ last_login_at: nowIso() }).eq("id", user.id);
      return json({ access_token: await signJwt(user), token_type: "bearer", user: uDict(user) });
    }

    // Complete 2FA login step (rate limited against TOTP/OTP brute force)
    if (path === "/api/auth/2fa/verify-login" && method === "POST") {
      const ipLim = await checkRate(`2fa:ip:${ip}`, 12, 600);
      if (ipLim) return ipLim;
      const b = await rBody(req);
      const pl = await verifyJwt(String(b.temp_token || ""));
      if (!pl?.sub || pl.purpose !== "2fa_pending") return err(401, "invalid_2fa_session", "Sesi verifikasi 2FA berakhir, silakan login ulang.");
      const uLim = await checkRate(`2fa:u:${pl.sub}`, 6, 600);
      if (uLim) return uLim;
      const { data: userRaw } = await db.from("users").select("*").eq("id", Number(pl.sub)).maybeSingle();
      if (!userRaw || !userRaw.is_active) return err(401, "unauthorized", "Akun tidak ditemukan.");
      const user = await decUser(userRaw);
      if (!user) return err(401, "unauthorized", "Akun tidak ditemukan.");
      const code = String(b.code || "").trim();
      const meth = String(user.twofa_method || "totp");
      const ok = meth === "totp" && user.totp_secret ? await verifyTotp(String(user.totp_secret), code) : await verifyOtp(Number(user.id), code, "login_2fa");
      if (!ok) return err(401, "invalid_2fa_code", "Kode 2FA salah atau sudah kadaluarsa.");
      await db.from("users").update({ last_login_at: nowIso() }).eq("id", user.id);
      return json({ access_token: await signJwt(user), token_type: "bearer", user: uDict(user) });
    }

    // Google Sign-In / Sign-Up via verified Google ID token (rate limited)
    if (path === "/api/auth/google" && method === "POST") {
      const googIpLim = await checkRate(`goog:ip:${ip}`, 15, 60);
      if (googIpLim) return googIpLim;
      const b = await rBody(req);
      const idToken = String(b.credential || "").trim();
      const configuredCid = String((await getSet("google_client_id", "")) || "").trim();
      if (!configuredCid) return err(503, "google_not_configured", "Login Google belum diaktifkan (Google Client ID belum diisi owner/developer di Pengaturan).");
      if (!idToken) return err(422, "missing_token", "Token Google tidak ditemukan.");
      const gRes = await fetchWithTimeout(`https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(idToken)}`, {}, 8000);
      if (!gRes.ok) return err(401, "invalid_google_token", "Token Google tidak valid atau kadaluarsa.");
      const g = await gRes.json();
      if (g.aud !== configuredCid || String(g.email_verified) !== "true") {
        return err(401, "google_aud_mismatch", "Token Google tidak cocok dengan aplikasi ini atau email belum terverifikasi.");
      }
      const email = String(g.email || "").toLowerCase();
      const sub = String(g.sub || "");
      let user = (await db.from("users").select("*").eq("google_sub", sub).maybeSingle()).data;
      if (!user && email) {
        const emH = await piiHash(email);
        if (emH) user = (await db.from("users").select("*").eq("email_hash", emH).maybeSingle()).data;
      }
      if (user) {
        if (!user.google_sub || !user.email_verified) {
          await db.from("users").update({ google_sub: sub, email, email_verified: true, last_login_at: nowIso() }).eq("id", user.id);
          user = { ...user, google_sub: sub, email, email_verified: true };
        }
        user = await decUser(user);
        if (!user || !user.is_active) return err(403, "account_disabled", "Akun ini sedang dinonaktifkan.");
        if (user.owner_id) {
          const ow = (await db.from("users").select("is_active").eq("id", user.owner_id).maybeSingle()).data;
          if (ow && !ow.is_active) return err(403, "owner_locked", "Akses pemilik rental ini sedang ditutup oleh developer.");
        }
        if (user.twofa_enabled) {
          const meth = String(user.twofa_method || "totp");
          const tempToken = await signJwt(user, 300, "2fa_pending");
          if (meth === "whatsapp" && user.whatsapp) {
            const code = await createOtp(user.id, "login_2fa", "login_2fa");
            await sendWaOtp(String(user.whatsapp), code, "login ke akun Anda", `Halo ${user.full_name || user.username} (@${user.username}),\nKode verifikasi login (2FA) Premium Gaming: *${code}*\nBerlaku 10 menit.`, String(user.full_name || user.username), String(user.username || ""));
          } else if (meth === "email" && user.email) {
            const code = await createOtp(user.id, "login_2fa", "login_2fa");
            await sendEmail(String(user.email), "Kode Verifikasi Login (2FA) - Premium Gaming", renderOtpEmailHtml("Premium Gaming", String(user.full_name || user.username), code, "login ke akun Anda"));
          }
          return json({ requires_2fa: true, method: meth, temp_token: tempToken, masked_target: meth === "whatsapp" ? `***${String(user.whatsapp || "").slice(-4)}` : meth === "email" ? String(user.email || "").replace(/(^..).*(@.*)/, "$1***$2") : "Aplikasi Authenticator" });
        }
        await db.from("users").update({ last_login_at: nowIso() }).eq("id", user.id);
        return json({ access_token: await signJwt(user), token_type: "bearer", user: uDict(user) });
      }
      // New Google member signup: rate-limit + require valid phone number
      const gLim = await checkRate(`reg:ip:${ip}`, 3, 3600);
      if (gLim) return gLim;
      const wa = normWa(String(b.whatsapp || ""));
      if (!wa) return json({ needs_whatsapp: true, email, name: String(g.name || "") }, 200);
      const waLim = await checkRate(`reg:wa:${wa}`, 2, 86400);
      if (waLim) return waLim;
      const waHash = await piiHash(wa);
      if (waHash && (await db.from("users").select("id").eq("whatsapp_hash", waHash).maybeSingle()).data) {
        return err(409, "whatsapp_taken", "Nomor WhatsApp sudah terdaftar. Login pakai password lalu tautkan Google di Pengaturan Akun.");
      }
      const nama = String(g.name || email.split("@")[0]).trim().slice(0, 80);
      const kode = `MBR-${randHex(3).toUpperCase()}`;
      const { data: mbr, error: mE } = await db.from("members").insert({ kode, nama, hp: wa, email, tier: "Reguler", saldo: 0, saved_minutes: 0 }).select().single();
      if (mE) return err(400, "member_create_failed", "Gagal membuat profil member.");
      const { data: nuRaw, error: uE } = await db.from("users").insert({
        username: kode, full_name: nama, whatsapp: wa, email, email_verified: true, google_sub: sub,
        role: "member", member_id: mbr.id, password_hash: await hashPw(randHex(16)), is_active: true,
      }).select().single();
      if (uE) return err(409, "whatsapp_taken", "Nomor WhatsApp sudah terdaftar. Login pakai password lalu tautkan Google di Pengaturan Akun.");
      const nu = (await decUser(nuRaw)) || nuRaw;
      await db.from("member_mutasi").insert({ member_id: mbr.id, jenis: "daftar", jumlah: 0, saldo_akhir: 0, keterangan: "Daftar member via Google + WhatsApp", created_by: kode });
      await sendWaHub(wa, "welcome_member", { nama, username: nu.username, kode_member: kode, whatsapp: wa }, `Halo ${nama} (@${nu.username})!\nTerima kasih sudah daftar member Premium Gaming.\nKode Member: *${kode}*`);
      return json({ access_token: await signJwt(nu), token_type: "bearer", user: uDict(nu), is_new: true }, 201);
    }

    // Forgot Password via WhatsApp OTP (non-enumerating, strictly rate-limited)
    if (path === "/api/auth/forgot-password" && method === "POST") {
      const ipLim = await checkRate(`fpw:ip:${ip}`, 5, 300); if (ipLim) return ipLim;
      const b = await rBody(req);
      const idRaw = String(b.identifier || b.username || b.whatsapp || "").trim();
      const waNorm = normWa(idRaw);
      const okMsg = { status: "ok", message: "Jika akun ditemukan dan nomor WhatsApp terhubung, kode OTP 6 digit telah dikirim." };
      if (!idRaw) return err(422, "missing_identifier", "Masukkan nomor WhatsApp atau username.");
      let user: Record<string, unknown> | null = null;
      if (waNorm) {
        const waLim = await checkRate(`fpw:wa:${waNorm}`, 2, 300); if (waLim) return waLim;
        const hWa = await piiHash(waNorm);
        if (hWa) user = (await db.from("users").select("*").eq("whatsapp_hash", hWa).eq("is_active", true).maybeSingle()).data;
      }
      if (!user) {
        user = (await db.from("users").select("*").ilike("username", idRaw).eq("is_active", true).maybeSingle()).data;
      }
      if (!user) return json(okMsg);
      const dec = (await decUser(user)) || user;
      if (!dec.whatsapp) return json(okMsg);
      const cdLim = await checkRate(`fpw:u:${dec.id}`, 1, 60); if (cdLim) return json(okMsg);
      const code = await createOtp(Number(dec.id), "whatsapp", "reset_password");
      await sendWaOtp(String(dec.whatsapp), code, "reset password akun", `Halo ${dec.full_name || dec.username} (@${dec.username}),\nKode reset password Premium Gaming: *${code}*\nBerlaku 10 menit. Abaikan jika bukan Anda.`, String(dec.full_name || dec.username), String(dec.username || ""));
      return json(okMsg);
    }

    if (path === "/api/auth/reset-password" && method === "POST") {
      const ipLim = await checkRate(`rpw:ip:${ip}`, 8, 300); if (ipLim) return ipLim;
      const b = await rBody(req);
      const idRaw = String(b.identifier || b.username || b.whatsapp || "").trim();
      const code = String(b.code || "").trim();
      const newPw = String(b.new_password || "");
      if (!idRaw || !/^\d{6}$/.test(code)) return err(422, "invalid_input", "Masukkan username/WA dan kode OTP 6 digit.");
      if (newPw.length < 6) return err(422, "weak_password", "Password baru minimal 6 karakter.");
      const waNorm = normWa(idRaw);
      let user: Record<string, unknown> | null = null;
      if (waNorm) {
        const hWa = await piiHash(waNorm);
        if (hWa) user = (await db.from("users").select("*").eq("whatsapp_hash", hWa).eq("is_active", true).maybeSingle()).data;
      }
      if (!user) user = (await db.from("users").select("*").ilike("username", idRaw).eq("is_active", true).maybeSingle()).data;
      if (!user || !(await verifyOtp(Number(user.id), code, "reset_password"))) {
        return err(400, "invalid_code", "Kode OTP salah atau sudah kadaluarsa.");
      }
      await db.from("users").update({ password_hash: await hashPw(newPw), failed_logins: 0, locked_until: null, updated_at: nowIso() }).eq("id", user.id);
      await db.from("audit_logs").insert({ actor: String(user.username), action: "password_reset_otp", target: String(user.username), detail: "Reset password via WA OTP", risk_points: 0 });
      return json({ status: "ok", message: "Password berhasil direset. Silakan masuk dengan password baru." });
    }

    // Current user profile & security status
    if (path === "/api/auth/me" && method === "GET") {
      const u = await curUser(req); if (!u) return err(401, "unauthorized", "Sesi berakhir.");
      return json({ user: uDict(u) });
    }

    // Change own password (ALL roles: member, cashier, owner, developer)
    if (path === "/api/auth/change-password" && method === "POST") {
      const u = await curUser(req); if (!u) return err(401, "unauthorized", "Sesi berakhir.");
      const b = await rBody(req);
      const oldPw = String(b.current_password || "");
      const newPw = String(b.new_password || "");
      if (!(await verifyPw(oldPw, String(u.password_hash)))) return err(400, "wrong_password", "Password lama salah.");
      if (newPw.length < 6) return err(422, "weak_password", "Password baru minimal 6 karakter.");
      if (oldPw === newPw) return err(422, "same_password", "Password baru harus berbeda dari password lama.");
      await db.from("users").update({ password_hash: await hashPw(newPw), updated_at: nowIso() }).eq("id", u.id);
      return json({ status: "ok", message: "Password berhasil diganti." });
    }

    // Update own username / email / WhatsApp profile (ALL roles: member, cashier, owner, developer)
    if (path === "/api/auth/profile" && method === "PATCH") {
      const u = await curUser(req); if (!u) return err(401, "unauthorized", "Sesi berakhir.");
      const b = await rBody(req), upd: Record<string, unknown> = { updated_at: nowIso() };
      if (b.username !== undefined) {
        const un = String(b.username || "").trim();
        if (!/^[a-zA-Z0-9._-]{3,32}$/.test(un)) {
          return err(422, "invalid_username", "Username harus 3-32 karakter (huruf, angka, titik, strip, atau underscore).");
        }
        if (un.toLowerCase() !== String(u.username || "").toLowerCase()) {
          const { data: dup } = await db.from("users").select("id").ilike("username", un).neq("id", u.id).limit(1).maybeSingle();
          if (dup) return err(409, "username_taken", "Username sudah dipakai akun lain.");
          upd.username = un;
        }
      }
      if (b.full_name !== undefined) {
        const fn = String(b.full_name || "").trim().slice(0, 80);
        if (fn) upd.full_name = fn;
      }
      if (b.email !== undefined) {
        const em = String(b.email || "").trim().toLowerCase();
        if (em && !validEmail(em)) return err(422, "invalid_email", "Format email/Gmail tidak valid.");
        if (em !== String(u.email || "").toLowerCase()) {
          if (em) {
            const emH = await piiHash(em);
            const { data: dupEm } = emH ? await db.from("users").select("id").eq("email_hash", emH).neq("id", u.id).maybeSingle() : { data: null };
            if (dupEm) return err(409, "profile_conflict", "Email sudah dipakai akun lain.");
          }
          upd.email = em || null; upd.email_verified = false;
        }
      }
      if (b.whatsapp !== undefined) {
        const wa = normWa(String(b.whatsapp || ""));
        if (b.whatsapp && !wa) return err(422, "invalid_whatsapp", "Nomor WhatsApp tidak valid (contoh: 081234567890).");
        if (wa && wa !== String(u.whatsapp || "")) {
          const waH = await piiHash(wa);
          const { data: dupWa } = waH ? await db.from("users").select("id").eq("whatsapp_hash", waH).neq("id", u.id).maybeSingle() : { data: null };
          if (dupWa) return err(409, "profile_conflict", "WhatsApp sudah dipakai akun lain.");
        }
        upd.whatsapp = wa;
      }
      const { data: rawData, error } = await db.from("users").update(upd).eq("id", u.id).select().single();
      if (error) return err(409, "profile_conflict", "Username, Email, atau WhatsApp sudah dipakai akun lain.");
      const data = (await decUser(rawData)) || rawData;
      if (u.member_id) await db.from("members").update({ email: data.email, hp: data.whatsapp }).eq("id", u.member_id);
      return json({ user: uDict(data) });
    }

    // TOTP 2FA setup (free, offline, works with Google Authenticator / Authy)
    if (path === "/api/auth/2fa/totp/setup" && method === "POST") {
      const u = await curUser(req); if (!u) return err(401, "unauthorized", "Sesi berakhir.");
      const raw = new Uint8Array(20); crypto.getRandomValues(raw);
      const secret = base32Encode(raw);
      await db.from("users").update({ totp_secret: secret }).eq("id", u.id);
      const label = encodeURIComponent(`PremiumGaming:${u.username}`);
      const otpauth = `otpauth://totp/${label}?secret=${secret}&issuer=PremiumGaming&digits=6&period=30`;
      const baseSupa = (Deno.env.get("SUPABASE_URL") || "https://nnnsffafzfjgmzjimzul.supabase.co").replace(/\/+$/, "");
      return json({ secret, otpauth_url: otpauth, qr_svg_url: `${baseSupa}/functions/v1/portal-api/api/public/qr?text=${encodeURIComponent(otpauth)}` });
    }
    if (path === "/api/auth/2fa/enable" && method === "POST") {
      const u = await curUser(req); if (!u) return err(401, "unauthorized", "Sesi berakhir.");
      const b = await rBody(req), method2fa = String(b.method || "totp"), code = String(b.code || "").trim();
      if (method2fa === "totp") {
        if (!u.totp_secret) return err(400, "no_secret", "Buat secret authenticator terlebih dahulu.");
        if (!(await verifyTotp(String(u.totp_secret), code))) return err(400, "invalid_code", "Kode 6 digit Authenticator salah.");
      } else if (method2fa === "whatsapp" || method2fa === "email") {
        if (!(await verifyOtp(Number(u.id), code, "enable_2fa"))) return err(400, "invalid_code", "Kode OTP salah atau kadaluarsa.");
      } else return err(422, "invalid_method", "Pilih totp, whatsapp, atau email.");
      const upd: Record<string, unknown> = { twofa_enabled: true, twofa_method: method2fa };
      if (method2fa === "email") upd.email_verified = true;
      const { data: rawData } = await db.from("users").update(upd).eq("id", u.id).select().single();
      const data = (await decUser(rawData)) || rawData;
      return json({ user: uDict(data), message: `2FA (${method2fa}) berhasil diaktifkan.` });
    }
    if (path === "/api/auth/2fa/send-otp" && method === "POST") {
      const u = await curUser(req); if (!u) return err(401, "unauthorized", "Sesi berakhir.");
      const cdLim = await checkRate(`otp:cd:${u.id}`, 1, 60);
      if (cdLim) return cdLim;
      const hrLim = await checkRate(`otp:10m:${u.id}`, 3, 600);
      if (hrLim) return hrLim;
      const b = await rBody(req), ch = String(b.channel || "whatsapp");
      if (ch === "whatsapp") {
        if (!u.whatsapp) return err(422, "no_whatsapp", "Tambahkan nomor WhatsApp dulu di profil Anda.");
        const code = await createOtp(Number(u.id), "whatsapp", "enable_2fa");
        const r = await sendWaOtp(String(u.whatsapp), code, "mengaktifkan 2FA", `Halo ${u.full_name || u.username} (@${u.username}),\nKode verifikasi 2FA Premium Gaming: *${code}*\nBerlaku 10 menit.`, String(u.full_name || u.username), String(u.username || ""));
        if (!r.ok) return err(502, "wa_failed", `Gagal kirim WA (${r.reason || "cek perangkat Fonnte"}).`);
        return json({ status: "sent", channel: "whatsapp" });
      }
      if (ch === "email") {
        if (!u.email) return err(422, "no_email", "Tambahkan alamat Gmail/Email dulu di profil Anda.");
        const code = await createOtp(Number(u.id), "email", "enable_2fa");
        const r = await sendEmail(String(u.email), "Kode Verifikasi 2FA - Premium Gaming", renderOtpEmailHtml("Premium Gaming", String(u.full_name || u.username), code, "mengaktifkan verifikasi 2 langkah (2FA)"));
        if (!r.ok) return err(502, "email_failed", `Gagal kirim email (${r.reason || "isi API key Brevo/Resend gratis"}).`);
        return json({ status: "sent", channel: "email" });
      }
      return err(422, "invalid_channel", "Channel harus whatsapp atau email.");
    }
    if (path === "/api/auth/2fa/disable" && method === "POST") {
      const u = await curUser(req); if (!u) return err(401, "unauthorized", "Sesi berakhir.");
      const b = await rBody(req);
      if (!(await verifyPw(String(b.current_password || ""), String(u.password_hash)))) return err(400, "wrong_password", "Password salah.");
      const { data: rawData } = await db.from("users").update({ twofa_enabled: false, twofa_method: "none", totp_secret: null }).eq("id", u.id).select().single();
      const data = (await decUser(rawData)) || rawData;
      return json({ user: uDict(data), message: "2FA dinonaktifkan." });
    }

    // Owner / Developer: configure Google Client ID + free Brevo/Resend email key
    if (path === "/api/auth/integrations" && method === "GET") {
      const u = await curUser(req); if (!u || !OWNER_ROLES.has(String(u.role))) return err(403, "forbidden", "Khusus owner/developer.");
      return json({
        google_client_id: String((await getSet("google_client_id", "")) || ""),
        email_from: String((await getSet("email_from", "")) || ""),
        brevo_configured: Boolean(String((await getSet("brevo_api_key", "")) || "").trim()),
        resend_configured: Boolean(String((await getSet("resend_api_key", "")) || "").trim()),
      });
    }
    if (path === "/api/auth/integrations" && method === "PUT") {
      const u = await curUser(req); if (!u || !OWNER_ROLES.has(String(u.role))) return err(403, "forbidden", "Khusus owner/developer.");
      const b = await rBody(req);
      if (b.google_client_id !== undefined) await setSet("google_client_id", String(b.google_client_id).trim());
      if (b.email_from !== undefined) await setSet("email_from", String(b.email_from).trim());
      if (typeof b.brevo_api_key === "string" && b.brevo_api_key.trim() && b.brevo_api_key !== "********") await setSet("brevo_api_key", b.brevo_api_key.trim());
      if (typeof b.resend_api_key === "string" && b.resend_api_key.trim() && b.resend_api_key !== "********") await setSet("resend_api_key", b.resend_api_key.trim());
      return json({ status: "ok" });
    }
    if (path === "/api/email/send-invoice" && method === "POST") {
      const u = await curUser(req); if (!u) return err(401, "unauthorized", "Sesi berakhir.");
      const b = await rBody(req), to = String(b.email || "").trim(), invUrl = String(b.invoice_url || "").trim();
      if (!validEmail(to) || !invUrl.startsWith("http")) return err(422, "invalid_input", "Email dan link struk harus valid.");
      const html = renderInvoiceEmailHtml({
        cafeName: String(b.cafe_name || "Premium Gaming"),
        customerName: String(b.customer_name || "Pelanggan"),
        invoiceNo: String(b.invoice_no || "-"),
        unitName: String(b.unit_name || "-"),
        detail: String(b.detail || "Transaksi Premium Gaming"),
        payMethod: String(b.pay_method || "-"),
        soldAt: String(b.sold_at || new Date().toLocaleString("id-ID")),
        totalRp: String(b.total_rp || "-"),
        invoiceUrl: invUrl,
      });
      const r = await sendEmail(to, String(b.subject || "Struk Pembayaran - Premium Gaming"), html);
      return r.ok ? json({ status: "sent", provider: r.provider }) : err(502, "email_failed", String(r.reason || "Gagal kirim email."));
    }

    return err(404, "not_found", `Endpoint ${method} ${path} belum tersedia di auth-api.`);
  } catch (e) { console.error("auth-api error:", e); return err(500, "internal_error", "Terjadi kesalahan internal server."); }
  };
  return withCors(await handle(), reqCors);
});
