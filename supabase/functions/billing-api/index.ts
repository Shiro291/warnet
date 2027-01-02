// Supabase Edge Function: billing-api (v1.6.1)
// Phase 0: strict race-free CORS allowlist + saved_credit_rp anti cross-tier arbitrage on save-time & use_saved_minutes.
// Shift handover v2: optional float guidance (no forced default), atomic dual-count handover,
// blind-count discipline (selisih != 0 requires note), cash-without-shift guard, post-clock-out kas_fisik,
// unified WIB billing, free payment isolation, active-tier extend, proportional reduce/refund,
// session controls, idempotency lock, thermal receipt endpoints, multi-PS auto-promo engine, and itemized expenses CRUD.
// Security hardened: whitelisted pay_method, CORS allowlist, username passed to Fonnte invoice, masked 500 errors.
import { createClient } from "jsr:@supabase/supabase-js@2";
import { corsFor, withCors } from "../_shared/cors.ts";
import { b64uDec, enc, fetchWithTimeout, getApiPath, nowIso, parsePosInt, randHex, rBody } from "../_shared/http.ts";
import { computePrice, detectConsole, invoiceUrl, normWa, pickHappyHourPrice, PUB_DEFAULT } from "../_shared/money.ts";
import { broadcastPing } from "../_shared/realtime.ts";

const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
  auth: { persistSession: false, autoRefreshToken: false },
});

const CORS: Record<string, string> = corsFor(undefined, "Authorization, Content-Type, X-Webhook-Secret, X-Idempotency-Key");
const OWNER_ROLES = new Set(["developer", "owner", "admin"]);
const STAFF_ROLES = new Set(["developer", "owner", "admin", "supervisor", "cashier", "teknisi"]);

