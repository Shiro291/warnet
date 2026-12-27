// Supabase Edge Function: member-api (v3.2.0 - Member points 10% config/award/redeem gated to 2027-01-06 WIB, Fonnte invoice notification with username, collision-free unique code 1..99, hybrid QRIS, rotating TV QR nonce, masked errors)
import { createClient } from "jsr:@supabase/supabase-js@2";
import QRCode from "npm:qrcode@1.5.4";

const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
  auth: { persistSession: false, autoRefreshToken: false },
});

const CORS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Authorization, Content-Type",
};
const OWNER_ROLES = new Set(["developer", "owner", "admin"]);
const STAFF_ROLES = new Set(["developer", "owner", "admin", "supervisor", "cashier", "teknisi"]);
const MAX_IMAGE_LEN = 1_048_576;
const PUB_DEFAULT = "https://premiumgaming.vercel.app";
const DEFAULT_QRIS = "00020101021126610016ID.CO.SHOPEE.WWW01189360091800245327800208245327800303UMI51440014ID.CO.QRIS.WWW0215ID10266707592280303UMI5204581653033605802ID5914Premium Gaming6013JAKARTA PUSAT61051061062070703A01630446A4";
const enc = new TextEncoder();

const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { ...CORS, "Content-Type": "application/json; charset=utf-8" } });
const err = (status: number, code: string, detail: string) => json({ code, detail }, status);
const toHex = (b: Uint8Array) => Array.from(b).map((x) => x.toString(16).padStart(2, "0")).join("");
const b64uDec = (s: string) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/") + (s.length % 4 ? "=".repeat(4 - (s.length % 4)) : "")), (c) => c.charCodeAt(0));
const tsEq = (a: string, b: string) => { if (a.length !== b.length) return false; let d = 0; for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i); return d === 0; };
const randHex = (n: number) => { const b = new Uint8Array(n); crypto.getRandomValues(b); return toHex(b); };
const nowIso = () => new Date().toISOString();
const computePrice = (pph: number, m: number) => (m <= 0 || pph <= 0 ? 0 : Math.round(((pph * m) / 60) / 100) * 100);
const parsePosInt = (v: unknown, min: number, max: number): number | null => {
  const n = Number(v); return Number.isFinite(n) && Number.isInteger(n) && n >= min && n <= max ? n : null;
};
const isValidImageUrl = (v: string): boolean => !v || (v.length <= MAX_IMAGE_LEN && (/^data:image\/(webp|jpeg|jpg|png);base64,[A-Za-z0-9+/=]+$/.test(v) || /^https?:\/\//i.test(v)));
const detectConsole = (name: string, dt = "ps"): string => {
  const s = name.toLowerCase();
  if (s.includes("ps5") || s.includes("ps 5")) return "ps5";
  if (s.includes("ps4") || s.includes("ps 4")) return "ps4";
  if (s.includes("ps3") || s.includes("ps 3")) return "ps3";
  return dt === "pc" ? "pc" : s.includes("vip") ? "ps5" : "ps4";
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
    // Keep 01=11 in hybrid mode so ShopeePay accepts Tag 54 without rejecting as expired dynamic order
    if (id === "01") tags.push([id, mode === "dynamic" ? "12" : "11"]);
    else if (id !== "54" && id !== "63") tags.push([id, val]);
  }
  const amt = String(Math.round(amount)), out: string[] = []; let ins = false;
  for (const [k, v] of tags) {
    if (!ins && parseInt(k, 10) > 54) { out.push(`54${String(amt.length).padStart(2, "0")}${amt}`); ins = true; }
    out.push(`${k}${String(v.length).padStart(2, "0")}${v}`);
  }
  if (!ins) out.push(`54${String(amt.length).padStart(2, "0")}${amt}`);
  const raw = out.join("") + "6304";
  return raw + crc16(raw);
}
const parseQrisMode = (raw?: string | null): "hybrid" | "dynamic" | "static" => (raw === "dynamic" || raw === "static" ? raw : "hybrid");
const getSet = async (k: string, fb: unknown = null) => {
  const { data } = await db.from("app_settings").select("value_json").eq("key", k).maybeSingle();
  if (!data?.value_json) return fb;
  try { return JSON.parse(data.value_json); } catch { return fb; }
};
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
async function reqRole(req: Request, role: "member" | "staff" | "owner") {
  const a = req.headers.get("authorization") || "";
  if (!a.toLowerCase().startsWith("bearer ")) return err(401, "unauthorized", "Sesi berakhir, silakan masuk kembali.");
  const pl = await verifyJwt(a.slice(7).trim()); if (!pl?.sub) return err(401, "unauthorized", "Sesi berakhir, silakan masuk kembali.");
  const { data: u } = await db.from("users").select("*").eq("id", Number(pl.sub)).maybeSingle();
  if (!u || !u.is_active) return err(401, "unauthorized", "Akun tidak aktif.");
  if (u.owner_id) {
    const { data: o } = await db.from("users").select("is_active").eq("id", u.owner_id).maybeSingle();
    if (o && !o.is_active) return err(403, "owner_locked", "Akses owner ditutup.");
  }
  const r = String(u.role);
  if (role === "member" && r !== "member") return err(403, "forbidden", "Khusus akun member.");
  if (role === "staff" && !STAFF_ROLES.has(r)) return err(403, "forbidden", "Akses ditolak untuk akun member.");
  if (role === "owner" && !OWNER_ROLES.has(r)) return err(403, "forbidden", "Khusus pemilik (owner) / admin.");
  return u;
}
const rBody = async (req: Request): Promise<Record<string, unknown>> => { try { return await req.json(); } catch { return {}; } };
const getPath = (u: URL) => {
  let p = u.pathname; const idx = p.indexOf("/api/");
  p = idx >= 0 ? p.slice(idx) : p.endsWith("/api") ? "/api" : p.replace(/^\/functions\/v1\/member-api/, "").replace(/^\/member-api/, "") || "/";
  return p.length > 1 ? p.replace(/\/+$/, "") : p;
};
const mDict = (m: Record<string, unknown>) => ({
  id: m.id, kode: m.kode, nama: m.nama, hp: m.hp, email: m.email, saldo: m.saldo, poin: m.poin,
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
    console_model: cModel, branch_id: p.branch_id, kategori: p.kategori, default_tier_id: p.default_tier_id,
    status: active ? "in_use" : "available", is_cleaning: cln > now, remaining_seconds: rem,
    session: active ? { tier: p.active_tier || cModel.toUpperCase(), started_at: p.session_started_at, is_open_billing: Boolean(p.is_open_billing), is_paused: Boolean(p.is_paused) } : null,
  };
};
async function getBrand() {
  const [{ data: b }, { data: branches }] = await Promise.all([
    db.from("app_branding").select("*").eq("id", 1).maybeSingle(),
    db.from("branches").select("*").eq("is_active", true).order("id"),
  ]);
  return {
    cafe_name: b?.cafe_name || "Premium Gaming", tagline: b?.tagline || "PS Rental",
    logo_url: b?.logo_url || "/static/logo.png", qris_merchant_name: b?.qris_merchant_name || "PREMIUM GAMING - GAME",
    qris_nmid: b?.qris_nmid || "ID1026670759228", qris_static_payload: b?.qris_static_payload || DEFAULT_QRIS,
    running_text: b?.running_text || "", public_url: b?.public_url || PUB_DEFAULT, branches: branches || [],
  };
}
async function rotateTvNonce(pcId: number) {
  const nonce = randHex(6), expIso = new Date(Date.now() + 5 * 60_000).toISOString();
  await db.from("pcs").update({ tv_qr_nonce: nonce, tv_qr_expires_at: expIso }).eq("id", pcId);
  return { nonce, expIso };
}
const invoiceUrl = (pubUrl: string, tok: string) => `${pubUrl.replace(/\/+$/, "")}/invoice/${tok}`;
async function piiDec(val?: unknown): Promise<string | null> {
  if (val == null || val === "") return null;
  const s = String(val);
  if (!s.startsWith("enc:v1:")) return s;
  const { data } = await db.rpc("pii_dec", { p_cipher: s });
  return data == null ? null : String(data);
}
const DEFAULT_POINTS_CFG = { enabled: true, rate_pct: 10, start_at: "2027-01-05T17:00:00+00:00", active_now: false, value_per_point_rp: 1 };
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
async function sendWaInvoice(hp: string, slug: string, vars: Record<string, unknown>) {
  const supaUrl = Deno.env.get("SUPABASE_URL") || "";
  const srk = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
  if (!supaUrl || !srk || !hp) return;
  try {
    await fetch(`${supaUrl}/functions/v1/wa-api/api/wa/send`, {
      method: "POST",
      headers: { Authorization: `Bearer ${srk}`, "Content-Type": "application/json" },
      body: JSON.stringify({ receiver: hp, template_slug: slug, vars }),
    });
  } catch { /* noop */ }
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  const url = new URL(req.url), path = getPath(url), method = req.method;
  try {
    if (path === "/api/health" && method === "GET") return json({ status: "ok", backend: "member-api", version: "3.2.0", qris_mode: "hybrid", unique_code_max: 99 });

    if (path === "/api/public/qris-payload" && method === "GET") {
      const amt = Math.max(0, Math.round(Number(url.searchParams.get("amount") || 0)));
      const mode = parseQrisMode(url.searchParams.get("mode"));
      const b = await getBrand();
      const payload = dynamicQris(String(b.qris_static_payload), amt > 0 ? amt : undefined, mode);
      return json({ merchant_name: b.qris_merchant_name, nmid: b.qris_nmid, amount: amt, mode: amt > 0 ? mode : "static", is_dynamic: amt > 0 && mode !== "static", payload });
    }
    if (path === "/api/public/qris-svg" && method === "GET") {
      const amt = Math.max(0, Math.round(Number(url.searchParams.get("amount") || 0)));
      const mode = parseQrisMode(url.searchParams.get("mode"));
      const b = await getBrand();
      const svg = await QRCode.toString(dynamicQris(String(b.qris_static_payload), amt > 0 ? amt : undefined, mode), { type: "svg", margin: 2, width: 320 });
      return new Response(svg, { headers: { ...CORS, "Content-Type": "image/svg+xml", "Cache-Control": "no-store" } });
    }

    // Rotating TV QR status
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

    // Check-in with nonce validation + min 60m + immediate nonce rotation after start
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

    // Member live feed with deskripsi & exact unique-code flag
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

    // Member order (min 60m, conditional unique code, item notes preserved!)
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
        const pm = parsePosInt(body.minutes, 60, 1440);
        if (pm === null) return err(422, "invalid_minutes", "Durasi minimal 1 jam (60 sampai 1440 menit).");
        mins = pm;
        if (pay === "saved_minutes") { if (m.saved_minutes < mins) return err(409, "saved_minutes_insufficient", `Sisa waktu tersimpan Anda hanya ${m.saved_minutes} menit.`); }
        else {
          const { data: t } = await db.from("pricing").select("*").eq("id", tid).maybeSingle();
          if (!t) return err(422, "tier_required", "Pilih paket tarif terlebih dahulu.");
          base = computePrice(t.price_per_hour, mins);
          if (m.discount_pct > 0) base = Math.max(0, base - Math.round((base * m.discount_pct) / 100));
        }
      } else if (oType === "fnb") {
        if (pay === "saved_minutes") return err(422, "invalid_method", "Sisa waktu tidak bisa dipakai untuk F&B.");
        const items = Array.isArray(body.items) ? body.items : [];
        if (!items.length) return err(422, "empty_items", "Pilih minimal 1 menu F&B.");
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

      // Only add tiny collision-free unique code (1..99) when explicitly enabled in kasir!
      const useUnique = Boolean(await getSet("qris_unique_code_enabled", false));
      let uniq = 0;
      if (pay === "qris_unik" && base > 0 && useUnique) {
        const { data: activePend } = await db
          .from("self_orders")
          .select("total_amount")
          .eq("status", "pending")
          .eq("pay_method", "qris_unik")
          .gt("expires_at", nowIso());
        const usedAmounts = new Set((activePend || []).map((r) => Number(r.total_amount)));
        for (let c = 1; c <= 99; c++) {
          if (!usedAmounts.has(base + c)) { uniq = c; break; }
        }
      }
      const total = base + uniq, code = `ORD-${randHex(3).toUpperCase()}`, b = await getBrand();
      const { data: ord, error: oE } = await db.from("self_orders").insert({
        order_code: code, pc_id: pc.id, pc_name: pc.name, order_type: oType, tier_id: tid || null,
        minutes: oType === "fnb" ? 0 : mins, items_json: itemsSnap.length ? JSON.stringify(itemsSnap) : null,
        base_amount: base, unique_code: uniq, total_amount: total, pay_method: pay, member_id: m.id, status: "pending",
        expires_at: new Date(Date.now() + 900_000).toISOString(),
      }).select().single();
      if (oE) return err(400, "order_failed", oE.message);

      if (pay === "saldo" || pay === "saved_minutes") {
        let um = m; let pointsEarned = 0; const rTok = randHex(12), invUrl = invoiceUrl(String(b.public_url), rTok);
        if (oType === "fnb") {
          const { data: dM } = await db.from("members").update({ saldo: m.saldo - base }).eq("id", m.id).gte("saldo", base).select().maybeSingle();
          if (!dM) return err(409, "saldo_insufficient", "Saldo tidak mencukupi.");
          await db.from("member_mutasi").insert({ member_id: m.id, jenis: "pakai_saldo", jumlah: -base, saldo_akhir: dM.saldo, keterangan: `Pesan F&B ${code} (${pc.name})`, created_by: m.kode });
          const { data: sale } = await db.from("pos_sales").insert({ pay_method: "saldo", seat: pc.name, note: `Order ${code}`, total: base, cashier: "member-portal", receipt_token: rTok, member_id: m.id }).select().single();
          if (sale) await db.from("pos_sale_items").insert(itemsSnap.map((i) => ({ sale_id: sale.id, product_id: i.product_id, nama: i.nama, harga: i.harga, qty: i.qty, subtotal: i.subtotal })));
          for (const it of itemsSnap) { const { data: pr } = await db.from("products").select("stok").eq("id", Number(it.product_id)).maybeSingle(); if (pr && pr.stok !== null) await db.from("products").update({ stok: Math.max(0, pr.stok - Number(it.qty)) }).eq("id", Number(it.product_id)); }
          um = dM;
        } else {
          if (pay === "saved_minutes") {
            const { data: dM } = await db.from("members").update({ saved_minutes: m.saved_minutes - mins }).eq("id", m.id).gte("saved_minutes", mins).select().maybeSingle();
            if (!dM) return err(409, "saved_minutes_insufficient", "Sisa waktu tidak mencukupi.");
            await db.from("member_mutasi").insert({ member_id: m.id, jenis: "pakai_waktu", jumlah: -mins, saldo_akhir: dM.saldo, keterangan: `Pakai ${mins}m di ${pc.name} (${code})`, created_by: m.kode });
            um = dM;
          } else {
            const { data: dM } = await db.from("members").update({ saldo: m.saldo - base }).eq("id", m.id).gte("saldo", base).select().maybeSingle();
            if (!dM) return err(409, "saldo_insufficient", "Saldo tidak mencukupi.");
            await db.from("member_mutasi").insert({ member_id: m.id, jenis: "pakai_saldo", jumlah: -base, saldo_akhir: dM.saldo, keterangan: `Bayar ${mins}m di ${pc.name} (${code})`, created_by: m.kode });
            um = dM;
          }
          const now = Date.now(), ce = pc.session_expires_at ? new Date(pc.session_expires_at).getTime() : 0, bs = pc.status === "in_use" && ce > now ? ce : now;
          await db.from("pcs").update({ status: "in_use", session_started_at: pc.status === "in_use" && ce > now ? pc.session_started_at : nowIso(), session_expires_at: new Date(bs + mins * 60_000).toISOString(), session_minutes: (pc.status === "in_use" && ce > now ? pc.session_minutes || 0 : 0) + mins, session_total_paid: (pc.status === "in_use" && ce > now ? pc.session_total_paid || 0 : 0) + base, session_cashier: m.kode, session_member_id: m.id, session_member_name: m.nama }).eq("id", pc.id);
          await db.from("transactions").insert({ pc_id: pc.id, pc_name: pc.name, kind: pay === "saved_minutes" ? "saved_minutes" : "sale", tier: pay === "saved_minutes" ? "Saved" : "Member", duration_minutes: mins, amount_paid: base, pay_method: pay, cashier: "member-portal", note: code, member_id: m.id, receipt_token: rTok });
          if (pay === "saldo" && base > 0) {
            pointsEarned = await awardPoints(m.id, base, code, "member-portal");
            if (pointsEarned > 0) um = { ...um, poin: Number(um.poin || 0) + pointsEarned };
          }
        }
        const { data: done } = await db.from("self_orders").update({ status: "approved", approved_by: `${pay}:${m.kode}`, resolved_at: nowIso() }).eq("id", ord.id).select().single();
        const mHpDec = await piiDec(m.hp);
        if (mHpDec) {
          const itemSummary = oType === "fnb" ? itemsSnap.map((i) => `${i.nama} x${i.qty}`).join(", ") : code;
          await sendWaInvoice(mHpDec, oType === "fnb" ? "invoice_fnb" : "invoice_session", {
            nama: m.nama, username: u.username || m.kode, unit: pc.name, seat: pc.name,
            tier: oType === "fnb" ? "F&B" : "Member", durasi: `${mins} menit`, bonus_line: "",
            items: itemSummary, total: total.toLocaleString("id-ID"), metode: pay.toUpperCase(), invoice_url: invUrl,
          });
        }
        return json({ order: { ...done, items: itemsSnap }, invoice_url: invUrl, auto_approved: true, points_earned: pointsEarned, member: mDict(um) }, 201);
      }

      await db.from("notifications").insert({ category: "order", severity: "info", title: `Order Member ${m.nama} (${code})`, body: `${pc.name} · ${oType} · Rp${total.toLocaleString("id-ID")}`, link_tab: "ops" });
      return json({ order: { ...ord, items: itemsSnap }, auto_approved: false, qris_payload: pay === "qris_unik" && total > 0 ? dynamicQris(String(b.qris_static_payload), total) : null }, 201);
    }

    // Member Points Redemption (strictly gated to >= 2027-01-06 WIB in DB RPC)
    if (path === "/api/member/points/redeem" && method === "POST") {
      const u = await reqRole(req, "member"); if (u instanceof Response) return u;
      const body = await rBody(req);
      const { data: m } = await db.from("members").select("id,kode,is_active").eq("id", u.member_id).maybeSingle();
      if (!m || !m.is_active) return err(404, "member_not_found", "Profil member tidak ditemukan.");
      const target = String(body.target || "").toLowerCase();
      if (target === "time") {
        const tierId = parsePosInt(body.tier_id, 1, 999999);
        const mins = parsePosInt(body.minutes, 30, 1440);
        if (tierId === null || mins === null) return err(422, "invalid_params", "Pilih paket konsol dan durasi 30 sampai 1440 menit.");
        const { data: res, error: rpcErr } = await db.rpc("redeem_member_points_time_atomic", {
          p_member_id: Number(m.id), p_tier_id: tierId, p_minutes: mins, p_actor: String(m.kode),
        });
        if (rpcErr) { console.error("redeem time rpc:", rpcErr); return err(500, "rpc_error", "Gagal menukar poin ke waktu main."); }
        if (!res?.ok) return err(Number(res?.status || 400), String(res?.code || "redeem_failed"), String(res?.detail || "Gagal menukar poin."));
        return json(res, 200);
      }
      if (target === "fnb") {
        const rawItems = Array.isArray(body.items) ? body.items : [];
        if (!rawItems.length || rawItems.length > 20) return err(422, "empty_items", "Pilih minimal 1 menu F&B (maksimal 20 item).");
        const cleanItems: Array<Record<string, unknown>> = [];
        for (const it of rawItems) {
          const pid = parsePosInt((it as Record<string, unknown>)?.product_id, 1, 999999);
          const qty = parsePosInt((it as Record<string, unknown>)?.qty, 1, 20);
          if (pid === null || qty === null) return err(422, "invalid_item", "Item atau jumlah F&B tidak valid (1-20).");
          const note = String((it as Record<string, unknown>)?.note || "").trim().slice(0, 160);
          cleanItems.push({ product_id: pid, qty, ...(note ? { note } : {}) });
        }
        const pcId = body.pc_id ? parsePosInt(body.pc_id, 1, 999999) : null;
        const { data: res, error: rpcErr } = await db.rpc("redeem_member_points_fnb_atomic", {
          p_member_id: Number(m.id), p_pc_id: pcId, p_items: cleanItems, p_actor: String(m.kode),
        });
        if (rpcErr) { console.error("redeem fnb rpc:", rpcErr); return err(500, "rpc_error", "Gagal menukar poin ke F&B."); }
        if (!res?.ok) return err(Number(res?.status || 400), String(res?.code || "redeem_failed"), String(res?.detail || "Gagal menukar poin."));
        return json(res, 201);
      }
      return err(422, "invalid_target", "Target penukaran poin harus 'time' atau 'fnb'.");
    }

    // Products with deskripsi support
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

    return err(404, "not_found", `Endpoint ${method} ${path} belum tersedia di member-api.`);
  } catch (e) { console.error("member-api error:", e); return err(500, "internal_error", "Terjadi kesalahan internal server."); }
});