const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { ...CORS, "Content-Type": "application/json; charset=utf-8" } });
const err = (status: number, code: string, detail: string) => json({ code, detail }, status);
const isGenericKasir = (u?: unknown) => /^kasir[\s_-]?[12]$/i.test(String(u || "").trim());
const getPath = (u: URL) => getApiPath(u, "billing-api");
const getSet = async (k: string, fb: unknown = null) => {
  const { data } = await db.from("app_settings").select("value_json").eq("key", k).maybeSingle();
  if (!data?.value_json) return fb;
  try { return JSON.parse(data.value_json); } catch { return fb; }
};
async function piiDec(val?: unknown): Promise<string | null> {
  if (val == null || val === "") return null;
  const s = String(val);
  if (!s.startsWith("enc:v1:")) return s;
  const { data } = await db.rpc("pii_dec", { p_cipher: s });
  return data == null ? null : String(data);
}
async function resolveMemberWaInfo(memberId?: unknown): Promise<{ has_member_wa: boolean; member_id: number | null; member_name: string | null; username: string | null; wa: string | null }> {
  const mid = Number(memberId || 0);
  if (!mid || !Number.isFinite(mid)) return { has_member_wa: false, member_id: null, member_name: null, username: null, wa: null };
  const { data: m } = await db.from("members").select("id,kode,nama,hp").eq("id", mid).maybeSingle();
  if (!m) return { has_member_wa: false, member_id: null, member_name: null, username: null, wa: null };
  const [hpDec, muR] = await Promise.all([
    piiDec(m.hp),
    db.from("users").select("username").eq("member_id", m.id).maybeSingle(),
  ]);
  const wa = normWa(hpDec);
  return {
    has_member_wa: Boolean(wa),
    member_id: Number(m.id),
    member_name: m.nama ? String(m.nama) : null,
    username: muR.data?.username ? String(muR.data.username) : (m.kode ? String(m.kode) : null),
    wa,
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
async function reqRole(req: Request, role: "staff" | "owner") {
  const a = req.headers.get("authorization") || "";
  if (!a.toLowerCase().startsWith("bearer ")) return err(401, "unauthorized", "Sesi berakhir - silakan masuk kembali.");
  const pl = await verifyJwt(a.slice(7).trim()); if (!pl?.sub) return err(401, "unauthorized", "Sesi berakhir - silakan masuk kembali.");
  const { data: u } = await db.from("users").select("*").eq("id", Number(pl.sub)).maybeSingle();
  if (!u || !u.is_active) return err(401, "unauthorized", "Akun tidak aktif.");
  if (u.owner_id) {
    const { data: o } = await db.from("users").select("is_active").eq("id", u.owner_id).maybeSingle();
    if (o && !o.is_active) return err(403, "owner_locked", "Akses pemilik rental ini sedang ditutup.");
  }
  const r = String(u.role);
  if (role === "staff" && !STAFF_ROLES.has(r)) return err(403, "forbidden", "Akses ditolak untuk akun member.");
  if (role === "owner" && !OWNER_ROLES.has(r)) return err(403, "forbidden", "Khusus pemilik (owner) / admin.");
  return u;
}
async function recordAudit(actor: string, action: string, target?: string | null, detail?: string | null, riskPoints = 0) {
  try { await db.from("audit_logs").insert({ actor, action, target: target ?? null, detail: detail ?? null, risk_points: riskPoints }); } catch { /* noop */ }
}
async function sendWaHub(target: string, templateSlug: string, vars: Record<string, unknown>, fallbackMsg: string): Promise<{ ok: boolean; provider?: string | null; reason?: string | null }> {
  const wa = normWa(target); if (!wa) return { ok: false, reason: "invalid_whatsapp" };
  const supaUrl = Deno.env.get("SUPABASE_URL") || "";
  const srk = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
  if (supaUrl && srk) {
    try {
      const r = await fetchWithTimeout(`${supaUrl}/functions/v1/wa-api/api/wa/send`, {
        method: "POST",
        headers: { Authorization: `Bearer ${srk}`, "Content-Type": "application/json" },
        body: JSON.stringify({ receiver: wa, template_slug: templateSlug, vars }),
      }, 7000);
      if (r.ok) {
        const d = await r.json().catch(() => ({}));
        return { ok: Boolean(d.ok), provider: d.provider || "fonnte", reason: d.reason || null };
      }
    } catch { /* fall through to direct fonnte fallback */ }
  }
  const en = Boolean(await getSet("fonnte_enabled", false));
  const tok = String(Deno.env.get("FONNTE_DEVICE_TOKEN") || (await getSet("fonnte_token", "")) || "").trim();
  if (!en || !tok) return { ok: false, reason: "fonnte_not_configured" };
  try {
    const r = await fetchWithTimeout("https://api.fonnte.com/send", { method: "POST", headers: { Authorization: tok, "Content-Type": "application/json" }, body: JSON.stringify({ target: wa, message: fallbackMsg, countryCode: "62" }) }, 9000);
    const d = await r.json().catch(() => ({}));
    return { ok: Boolean(r.ok && d.status !== false), provider: "fonnte", reason: d.reason || null };
  } catch (e) { return { ok: false, reason: String(e) }; }
}
async function getBrand() {
  const { data: b } = await db.from("app_branding").select("*").eq("id", 1).maybeSingle();
  return {
    cafe_name: b?.cafe_name || "Premium Gaming", tagline: b?.tagline || "PS Rental",
    cafe_address: b?.cafe_address || "", cafe_phone: b?.cafe_phone || "",
    logo_url: b?.logo_url || "/static/logo.png", qris_merchant_name: b?.qris_merchant_name || "PREMIUM GAMING - GAME",
    qris_nmid: b?.qris_nmid || "ID1026670759228", running_text: b?.running_text || "", public_url: b?.public_url || PUB_DEFAULT,
    maps_url: String(b?.maps_url || "https://maps.app.goo.gl/UjKERS8pBp5UwzxC6"),
    open_hours: String(b?.open_hours || "09:00 - 02:00 WIB"),
  };
}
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
    catatan: p.catatan || null,
    is_issue: /bermasalah|rusak|non-google/i.test(String(p.catatan || "")),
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

function wibDayBounds(dateStr?: string | null) {
  const clean = dateStr && /^\d{4}-\d{2}-\d{2}$/.test(dateStr.trim()) ? dateStr.trim() : null;
  const ymd = clean || new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10);
  return { ymd, startIso: new Date(`${ymd}T00:00:00+07:00`).toISOString(), endIso: new Date(`${ymd}T23:59:59.999+07:00`).toISOString() };
}
function voucherStatus(v: Record<string, unknown>, nowMs = Date.now()): string {
  if (!v.is_active) return "inactive";
  if (v.starts_at && new Date(String(v.starts_at)).getTime() > nowMs) return "upcoming";
  if (v.expires_at && new Date(String(v.expires_at)).getTime() <= nowMs) return "expired";
  if (v.kuota != null && Number(v.terpakai || 0) >= Number(v.kuota)) return "exhausted";
  return "active";
}
function normalizeDeviceFilter(raw: unknown): string {
  const parts = Array.isArray(raw) ? raw.map((x) => String(x || "").toLowerCase().trim()) : String(raw || "all").toLowerCase().split(",").map((x) => x.trim());
  if (!parts.length || parts.includes("all") || parts.includes("*")) return "all";
  const picked = Array.from(new Set(parts.filter((x) => x === "ps3" || x === "ps4" || x === "ps5"))).sort();
  if (!picked.length || picked.length === 3) return "all";
  return picked.join(",");
}
function deviceFilterMatches(dfRaw: unknown, tierName?: string | null, consoleModel?: string | null): boolean {
  const df = String(dfRaw || "all").toLowerCase().trim();
  if (!df || df === "all") return true;
  const allowed = df.split(",").map((x) => x.trim()).filter(Boolean);
  if (!allowed.length || allowed.includes("all")) return true;
  // Strictly match active billed tier (so PS4 04 playing PS3 does NOT match PS4 promos!)
  const tn = String(tierName || "").toLowerCase().trim();
  const target = tn || String(consoleModel || "").toLowerCase().trim();
  return allowed.some((a) => target.includes(a));
}
async function evalAutoPromos(paidMins: number, tierName?: string | null, consoleModel?: string | null, drinkChoiceId?: number | null) {
  const empty = { bonus_minutes: 0, bonus_items: [] as Array<Record<string, unknown>>, bonus_choices: [] as Array<Record<string, unknown>>, discount_auto: 0, matched_promos: [] as Array<Record<string, unknown>> };
  if (paidMins <= 0) return empty;
  const nowMs = Date.now();
  const { data: rows } = await db.from("vouchers").select("*").eq("is_active", true).eq("auto_apply", true).order("priority", { ascending: true }).order("id", { ascending: true });
  const active = (rows || []).filter((v: Record<string, unknown>) => voucherStatus(v, nowMs) === "active" && Number(v.min_minutes || 0) > 0 && paidMins >= Number(v.min_minutes));
  if (!active.length) return empty;
  const wantedIds = new Set<number>();
  for (const v of active) {
    if (v.bonus_product_id) wantedIds.add(Number(v.bonus_product_id));
    if (Array.isArray(v.bonus_items_json)) {
      for (const spec of v.bonus_items_json as Array<Record<string, unknown>>) {
        if (spec.product_id) wantedIds.add(Number(spec.product_id));
        if (spec.default_product_id) wantedIds.add(Number(spec.default_product_id));
        if (Array.isArray(spec.options)) {
          for (const opt of spec.options as Array<Record<string, unknown>>) if (opt.id) wantedIds.add(Number(opt.id));
        }
      }
    }
  }
  const prodMap = new Map<number, Record<string, unknown>>();
  if (wantedIds.size) {
    const { data: prods } = await db.from("products").select("id,nama,harga,stok,is_active").in("id", Array.from(wantedIds));
    for (const p of prods || []) prodMap.set(Number(p.id), p);
  }
  let bonusMinutes = 0, discountAuto = 0;
  let nonStackLocked = false;
  const bonusItems: Array<Record<string, unknown>> = [];
  const bonusChoices: Array<Record<string, unknown>> = [];
  const matched: Array<Record<string, unknown>> = [];
  for (const v of active) {
    if (nonStackLocked && !v.stackable) continue;
    if (!deviceFilterMatches(v.device_filter, tierName, consoleModel)) continue;
    const minM = Number(v.min_minutes || 0);
    const reps = v.kelipatan ? Math.max(1, Math.floor(paidMins / minM)) : 1;
    const jenis = String(v.jenis || "bonus_menit").toLowerCase();
    let addedMin = 0, addedItemCnt = 0, addedDisc = 0;
    const bmEach = Number(v.bonus_minutes || (jenis === "bonus_menit" || jenis === "gratis_menit" ? v.nilai : 0) || 0);
    if (bmEach > 0) { addedMin = bmEach * reps; bonusMinutes += addedMin; }
    if (Array.isArray(v.bonus_items_json) && v.bonus_items_json.length) {
      for (const spec of v.bonus_items_json as Array<Record<string, unknown>>) {
        const qtyTot = Math.max(1, Number(spec.qty || 1)) * reps;
        if (spec.kind === "drink_choice" && Array.isArray(spec.options) && spec.options.length) {
          const opts = (spec.options as Array<Record<string, unknown>>).filter((o) => prodMap.get(Number(o.id))?.is_active);
          if (opts.length) bonusChoices.push({ label: String(spec.label || "Minuman"), qty: qtyTot, options: opts });
          const pickedOpt = opts.find((o) => drinkChoiceId && Number(o.id) === Number(drinkChoiceId))
            || opts.find((o) => spec.default_product_id && Number(o.id) === Number(spec.default_product_id))
            || opts[0];
          const pr = pickedOpt ? prodMap.get(Number(pickedOpt.id)) : null;
          if (pr && pr.is_active && (pr.stok === null || Number(pr.stok) >= qtyTot)) {
            bonusItems.push({ voucher_id: v.id, kode: v.kode, nama: v.nama, product_id: pr.id, product_nama: pr.nama, qty: qtyTot, harga: pr.harga });
            addedItemCnt++;
          }
        } else if (spec.product_id) {
          const pr = prodMap.get(Number(spec.product_id));
          if (pr && pr.is_active && (pr.stok === null || Number(pr.stok) >= qtyTot)) {
            bonusItems.push({ voucher_id: v.id, kode: v.kode, nama: v.nama, product_id: pr.id, product_nama: pr.nama, qty: qtyTot, harga: pr.harga });
            addedItemCnt++;
          }
        }
      }
    } else if (v.bonus_product_id) {
      const pr = prodMap.get(Number(v.bonus_product_id));
      const qtyTot = Math.max(1, Number(v.bonus_product_qty || 1)) * reps;
      if (pr && pr.is_active && (pr.stok === null || Number(pr.stok) >= qtyTot)) {
        bonusItems.push({ voucher_id: v.id, kode: v.kode, nama: v.nama, product_id: pr.id, product_nama: pr.nama, qty: qtyTot, harga: pr.harga });
        addedItemCnt++;
      }
    }
    if (jenis === "nominal" && Number(v.nilai || 0) > 0) { addedDisc = Number(v.nilai) * reps; discountAuto += addedDisc; }
    if (addedMin > 0 || addedItemCnt > 0 || addedDisc > 0) {
      matched.push({ id: v.id, kode: v.kode, nama: v.nama, jenis, reps, bonus_minutes: addedMin, bonus_item: bonusItems.map((i) => `${i.qty}x ${i.product_nama}`).join(", ") || null, discount_auto: addedDisc, terpakai: Number(v.terpakai || 0), expires_at: v.expires_at, stackable: Boolean(v.stackable), priority: Number(v.priority || 100) });
      if (!v.stackable) nonStackLocked = true;
    }
  }
  return { bonus_minutes: bonusMinutes, bonus_items: bonusItems, bonus_choices: bonusChoices, discount_auto: discountAuto, matched_promos: matched };
}
async function applyAutoPromos(pc: Record<string, unknown>, sessId: number | null, tierName: string, expIso: string, shiftId: number | null, cashier: string, memberId: number | null, promo: { bonus_minutes: number; bonus_items: Array<Record<string, unknown>>; matched_promos: Array<Record<string, unknown>> }) {
  if (promo.bonus_minutes > 0) {
    const lbl = promo.matched_promos.filter((m) => Number(m.bonus_minutes) > 0).map((m) => `${m.kode} (${m.nama})`).join(", ");
    await db.from("transactions").insert({
      pc_id: pc.id, pc_name: pc.name, session_id: sessId, kind: "bonus", tier: tierName || "PS",
      price_per_hour: 0, start_time: nowIso(), end_time: expIso, duration_minutes: promo.bonus_minutes,
      amount_paid: 0, discount_amount: 0, pay_method: "free", shift_id: shiftId, cashier,
      note: `Promo: ${lbl}`.slice(0, 250), member_id: memberId, receipt_token: randHex(12),
    });
  }
  for (const bi of promo.bonus_items) {
    const { data: sale } = await db.from("pos_sales").insert({
      shift_id: shiftId, pay_method: "free", seat: String(pc.name),
      note: `Promo: ${bi.kode} (${bi.nama})`.slice(0, 250), total: 0, cashier, receipt_token: randHex(12),
    }).select().single();
    if (sale) await db.from("pos_sale_items").insert({ sale_id: sale.id, product_id: bi.product_id, nama: `${bi.product_nama} (BONUS)`, harga: 0, qty: bi.qty, subtotal: 0 });
    const { data: pr } = await db.from("products").select("stok").eq("id", Number(bi.product_id)).maybeSingle();
    if (pr && pr.stok !== null) await db.from("products").update({ stok: Math.max(0, Number(pr.stok) - Number(bi.qty)) }).eq("id", Number(bi.product_id));
  }
  for (const m of promo.matched_promos) {
    await db.from("vouchers").update({ terpakai: Number(m.terpakai || 0) + 1 }).eq("id", Number(m.id));
  }
}
const fmtRpDot = (n: number) => `Rp ${Math.round(Math.abs(n)).toLocaleString("id-ID")}`;
const parseOptionalFloat = (raw: unknown): number | null => {
  if (raw === null || raw === undefined || raw === "" || raw === "null") return null;
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return null;
  return Math.min(50_000_000, Math.floor(n));
};
async function getShiftConfig() {
  const [floatRaw, policyRaw, winRaw] = await Promise.all([
    getSet("float_standar", null),
    getSet("cash_no_shift_policy", "require_shift"),
    getSet("shift_kas_fisik_window_min", 120),
  ]);
  const float_standar = parseOptionalFloat(floatRaw);
  const cash_no_shift_policy = String(policyRaw || "require_shift") === "warn_only" ? "warn_only" : "require_shift";
  const shift_kas_fisik_window_min = Math.max(15, Math.min(1440, Math.floor(Number(winRaw) || 120)));
  return { float_standar, float_recommended_min: 200_000, cash_no_shift_policy, shift_kas_fisik_window_min };
}
async function getLastClosedShift() {
  const { data } = await db.from("shifts").select("id,opened_by,closed_by,closed_at,kas_ditinggal,kas_fisik,setoran,handover_to,handover_status").eq("status", "tutup").order("id", { ascending: false }).limit(1).maybeSingle();
  return data || null;
}
async function getHandoverStaffCandidates(excludeUserId?: number | null) {
  const { data } = await db.from("users").select("id,username,full_name,role").eq("is_active", true).in("role", ["cashier", "supervisor", "teknisi", "owner", "admin"]).order("id");
  return (data || []).filter((x: Record<string, unknown>) => !excludeUserId || Number(x.id) !== Number(excludeUserId));
}
async function requireShiftForCash(payMethod: string): Promise<{ shift: { id: number } | null; blocked: Response | null }> {
  const { data: sh } = await db.from("shifts").select("id").eq("status", "buka").order("id", { ascending: false }).limit(1).maybeSingle();
  if (sh) return { shift: sh, blocked: null };
  if (String(payMethod || "").toLowerCase() === "tunai") {
    const cfg = await getShiftConfig();
    if (cfg.cash_no_shift_policy === "require_shift") {
      return {
        shift: null,
        blocked: err(409, "shift_required", "Belum ada shift kas aktif. Buka shift dulu sebelum menerima pembayaran tunai, supaya uang laci tercatat rapi."),
      };
    }
  }
  return { shift: null, blocked: null };
}
function formatShiftWaText(pre: Record<string, unknown>, sh: Record<string, unknown>, title: string, actorFull: string, actorUser: string) {
  const seh = Number(pre.kas_seharusnya ?? sh.kas_seharusnya ?? 0);
  const fis = sh.kas_fisik != null ? Number(sh.kas_fisik) : null;
  const sel = sh.selisih != null ? Number(sh.selisih) : (fis != null ? fis - seh : null);
  const dit = sh.kas_ditinggal != null ? Number(sh.kas_ditinggal) : null;
  const setoran = sh.setoran != null ? Number(sh.setoran) : (fis != null && dit != null ? fis - dit : null);
  const freeLine = Number(pre.sewa_free_count || 0) || Number(pre.fnb_free_count || 0)
    ? `\nGratis/Bonus: ${pre.sewa_free_count || 0} sesi (${pre.sewa_free_minutes || 0} mnt), ${pre.fnb_free_count || 0} item F&B`
    : "";
  const lines = [
    `*${title} - ${pre.cafe_name} (Shift #${sh.id})*`,
    `Kasir: ${actorFull} (@${actorUser})`,
    `Sewa Tunai: Rp${Number(pre.sewa_tunai || 0).toLocaleString("id-ID")} | QRIS: Rp${Number(pre.sewa_qris || 0).toLocaleString("id-ID")}`,
    ...(Number(pre.topup_tunai || 0) || Number(pre.topup_qris || 0)
      ? [`Top-up Saldo Tunai: Rp${Number(pre.topup_tunai || 0).toLocaleString("id-ID")} | QRIS: Rp${Number(pre.topup_qris || 0).toLocaleString("id-ID")}`]
      : []),
    `F&B Tunai: Rp${Number(pre.fnb_tunai || 0).toLocaleString("id-ID")} | QRIS: Rp${Number(pre.fnb_qris || 0).toLocaleString("id-ID")}`,
    `Pengeluaran Laci: Rp${Number(pre.pengeluaran_laci || 0).toLocaleString("id-ID")}${freeLine}`,
    `Seharusnya di laci: Rp${seh.toLocaleString("id-ID")}`,
  ];
  if (fis != null) {
    lines.push(`Fisik dihitung: Rp${fis.toLocaleString("id-ID")}`);
    lines.push(`Selisih: Rp${Number(sel || 0).toLocaleString("id-ID")}`);
  } else {
    lines.push(`Catatan: Kas fisik belum dihitung manual.`);
  }
  if (dit != null) {
    lines.push(`Serah terima: laci disisakan Rp${dit.toLocaleString("id-ID")} untuk kasir berikutnya.`);
    if (setoran != null) lines.push(`Setoran ke Owner: Rp${setoran.toLocaleString("id-ID")}`);
  }
  if (sh.handover_to) {
    lines.push(`Diterima oleh: @${sh.handover_to}`);
  }
  if (sh.catatan) lines.push(`Ket: ${String(sh.catatan)}`);
  return lines.join("\n");
}
async function awardPoints(memberId: unknown, amountPaid: number, ref: string, actor: string): Promise<number> {
  const mid = Number(memberId || 0), amt = Math.floor(Number(amountPaid) || 0);
  if (!mid || amt <= 0) return 0;
  try {
    const { data, error } = await db.rpc("award_member_points_if_active", { p_member_id: mid, p_amount_paid: amt, p_ref: ref.slice(0, 120), p_actor: actor.slice(0, 64) });
    return error ? 0 : Math.max(0, Number(data || 0));
  } catch { return 0; }
}
async function recordPlayActivity(memberId: unknown, minutes: number, paidRp: number, ref: string, actor: string): Promise<void> {
  const mid = Number(memberId || 0), mins = Math.max(0, Math.floor(Number(minutes) || 0));
  if (!mid || mins <= 0) return;
  try {
    await db.rpc("record_member_play_activity_atomic", {
      p_member_id: mid, p_minutes: mins, p_paid_rp: Math.max(0, Math.floor(Number(paidRp) || 0)),
      p_ref: ref.slice(0, 120), p_actor: actor.slice(0, 64),
    });
  } catch { /* non-blocking best effort */ }
}
async function resolveHourlyRate(tier: Record<string, unknown> | null): Promise<{ price_per_hour: number; happy_hour_name: string | null }> {
  const fallback = Number(tier?.price_per_hour || 0);
  if (!tier || fallback <= 0) return { price_per_hour: fallback, happy_hour_name: null };
  try {
    const { data: rules } = await db.from("happy_hour_rules").select("*").eq("is_active", true);
    const hh = pickHappyHourPrice(rules || [], tier.id ? Number(tier.id) : null, fallback);
    return { price_per_hour: hh.price, happy_hour_name: hh.rule_name };
  } catch {
    return { price_per_hour: fallback, happy_hour_name: null };
  }
}
async function deductPointsRefundDetail(memberId: unknown, refundAmt: number, ref: string, actor: string, earnedAt?: string | null): Promise<{ deducted: number; owed: number; shortfall: number }> {
  const mid = Number(memberId || 0), amt = Math.floor(Number(refundAmt) || 0);
  if (!mid || amt <= 0) return { deducted: 0, owed: 0, shortfall: 0 };
  try {
    const { data, error } = await db.rpc("deduct_member_points_on_refund_detail", {
      p_member_id: mid, p_refund_amount: amt, p_ref: ref.slice(0, 120), p_actor: actor.slice(0, 64), p_earned_at: earnedAt || null,
    });
    if (error || !data || typeof data !== "object") return { deducted: 0, owed: 0, shortfall: 0 };
    const d = data as Record<string, unknown>;
    return { deducted: Math.max(0, Number(d.deducted || 0)), owed: Math.max(0, Number(d.owed || 0)), shortfall: Math.max(0, Number(d.shortfall || 0)) };
  } catch { return { deducted: 0, owed: 0, shortfall: 0 }; }
}
const isNonCashPay = (pm: unknown) => { const s = String(pm || "").toLowerCase(); return s === "free" || s === "poin"; };
async function todaySum(dateStr?: string | null) {
  const { startIso, endIso } = wibDayBounds(dateStr);
  const [{ data: txs }, { data: sales }] = await Promise.all([
    db.from("transactions").select("amount_paid,duration_minutes,is_void,pay_method,kind").gte("sold_at", startIso).lte("sold_at", endIso),
    db.from("pos_sales").select("total,pay_method").gte("sold_at", startIso).lte("sold_at", endIso),
  ]);
  const v = (txs || []).filter((t: Record<string, unknown>) => !t.is_void && t.kind !== "topup");
  const paidTx = v.filter((t: Record<string, unknown>) => !isNonCashPay(t.pay_method));
  const freeTx = v.filter((t: Record<string, unknown>) => String(t.pay_method || "").toLowerCase() === "free");
  const paidSales = (sales || []).filter((x: Record<string, unknown>) => !isNonCashPay(x.pay_method));
  const sewa = paidTx.reduce((a: number, t: Record<string, unknown>) => a + Number(t.amount_paid || 0), 0);
  const fnb = paidSales.reduce((a: number, x: Record<string, unknown>) => a + Number(x.total || 0), 0);
  const topup = (txs || []).filter((t: Record<string, unknown>) => !t.is_void && t.kind === "topup").reduce((a: number, t: Record<string, unknown>) => a + Number(t.amount_paid || 0), 0);
  return {
    total_amount: sewa + fnb, transaction_count: paidTx.length + paidSales.length,
    session_count: paidTx.length, minutes_sold: paidTx.reduce((a: number, t: Record<string, unknown>) => a + Number(t.duration_minutes || 0), 0),
    free_count: freeTx.length, free_minutes: freeTx.reduce((a: number, t: Record<string, unknown>) => a + Number(t.duration_minutes || 0), 0),
    fnb_amount: fnb, fnb_count: paidSales.length, topup_amount: topup,
  };
}
const EXPENSE_LABELS: Record<string, string> = {
  fnb: "F&B / Dapur", operasional: "Operasional", sparepart: "Sparepart & Perbaikan",
  utilitas: "Listrik, Air & Internet", gaji: "Gaji & Bonus", lainnya: "Lainnya",
};
const VALID_UNITS = new Set(["pcs", "pack", "dus", "bks", "btl", "kg", "liter", "galon", "tabung", "unit", "paket", "lainnya"]);
function decorateExpense(e: Record<string, unknown>) {
  const kat = String(e.kategori || "operasional").toLowerCase();
  const items = Array.isArray(e.items_json) ? e.items_json : [];
  return { ...e, kategori_label: EXPENSE_LABELS[kat] || kat, items };
}
async function buildShiftReport(sh: Record<string, unknown>) {
  const [txsR, salesR, expsR, br, openerR] = await Promise.all([
    db.from("transactions").select("id,pc_name,kind,tier,duration_minutes,amount_paid,discount_amount,pay_method,split_tunai,split_qris,cashier,note,is_void,sold_at").eq("shift_id", sh.id).order("sold_at", { ascending: true }),
    db.from("pos_sales").select("id,pay_method,split_tunai,split_qris,seat,note,total,cashier,sold_at,pos_sale_items(nama,qty,harga,subtotal)").eq("shift_id", sh.id).order("sold_at", { ascending: true }),
    db.from("expenses").select("id,kategori,jumlah,keterangan,sumber,status,nama_item,qty,satuan,harga_satuan,supplier,items_json,created_by,created_at").eq("shift_id", sh.id).order("created_at", { ascending: true }),
    getBrand(),
    sh.opened_by ? db.from("users").select("username,full_name").eq("id", Number(sh.opened_by)).maybeSingle() : Promise.resolve({ data: null }),
  ]);
  const validTx = (txsR.data || []).filter((t: Record<string, unknown>) => !t.is_void);
  const topupTx = validTx.filter((t: Record<string, unknown>) => t.kind === "topup");
  const nonTopupTx = validTx.filter((t: Record<string, unknown>) => t.kind !== "topup");
  const freeTx = nonTopupTx.filter((t: Record<string, unknown>) => String(t.pay_method || "").toLowerCase() === "free");
  const paidTx = nonTopupTx.filter((t: Record<string, unknown>) => !isNonCashPay(t.pay_method));
  const allSales = salesR.data || [];
  const freeSales = allSales.filter((s: Record<string, unknown>) => String(s.pay_method || "").toLowerCase() === "free");
  const paidSales = allSales.filter((s: Record<string, unknown>) => !isNonCashPay(s.pay_method));
  const activeExps = (expsR.data || []).filter((e: Record<string, unknown>) => e.status === "aktif");
  const st = paidTx.reduce((a: number, t: Record<string, unknown>) => a + (t.pay_method === "tunai" ? Number(t.amount_paid || 0) : t.pay_method === "split" ? Number(t.split_tunai || 0) : 0), 0);
  const sq = paidTx.reduce((a: number, t: Record<string, unknown>) => a + (t.pay_method === "qris" ? Number(t.amount_paid || 0) : t.pay_method === "split" ? Number(t.split_qris || 0) : 0), 0);
  const tt = topupTx.filter((t: Record<string, unknown>) => t.pay_method === "tunai").reduce((a: number, t: Record<string, unknown>) => a + Number(t.amount_paid || 0), 0);
  const tq = topupTx.filter((t: Record<string, unknown>) => t.pay_method === "qris").reduce((a: number, t: Record<string, unknown>) => a + Number(t.amount_paid || 0), 0);
  const ft = paidSales.reduce((a: number, s: Record<string, unknown>) => a + (s.pay_method === "tunai" ? Number(s.total || 0) : s.pay_method === "split" ? Number(s.split_tunai || 0) : 0), 0);
  const fq = paidSales.reduce((a: number, s: Record<string, unknown>) => a + (s.pay_method === "qris" ? Number(s.total || 0) : s.pay_method === "split" ? Number(s.split_qris || 0) : 0), 0);
  const pl = activeExps.filter((e: Record<string, unknown>) => e.sumber === "laci").reduce((a: number, e: Record<string, unknown>) => a + Number(e.jumlah || 0), 0);
  const pr = activeExps.filter((e: Record<string, unknown>) => e.sumber !== "laci").reduce((a: number, e: Record<string, unknown>) => a + Number(e.jumlah || 0), 0);
  const paidMin = paidTx.reduce((a: number, t: Record<string, unknown>) => a + Number(t.duration_minutes || 0), 0);
  const freeMin = freeTx.reduce((a: number, t: Record<string, unknown>) => a + Number(t.duration_minutes || 0), 0);
  return {
    ...sh,
    cafe_name: br.cafe_name,
    cafe_phone: br.cafe_phone || "",
    opened_by_username: openerR?.data?.username || null,
    opened_by_name: openerR?.data?.full_name || openerR?.data?.username || null,
    sewa_tunai: st, sewa_qris: sq, sewa_count: paidTx.length, sewa_minutes: paidMin,
    topup_tunai: tt, topup_qris: tq, topup_count: topupTx.length,
    sewa_free_count: freeTx.length, sewa_free_minutes: freeMin,
    fnb_tunai: ft, fnb_qris: fq, fnb_count: paidSales.length, fnb_free_count: freeSales.length,
    pengeluaran_laci: pl, pengeluaran_rekening: pr,
    kas_seharusnya: Number(sh.kas_awal || 0) + st + ft + tt - pl,
    transactions: validTx,
    pos_sales: allSales.map((s: Record<string, unknown>) => ({ ...s, items: s.pos_sale_items || [] })),
    expenses: activeExps.map((e: Record<string, unknown>) => decorateExpense(e)),
  };
}
function haversineMeters(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const R = 6371000, rad = (d: number) => (d * Math.PI) / 180;
  const dLat = rad(lat2 - lat1), dLng = rad(lng2 - lng1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

async function claimIdempotency(req: Request, body: Record<string, unknown>, scope: string): Promise<{ key: string | null; cached: Response | null }> {
  const raw = String(req.headers.get("x-idempotency-key") || body.client_req_id || "").trim();
  if (!raw || raw.length < 8 || raw.length > 128) return { key: null, cached: null };
  const key = `${scope}:${raw}`;
  const { error } = await db.from("idempotency_keys").insert({ key, scope, status_code: 0, response_json: { pending: true } });
  if (!error) return { key, cached: null };
  if (error.code !== "23505") return { key: null, cached: null };
  const { data: ex } = await db.from("idempotency_keys").select("status_code,response_json").eq("key", key).maybeSingle();
  if (ex && Number(ex.status_code) > 0) return { key: null, cached: json(ex.response_json, Number(ex.status_code)) };
  return { key: null, cached: err(409, "duplicate_in_flight", "Permintaan sedang diproses, jangan klik dua kali.") };
}
async function finishIdempotency(key: string | null, status: number, payload: unknown) {
  if (!key) return;
  try { await db.from("idempotency_keys").update({ status_code: status, response_json: payload }).eq("key", key); } catch { /* noop */ }
}
async function clearIdempotency(key: string | null) {
  if (!key) return;
  try { await db.from("idempotency_keys").delete().eq("key", key); } catch { /* noop */ }
}
async function hasRecentDupTx(pcId: number, cashier: string, kind: string, durMin: number, pay: string, windowMs = 3000): Promise<boolean> {
  const since = new Date(Date.now() - windowMs).toISOString();
  const { data } = await db.from("transactions").select("id").eq("pc_id", pcId).eq("cashier", cashier).eq("kind", kind).eq("duration_minutes", durMin).eq("pay_method", pay).eq("is_void", false).gte("sold_at", since).limit(1);
  return Boolean(data && data.length > 0);
}

Deno.serve(async (req: Request) => {
  const reqCors = corsFor(req, "Authorization, Content-Type, X-Webhook-Secret, X-Idempotency-Key");
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: reqCors });
  const applyCors = (res: Response) => withCors(res, reqCors);
  const handle = async (): Promise<Response> => {
  const url = new URL(req.url), path = getPath(url), method = req.method;
  try {
    if (path === "/api/health" && method === "GET") return json({ status: "ok", backend: "billing-api", version: "1.6.2" });

    if (path === "/api/public/billboard" && method === "GET") {
      const [b, pcsR, tiersR, qR, tR, vR, pR] = await Promise.all([
        getBrand(), db.from("pcs").select("*").eq("is_hidden", false).order("sort_order").order("id"),
        db.from("pricing").select("*").eq("is_active", true).order("sort_order"),
        db.from("lounge_queues").select("id").in("status", ["antre", "ditahan"]),
        db.from("tournaments").select("slug,nama,game,status,hadiah").in("status", ["pendaftaran", "berjalan"]),
        db.from("vouchers").select("*").eq("is_active", true).eq("auto_apply", true).order("id"),
        db.from("products").select("id,nama").eq("is_active", true),
      ]);
      const pName = new Map<number, string>((pR.data || []).map((x: { id: number; nama: string }) => [Number(x.id), x.nama]));
      const promos = (vR.data || []).filter((v: Record<string, unknown>) => voucherStatus(v) === "active").sort((a: Record<string, unknown>, b: Record<string, unknown>) => Number(a.priority || 100) - Number(b.priority || 100)).map((v: Record<string, unknown>) => ({
        kode: v.kode, nama: v.nama, jenis: v.jenis, min_minutes: v.min_minutes || 0,
        bonus_minutes: v.bonus_minutes || 0, bonus_product_id: v.bonus_product_id || null,
        bonus_product_nama: v.bonus_product_id ? (pName.get(Number(v.bonus_product_id)) || null) : null,
        bonus_product_qty: v.bonus_product_qty || 1, bonus_items_json: v.bonus_items_json || null,
        kelipatan: Boolean(v.kelipatan), device_filter: v.device_filter || "all", expires_at: v.expires_at || null,
      }));
      return json({
        cafe_name: b.cafe_name, cafe_address: b.cafe_address, cafe_phone: b.cafe_phone,
        maps_url: b.maps_url, open_hours: b.open_hours, running_text: b.running_text, logo_url: b.logo_url,
        qris_merchant_name: b.qris_merchant_name, qris_nmid: b.qris_nmid,
        pcs: (pcsR.data || []).map((p: Record<string, unknown>) => { const d = pcDict(p); return { id: d.id, name: d.name, device_type: d.device_type, console_model: d.console_model, status: d.status, kategori: d.kategori, is_cleaning: d.is_cleaning, remaining_seconds: d.remaining_seconds }; }),
        tiers: tiersR.data || [], promos, slides: [], tournaments: tR.data || [], queue_count: (qR.data || []).length, server_time: nowIso(),
      });
    }

    if (path === "/api/pcs" && method === "GET") {
      const u = await reqRole(req, "staff"); if (u instanceof Response) return u;
      const [pcsR, tiersR, today, b] = await Promise.all([
        db.from("pcs").select("*").eq("is_hidden", false).order("sort_order").order("id"),
        db.from("pricing").select("*").eq("is_active", true).order("sort_order"),
        todaySum(), getBrand(),
      ]);
      return json({ pcs: (pcsR.data || []).map(pcDict), tiers: tiersR.data || [], today, server_time: nowIso(), meta: { cafe_name: b.cafe_name, currency_symbol: "Rp", currency_thousands_sep: ".", pricing_round_to: 100, timezone: "Asia/Jakarta" } });
    }

    if (path === "/api/pricing/quote" && method === "GET") {
      const u = await reqRole(req, "staff"); if (u instanceof Response) return u;
      const mins = Math.max(1, Math.min(1440, Number(url.searchParams.get("minutes") || 60))), tid = Number(url.searchParams.get("tier_id") || 0);
      const pay = String(url.searchParams.get("pay_method") || "tunai").toLowerCase();
      const cModel = url.searchParams.get("console_model") || "";
      const t = tid ? (await db.from("pricing").select("*").eq("id", tid).maybeSingle()).data : null;
      const effRate = t ? await resolveHourlyRate(t) : { price_per_hour: 0, happy_hour_name: null };
      const baseAmt = pay === "free" ? 0 : (t ? computePrice(effRate.price_per_hour, mins) : 0);
      const promo = pay === "free" ? { bonus_minutes: 0, bonus_items: [], discount_auto: 0, matched_promos: [] } : await evalAutoPromos(mins, t?.tier_name, cModel);
      return json({
        tier: t?.tier_name || "PS", minutes: mins, amount: Math.max(0, baseAmt - promo.discount_auto), base_amount: baseAmt,
        price_per_hour: effRate.price_per_hour, happy_hour_name: effRate.happy_hour_name,
        promo_preview: { ...promo, total_minutes: mins + promo.bonus_minutes },
      });
    }

    const ssM = path.match(/^\/api\/pcs\/(\d+)\/sessions$/);
    if (ssM && method === "POST") {
      const u = await reqRole(req, "staff"); if (u instanceof Response) return u;
      const body = await rBody(req);
      const idem = await claimIdempotency(req, body, `start:${ssM[1]}:${u.id}`);
      if (idem.cached) return idem.cached;
      try {
        const { data: pc } = await db.from("pcs").select("*").eq("id", Number(ssM[1])).maybeSingle();
        if (!pc) { await clearIdempotency(idem.key); return err(404, "pc_not_found", "Unit tidak ditemukan."); }
        const useS = Math.max(0, Math.floor(Number(body.use_saved_minutes) || 0)), mins = Math.max(0, Math.floor(Number(body.minutes) || 0));
        const tid = body.tier_id ? Number(body.tier_id) : pc.default_tier_id;
        const tier = tid ? (await db.from("pricing").select("*").eq("id", tid).maybeSingle()).data : null;
        const pay = String(body.pay_method || "tunai").toLowerCase();
        if (!["tunai", "qris", "transfer", "saldo", "saved_minutes", "free", "split"].includes(pay)) {
          await clearIdempotency(idem.key); return err(422, "invalid_pay_method", "Metode pembayaran tidak valid.");
        }
        if (!idem.key && await hasRecentDupTx(Number(pc.id), String(u.username), useS > 0 && mins === 0 ? "saved_minutes" : "sale", mins + useS, pay, 3500)) {
          return err(409, "duplicate_request", "Sesi baru saja dibuat beberapa detik lalu. Cek status unit terlebih dahulu.");
        }
        const tierName = tier?.tier_name || String(pc.console_model || "PS").toUpperCase();
        const applyPromo = pay !== "free" && !body.is_open_billing && body.apply_promo !== false && mins > 0;
        const promo = applyPromo ? await evalAutoPromos(mins, tierName, pc.console_model, body.promo_drink_id ? Number(body.promo_drink_id) : null) : { bonus_minutes: 0, bonus_items: [], bonus_choices: [], discount_auto: 0, matched_promos: [] };
        const effRate = await resolveHourlyRate(tier);
        const totM = mins + useS + promo.bonus_minutes;
        const grossAmt = mins > 0 && tier ? computePrice(effRate.price_per_hour, mins) : 0;
        const manualDisc = Math.max(0, Math.min(grossAmt, Math.floor(Number(body.discount_amount) || 0)));
        const disc = pay === "free" ? 0 : (manualDisc > 0 ? manualDisc : promo.discount_auto);
        const amt = pay === "free" ? 0 : Math.max(0, grossAmt - disc);
        let spTunai = 0, spQris = 0;
        if (pay === "split") {
          spTunai = Math.max(0, Math.floor(Number(body.split_tunai) || 0));
          spQris = Math.max(0, Math.floor(Number(body.split_qris) || 0));
          if (spTunai + spQris !== amt || (spTunai === 0 && spQris === 0 && amt > 0)) {
            await clearIdempotency(idem.key); return err(422, "invalid_split", `Total split tunai + QRIS harus sama dengan Rp${amt.toLocaleString("id-ID")}.`);
          }
        }
        let mName: string | null = null, mUser: string | null = null, mWa: string | null = null;
        if (body.member_id) {
          const { data: m } = await db.from("members").select("*").eq("id", Number(body.member_id)).maybeSingle();
          if (!m) { await clearIdempotency(idem.key); return err(404, "member_not_found", "Member tidak ditemukan."); }
          mName = m.nama; mWa = normWa(await piiDec(m.hp));
          const { data: mu } = await db.from("users").select("username").eq("member_id", m.id).maybeSingle();
          mUser = mu?.username || m.kode || m.nama;
          if (useS > 0) {
            const curCredit = Number(m.saved_credit_rp || 0);
            const curSaved = Number(m.saved_minutes || 0);
            const rate = Number(tier?.price_per_hour || 0);
            if (curCredit > 0 && rate > 0) {
              const needRp = computePrice(rate, useS);
              if (curCredit < needRp) {
                const maxEq = Math.floor((curCredit * 60) / rate);
                await clearIdempotency(idem.key);
                return err(409, "saved_credit_insufficient", `Kredit waktu tersimpan Rp${curCredit.toLocaleString("id-ID")} tidak cukup untuk ${useS}m ${tierName} (butuh Rp${needRp.toLocaleString("id-ID")} — setara ${maxEq}m).`);
              }
              const nextCredit = Math.max(0, curCredit - needRp);
              const nextSaved = nextCredit === 0 ? 0 : Math.max(0, Math.floor((nextCredit / curCredit) * Math.max(1, curSaved)));
              const { data: dM } = await db.from("members").update({ saved_minutes: nextSaved, saved_credit_rp: nextCredit, updated_at: nowIso() }).eq("id", m.id).gte("saved_credit_rp", needRp).select().maybeSingle();
              if (!dM) { await clearIdempotency(idem.key); return err(409, "saved_credit_insufficient", "Kredit waktu tersimpan member tidak cukup."); }
              await db.from("member_mutasi").insert({ member_id: m.id, jenis: "pakai_waktu", jumlah: -useS, saldo_akhir: dM.saldo, keterangan: `Pakai ${useS}m ${tierName} di ${pc.name} (kredit Rp${needRp.toLocaleString("id-ID")})`, created_by: u.username });
            } else {
              const { data: dM } = await db.from("members").update({ saved_minutes: curSaved - useS, updated_at: nowIso() }).eq("id", m.id).gte("saved_minutes", useS).select().maybeSingle();
              if (!dM) { await clearIdempotency(idem.key); return err(409, "saved_minutes_insufficient", "Sisa waktu member tidak cukup."); }
              await db.from("member_mutasi").insert({ member_id: m.id, jenis: "pakai_waktu", jumlah: -useS, saldo_akhir: dM.saldo, keterangan: `Pakai ${useS}m di ${pc.name}`, created_by: u.username });
            }
          }
          if (pay === "saldo" && amt > 0) { const { data: dM } = await db.from("members").update({ saldo: m.saldo - amt }).eq("id", m.id).gte("saldo", amt).select().maybeSingle(); if (!dM) { await clearIdempotency(idem.key); return err(409, "saldo_insufficient", "Saldo member tidak cukup."); } await db.from("member_mutasi").insert({ member_id: m.id, jenis: "pakai_saldo", jumlah: -amt, saldo_akhir: dM.saldo, keterangan: `Bayar sesi ${pc.name}`, created_by: u.username }); }
        }
        const rTok = randHex(12), b = await getBrand(), invUrl = invoiceUrl(String(b.public_url), rTok);
        const expIso = body.is_open_billing ? new Date(Date.now() + 86400_000).toISOString() : new Date(Date.now() + totM * 60_000).toISOString();
        const { shift: sh, blocked: shBlock } = await requireShiftForCash(pay === "split" && spTunai > 0 ? "tunai" : pay);
        if (shBlock) { await clearIdempotency(idem.key); return shBlock; }
        await db.from("sessions").update({ status: "ended", ended_at: nowIso(), end_reason: "replaced" }).eq("pc_id", pc.id).eq("status", "active");
        const { data: sess } = await db.from("sessions").insert({ pc_id: pc.id, tier_id: tier?.id || null, tier_name: tierName, status: "active", started_at: nowIso(), expires_at: expIso, minutes_purchased: totM, total_paid: amt, created_by: u.id, cashier: u.username, is_open_billing: Boolean(body.is_open_billing), member_id: body.member_id ? Number(body.member_id) : null }).select().single();
        const { data: tx } = await db.from("transactions").insert({ pc_id: pc.id, pc_name: pc.name, session_id: sess?.id || null, kind: useS > 0 && mins === 0 ? "saved_minutes" : "sale", tier: tierName, price_per_hour: pay === "free" ? 0 : effRate.price_per_hour, start_time: nowIso(), end_time: expIso, duration_minutes: mins + useS, amount_paid: amt, discount_amount: disc, pay_method: pay, split_tunai: spTunai, split_qris: spQris, shift_id: sh?.id || null, cashier: u.username, note: [body.note ? String(body.note) : "", effRate.happy_hour_name ? `[${effRate.happy_hour_name}]` : ""].filter(Boolean).join(" ").trim() || null, member_id: body.member_id ? Number(body.member_id) : null, receipt_token: rTok }).select().single();
        if (promo.matched_promos.length) await applyAutoPromos(pc, sess?.id || null, tierName, expIso, sh?.id || null, String(u.username), body.member_id ? Number(body.member_id) : null, promo);
        await db.from("pcs").update({ status: "in_use", active_tier: tierName, session_started_at: nowIso(), session_expires_at: expIso, session_cashier: u.username, session_minutes: totM, session_total_paid: amt, session_member_id: body.member_id ? Number(body.member_id) : null, session_member_name: mName, is_open_billing: Boolean(body.is_open_billing), is_paused: false }).eq("id", pc.id);
        if (mWa) await sendWaHub(
          mWa,
          "invoice_session",
          {
            nama: mName || "Player",
            username: mUser || mName || "Player",
            unit: pc.name,
            tier: tierName,
            durasi: `${mins + useS} menit`,
            bonus_line: promo.bonus_minutes ? `\nBonus: +${promo.bonus_minutes} mnt GRATIS` : "",
            total: amt.toLocaleString("id-ID"),
            metode: pay.toUpperCase(),
            invoice_url: invUrl,
          },
          `Halo ${mName || "Player"} (@${mUser || mName || "Player"})!\n\n*Struk ${b.cafe_name}*\nUnit: ${pc.name} (${tierName})\nDurasi: ${mins + useS} mnt${promo.bonus_minutes ? ` (+${promo.bonus_minutes} mnt GRATIS)` : ""}\nTotal: Rp${amt.toLocaleString("id-ID")} (${pay})\n\nUnduh struk:\n${invUrl}`,
        );
        const pointsEarned = (body.member_id && amt > 0 && !["free", "saved_minutes", "poin"].includes(pay))
          ? await awardPoints(body.member_id, amt, tx?.id ? `TX-${tx.id}` : `SES-${sess?.id || Date.now()}`, String(u.username))
          : 0;
        if (body.member_id && (mins + useS) > 0) {
          await recordPlayActivity(body.member_id, mins + useS, amt, tx?.id ? `TX-${tx.id}` : `SES-${sess?.id || Date.now()}`, String(u.username));
        }
        const out = { session: sess, transaction: tx, invoice_url: invUrl, happy_hour_name: effRate.happy_hour_name, bonus_minutes: promo.bonus_minutes, bonus_items: promo.bonus_items, applied_promos: promo.matched_promos, points_earned: pointsEarned };
        await finishIdempotency(idem.key, 201, out);
        await broadcastPing(["pcs", "shifts"]);
        return json(out, 201);
      } catch (e) { await clearIdempotency(idem.key); throw e; }
    }

    const extM = path.match(/^\/api\/sessions\/(\d+)\/extend$/);
    if (extM && method === "POST") {
      const u = await reqRole(req, "staff"); if (u instanceof Response) return u;
      const body = await rBody(req), sid = Number(extM[1]);
      const idem = await claimIdempotency(req, body, `extend:${sid}:${u.id}`);
      if (idem.cached) return idem.cached;
      try {
        const { data: pc } = await db.from("pcs").select("*").eq("id", sid).maybeSingle();
        if (!pc) { await clearIdempotency(idem.key); return err(404, "not_found", "Sesi/unit tidak ditemukan."); }
        const addM = parsePosInt(body.minutes ?? 30, 1, 1440);
        if (addM === null) { await clearIdempotency(idem.key); return err(422, "invalid_minutes", "Menit tambahan 1-1440."); }
        const pay = String(body.pay_method || "tunai").toLowerCase();
        if (!["tunai", "qris", "transfer", "saldo", "saved_minutes", "free", "split"].includes(pay)) {
          await clearIdempotency(idem.key); return err(422, "invalid_pay_method", "Metode pembayaran tidak valid.");
        }
        if (!idem.key && await hasRecentDupTx(Number(pc.id), String(u.username), "add_time", addM, pay, 3500)) {
          return err(409, "duplicate_request", `Penambahan ${addM} mnt di ${pc.name} baru saja tercatat. Tunggu beberapa detik jika ingin menambah lagi.`);
        }
        const ce = pc.session_expires_at ? new Date(pc.session_expires_at).getTime() : Date.now();
        const { data: allTiers } = await db.from("pricing").select("*").eq("is_active", true);
        const tier = (allTiers || []).find((t: Record<string, unknown>) => pc.active_tier && String(t.tier_name).toUpperCase() === String(pc.active_tier).toUpperCase())
          || (allTiers || []).find((t: Record<string, unknown>) => pc.default_tier_id && t.id === pc.default_tier_id) || null;
        const tierName = tier?.tier_name || String(pc.active_tier || pc.console_model || "PS").toUpperCase();
        const applyPromo = pay !== "free" && body.apply_promo !== false;
        const promo = applyPromo ? await evalAutoPromos(addM, tierName, pc.console_model, body.promo_drink_id ? Number(body.promo_drink_id) : null) : { bonus_minutes: 0, bonus_items: [], bonus_choices: [], discount_auto: 0, matched_promos: [] };
        const effRate = await resolveHourlyRate(tier);
        const amt = pay === "free" ? 0 : Math.max(0, (tier ? computePrice(effRate.price_per_hour, addM) : 0) - promo.discount_auto);
        let spTunai = 0, spQris = 0;
        if (pay === "split") {
          spTunai = Math.max(0, Math.floor(Number(body.split_tunai) || 0));
          spQris = Math.max(0, Math.floor(Number(body.split_qris) || 0));
          if (spTunai + spQris !== amt || (spTunai === 0 && spQris === 0 && amt > 0)) {
            await clearIdempotency(idem.key); return err(422, "invalid_split", `Total split tunai + QRIS harus sama dengan Rp${amt.toLocaleString("id-ID")}.`);
          }
        }
        const totalAddM = addM + promo.bonus_minutes;
        const newExpIso = new Date(Math.max(Date.now(), ce) + totalAddM * 60_000).toISOString();
        const rTok = randHex(12), b = await getBrand();
        const { shift: sh, blocked: shBlock } = await requireShiftForCash(pay === "split" && spTunai > 0 ? "tunai" : pay);
        if (shBlock) { await clearIdempotency(idem.key); return shBlock; }
        await db.from("pcs").update({ status: "in_use", active_tier: tierName, is_paused: false, session_expires_at: newExpIso, session_minutes: (pc.session_minutes || 0) + totalAddM, session_total_paid: (pc.session_total_paid || 0) + amt }).eq("id", pc.id);
        const { data: actSess } = await db.from("sessions").select("id,minutes_added,total_paid").eq("pc_id", pc.id).eq("status", "active").order("id", { ascending: false }).limit(1).maybeSingle();
        if (actSess) await db.from("sessions").update({ expires_at: newExpIso, minutes_added: (actSess.minutes_added || 0) + totalAddM, total_paid: (actSess.total_paid || 0) + amt }).eq("id", actSess.id);
        const { data: tx } = await db.from("transactions").insert({
          pc_id: pc.id, pc_name: pc.name, session_id: actSess?.id || null, kind: "add_time", tier: tierName,
          price_per_hour: pay === "free" ? 0 : effRate.price_per_hour, duration_minutes: addM,
          amount_paid: amt, discount_amount: pay === "free" ? 0 : promo.discount_auto, pay_method: pay, split_tunai: spTunai, split_qris: spQris,
          shift_id: sh?.id || null, cashier: u.username, note: [body.note ? String(body.note) : "", effRate.happy_hour_name ? `[${effRate.happy_hour_name}]` : ""].filter(Boolean).join(" ").trim() || null,
          member_id: pc.session_member_id || null, receipt_token: rTok,
        }).select().single();
        if (promo.matched_promos.length) await applyAutoPromos(pc, actSess?.id || null, tierName, newExpIso, sh?.id || null, String(u.username), pc.session_member_id || null, promo);
        const pointsEarned = (pc.session_member_id && amt > 0 && !["free", "saved_minutes", "poin"].includes(pay))
          ? await awardPoints(pc.session_member_id, amt, tx?.id ? `TX-${tx.id}` : `EXT-${pc.id}-${Date.now()}`, String(u.username))
          : 0;
        if (pc.session_member_id && addM > 0) {
          await recordPlayActivity(pc.session_member_id, addM, amt, tx?.id ? `TX-${tx.id}` : `EXT-${pc.id}-${Date.now()}`, String(u.username));
        }
        const out = { transaction: tx, invoice_url: invoiceUrl(String(b.public_url), rTok), delivered: true, happy_hour_name: effRate.happy_hour_name, bonus_minutes: promo.bonus_minutes, bonus_items: promo.bonus_items, applied_promos: promo.matched_promos, points_earned: pointsEarned };
        await finishIdempotency(idem.key, 200, out);
        await broadcastPing(["pcs", "shifts"]);
        return json(out);
      } catch (e) { await clearIdempotency(idem.key); throw e; }
    }

    const redM = path.match(/^\/api\/sessions\/(\d+)\/reduce$/);
    if (redM && method === "POST") {
      const u = await reqRole(req, "staff"); if (u instanceof Response) return u;
      const body = await rBody(req), sid = Number(redM[1]);
      const idem = await claimIdempotency(req, body, `reduce:${sid}:${u.id}`);
      if (idem.cached) return idem.cached;
      try {
        const { data: pc } = await db.from("pcs").select("*").eq("id", sid).maybeSingle();
        if (!pc || pc.status !== "in_use") { await clearIdempotency(idem.key); return err(404, "not_found", "Sesi aktif tidak ditemukan."); }
        if (pc.is_open_billing) { await clearIdempotency(idem.key); return err(409, "open_billing", "Pengurangan waktu tidak tersedia untuk mode Open Billing."); }
        const reqMin = parsePosInt(body.minutes ?? 30, 1, 1440);
        if (reqMin === null) { await clearIdempotency(idem.key); return err(422, "invalid_minutes", "Menit pengurangan harus 1-1440."); }
        const expMs = pc.session_expires_at ? new Date(String(pc.session_expires_at)).getTime() : 0;
        const nowMs = Date.now();
        const remMin = Math.max(0, Math.floor((expMs - nowMs) / 60_000));
        if (remMin < 1) { await clearIdempotency(idem.key); return err(422, "no_remaining_time", "Sisa waktu sudah habis."); }
        if (reqMin > remMin) { await clearIdempotency(idem.key); return err(422, "exceeds_remaining", `Sisa waktu hanya ${remMin} menit (maksimal kurangi ${remMin} mnt).`); }
        const { data: allTiers } = await db.from("pricing").select("*").eq("is_active", true);
        const tier = (allTiers || []).find((t: Record<string, unknown>) => pc.active_tier && String(t.tier_name).toUpperCase() === String(pc.active_tier).toUpperCase())
          || (allTiers || []).find((t: Record<string, unknown>) => pc.default_tier_id && t.id === pc.default_tier_id) || null;
        const tierName = tier?.tier_name || String(pc.active_tier || pc.console_model || "PS").toUpperCase();
        const rawPay = String(body.pay_method || "tunai").toLowerCase();
        const sessPaid = Math.max(0, Number(pc.session_total_paid || 0));
        const calcRefund = rawPay === "free" || sessPaid <= 0 ? 0 : Math.min(sessPaid, tier ? computePrice(Number(tier.price_per_hour), reqMin) : 0);
        const pay = calcRefund <= 0 ? "free" : (rawPay === "qris" ? "qris" : "tunai");
        const reason = String(body.reason || "Pulang awal").trim().slice(0, 180);
        const newExpMs = expMs - reqMin * 60_000;
        const endedNow = newExpMs <= nowMs + 30_000 || reqMin >= remMin;
        const newExpIso = endedNow ? nowIso() : new Date(newExpMs).toISOString();
        const { shift: sh, blocked: shBlock } = await requireShiftForCash(pay);
        if (shBlock) { await clearIdempotency(idem.key); return shBlock; }
        const { data: actSess } = await db.from("sessions").select("id,minutes_added,total_paid,started_at").eq("pc_id", pc.id).eq("status", "active").order("id", { ascending: false }).limit(1).maybeSingle();
        if (endedNow) {
          await db.from("pcs").update({ status: "available", session_expires_at: null, session_minutes: 0, session_total_paid: 0, session_member_id: null, session_member_name: null, is_paused: false, is_open_billing: false }).eq("id", pc.id);
          await db.from("sessions").update({ status: "ended", ended_at: nowIso(), end_reason: "reduced_to_zero" }).eq("pc_id", pc.id).eq("status", "active");
        } else {
          await db.from("pcs").update({ session_expires_at: newExpIso, session_minutes: Math.max(0, Number(pc.session_minutes || 0) - reqMin), session_total_paid: Math.max(0, sessPaid - calcRefund) }).eq("id", pc.id);
          if (actSess) await db.from("sessions").update({ expires_at: newExpIso, minutes_added: Number(actSess.minutes_added || 0) - reqMin, total_paid: Math.max(0, Number(actSess.total_paid || 0) - calcRefund) }).eq("id", actSess.id);
        }
        const ptsRev = (pc.session_member_id && calcRefund > 0)
          ? await deductPointsRefundDetail(pc.session_member_id, calcRefund, `REDUCE-${pc.id}-${actSess?.id || 0}-${reqMin}-${Math.floor(nowMs / 1000)}`, String(u.username), String(actSess?.started_at || pc.session_started_at || "") || null)
          : { deducted: 0, owed: 0, shortfall: 0 };
        const finalRefund = Math.max(0, calcRefund - ptsRev.shortfall);
        const effPay = finalRefund <= 0 ? "free" : pay;
        const noteExtra = ptsRev.shortfall > 0 ? ` [potong Rp${ptsRev.shortfall.toLocaleString("id-ID")} poin sdh terpakai]` : "";
        const { data: tx } = await db.from("transactions").insert({
          pc_id: pc.id, pc_name: pc.name, session_id: actSess?.id || null, kind: "refund", tier: tierName,
          price_per_hour: effPay === "free" ? 0 : Number(tier?.price_per_hour || 0),
          duration_minutes: -reqMin, amount_paid: -finalRefund, discount_amount: 0,
          pay_method: effPay, shift_id: sh?.id || null, cashier: u.username,
          note: `Kurangi ${reqMin} mnt: ${reason}${noteExtra}`.slice(0, 250), member_id: pc.session_member_id || null, receipt_token: randHex(12),
        }).select().single();
        await recordAudit(String(u.username), "session_reduce", String(pc.name), `-${reqMin} mnt, refund Rp${finalRefund.toLocaleString("id-ID")} (${effPay})${noteExtra} - ${reason}`, finalRefund >= 20000 || ptsRev.shortfall > 0 ? 3 : 0);
        const out = { status: endedNow ? "ended" : "reduced", reduced_minutes: reqMin, refund_amount: finalRefund, original_refund_amount: calcRefund, pay_method: effPay, ended: endedNow, new_expires_at: endedNow ? null : newExpIso, transaction: tx, points_deducted: ptsRev.deducted, points_shortfall: ptsRev.shortfall };
        await finishIdempotency(idem.key, 200, out);
        await broadcastPing(["pcs", "shifts"]);
        return json(out);
      } catch (e) { await clearIdempotency(idem.key); throw e; }
    }

    const sesActM = path.match(/^\/api\/sessions\/(\d+)\/(end|pause|resume|bonus|save-time)$/);
    if (sesActM && method === "POST") {
      const u = await reqRole(req, "staff"); if (u instanceof Response) return u;
      const body = await rBody(req), sid = Number(sesActM[1]), act = sesActM[2];
      const { data: pc } = await db.from("pcs").select("*").eq("id", sid).maybeSingle();
      if (!pc) return err(404, "not_found", "Sesi/unit tidak ditemukan.");
      if (act === "end") {
        await db.from("pcs").update({ status: "available", session_expires_at: null, session_minutes: 0, session_total_paid: 0, session_member_id: null, session_member_name: null, is_paused: false, is_open_billing: false }).eq("id", pc.id);
        await db.from("sessions").update({ status: "ended", ended_at: nowIso(), end_reason: "admin_lock" }).eq("pc_id", pc.id).eq("status", "active");
        await recordAudit(String(u.username), "session_end", String(pc.name), "Sesi diakhiri manual", 0);
        await broadcastPing(["pcs", "shifts"]);
        return json({ status: "ended" });
      }
      if (act === "pause" || act === "resume") {
        await db.from("pcs").update({ is_paused: act === "pause" }).eq("id", pc.id);
        await broadcastPing("pcs");
        return json({ status: act === "pause" ? "paused" : "resumed" });
      }
      if (act === "bonus") {
        const idem = await claimIdempotency(req, body, `bonus:${sid}:${u.id}`);
        if (idem.cached) return idem.cached;
        try {
          const bm = parsePosInt(body.minutes ?? 10, 1, 240);
          if (bm === null) { await clearIdempotency(idem.key); return err(422, "invalid_minutes", "Bonus harus 1-240 menit."); }
          if (!idem.key && await hasRecentDupTx(Number(pc.id), String(u.username), "bonus", bm, "free", 3500)) {
            return err(409, "duplicate_request", `Bonus ${bm} mnt di ${pc.name} baru saja ditambahkan.`);
          }
          const reason = String(body.reason || "Kompensasi").trim().slice(0, 180);
          const baseMs = pc.session_expires_at ? Math.max(Date.now(), new Date(String(pc.session_expires_at)).getTime()) : Date.now();
          const newExpIso = new Date(baseMs + bm * 60_000).toISOString();
          const { data: sh } = await db.from("shifts").select("id").eq("status", "buka").order("id", { ascending: false }).limit(1).maybeSingle();
          const { data: actSess } = await db.from("sessions").select("id,minutes_added").eq("pc_id", pc.id).eq("status", "active").order("id", { ascending: false }).limit(1).maybeSingle();
          await db.from("pcs").update({ session_expires_at: newExpIso, session_minutes: Number(pc.session_minutes || 0) + bm }).eq("id", pc.id);
          if (actSess) await db.from("sessions").update({ expires_at: newExpIso, minutes_added: Number(actSess.minutes_added || 0) + bm }).eq("id", actSess.id);
          const { data: tx } = await db.from("transactions").insert({
            pc_id: pc.id, pc_name: pc.name, session_id: actSess?.id || null, kind: "bonus",
            tier: String(pc.active_tier || pc.console_model || "PS").toUpperCase(), price_per_hour: 0,
            duration_minutes: bm, amount_paid: 0, discount_amount: 0, pay_method: "free",
            shift_id: sh?.id || null, cashier: u.username, note: `Bonus manual: ${reason}`.slice(0, 250),
            member_id: pc.session_member_id || null, receipt_token: randHex(12),
          }).select().single();
          await recordAudit(String(u.username), "session_bonus", String(pc.name), `+${bm} mnt - ${reason}`, 0);
          const out = { status: "ok", bonus_minutes: bm, new_expires_at: newExpIso, transaction: tx };
          await finishIdempotency(idem.key, 200, out);
          await broadcastPing(["pcs", "shifts"]);
          return json(out);
        } catch (e) { await clearIdempotency(idem.key); throw e; }
      }
      if (act === "save-time") {
        const remM = pc.session_expires_at ? Math.max(0, Math.floor((new Date(String(pc.session_expires_at)).getTime() - Date.now()) / 60_000)) : 0;
        if (remM < 1) return err(422, "no_remaining_time", "Tidak ada sisa waktu untuk disimpan.");
        const { data: m } = await db.from("members").select("*").eq("id", Number(body.member_id)).maybeSingle();
        if (!m) return err(404, "member_not_found", "Member tidak ditemukan.");
        const { data: actSess } = await db.from("sessions").select("id,tier_id,tier_name,total_paid").eq("pc_id", pc.id).eq("status", "active").order("id", { ascending: false }).limit(1).maybeSingle();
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
        await recordAudit(String(u.username), "session_save_time", String(pc.name), `${remM} mnt (Rp${creditRp.toLocaleString("id-ID")}) -> ${m.nama} (${m.kode})`, 0);
        await broadcastPing("pcs");
        return json({ saved_minutes: remM, saved_credit_rp: creditRp, member_saved_total: nextSaved, member_saved_credit_rp: nextCredit, member_name: m.nama });
      }
    }

    if (path === "/api/shifts/active" && method === "GET") {
      const u = await reqRole(req, "staff"); if (u instanceof Response) return u;
      const [{ data: sh }, cfg, prevClosed] = await Promise.all([
        db.from("shifts").select("*").eq("status", "buka").order("id", { ascending: false }).limit(1).maybeSingle(),
        getShiftConfig(),
        getLastClosedShift(),
      ]);
      if (!sh) return json({ shift: null, prev_shift: prevClosed, config: cfg, staff_candidates: [] });
      const [rep, staffList] = await Promise.all([
        buildShiftReport(sh),
        getHandoverStaffCandidates(Number(sh.opened_by || 0)),
      ]);
      return json({ shift: rep, prev_shift: prevClosed, config: cfg, staff_candidates: staffList });
    }
    if (path === "/api/shifts/config" && method === "GET") {
      const u = await reqRole(req, "staff"); if (u instanceof Response) return u;
      return json({ config: await getShiftConfig() });
    }
    if (path === "/api/shifts/config" && method === "PUT") {
      const u = await reqRole(req, "owner"); if (u instanceof Response) return u;
      const b = await rBody(req);
      const floatVal = parseOptionalFloat(b.float_standar);
      const policyVal = String(b.cash_no_shift_policy || "require_shift") === "warn_only" ? "warn_only" : "require_shift";
      const winVal = Math.max(15, Math.min(1440, Math.floor(Number(b.shift_kas_fisik_window_min) || 120)));
      await Promise.all([
        db.from("app_settings").upsert({ key: "float_standar", value_json: JSON.stringify(floatVal), updated_at: nowIso() }, { onConflict: "key" }),
        db.from("app_settings").upsert({ key: "cash_no_shift_policy", value_json: JSON.stringify(policyVal), updated_at: nowIso() }, { onConflict: "key" }),
        db.from("app_settings").upsert({ key: "shift_kas_fisik_window_min", value_json: JSON.stringify(winVal), updated_at: nowIso() }, { onConflict: "key" }),
      ]);
      await recordAudit(String(u.username), "shift_config_update", "Pengaturan Shift", `float=${floatVal ?? "none"} | policy=${policyVal} | window=${winVal}m`, 0);
      return json({ config: { float_standar: floatVal, float_recommended_min: 200_000, cash_no_shift_policy: policyVal, shift_kas_fisik_window_min: winVal } });
    }
    if (path === "/api/shifts" && method === "POST") {
      const u = await reqRole(req, "staff"); if (u instanceof Response) return u;
      const { data: openSh } = await db.from("shifts").select("id,opened_by").eq("status", "buka").order("id", { ascending: false }).limit(1).maybeSingle();
      if (openSh) {
        const { data: opener } = openSh.opened_by ? await db.from("users").select("username,full_name").eq("id", Number(openSh.opened_by)).maybeSingle() : { data: null };
        const ownerName = opener?.username || opener?.full_name || "kasir lain";
        if (Number(openSh.opened_by) === Number(u.id)) {
          return err(409, "shift_already_open", `Shift #${openSh.id} milik kamu masih aktif. Tutup dulu sebelum membuka shift baru.`);
        }
        return err(409, "shift_already_open", `Tidak bisa memulai shift baru: ${ownerName} sedang bertugas (Shift #${openSh.id}). Menunggu ${ownerName} mengakhiri shiftnya.`);
      }
      const b = await rBody(req);
      if (b.kas_awal === undefined || b.kas_awal === null || String(b.kas_awal).trim() === "") {
        return err(422, "kas_awal_required", "Mohon hitung dan isi jumlah uang di laci sekarang terlebih dahulu.");
      }
      const kasAwal = Number(b.kas_awal);
      if (!Number.isFinite(kasAwal) || kasAwal < 0 || kasAwal > 200_000_000) {
        return err(422, "invalid_kas_awal", "Nominal uang di laci tidak valid (minimal Rp 0).");
      }
      const kasAwalInt = Math.floor(kasAwal);
      const kasAwalNote = b.kas_awal_note ? String(b.kas_awal_note).trim().slice(0, 300) : null;
      const [prevClosed, cfg] = await Promise.all([getLastClosedShift(), getShiftConfig()]);
      const { data: ins, error: iErr } = await db.from("shifts").insert({
        opened_by: u.id, kas_awal: kasAwalInt, status: "buka",
        prev_shift_id: prevClosed ? Number(prevClosed.id) : null,
        kas_awal_note: kasAwalNote,
        handover_status: "normal",
      }).select().single();
      if (iErr) {
        if (iErr.code === "23505") return err(409, "shift_already_open", "Shift baru saja dibuka oleh kasir lain. Muat ulang halaman.");
        return err(500, "shift_open_error", "Gagal membuka shift.");
      }
      // Soft discrepancy audits (never block opening - let audit report speak!)
      if (prevClosed && prevClosed.kas_ditinggal != null && Number(prevClosed.kas_ditinggal) !== kasAwalInt) {
        await recordAudit(String(u.username), "selisih_serah_terima", `Shift #${ins.id} vs #${prevClosed.id}`, `Kas awal Rp${kasAwalInt.toLocaleString("id-ID")} != sisa shift lalu Rp${Number(prevClosed.kas_ditinggal).toLocaleString("id-ID")}${kasAwalNote ? ` | Alasan: ${kasAwalNote}` : " | Tanpa alasan"}`, Math.abs(kasAwalInt - Number(prevClosed.kas_ditinggal)) >= 10000 ? 6 : 2);
      }
      if (cfg.float_standar != null && kasAwalInt !== cfg.float_standar) {
        await recordAudit(String(u.username), "kas_awal_off_float", `Shift #${ins.id}`, `Kas awal Rp${kasAwalInt.toLocaleString("id-ID")} != target Owner Rp${cfg.float_standar.toLocaleString("id-ID")}${kasAwalNote ? ` | Alasan: ${kasAwalNote}` : ""}`, 0);
      } else if (cfg.float_standar == null && kasAwalInt === 0) {
        await recordAudit(String(u.username), "kas_awal_zero", `Shift #${ins.id}`, `Kas awal dibuka Rp0${kasAwalNote ? ` | Alasan: ${kasAwalNote}` : " | Tanpa alasan"}`, 1);
      }
      await broadcastPing(["shifts", "notifications"]);
      return json({ shift: ins, prev_shift: prevClosed, config: cfg }, 201);
    }
    if (path === "/api/shifts/handover-cash" && method === "POST") {
      const u = await reqRole(req, "staff"); if (u instanceof Response) return u;
      if (isGenericKasir(u.username)) return err(409, "rename_required", "Wajib ganti username dari kasir1/kasir2 ke nama asli sebelum serah terima shift.");
      const b = await rBody(req);
      const nextUserId = parsePosInt(b.kasir_berikut_id ?? b.next_user_id, 1, 9999999);
      if (!nextUserId) return err(422, "next_cashier_required", "Pilih kasir penerima terlebih dahulu.");
      if (b.kas_fisik_joint === undefined || b.kas_fisik_joint === null || String(b.kas_fisik_joint).trim() === "") {
        return err(422, "invalid_kas_fisik", "Masukkan nominal uang fisik hasil hitung bersama.");
      }
      if (b.kas_ditinggal === undefined || b.kas_ditinggal === null || String(b.kas_ditinggal).trim() === "") {
        return err(422, "invalid_ditinggal", "Masukkan nominal uang yang ditinggal di laci (disarankan min. Rp 200.000 receh).");
      }
      const { data: openSh } = await db.from("shifts").select("id").eq("status", "buka").order("id", { ascending: false }).limit(1).maybeSingle();
      if (!openSh) return err(404, "shift_not_open", "Tidak ada shift aktif untuk diserahterimakan.");
      const targetShiftId = b.shift_id ? Number(b.shift_id) : Number(openSh.id);
      const { data: rpcRes, error: rpcErr } = await db.rpc("handover_shift_cash_atomic", {
        p_shift_id: targetShiftId,
        p_actor_user_id: Number(u.id),
        p_actor_username: String(u.username),
        p_is_owner: OWNER_ROLES.has(String(u.role)),
        p_next_user_id: nextUserId,
        p_kas_fisik_joint: Math.floor(Number(b.kas_fisik_joint)),
        p_kas_ditinggal: Math.floor(Number(b.kas_ditinggal)),
        p_catatan: b.catatan ? String(b.catatan) : null,
        p_joint_confirmed: Boolean(b.joint_confirmed),
      });
      if (rpcErr) { console.error("handover rpc error:", rpcErr); return err(500, "handover_error", "Gagal memproses serah terima shift."); }
      if (!rpcRes?.ok) {
        return json({ code: rpcRes?.code || "handover_failed", detail: rpcRes?.detail || "Gagal serah terima.", kas_seharusnya: rpcRes?.kas_seharusnya, selisih: rpcRes?.selisih, kas_fisik: rpcRes?.kas_fisik, float_standar: rpcRes?.float_standar }, Number(rpcRes?.status || 400));
      }
      const pre = await buildShiftReport(rpcRes.closed_shift as Record<string, unknown>);
      const cl = rpcRes.closed_shift as Record<string, unknown>;
      const waText = formatShiftWaText(pre, cl, "SERAH TERIMA SHIFT", String(u.full_name || u.username), String(u.username));
      await broadcastPing(["shifts", "notifications"]);
      return json({
        closed_shift: { ...pre, ...cl, closed_by_name: u.full_name || u.username, wa_text: waText },
        opened_shift: rpcRes.opened_shift,
        next_cashier: rpcRes.next_cashier,
        float_standar: rpcRes.float_standar,
      });
    }
    if (path === "/api/shifts" && method === "GET") {
      const u = await reqRole(req, "staff"); if (u instanceof Response) return u;
      const [{ data: list }, { data: us }, cfg] = await Promise.all([
        db.from("shifts").select("*").order("id", { ascending: false }).limit(30),
        db.from("users").select("id,username,full_name"),
        getShiftConfig(),
      ]);
      const uMap = new Map<number, string>((us || []).map((x: { id: number; username: string }) => [Number(x.id), x.username]));
      return json({ shifts: (list || []).map((s: Record<string, unknown>) => ({ ...s, opened_by_username: s.opened_by ? (uMap.get(Number(s.opened_by)) || null) : null })), config: cfg });
    }
    const skfM = path.match(/^\/api\/shifts\/(\d+)\/kas-fisik$/);
    if (skfM && method === "PATCH") {
      const u = await reqRole(req, "staff"); if (u instanceof Response) return u;
      const b = await rBody(req);
      if (b.kas_fisik === undefined || b.kas_fisik === null || String(b.kas_fisik).trim() === "") {
        return err(422, "invalid_kas_fisik", "Masukkan nominal uang fisik di laci.");
      }
      const cfg = await getShiftConfig();
      const { data: rpcRes, error: rpcErr } = await db.rpc("update_shift_kas_fisik_atomic", {
        p_shift_id: Number(skfM[1]),
        p_actor_user_id: Number(u.id),
        p_actor_username: String(u.username),
        p_is_owner: OWNER_ROLES.has(String(u.role)),
        p_kas_fisik: Math.floor(Number(b.kas_fisik)),
        p_kas_ditinggal: b.kas_ditinggal === undefined || b.kas_ditinggal === null || String(b.kas_ditinggal).trim() === "" ? null : Math.floor(Number(b.kas_ditinggal)),
        p_catatan: b.catatan ? String(b.catatan) : null,
        p_window_minutes: cfg.shift_kas_fisik_window_min,
      });
      if (rpcErr) { console.error("kas-fisik rpc error:", rpcErr); return err(500, "kas_fisik_error", "Gagal menyimpan hitungan kas fisik."); }
      if (!rpcRes?.ok) {
        return json({ code: rpcRes?.code || "update_failed", detail: rpcRes?.detail || "Gagal menyimpan kas fisik.", kas_seharusnya: rpcRes?.kas_seharusnya, selisih: rpcRes?.selisih, kas_fisik: rpcRes?.kas_fisik }, Number(rpcRes?.status || 400));
      }
      const shRow = rpcRes.shift as Record<string, unknown>;
      const pre = await buildShiftReport(shRow);
      const waText = formatShiftWaText(pre, shRow, "HITUNG KAS SUSULAN", String(u.full_name || u.username), String(u.username));
      return json({ ...pre, ...shRow, closed_by_name: u.full_name || u.username, wa_text: waText });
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
      const u = await reqRole(req, "staff"); if (u instanceof Response) return u;
      const b = await rBody(req);
      const { data: sh } = await db.from("shifts").select("*").eq("id", Number(scM[1])).maybeSingle();
      if (!sh || sh.status !== "buka") return err(404, "shift_not_open", "Shift aktif tidak ditemukan.");
      const isOpener = Number(sh.opened_by) === Number(u.id);
      if (!isOpener && !OWNER_ROLES.has(String(u.role))) {
        const { data: opener } = sh.opened_by ? await db.from("users").select("username,full_name").eq("id", Number(sh.opened_by)).maybeSingle() : { data: null };
        const ownerName = opener?.username || opener?.full_name || "kasir yang membuka shift";
        return err(403, "not_shift_owner", `Hanya ${ownerName} yang dapat menutup Shift #${sh.id}. Menunggu ${ownerName} mengakhiri shiftnya.`);
      }
      if (isGenericKasir(u.username)) return err(409, "rename_required", "Wajib ganti username dari kasir1/kasir2 ke nama asli sebelum tutup shift.");
      if (b.kas_fisik === undefined || b.kas_fisik === null || String(b.kas_fisik).trim() === "") {
        return err(422, "invalid_kas_fisik", "Mohon hitung dan isi jumlah uang fisik di laci terlebih dahulu.");
      }
      if (b.kas_ditinggal === undefined || b.kas_ditinggal === null || String(b.kas_ditinggal).trim() === "") {
        return err(422, "invalid_ditinggal", "Isi nominal uang yang ditinggal di laci (isi 0 kalau laci dikosongkan; disarankan min. Rp 200.000 receh).");
      }
      const fis = Number(b.kas_fisik), ditRaw = Number(b.kas_ditinggal);
      if (!Number.isFinite(fis) || fis < 0 || fis > 200_000_000) return err(422, "invalid_kas_fisik", "Nominal uang fisik tidak valid.");
      const fisInt = Math.floor(fis), ditInt = Math.floor(ditRaw);
      if (!Number.isFinite(ditRaw) || ditInt < 0 || ditInt > fisInt) return err(422, "invalid_ditinggal", "Uang ditinggal harus antara Rp 0 dan uang fisik yang dihitung.");
      const pre = await buildShiftReport(sh);
      const seh = Number(pre.kas_seharusnya || 0);
      const sel = fisInt - seh;
      const noteClean = b.catatan ? String(b.catatan).trim().slice(0, 400) : "";
      const cfg = await getShiftConfig();
      if (sel !== 0 && !noteClean) {
        return json({
          code: "note_required",
          detail: `Ada selisih ${sel > 0 ? "+" : "-"}${fmtRpDot(sel)} (seharusnya ${fmtRpDot(seh)}, fisik ${fmtRpDot(fisInt)}). Mohon tulis keterangan singkat sebelum menutup shift.`,
          kas_seharusnya: seh,
          selisih: sel,
          kas_fisik: fisInt,
        }, 422);
      }
      if (cfg.float_standar != null && ditInt < cfg.float_standar && !noteClean) {
        return json({
          code: "below_float_note_required",
          detail: `Uang ditinggal (${fmtRpDot(ditInt)}) di bawah target uang kembalian Owner (${fmtRpDot(cfg.float_standar)}). Mohon tulis alasan singkat.`,
          float_standar: cfg.float_standar,
        }, 422);
      }
      const nowT = nowIso();
      const { data: cl } = await db.from("shifts").update({
        status: "tutup", closed_at: nowT, kas_fisik: fisInt, kas_seharusnya: seh,
        selisih: sel, kas_ditinggal: ditInt, setoran: fisInt - ditInt,
        catatan: noteClean || null, closed_by: u.username,
        kas_fisik_counted_at: nowT, kas_fisik_counted_by: String(u.username),
        handover_status: "normal",
      }).eq("id", sh.id).eq("status", "buka").select().maybeSingle();
      if (!cl) return err(409, "shift_already_closed", "Shift sudah ditutup.");
      if (sel !== 0) {
        await recordAudit(String(u.username), "shift_selisih", `Shift #${sh.id}`, `Selisih Rp${sel.toLocaleString("id-ID")} (seharusnya Rp${seh.toLocaleString("id-ID")}, fisik Rp${fisInt.toLocaleString("id-ID")}) | ${noteClean}`, Math.abs(sel) >= 50000 ? 15 : Math.abs(sel) >= 10000 ? 8 : 4);
        const thresh = Number(await getSet("owner_alert_selisih_rp", 20000)) || 20000;
        const brA = await getBrand();
        if (Math.abs(sel) >= thresh && brA.cafe_phone) {
          await sendWaHub(brA.cafe_phone, "", {}, `ALERT SELISIH KAS - ${brA.cafe_name}\nShift #${sh.id} ditutup oleh ${u.full_name || u.username}\nSeharusnya: Rp${seh.toLocaleString("id-ID")}\nFisik: Rp${fisInt.toLocaleString("id-ID")}\nSelisih: ${sel > 0 ? "+" : ""}Rp${sel.toLocaleString("id-ID")}\nKet: ${noteClean || "-"}`).catch(() => null);
        }
      }
      if (cfg.float_standar != null && ditInt !== cfg.float_standar) {
        await recordAudit(String(u.username), "kas_awal_off_float", `Shift #${sh.id}`, `Uang ditinggal Rp${ditInt.toLocaleString("id-ID")} != target Owner Rp${cfg.float_standar.toLocaleString("id-ID")}${noteClean ? ` | ${noteClean}` : ""}`, 0);
      }
      const waText = formatShiftWaText(pre, cl, "TUTUP KAS", String(u.full_name || u.username), String(u.username));
      await broadcastPing(["shifts", "notifications"]);
      return json({ ...pre, ...cl, closed_by_name: u.full_name || u.username, wa_text: waText });
    }

    // Attach member mid-session (K4) — never leaks phone to cashier!
    const attM = path.match(/^\/api\/sessions\/(\d+)\/attach-member$/);
    if (attM && method === "POST") {
      const u = await reqRole(req, "staff"); if (u instanceof Response) return u;
      const b = await rBody(req);
      const { data: pc } = await db.from("pcs").select("id,name,status,session_member_id").eq("id", Number(attM[1])).maybeSingle();
      if (!pc || pc.status !== "in_use") return err(404, "not_found", "Sesi aktif tidak ditemukan.");
      let m: Record<string, unknown> | null = null;
      if (b.member_id) m = (await db.from("members").select("id,kode,nama,tier,is_active").eq("id", Number(b.member_id)).eq("is_active", true).maybeSingle()).data;
      else if (b.kode) m = (await db.from("members").select("id,kode,nama,tier,is_active").ilike("kode", String(b.kode).trim()).eq("is_active", true).maybeSingle()).data;
      if (!m) return err(404, "member_not_found", "Member tidak ditemukan.");
      await db.from("pcs").update({ session_member_id: m.id, session_member_name: m.nama }).eq("id", pc.id);
      const { data: actSess } = await db.from("sessions").select("id").eq("pc_id", pc.id).eq("status", "active").order("id", { ascending: false }).limit(1).maybeSingle();
      if (actSess) await db.from("sessions").update({ member_id: m.id }).eq("id", actSess.id);
      await recordAudit(String(u.username), "session_attach_member", String(pc.name), `Attached ${m.kode} (${m.nama})`, 0);
      await broadcastPing("pcs");
      return json({ ok: true, member: { id: m.id, kode: m.kode, nama: m.nama, tier: m.tier } });
    }

    // Atomic Top-up Saldo (O1) mirrored in billing-api so drawer/shift always stay accurate
    const tpM = path.match(/^\/api\/members\/(\d+)\/topup$/);
    if (tpM && method === "POST") {
      const u = await reqRole(req, "staff"); if (u instanceof Response) return u;
      const b = await rBody(req);
      const mid = Number(tpM[1]), amt = parsePosInt(b.amount, 100, 50_000_000);
      if (amt === null) return err(422, "invalid_amount", "Nominal top-up Rp100–Rp50.000.000.");
      const pay = String(b.pay_method || "tunai").toLowerCase();
      const { shift: sh, blocked: shBlock } = await requireShiftForCash(pay);
      if (shBlock) return shBlock;
      const rTok = randHex(12);
      const { data: res, error: rpcErr } = await db.rpc("topup_member_atomic", {
        p_member_id: mid, p_amount: amt, p_pay_method: pay, p_cashier: String(u.username),
        p_shift_id: sh?.id || null, p_receipt_token: rTok, p_note: b.note ? String(b.note).slice(0, 180) : null,
      });
      if (rpcErr) return err(500, "topup_error", "Gagal memproses top-up saldo.");
      if (!res?.ok) return err(Number(res?.status || 400), String(res?.code || "topup_failed"), String(res?.detail || "Gagal top-up saldo."));
      await broadcastPing(["shifts", "notifications"]);
      const br = await getBrand();
      return json({ saldo: res.saldo, tx_id: res.tx_id, pay_method: res.pay_method, invoice_url: invoiceUrl(String(br.public_url), rTok) });
    }

    const oaM = path.match(/^\/api\/self-orders\/(\d+)\/approve$/);
    if (oaM && method === "POST") {
      const u = await reqRole(req, "staff"); if (u instanceof Response) return u;
      const { data: o } = await db.from("self_orders").select("*").eq("id", Number(oaM[1])).eq("status", "pending").maybeSingle();
      if (!o) return err(404, "not_found", "Order pending tidak ditemukan.");
      const rTok = randHex(12), br = await getBrand(), invUrl = invoiceUrl(String(br.public_url), rTok);
      const effOrdPay = o.pay_method === "qris_unik" ? "qris" : String(o.pay_method || "tunai").toLowerCase();
      const { shift: sh, blocked: shBlock } = await requireShiftForCash(effOrdPay);
      if (shBlock) return shBlock;
      let pointsEarned = 0;
      if (o.order_type === "fnb") {
        const items = o.items_json ? JSON.parse(o.items_json) : [];
        const { data: sale } = await db.from("pos_sales").insert({ shift_id: sh?.id || null, pay_method: o.pay_method === "qris_unik" ? "qris" : o.pay_method, seat: o.pc_name, note: o.order_code, total: o.base_amount, cashier: u.username, receipt_token: rTok, member_id: o.member_id || null }).select().single();
        if (sale && items.length) await db.from("pos_sale_items").insert(items.map((i: Record<string, unknown>) => ({ sale_id: sale.id, product_id: i.product_id, nama: i.nama, harga: i.harga, qty: i.qty, subtotal: i.subtotal })));
      } else if (o.pc_id) {
        const { data: pc } = await db.from("pcs").select("*").eq("id", o.pc_id).maybeSingle();
        if (pc) {
          const ce = pc.session_expires_at ? new Date(pc.session_expires_at).getTime() : 0, keep = pc.status === "in_use" && ce > Date.now(), bm = keep ? ce : Date.now();
          let mName: string | null = pc.session_member_name || null;
          if (o.member_id && !mName) { const { data: m } = await db.from("members").select("nama").eq("id", o.member_id).maybeSingle(); mName = m?.nama || null; }
          await db.from("pcs").update({ status: "in_use", session_started_at: keep ? pc.session_started_at : nowIso(), session_expires_at: new Date(bm + o.minutes * 60_000).toISOString(), session_cashier: u.username, session_minutes: (keep ? (pc.session_minutes || 0) : 0) + o.minutes, session_total_paid: (keep ? (pc.session_total_paid || 0) : 0) + (o.base_amount || 0), session_member_id: o.member_id || pc.session_member_id, session_member_name: mName }).eq("id", pc.id);
          await db.from("transactions").insert({ pc_id: pc.id, pc_name: pc.name, kind: "sale", tier: "Order", duration_minutes: o.minutes, amount_paid: o.base_amount, pay_method: o.pay_method === "qris_unik" ? "qris" : o.pay_method, shift_id: sh?.id || null, cashier: u.username, note: o.order_code, member_id: o.member_id, receipt_token: rTok });
          const pmLow = String(o.pay_method || "").toLowerCase();
          if (o.member_id && Number(o.base_amount || 0) > 0 && !["free", "saved_minutes", "poin"].includes(pmLow)) {
            pointsEarned = await awardPoints(o.member_id, Number(o.base_amount), `ORD-${o.order_code}`, String(u.username));
          }
        }
      }
      return json({ order: (await db.from("self_orders").update({ status: "approved", approved_by: `manual:${u.username}`, resolved_at: nowIso() }).eq("id", o.id).select().single()).data, invoice_url: invUrl, points_earned: pointsEarned });
    }

    if (path === "/api/transactions" && method === "GET") {
      const u = await reqRole(req, "staff"); if (u instanceof Response) return u;
      const lim = Math.max(1, Math.min(500, Number(url.searchParams.get("limit") || 200)));
      const dateStr = url.searchParams.get("date"), pcId = url.searchParams.get("pc_id"), kind = String(url.searchParams.get("kind") || "").toLowerCase();
      let q = db.from("transactions").select("*").order("sold_at", { ascending: false }).limit(lim);
      if (dateStr && /^\d{4}-\d{2}-\d{2}$/.test(dateStr)) { const { startIso, endIso } = wibDayBounds(dateStr); q = q.gte("sold_at", startIso).lte("sold_at", endIso); }
      if (pcId) q = q.eq("pc_id", Number(pcId));
      if (kind === "free") q = q.eq("pay_method", "free");
      else if (["sale", "add_time", "bonus", "refund", "saved_minutes"].includes(kind)) q = q.eq("kind", kind);
      const [{ data }, b] = await Promise.all([q, getBrand()]);
      const items = (data || []).map((t: Record<string, unknown>) => ({ ...t, invoice_url: t.receipt_token ? invoiceUrl(String(b.public_url), String(t.receipt_token)) : null }));
      return json({ items, total: items.length });
    }

    if (path === "/api/platform/cashier-report" && method === "GET") {
      const u = await reqRole(req, "owner"); if (u instanceof Response) return u;
      const fd = url.searchParams.get("from_date"), td = url.searchParams.get("to_date");
      let tQ = db.from("transactions").select("*"), pQ = db.from("pos_sales").select("*"), eQ = db.from("expenses").select("*"), sQ = db.from("shifts").select("*");
      if (fd) { const s = wibDayBounds(fd).startIso; tQ = tQ.gte("sold_at", s); pQ = pQ.gte("sold_at", s); eQ = eQ.gte("created_at", s); sQ = sQ.gte("opened_at", s); }
      if (td) { const e = wibDayBounds(td).endIso; tQ = tQ.lte("sold_at", e); pQ = pQ.lte("sold_at", e); eQ = eQ.lte("created_at", e); sQ = sQ.lte("opened_at", e); }
      const [txs, sales, exps, shifts] = await Promise.all([tQ, pQ, eQ, sQ]);
      const map = new Map<string, Record<string, number | string>>();
      const bk = (n: string | null) => { const k = (n || "system").trim() || "system"; if (!map.has(k)) map.set(k, { cashier: k, sewa_count: 0, sewa_total: 0, fnb_count: 0, fnb_total: 0, free_count: 0, free_minutes: 0, tunai: 0, qris: 0, transfer: 0, saldo: 0, pengeluaran: 0, void_count: 0, shift_count: 0, selisih_total: 0, risk_score: 0, grand_total: 0 }); return map.get(k)!; };
      for (const t of txs.data || []) { const b = bk(t.cashier); if (t.is_void) { (b.void_count as number)++; continue; } const pm = String(t.pay_method || "").toLowerCase(); if (pm === "poin") continue; if (pm === "free") { (b.free_count as number)++; b.free_minutes = (b.free_minutes as number) + Number(t.duration_minutes || 0); continue; } (b.sewa_count as number)++; b.sewa_total = (b.sewa_total as number) + Number(t.amount_paid || 0); if (["tunai", "qris", "transfer", "saldo"].includes(pm)) b[pm] = (b[pm] as number) + Number(t.amount_paid || 0); b.grand_total = (b.sewa_total as number) + (b.fnb_total as number); }
      for (const s of sales.data || []) { const b = bk(s.cashier); const pm = String(s.pay_method || "").toLowerCase(); if (pm === "poin") continue; if (pm === "free") { (b.free_count as number)++; continue; } (b.fnb_count as number)++; b.fnb_total = (b.fnb_total as number) + Number(s.total || 0); if (["tunai", "qris", "transfer", "saldo"].includes(pm)) b[pm] = (b[pm] as number) + Number(s.total || 0); b.grand_total = (b.sewa_total as number) + (b.fnb_total as number); }
      for (const e of exps.data || []) if (e.status === "aktif") bk(e.created_by).pengeluaran = (bk(e.created_by).pengeluaran as number) + Number(e.jumlah || 0);
      for (const sh of shifts.data || []) if (sh.closed_by) { const b = bk(sh.closed_by); (b.shift_count as number)++; b.selisih_total = (b.selisih_total as number) + Number(sh.selisih || 0); }
      const rows = Array.from(map.values()).sort((a, b) => Number(b.grand_total) - Number(a.grand_total));
      return json({ cashiers: rows, totals: { sewa_total: rows.reduce((a, r) => a + Number(r.sewa_total), 0), fnb_total: rows.reduce((a, r) => a + Number(r.fnb_total), 0), grand_total: rows.reduce((a, r) => a + Number(r.grand_total), 0), pengeluaran: rows.reduce((a, r) => a + Number(r.pengeluaran), 0) } });
    }

    if (path === "/api/reports/daily" && method === "GET") {
      const u = await reqRole(req, "staff"); if (u instanceof Response) return u;
      const qDate = url.searchParams.get("date"), { ymd } = wibDayBounds(qDate), t = await todaySum(qDate);
      return json({ date: ymd, ...t, grand_total: t.total_amount, by_tier: [], by_pc: [], by_hour: Array(24).fill(0), timezone: "Asia/Jakarta" });
    }

    // Vouchers / Promo Paket CRUD (both Kasir & Owner!)
    if (path === "/api/vouchers" && method === "GET") {
      const u = await reqRole(req, "staff"); if (u instanceof Response) return u;
      const [vR, pR] = await Promise.all([
        db.from("vouchers").select("*").order("is_active", { ascending: false }).order("id", { ascending: false }),
        db.from("products").select("id,nama,harga"),
      ]);
      const pMap = new Map<number, { id: number; nama: string; harga: number }>((pR.data || []).map((p: { id: number; nama: string; harga: number }) => [Number(p.id), p]));
      return json({ vouchers: (vR.data || []).map((v: Record<string, unknown>) => ({ ...v, bonus_product_nama: v.bonus_product_id ? (pMap.get(Number(v.bonus_product_id))?.nama || null) : null, status: voucherStatus(v) })) });
    }
    if (path === "/api/vouchers" && method === "POST") {
      const u = await reqRole(req, "staff"); if (u instanceof Response) return u;
      const b = await rBody(req);
      const rawJenis = String(b.jenis || "bonus_menit").toLowerCase();
      const jenis = rawJenis === "gratis_menit" ? "bonus_menit" : rawJenis;
      if (!["bonus_menit", "bonus_item", "persen", "nominal"].includes(jenis)) return err(422, "invalid_jenis", "Jenis promo tidak valid.");
      const rawKode = String(b.kode || "").trim().toUpperCase().replace(/[^A-Z0-9_-]/g, "");
      const kode = rawKode || `PROMO-${randHex(2).toUpperCase()}`;
      const nama = String(b.nama || "").trim();
      if (!nama) return err(422, "invalid_name", "Nama promo wajib diisi.");
      const minMinutes = Math.max(0, Math.min(1440, Math.floor(Number(b.min_minutes) || 0)));
      const bonusMinutes = jenis === "bonus_menit" ? Math.max(1, Math.min(1440, Math.floor(Number(b.bonus_minutes ?? b.nilai) || 30))) : Math.max(0, Math.min(1440, Math.floor(Number(b.bonus_minutes) || 0)));
      const bonusProductId = b.bonus_product_id ? Number(b.bonus_product_id) : null;
      const bonusProductQty = Math.max(1, Math.min(20, Math.floor(Number(b.bonus_product_qty) || 1)));
      if (jenis === "bonus_item") {
        if (!bonusProductId) return err(422, "product_required", "Pilih item makanan/minuman bonus.");
        const { data: prod } = await db.from("products").select("id").eq("id", bonusProductId).eq("is_active", true).maybeSingle();
        if (!prod) return err(404, "product_not_found", "Menu F&B bonus tidak ditemukan.");
      }
      const nilai = jenis === "bonus_menit" ? bonusMinutes : jenis === "bonus_item" ? bonusProductQty : Math.max(1, Math.floor(Number(b.nilai) || 10));
      const deviceFilter = normalizeDeviceFilter(b.device_filter);
      const startsAt = b.starts_at ? new Date(String(b.starts_at)).toISOString() : null;
      const expiresAt = b.expires_at ? new Date(String(b.expires_at)).toISOString() : null;
      if (startsAt && expiresAt && new Date(expiresAt).getTime() <= new Date(startsAt).getTime()) return err(422, "invalid_dates", "Tanggal berakhir harus setelah tanggal mulai.");
      const kuota = b.kuota === null || b.kuota === undefined || b.kuota === "" ? null : Math.max(1, Math.floor(Number(b.kuota)));
      const { data, error } = await db.from("vouchers").insert({
        kode, nama, jenis, nilai, auto_apply: b.auto_apply !== undefined ? Boolean(b.auto_apply) : (jenis === "bonus_menit" || jenis === "bonus_item"),
        min_minutes: minMinutes, bonus_minutes: bonusMinutes, bonus_product_id: jenis === "bonus_item" ? bonusProductId : null,
        bonus_product_qty: bonusProductQty, kelipatan: b.kelipatan !== undefined ? Boolean(b.kelipatan) : true,
        device_filter: deviceFilter, starts_at: startsAt, expires_at: expiresAt, kuota, is_active: b.is_active !== undefined ? Boolean(b.is_active) : true,
        created_by: String(u.username),
      }).select().single();
      if (error) return err(400, "voucher_error", error.message);
      await recordAudit(String(u.username), "promo_create", kode, `${nama} (${jenis})`, 0);
      await broadcastPing("promos");
      return json({ voucher: data }, 201);
    }
    const vcPatchM = path.match(/^\/api\/vouchers\/(\d+)$/);
    if (vcPatchM && method === "PATCH") {
      const u = await reqRole(req, "staff"); if (u instanceof Response) return u;
      const b = await rBody(req), upd: Record<string, unknown> = {};
      if (b.nama !== undefined) upd.nama = String(b.nama).trim();
      if (b.is_active !== undefined) upd.is_active = Boolean(b.is_active);
      if (b.auto_apply !== undefined) upd.auto_apply = Boolean(b.auto_apply);
      if (b.kelipatan !== undefined) upd.kelipatan = Boolean(b.kelipatan);
      if (b.min_minutes !== undefined) upd.min_minutes = Math.max(0, Math.min(1440, Math.floor(Number(b.min_minutes) || 0)));
      if (b.bonus_minutes !== undefined) { upd.bonus_minutes = Math.max(0, Math.min(1440, Math.floor(Number(b.bonus_minutes) || 0))); upd.nilai = upd.bonus_minutes; }
      if (b.bonus_product_id !== undefined) upd.bonus_product_id = b.bonus_product_id ? Number(b.bonus_product_id) : null;
      if (b.bonus_product_qty !== undefined) upd.bonus_product_qty = Math.max(1, Math.min(20, Math.floor(Number(b.bonus_product_qty) || 1)));
      if (b.device_filter !== undefined) upd.device_filter = normalizeDeviceFilter(b.device_filter);
      if (b.starts_at !== undefined) upd.starts_at = b.starts_at ? new Date(String(b.starts_at)).toISOString() : null;
      if (b.expires_at !== undefined) upd.expires_at = b.expires_at ? new Date(String(b.expires_at)).toISOString() : null;
      if (b.kuota !== undefined) upd.kuota = b.kuota === null || b.kuota === "" ? null : Math.max(1, Math.floor(Number(b.kuota)));
      const { data, error } = await db.from("vouchers").update(upd).eq("id", Number(vcPatchM[1])).select().single();
      if (error) return err(400, "voucher_error", error.message);
      await recordAudit(String(u.username), "promo_update", String(data.kode), JSON.stringify(Object.keys(upd)), 0);
      return json({ voucher: data });
    }
    if (vcPatchM && method === "DELETE") {
      const u = await reqRole(req, "staff"); if (u instanceof Response) return u;
      const vid = Number(vcPatchM[1]);
      const { data: old } = await db.from("vouchers").select("kode,nama").eq("id", vid).maybeSingle();
      await db.from("vouchers").delete().eq("id", vid);
      await recordAudit(String(u.username), "promo_delete", String(old?.kode || vid), String(old?.nama || ""), 0);
      return new Response(null, { status: 204, headers: CORS });
    }

    // Geofenced Attendance check (enforces kasir1/kasir2 rename on clock-out + returns shift_report for PDF)
    if (path === "/api/attendance/check" && method === "POST") {
      const u = await reqRole(req, "staff"); if (u instanceof Response) return u;
      const b = await rBody(req);
      const lat = Number(b.lat), lng = Number(b.lng);
      if (b.lat == null || b.lng == null || !Number.isFinite(lat) || !Number.isFinite(lng) || lat < -90 || lat > 90 || lng < -180 || lng > 180) {
        return err(422, "gps_required", "Izin lokasi GPS wajib aktif untuk absen di area rental.");
      }
      const [latV, lngV, radV] = await Promise.all([getSet("attendance_lat", -6.165182), getSet("attendance_lng", 106.864307), getSet("attendance_radius_m", 50)]);
      const gf = { lat: Number.isFinite(Number(latV)) ? Number(latV) : -6.165182, lng: Number.isFinite(Number(lngV)) ? Number(lngV) : 106.864307, radius_m: Math.max(10, Math.min(5000, Number(radV) || 50)) };
      const dist = Math.round(haversineMeters(lat, lng, gf.lat, gf.lng));
      const uname = String(u.username || ""), fname = String(u.full_name || uname);
      if (dist > gf.radius_m) {
        await recordAudit(uname, "attendance_rejected_geofence", `Absen GPS (${dist}m)`, `Ditolak di luar radius rental (${dist}m > ${gf.radius_m}m)`, 5);
        return json({ code: "outside_geofence", detail: `Di luar area rental (${dist} m dari titik rental, maksimal ${gf.radius_m} m).`, distance_m: dist, radius_m: gf.radius_m }, 403);
      }
      const { data: openAtt } = await db.from("attendances").select("*").or(`user_id.eq.${u.id},username.eq.${uname}`).is("clock_out", null).order("clock_in", { ascending: false }).limit(1).maybeSingle();
      if (openAtt) {
        if (isGenericKasir(uname)) return err(409, "rename_required", "Wajib ganti username dari kasir1/kasir2 ke nama asli sebelum absen pulang (clock out).");
        const { data: upd, error: uErr } = await db.from("attendances").update({ clock_out: nowIso(), clock_out_lat: lat, clock_out_lng: lng, clock_out_distance_m: dist }).eq("id", openAtt.id).select().single();
        if (uErr) return err(500, "attendance_error", uErr.message);
        await recordAudit(uname, "attendance_clock_out", `Absen Pulang (${dist}m)`, `${fname} absen pulang (${dist}m dari rental)`, 0);
        let shiftReport = null;
        let shiftAutoClosed = false;
        let shiftWarning: string | null = null;
        const { data: openSh } = await db.from("shifts").select("*").eq("status", "buka").order("id", { ascending: false }).limit(1).maybeSingle();
        if (openSh) {
          if (Number(openSh.opened_by) === Number(u.id)) {
            const pre = await buildShiftReport(openSh);
            const seh = Number(pre.kas_seharusnya || 0);
            const autoNote = "Ditutup otomatis saat absen pulang (clock out). Kas fisik belum dihitung manual.";
            const nextNote = openSh.catatan ? `${String(openSh.catatan)} | ${autoNote}` : autoNote;
            const { data: cl } = await db.from("shifts").update({
              status: "tutup", closed_at: nowIso(), kas_fisik: null, kas_seharusnya: seh,
              selisih: null, kas_ditinggal: null, setoran: null, catatan: nextNote, closed_by: uname,
              handover_status: "auto_clockout_uncounted",
            }).eq("id", openSh.id).eq("status", "buka").select().maybeSingle();
            if (cl) {
              shiftAutoClosed = true;
              await recordAudit(uname, "shift_auto_close", `Shift #${openSh.id}`, `Otomatis ditutup saat clock out. Seharusnya di laci Rp${seh.toLocaleString("id-ID")} (kas fisik belum dihitung)`, 0);
              const waText = formatShiftWaText(pre, cl, "TUTUP SHIFT OTOMATIS (CLOCK OUT)", fname, uname);
              shiftReport = { ...pre, ...cl, closed_by: uname, closed_by_name: fname, auto_closed: true, wa_text: waText };
            }
          } else {
            const { data: opener } = openSh.opened_by ? await db.from("users").select("username,full_name").eq("id", Number(openSh.opened_by)).maybeSingle() : { data: null };
            const ownerName = opener?.username || opener?.full_name || "kasir lain";
            shiftWarning = `Shift #${openSh.id} dibuka oleh ${ownerName}, jadi tidak ditutup otomatis.`;
          }
        }
        if (!shiftReport) {
          const cutoff = new Date(Date.now() - 18 * 3600_000).toISOString();
          const { data: lastClosed } = await db.from("shifts").select("*").eq("status", "tutup").or(`opened_by.eq.${u.id},closed_by.eq.${uname}`).gte("opened_at", cutoff).order("id", { ascending: false }).limit(1).maybeSingle();
          if (lastClosed) {
            const rep = await buildShiftReport(lastClosed);
            const waText = formatShiftWaText(rep, lastClosed, "LAPORAN SHIFT (CLOCK OUT)", fname, uname);
            shiftReport = { ...rep, closed_by: lastClosed.closed_by || uname, closed_by_name: fname, auto_closed: lastClosed.handover_status === "auto_clockout_uncounted", wa_text: waText };
          }
        }
        return json({ action: "clock_out", distance_m: dist, radius_m: gf.radius_m, attendance: upd, shift_auto_closed: shiftAutoClosed, shift_warning: shiftWarning, shift_report: shiftReport });
      }
      const { data: empMatch } = await db.from("employees").select("id").ilike("nama", `%${uname}%`).eq("is_active", true).limit(1).maybeSingle();
      const { data: ins, error: iErr } = await db.from("attendances").insert({ employee_id: empMatch ? empMatch.id : null, user_id: u.id, username: uname, full_name: fname, clock_in: nowIso(), clock_in_lat: lat, clock_in_lng: lng, clock_in_distance_m: dist }).select().single();
      if (iErr) return err(500, "attendance_error", iErr.message);
      await recordAudit(uname, "attendance_clock_in", `Absen Masuk (${dist}m)`, `${fname} absen masuk (${dist}m dari rental)`, 0);
      return json({ action: "clock_in", distance_m: dist, radius_m: gf.radius_m, attendance: ins });
    }

    // Expenses (itemized multi-line + server-side total calculation + owner cancel)
    if (path === "/api/expenses" && method === "GET") {
      const u = await reqRole(req, "staff"); if (u instanceof Response) return u;
      const lim = Math.max(1, Math.min(200, Number(url.searchParams.get("limit") || 50)));
      const { data } = await db.from("expenses").select("*").order("created_at", { ascending: false }).limit(lim);
      return json({ expenses: (data || []).map((e: Record<string, unknown>) => decorateExpense(e)) });
    }
    if (path === "/api/expenses" && method === "POST") {
      const u = await reqRole(req, "staff"); if (u instanceof Response) return u;
      const b = await rBody(req);
      const katRaw = String(b.kategori || "operasional").toLowerCase();
      const kategori = EXPENSE_LABELS[katRaw] ? katRaw : "lainnya";
      const sumber = String(b.sumber || "laci").toLowerCase() === "rekening" ? "rekening" : "laci";
      const supplier = b.supplier ? String(b.supplier).trim().slice(0, 80) : null;
      const note = b.keterangan ? String(b.keterangan).trim().slice(0, 240) : null;
      const rawItems = Array.isArray(b.items) ? b.items : [];
      const cleanItems: Array<{ nama: string; qty: number; satuan: string; harga_satuan: number; subtotal: number }> = [];
      for (const it of rawItems) {
        if (!it || typeof it !== "object") continue;
        const rec = it as Record<string, unknown>;
        const nama = String(rec.nama || "").trim().slice(0, 80);
        const qty = Number(rec.qty);
        const harga = Math.floor(Number(rec.harga_satuan));
        const satRaw = String(rec.satuan || "pcs").toLowerCase().trim();
        const satuan = VALID_UNITS.has(satRaw) ? satRaw : "pcs";
        if (!nama) return err(422, "item_name_required", "Nama item pengeluaran wajib diisi.");
        if (!Number.isFinite(qty) || qty <= 0 || qty > 10000) return err(422, "invalid_qty", `Jumlah untuk "${nama}" tidak valid.`);
        if (!Number.isFinite(harga) || harga <= 0 || harga > 100_000_000) return err(422, "invalid_unit_price", `Harga satuan untuk "${nama}" wajib diisi.`);
        const qtyRounded = Math.round(qty * 100) / 100;
        const subtotal = Math.round(qtyRounded * harga);
        cleanItems.push({ nama, qty: qtyRounded, satuan, harga_satuan: harga, subtotal });
      }
      let jumlah = 0;
      let namaItem: string | null = null, qtyTop: number | null = null, satuanTop: string | null = null, hargaTop: number | null = null;
      let autoKet = note || "";
      if (cleanItems.length > 0) {
        jumlah = cleanItems.reduce((a, x) => a + x.subtotal, 0);
        namaItem = cleanItems.length === 1 ? cleanItems[0].nama : `${cleanItems[0].nama} (+${cleanItems.length - 1} item)`;
        qtyTop = cleanItems.length === 1 ? cleanItems[0].qty : null;
        satuanTop = cleanItems.length === 1 ? cleanItems[0].satuan : "item";
        hargaTop = cleanItems.length === 1 ? cleanItems[0].harga_satuan : null;
        const summary = cleanItems.map((x) => `${x.nama} ${x.qty} ${x.satuan} @Rp${x.harga_satuan.toLocaleString("id-ID")}`).join(", ");
        autoKet = note ? `${summary} (${note})` : summary;
      } else {
        jumlah = Math.max(0, Math.floor(Number(b.jumlah) || 0));
        if (jumlah < 1) return err(422, "invalid_amount", "Isi rincian item atau nominal pengeluaran minimal Rp 1.");
      }
      const { data: sh } = await db.from("shifts").select("id").eq("status", "buka").order("id", { ascending: false }).limit(1).maybeSingle();
      const { data: ins, error: eErr } = await db.from("expenses").insert({
        shift_id: sh?.id || null, kategori, jumlah,
        keterangan: autoKet ? autoKet.slice(0, 300) : null,
        sumber, status: "aktif", created_by: String(u.username),
        nama_item: namaItem, qty: qtyTop, satuan: satuanTop, harga_satuan: hargaTop,
        supplier, items_json: cleanItems.length ? cleanItems : null,
      }).select().single();
      if (eErr) return err(400, "expense_error", eErr.message);
      await recordAudit(String(u.username), "expense_create", `${EXPENSE_LABELS[kategori]} Rp${jumlah.toLocaleString("id-ID")}`, `${autoKet || "-"}${supplier ? ` · ${supplier}` : ""}`, 0);
      return json({ expense: decorateExpense(ins) }, 201);
    }
    const expBatM = path.match(/^\/api\/expenses\/(\d+)\/batal$/);
    if (expBatM && method === "POST") {
      const u = await reqRole(req, "owner"); if (u instanceof Response) return u;
      const b = await rBody(req), alasan = String(b.alasan || "Dibatalkan owner").trim().slice(0, 200);
      const { data: upd, error: uErr } = await db.from("expenses").update({ status: "batal", alasan_batal: alasan }).eq("id", Number(expBatM[1])).eq("status", "aktif").select().maybeSingle();
      if (uErr) return err(400, "expense_error", uErr.message);
      if (!upd) return err(404, "not_found", "Pengeluaran aktif tidak ditemukan.");
      await recordAudit(String(u.username), "expense_cancel", `Expense #${upd.id}`, `Rp${Number(upd.jumlah || 0).toLocaleString("id-ID")} - ${alasan}`, 5);
      return json({ expense: decorateExpense(upd) });
    }

    // Thermal Receipt Settings & Structured Receipt Endpoints
    if (path === "/api/receipt/settings" && method === "GET") {
      const u = await reqRole(req, "staff"); if (u instanceof Response) return u;
      const saved = await getSet("thermal_receipt_cfg", null);
      return json({ settings: saved && typeof saved === "object" ? saved : null });
    }
    if (path === "/api/receipt/settings" && method === "POST") {
      const u = await reqRole(req, "owner"); if (u instanceof Response) return u;
      const b = await rBody(req);
      const clean = {
        paper_mm: Math.max(48, Math.min(120, Math.round(Number(b.paper_mm) || 58))),
        font_size: ["sm", "md", "lg"].includes(String(b.font_size)) ? String(b.font_size) : "md",
        show_logo: b.show_logo !== false,
        thanks_line: String(b.thanks_line ?? "Terima kasih atas kunjungan Anda!").slice(0, 140),
        sub_thanks: String(b.sub_thanks ?? "Play More, Feel Premium!").slice(0, 100),
        instagram: String(b.instagram ?? "").trim().slice(0, 80),
        tiktok: String(b.tiktok ?? "").trim().slice(0, 80),
        whatsapp: String(b.whatsapp ?? "").trim().slice(0, 40),
        address_override: String(b.address_override ?? "").trim().slice(0, 160),
        footer_note: String(b.footer_note ?? "").trim().slice(0, 160),
      };
      await db.from("app_settings").upsert({ key: "thermal_receipt_cfg", value_json: JSON.stringify(clean) }, { onConflict: "key" });
      await recordAudit(String(u.username), "receipt_settings_update", "Struk Thermal", `${clean.paper_mm}mm / ${clean.font_size}`, 0);
      return json({ settings: clean });
    }

    const fmtDurLabel = (mins: number) => {
      const m = Math.round(Math.abs(mins));
      const h = Math.floor(m / 60), rem = m % 60;
      const sign = mins < 0 ? "-" : "";
      if (h > 0 && rem > 0) return `${sign}${h} jam ${rem} mnt`;
      if (h > 0) return `${sign}${h} jam`;
      return `${sign}${rem} mnt`;
    };
    const buildTxReceiptItems = (txList: Array<Record<string, unknown>>, pricingMap: Map<string, { price_per_hour: number; normal_price_per_hour: number }>) => {
      const items: Array<Record<string, unknown>> = [];
      let totalMin = 0, totalAmt = 0, normalTotal = 0, totalDisc = 0, promoVal = 0;
      for (const tx of txList) {
        if (tx.is_void) continue;
        const kind = String(tx.kind || "sale").toLowerCase();
        const dur = Number(tx.duration_minutes || 0);
        const amt = Number(tx.amount_paid || 0);
        const disc = Number(tx.discount_amount || 0);
        const tierKey = String(tx.tier || "").toUpperCase();
        const pr = pricingMap.get(tierKey);
        const pph = Number(tx.price_per_hour || pr?.price_per_hour || 0);
        const normalPph = Math.max(pph, Number(pr?.normal_price_per_hour || pph));
        const isFree = String(tx.pay_method || "").toLowerCase() === "free";
        totalMin += dur;
        totalAmt += amt;
        totalDisc += disc;
        if (kind === "bonus") {
          const val = normalPph > 0 ? Math.round(((normalPph * Math.max(0, dur)) / 60) / 100) * 100 : 0;
          promoVal += val;
          items.push({
            kind: "bonus", nama: tx.note ? String(tx.note) : `Bonus Waktu (${tx.tier || "PS"})`,
            qty_label: `${fmtDurLabel(dur)} GRATIS`, unit_price: 0, subtotal: 0, savings: val, is_promo: true,
          });
        } else if (kind === "refund") {
          normalTotal += amt;
          items.push({
            kind: "refund", nama: `Kurangi Waktu (${tx.pc_name || "-"} / ${tx.tier || "PS"})`,
            qty_label: `${fmtDurLabel(Math.abs(dur))}`, unit_price: pph > 0 ? -pph : 0,
            detail_line: `${fmtDurLabel(dur)}${pph > 0 ? ` x ${pph.toLocaleString("id-ID")}/jam` : ""}`,
            subtotal: amt, normal_subtotal: amt, savings: 0,
          });
        } else {
          const normalSub = isFree ? 0 : Math.round(((normalPph * Math.max(0, dur)) / 60) / 100) * 100;
          const actualSub = amt;
          const lineSave = Math.max(0, normalSub - actualSub);
          normalTotal += Math.max(normalSub, actualSub + disc);
          const lblKind = kind === "add_time" ? "Tambah Waktu" : kind === "saved_minutes" ? "Sisa Member" : "Sewa";
          items.push({
            kind, nama: `${lblKind} ${tx.pc_name || ""} (${tx.tier || "PS"})`.trim(),
            qty_label: fmtDurLabel(dur), unit_price: isFree ? 0 : pph,
            normal_unit_price: isFree ? 0 : normalPph, unit_suffix: "/jam",
            detail_line: isFree ? `${fmtDurLabel(dur)} x Rp 0 (FREE)` : `${fmtDurLabel(dur)} x Rp ${pph.toLocaleString("id-ID")}/jam`,
            subtotal: actualSub, normal_subtotal: normalSub, savings: lineSave,
          });
        }
      }
      const totalSavings = Math.max(0, normalTotal - totalAmt) + promoVal;
      return { items, totalMin, totalAmt, normalTotal: normalTotal + promoVal, totalDisc, promoVal, totalSavings };
    };

    const recSesM = path.match(/^\/api\/receipt\/session\/(\d+)$/);
    if (recSesM && method === "GET") {
      const u = await reqRole(req, "staff"); if (u instanceof Response) return u;
      const pcId = Number(recSesM[1]);
      const [{ data: pc }, { data: tiers }, br, savedCfg] = await Promise.all([
        db.from("pcs").select("*").eq("id", pcId).maybeSingle(),
        db.from("pricing").select("tier_name,price_per_hour,normal_price_per_hour"),
        getBrand(), getSet("thermal_receipt_cfg", null),
      ]);
      if (!pc) return err(404, "pc_not_found", "Unit tidak ditemukan.");
      const pMap = new Map<string, { price_per_hour: number; normal_price_per_hour: number }>();
      for (const t of tiers || []) pMap.set(String(t.tier_name).toUpperCase(), { price_per_hour: Number(t.price_per_hour || 0), normal_price_per_hour: Number(t.normal_price_per_hour || t.price_per_hour || 0) });
      const { data: actSess } = await db.from("sessions").select("*").eq("pc_id", pcId).eq("status", "active").order("id", { ascending: false }).limit(1).maybeSingle();
      let txRows: Array<Record<string, unknown>> = [];
      if (actSess) {
        const { data: txs } = await db.from("transactions").select("*").or(`session_id.eq.${actSess.id},and(pc_id.eq.${pcId},sold_at.gte.${actSess.started_at})`).eq("is_void", false).order("sold_at", { ascending: true });
        txRows = txs || [];
      } else {
        const { data: txs } = await db.from("transactions").select("*").eq("pc_id", pcId).eq("is_void", false).order("sold_at", { ascending: false }).limit(1);
        txRows = txs || [];
      }
      const calc = buildTxReceiptItems(txRows, pMap);
      const lastTx = txRows[txRows.length - 1] || null;
      const firstTx = txRows[0] || null;
      const paySet = new Set(txRows.filter((x) => String(x.pay_method || "").toLowerCase() !== "free").map((x) => String(x.pay_method || "tunai").toUpperCase()));
      const payMethod = paySet.size ? Array.from(paySet).join(" + ") : "FREE";
      const memId = actSess?.member_id || pc.session_member_id || firstTx?.member_id || null;
      const mInfo = await resolveMemberWaInfo(memId);
      return json({
        ...br, type: "session", receipt_type: "session", receipt_target_id: pcId,
        has_member_wa: mInfo.has_member_wa, member_name: mInfo.member_name,
        invoice_no: actSess ? `SES-${actSess.id}` : (lastTx ? `TX-${lastTx.id}` : `PC-${pc.id}`),
        sold_at: firstTx?.sold_at || actSess?.started_at || nowIso(), printed_at: nowIso(),
        printed_by: u.full_name || u.username, printed_by_username: u.username,
        tx_cashier: String(lastTx?.cashier || actSess?.cashier || u.username),
        unit_name: pc.name, pay_method: payMethod,
        is_void: false, items: calc.items,
        total_qty_label: fmtDurLabel(calc.totalMin), total_minutes: calc.totalMin,
        normal_total: calc.normalTotal, discount_amount: calc.totalDisc,
        promo_savings: calc.promoVal, total_savings: calc.totalSavings, total: calc.totalAmt,
        note: firstTx?.note ? String(firstTx.note) : "",
        settings: savedCfg && typeof savedCfg === "object" ? savedCfg : null,
      });
    }

    const recTxM = path.match(/^\/api\/receipt\/tx\/(\d+)$/);
    if (recTxM && method === "GET") {
      const u = await reqRole(req, "staff"); if (u instanceof Response) return u;
      const txId = Number(recTxM[1]);
      const [{ data: tx }, { data: tiers }, br, savedCfg] = await Promise.all([
        db.from("transactions").select("*").eq("id", txId).maybeSingle(),
        db.from("pricing").select("tier_name,price_per_hour,normal_price_per_hour"),
        getBrand(), getSet("thermal_receipt_cfg", null),
      ]);
      if (!tx) return err(404, "not_found", "Transaksi tidak ditemukan.");
      const pMap = new Map<string, { price_per_hour: number; normal_price_per_hour: number }>();
      for (const t of tiers || []) pMap.set(String(t.tier_name).toUpperCase(), { price_per_hour: Number(t.price_per_hour || 0), normal_price_per_hour: Number(t.normal_price_per_hour || t.price_per_hour || 0) });
      const rows: Array<Record<string, unknown>> = [tx];
      if (tx.kind !== "bonus" && tx.session_id) {
        const txMs = new Date(String(tx.sold_at)).getTime();
        const winStart = new Date(txMs - 5000).toISOString(), winEnd = new Date(txMs + 5000).toISOString();
        const { data: bonusRows } = await db.from("transactions").select("*").eq("session_id", tx.session_id).eq("kind", "bonus").eq("is_void", false).gte("sold_at", winStart).lte("sold_at", winEnd);
        for (const bRow of bonusRows || []) rows.push(bRow);
      }
      const calc = buildTxReceiptItems(rows, pMap);
      const mInfo = await resolveMemberWaInfo(tx.member_id);
      return json({
        ...br, type: "tx", receipt_type: "tx", receipt_target_id: txId,
        has_member_wa: mInfo.has_member_wa, member_name: mInfo.member_name,
        invoice_no: `TX-${tx.id}`,
        sold_at: tx.sold_at, printed_at: nowIso(),
        printed_by: u.full_name || u.username, printed_by_username: u.username,
        tx_cashier: String(tx.cashier || "-"),
        unit_name: tx.pc_name || "-", pay_method: String(tx.pay_method || "tunai").toUpperCase(),
        is_void: Boolean(tx.is_void), items: calc.items,
        total_qty_label: fmtDurLabel(calc.totalMin), total_minutes: calc.totalMin,
        normal_total: calc.normalTotal, discount_amount: calc.totalDisc,
        promo_savings: calc.promoVal, total_savings: calc.totalSavings, total: calc.totalAmt,
        note: tx.note ? String(tx.note) : "",
        settings: savedCfg && typeof savedCfg === "object" ? savedCfg : null,
      });
    }

    const recPosM = path.match(/^\/api\/receipt\/pos\/(\d+)$/);
    if (recPosM && method === "GET") {
      const u = await reqRole(req, "staff"); if (u instanceof Response) return u;
      const saleId = Number(recPosM[1]);
      const [{ data: sale }, br, savedCfg] = await Promise.all([
        db.from("pos_sales").select("*, pos_sale_items(*)").eq("id", saleId).maybeSingle(),
        getBrand(), getSet("thermal_receipt_cfg", null),
      ]);
      if (!sale) return err(404, "not_found", "Struk F&B tidak ditemukan.");
      const rawItems = Array.isArray(sale.pos_sale_items) ? sale.pos_sale_items : [];
      let totalQty = 0;
      const items = rawItems.map((it: Record<string, unknown>) => {
        const q = Number(it.qty || 1); totalQty += q;
        const h = Number(it.harga || 0), sub = Number(it.subtotal || 0);
        const isFree = String(sale.pay_method || "").toLowerCase() === "free" || (sub === 0 && h === 0);
        return {
          kind: isFree ? "bonus" : "fnb", nama: String(it.nama || "Item"),
          qty_label: `${q}x`, unit_price: h, detail_line: isFree ? `${q}x BONUS GRATIS` : `${q} x Rp ${h.toLocaleString("id-ID")}`,
          subtotal: sub, normal_subtotal: sub, savings: 0, is_promo: isFree,
        };
      });
      const mInfo = await resolveMemberWaInfo(sale.member_id);
      return json({
        ...br, type: "fnb", receipt_type: "pos", receipt_target_id: saleId,
        has_member_wa: mInfo.has_member_wa, member_name: mInfo.member_name,
        invoice_no: `FNB-${sale.id}`,
        sold_at: sale.sold_at, printed_at: nowIso(),
        printed_by: u.full_name || u.username, printed_by_username: u.username,
        tx_cashier: String(sale.cashier || "-"),
        unit_name: sale.seat || "Kasir F&B", pay_method: String(sale.pay_method || "tunai").toUpperCase(),
        is_void: false, items,
        total_qty_label: `${totalQty} item`, total_minutes: 0,
        normal_total: Number(sale.total || 0), discount_amount: 0,
        promo_savings: 0, total_savings: 0, total: Number(sale.total || 0),
        note: sale.note ? String(sale.note) : "",
        settings: savedCfg && typeof savedCfg === "object" ? savedCfg : null,
      });
    }

    // Auto-send receipt via Fonnte WA ONLY when the printed receipt belongs to a member with a WhatsApp number (never exposes phone to cashier!)
    const recWaM = path.match(/^\/api\/receipt\/(session|tx|pos)\/(\d+)\/send-wa$/);
    if (recWaM && method === "POST") {
      const u = await reqRole(req, "staff"); if (u instanceof Response) return u;
      const rType = recWaM[1], rId = Number(recWaM[2]);
      const { data: rl } = await db.rpc("check_rate_limit", { p_bucket: `recwa:${rType}:${rId}`, p_limit: 1, p_window_seconds: 120 });
      if (rl && !rl.allowed) return json({ sent: false, skipped: true, reason: "already_sent_recently" });
      const br = await getBrand();
      let memberId: number | null = null, tok = "", unitName = "-", tier = "PS", durLabel = "-", bonusLine = "", itemsStr = "-", totalAmt = 0, payMethod = "TUNAI", slug = "invoice_session";
      if (rType === "session") {
        const { data: pc } = await db.from("pcs").select("*").eq("id", rId).maybeSingle();
        if (!pc) return err(404, "not_found", "Unit tidak ditemukan.");
        const { data: actSess } = await db.from("sessions").select("*").eq("pc_id", rId).eq("status", "active").order("id", { ascending: false }).limit(1).maybeSingle();
        const { data: txs } = actSess
          ? await db.from("transactions").select("*").or(`session_id.eq.${actSess.id},and(pc_id.eq.${rId},sold_at.gte.${actSess.started_at})`).eq("is_void", false).order("sold_at", { ascending: true })
          : await db.from("transactions").select("*").eq("pc_id", rId).eq("is_void", false).order("sold_at", { ascending: false }).limit(1);
        const rows = txs || [];
        const firstTx = rows[0], lastTx = rows[rows.length - 1];
        memberId = actSess?.member_id || pc.session_member_id || firstTx?.member_id || null;
        tok = String(lastTx?.receipt_token || firstTx?.receipt_token || "");
        unitName = String(pc.name || "-");
        tier = String(lastTx?.tier || actSess?.tier_name || pc.active_tier || "PS");
        const paidMin = rows.filter((x) => x.kind !== "bonus").reduce((a, x) => a + Number(x.duration_minutes || 0), 0);
        const bonusMin = rows.filter((x) => x.kind === "bonus").reduce((a, x) => a + Number(x.duration_minutes || 0), 0);
        durLabel = `${paidMin} menit`;
        bonusLine = bonusMin > 0 ? `\nBonus: +${bonusMin} mnt GRATIS` : "";
        totalAmt = rows.reduce((a, x) => a + Number(x.amount_paid || 0), 0);
        payMethod = String(lastTx?.pay_method || "TUNAI").toUpperCase();
      } else if (rType === "tx") {
        const { data: tx } = await db.from("transactions").select("*").eq("id", rId).maybeSingle();
        if (!tx) return err(404, "not_found", "Transaksi tidak ditemukan.");
        memberId = tx.member_id ? Number(tx.member_id) : null;
        tok = String(tx.receipt_token || "");
        unitName = String(tx.pc_name || "-");
        tier = String(tx.tier || "PS");
        durLabel = `${Number(tx.duration_minutes || 0)} menit`;
        totalAmt = Number(tx.amount_paid || 0);
        payMethod = String(tx.pay_method || "TUNAI").toUpperCase();
      } else {
        slug = "invoice_fnb";
        const { data: sale } = await db.from("pos_sales").select("*, pos_sale_items(*)").eq("id", rId).maybeSingle();
        if (!sale) return err(404, "not_found", "Struk F&B tidak ditemukan.");
        memberId = sale.member_id ? Number(sale.member_id) : null;
        tok = String(sale.receipt_token || "");
        unitName = String(sale.seat || "Kasir F&B");
        const rItems = Array.isArray(sale.pos_sale_items) ? sale.pos_sale_items : [];
        itemsStr = rItems.map((i: Record<string, unknown>) => `${i.nama} x${i.qty}`).join(", ") || "-";
        totalAmt = Number(sale.total || 0);
        payMethod = String(sale.pay_method || "TUNAI").toUpperCase();
      }
      const mInfo = await resolveMemberWaInfo(memberId);
      if (!mInfo.has_member_wa || !mInfo.wa) {
        return json({ sent: false, skipped: true, has_member_wa: false, reason: "no_member_wa" });
      }
      const invUrl = tok ? invoiceUrl(String(br.public_url), tok) : String(br.public_url);
      const waRes = await sendWaHub(
        mInfo.wa,
        slug,
        {
          nama: mInfo.member_name || "Player",
          username: mInfo.username || mInfo.member_name || "Player",
          unit: unitName, seat: unitName, tier, durasi: durLabel, bonus_line: bonusLine,
          items: itemsStr, total: totalAmt.toLocaleString("id-ID"), metode: payMethod, invoice_url: invUrl,
        },
        `Halo ${mInfo.member_name || "Player"} (@${mInfo.username || mInfo.member_name || "Player"})!\n\n*Struk ${br.cafe_name}*\nUnit: ${unitName}\nTotal: Rp${totalAmt.toLocaleString("id-ID")} (${payMethod})\n\nUnduh struk:\n${invUrl}`,
      );
      return json({
        sent: Boolean(waRes.ok),
        skipped: false,
        has_member_wa: true,
        member_name: mInfo.member_name,
        provider: waRes.provider || null,
        reason: waRes.reason || null,
      });
    }

    return err(404, "not_found", `Endpoint ${method} ${path} belum tersedia di billing-api.`);
  } catch (e) { console.error("billing-api error:", e); return err(500, "internal_error", "Terjadi kesalahan internal server."); }
  };
  return applyCors(await handle());
});
