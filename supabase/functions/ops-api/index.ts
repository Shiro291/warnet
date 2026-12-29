// Supabase Edge Function: ops-api (v1.6.7 - strict CORS allowlist + staff promo & voucher CRUD + cashier transparency + geofenced GPS attendance + smart QRIS webhook)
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
    "Access-Control-Allow-Headers": "Authorization, Content-Type, X-Webhook-Secret",
    "Vary": "Origin",
  };
}
const CORS: Record<string, string> = corsFor();
const OWNER_ROLES = new Set(["developer", "owner", "admin"]);
const STAFF_ROLES = new Set(["developer", "owner", "admin", "supervisor", "cashier", "teknisi"]);
async function piiDecMany(vals: Array<string | null | undefined>): Promise<Array<string | null>> {
  if (!vals.length) return [];
  const { data } = await db.rpc("pii_dec_many", { p_vals: vals.map((v) => v ?? null) });
  return Array.isArray(data) ? data.map((x) => (x == null ? null : String(x))) : vals.map((v) => (v ? String(v) : null));
}
const enc = new TextEncoder();

const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { ...CORS, "Content-Type": "application/json; charset=utf-8" } });
const err = (status: number, code: string, detail: string) => json({ code, detail }, status);
const b64uDec = (s: string) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/") + (s.length % 4 ? "=".repeat(4 - (s.length % 4)) : "")), (c) => c.charCodeAt(0));
const tsEq = (a: string, b: string) => { if (a.length !== b.length) return false; let d = 0; for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i); return d === 0; };
const randHex = (n: number) => { const b = new Uint8Array(n); crypto.getRandomValues(b); return Array.from(b).map((x) => x.toString(16).padStart(2, "0")).join(""); };
const nowIso = () => new Date().toISOString();
const parsePosInt = (v: unknown, min: number, max: number): number | null => {
  const n = Number(v); return Number.isFinite(n) && Number.isInteger(n) && n >= min && n <= max ? n : null;
};
const rBody = async (req: Request): Promise<Record<string, unknown>> => { try { return await req.json(); } catch { return {}; } };
const getPath = (u: URL) => {
  let p = u.pathname;
  const idx = p.indexOf("/api/");
  p = idx >= 0 ? p.slice(idx) : p.endsWith("/api") ? "/api" : p.replace(/^\/functions\/v1\/ops-api/, "").replace(/^\/ops-api/, "") || "/";
  return p.length > 1 ? p.replace(/\/+$/, "") : p;
};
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
async function reqRole(req: Request, role: "staff" | "owner") {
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
  if (role === "staff" && !STAFF_ROLES.has(r)) return err(403, "forbidden", "Akses ditolak untuk akun member.");
  if (role === "owner" && !OWNER_ROLES.has(r)) return err(403, "forbidden", "Khusus pemilik (owner) / admin.");
  return u;
}
async function recordAudit(actor: string, action: string, target?: string | null, detail?: string | null, riskPoints = 0) {
  try { await db.from("audit_logs").insert({ actor, action, target: target ?? null, detail: detail ?? null, risk_points: riskPoints }); } catch { /* noop */ }
}
function parseRupiah(text: string): number | null {
  const s = String(text || "").replace(/\s+/g, " ");
  // Prefer explicit currency prefix (Rp / IDR) to avoid picking years, phone numbers, or order codes.
  const tagged = s.match(/(?:rp\.?\s*|idr\s*)(\d{1,3}(?:[.,]\d{3})+|\d{4,9})(?:[.,]00)?\b/i);
  if (tagged) {
    const n = parseInt(tagged[1].replace(/[.,]/g, ""), 10);
    if (Number.isFinite(n) && n >= 100 && n <= 100_000_000) return n;
  }
  const plain = s.match(/\b(\d{1,3}(?:[.,]\d{3})+)\b/);
  if (plain) {
    const n = parseInt(plain[1].replace(/[.,]/g, ""), 10);
    if (Number.isFinite(n) && n >= 100 && n <= 100_000_000) return n;
  }
  return null;
}
const isGenericKasir = (u?: unknown) => /^kasir[\s_-]?[12]$/i.test(String(u || "").trim());
async function buildShiftReportForClockOut(userId: number, username: string, fullName?: string) {
  const fname = fullName || username;
  let autoClosed = false;
  let warning: string | null = null;
  let sh: Record<string, unknown> | null = null;
  const { data: openSh } = await db.from("shifts").select("*").eq("status", "buka").order("id", { ascending: false }).limit(1).maybeSingle();
  if (openSh) {
    if (Number(openSh.opened_by) === Number(userId)) {
      sh = openSh;
    } else {
      const { data: opener } = openSh.opened_by ? await db.from("users").select("username,full_name").eq("id", Number(openSh.opened_by)).maybeSingle() : { data: null };
      warning = `Shift #${openSh.id} dibuka oleh ${opener?.username || opener?.full_name || "kasir lain"}, jadi tidak ditutup otomatis.`;
    }
  }
  if (!sh) {
    const cutoff = new Date(Date.now() - 18 * 3600_000).toISOString();
    sh = (await db.from("shifts").select("*").eq("status", "tutup").or(`opened_by.eq.${userId},closed_by.eq.${username}`).gte("opened_at", cutoff).order("id", { ascending: false }).limit(1).maybeSingle()).data;
  }
  if (!sh) return { shift_auto_closed: false, shift_warning: warning, shift_report: null };
  const [txsR, salesR, expsR, brR] = await Promise.all([
    db.from("transactions").select("id,pc_name,kind,tier,duration_minutes,amount_paid,discount_amount,pay_method,cashier,note,is_void,sold_at").eq("shift_id", sh.id).order("sold_at", { ascending: true }),
    db.from("pos_sales").select("id,pay_method,seat,note,total,cashier,sold_at,pos_sale_items(nama,qty,harga,subtotal)").eq("shift_id", sh.id).order("sold_at", { ascending: true }),
    db.from("expenses").select("id,kategori,jumlah,keterangan,sumber,status,created_by,created_at").eq("shift_id", sh.id).order("created_at", { ascending: true }),
    db.from("app_branding").select("cafe_name,cafe_phone").eq("id", 1).maybeSingle(),
  ]);
  const validTx = (txsR.data || []).filter((t) => !t.is_void);
  const freeTx = validTx.filter((t) => String(t.pay_method || "").toLowerCase() === "free");
  const paidTx = validTx.filter((t) => { const pm = String(t.pay_method || "").toLowerCase(); return pm !== "free" && pm !== "poin"; });
  const allSales = salesR.data || [];
  const freeSales = allSales.filter((s) => String(s.pay_method || "").toLowerCase() === "free");
  const paidSales = allSales.filter((s) => { const pm = String(s.pay_method || "").toLowerCase(); return pm !== "free" && pm !== "poin"; });
  const activeExps = (expsR.data || []).filter((e) => e.status === "aktif");
  const st = paidTx.filter((t) => t.pay_method === "tunai").reduce((a, t) => a + (t.amount_paid || 0), 0);
  const sq = paidTx.filter((t) => t.pay_method === "qris").reduce((a, t) => a + (t.amount_paid || 0), 0);
  const ft = paidSales.filter((s) => s.pay_method === "tunai").reduce((a, s) => a + (s.total || 0), 0);
  const fq = paidSales.filter((s) => s.pay_method === "qris").reduce((a, s) => a + (s.total || 0), 0);
  const pl = activeExps.filter((e) => e.sumber === "laci").reduce((a, e) => a + (e.jumlah || 0), 0);
  const pr = activeExps.filter((e) => e.sumber !== "laci").reduce((a, e) => a + (e.jumlah || 0), 0);
  const freeMin = freeTx.reduce((a, t) => a + (t.duration_minutes || 0), 0);
  const seh = Number(sh.kas_awal || 0) + st + ft - pl;
  if (sh.status === "buka" && Number(sh.opened_by) === Number(userId)) {
    const autoNote = "Ditutup otomatis saat absen pulang (clock out). Kas fisik belum dihitung manual.";
    const nextNote = sh.catatan ? `${String(sh.catatan)} | ${autoNote}` : autoNote;
    const { data: cl } = await db.from("shifts").update({
      status: "tutup", closed_at: nowIso(), kas_fisik: null, kas_seharusnya: seh,
      selisih: null, kas_ditinggal: null, setoran: null, catatan: nextNote, closed_by: username,
      handover_status: "auto_clockout_uncounted",
    }).eq("id", Number(sh.id)).eq("status", "buka").select().maybeSingle();
    if (cl) {
      sh = cl;
      autoClosed = true;
      await recordAudit(username, "shift_auto_close", `Shift #${sh.id}`, `Otomatis ditutup saat clock out. Seharusnya di laci Rp${seh.toLocaleString("id-ID")} (kas fisik belum dihitung)`, 0);
    }
  }
  const cafeName = brR.data?.cafe_name || "Premium Gaming";
  const head = autoClosed ? `*TUTUP SHIFT OTOMATIS (CLOCK OUT) - ${cafeName} (Shift #${sh.id})*` : `*LAPORAN SHIFT (CLOCK OUT) - ${cafeName} (Shift #${sh.id})*`;
  const waText = `${head}\nKasir: ${fname} (@${username})\nSewa Tunai: Rp${st.toLocaleString("id-ID")} | QRIS: Rp${sq.toLocaleString("id-ID")}\nF&B Tunai: Rp${ft.toLocaleString("id-ID")} | QRIS: Rp${fq.toLocaleString("id-ID")}\nPengeluaran Laci: Rp${pl.toLocaleString("id-ID")}${freeTx.length || freeSales.length ? `\nGratis/Bonus: ${freeTx.length} sesi (${freeMin} mnt), ${freeSales.length} item F&B` : ""}\nSeharusnya di laci: Rp${seh.toLocaleString("id-ID")}${sh.kas_fisik != null ? `\nFisik: Rp${Number(sh.kas_fisik).toLocaleString("id-ID")} | Selisih: Rp${Number(sh.selisih || 0).toLocaleString("id-ID")}` : (autoClosed ? "\nCatatan: Kas fisik belum dihitung manual (ditutup otomatis saat absen pulang)." : "")}`;
  return {
    shift_auto_closed: autoClosed,
    shift_warning: warning,
    shift_report: {
      ...sh,
      cafe_name: cafeName,
      cafe_phone: brR.data?.cafe_phone || "",
      closed_by: sh.closed_by || username,
      closed_by_name: fname,
      auto_closed: autoClosed || sh.handover_status === "auto_clockout_uncounted",
      sewa_tunai: st, sewa_qris: sq, sewa_count: paidTx.length, sewa_minutes: paidTx.reduce((a, t) => a + (t.duration_minutes || 0), 0),
      sewa_free_count: freeTx.length, sewa_free_minutes: freeMin,
      fnb_tunai: ft, fnb_qris: fq, fnb_count: paidSales.length, fnb_free_count: freeSales.length,
      pengeluaran_laci: pl, pengeluaran_rekening: pr,
      kas_seharusnya: seh,
      transactions: validTx,
      pos_sales: allSales.map((s) => ({ ...s, items: s.pos_sale_items || [] })),
      expenses: activeExps,
      wa_text: waText,
    },
  };
}
function haversineMeters(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const R = 6371000;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
  return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}
async function getAttendanceGeofence() {
  const [latV, lngV, radV] = await Promise.all([
    getSet("attendance_lat", -6.165182),
    getSet("attendance_lng", 106.864307),
    getSet("attendance_radius_m", 50),
  ]);
  const lat = Number(latV);
  const lng = Number(lngV);
  const radius_m = Math.max(10, Math.min(5000, Number(radV) || 50));
  return {
    lat: Number.isFinite(lat) ? lat : -6.165182,
    lng: Number.isFinite(lng) ? lng : 106.864307,
    radius_m,
  };
}
function parseGpsCoords(b: Record<string, unknown>): { lat: number; lng: number } | null {
  const lat = Number(b.lat);
  const lng = Number(b.lng);
  if (b.lat === undefined || b.lat === null || b.lat === "" || b.lng === undefined || b.lng === null || b.lng === "") return null;
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  if (lat < -90 || lat > 90 || lng < -180 || lng > 180) return null;
  return { lat, lng };
}
function normalizeActor(raw: unknown): string {
  const s = String(raw || "").trim();
  if (!s) return "system";
  if (s.startsWith("manual:")) return s.slice(7) || "kasir";
  if (s.startsWith("qris_auto:")) return "qris-auto";
  return s;
}
function notifFingerprint(pkg: string, rawText: string, notifId: unknown, postTime: unknown): string {
  const idPart = notifId !== undefined && notifId !== null && String(notifId) !== "" ? `${notifId}:${postTime ?? ""}` : `${Math.floor(Date.now() / 120_000)}`;
  const raw = `${pkg}|${rawText.toLowerCase().slice(0, 120)}|${idPart}`;
  let h = 2166136261;
  for (let i = 0; i < raw.length; i++) { h ^= raw.charCodeAt(i); h = Math.imul(h, 16777619); }
  return (h >>> 0).toString(16).padStart(8, "0");
}
async function computeTax(year: number, month: number) {
  const start = new Date(Date.UTC(year, month - 1, 1)).toISOString();
  const end = new Date(Date.UTC(month === 12 ? year + 1 : year, month === 12 ? 0 : month, 1)).toISOString();
  const yStart = new Date(Date.UTC(year, 0, 1)).toISOString();
  const [txsR, posR, pbR, yTxR, yPosR] = await Promise.all([
    db.from("transactions").select("amount_paid,category,is_void").gte("sold_at", start).lt("sold_at", end),
    db.from("pos_sales").select("total").gte("sold_at", start).lt("sold_at", end),
    db.from("playbox_rentals").select("total_biaya,denda,status").gte("started_at", start).lt("started_at", end),
    db.from("transactions").select("amount_paid,is_void").gte("sold_at", yStart).lt("sold_at", end),
    db.from("pos_sales").select("total").gte("sold_at", yStart).lt("sold_at", end),
  ]);
  const validTxs = (txsR.data || []).filter((t) => !t.is_void);
  const omzet_sewa = validTxs.filter((t) => t.category !== "aksesoris").reduce((a, t) => a + Math.max(0, t.amount_paid || 0), 0);
  const omzet_aksesoris = validTxs.filter((t) => t.category === "aksesoris").reduce((a, t) => a + Math.max(0, t.amount_paid || 0), 0);
  const omzet_fnb = (posR.data || []).reduce((a, s) => a + (s.total || 0), 0);
  const omzet_playbox = (pbR.data || []).filter((p) => p.status !== "batal").reduce((a, p) => a + (p.total_biaya || 0) + (p.denda || 0), 0);
  const pbjtH = Number(await getSet("tax_pbjt_hiburan_pct", 10)) || 10;
  const pbjtF = Number(await getSet("tax_pbjt_fnb_pct", 10)) || 10;
  const pphP = Number(await getSet("tax_pph_umkm_pct", 0.5)) || 0.5;
  const incl = Boolean(await getSet("tax_harga_termasuk", true));
  const hibGross = omzet_sewa + omzet_aksesoris;
  const pbjt_hiburan = incl ? Math.round((hibGross * pbjtH) / (100 + pbjtH)) : Math.round((hibGross * pbjtH) / 100);
  const dpp_hiburan = incl ? hibGross - pbjt_hiburan : hibGross;
  const pbjt_fnb = incl ? Math.round((omzet_fnb * pbjtF) / (100 + pbjtF)) : Math.round((omzet_fnb * pbjtF) / 100);
  const dpp_fnb = incl ? omzet_fnb - pbjt_fnb : omzet_fnb;
  const omzet_total = hibGross + omzet_fnb + omzet_playbox;
  const ytd_omzet = (yTxR.data || []).filter((t) => !t.is_void).reduce((a, t) => a + (t.amount_paid || 0), 0) + (yPosR.data || []).reduce((a, s) => a + (s.total || 0), 0);
  const pph_final_umkm = ytd_omzet > 500_000_000 ? Math.round((omzet_total * pphP) / 100) : 0;
  return {
    periode: `${year}-${String(month).padStart(2, "0")}`,
    omzet_sewa, omzet_aksesoris, omzet_fnb, omzet_playbox, omzet_total,
    dpp_hiburan, pbjt_hiburan, dpp_fnb, pbjt_fnb, ytd_omzet, pph_final_umkm,
    kode_billing_pph: "411128-420",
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
    if (path === "/api/health" && method === "GET") return json({ status: "ok", backend: "ops-api", version: "1.6.7" });

    // Unit Logs (kapan dinyalakan / dimatikan / jeda / pindah / order)
    if (path === "/api/unit-logs" && method === "GET") {
      const u = await reqRole(req, "staff"); if (u instanceof Response) return u;
      const lim = Math.max(1, Math.min(300, Number(url.searchParams.get("limit") || 100)));
      const pcId = url.searchParams.get("pc_id");
      let q = db.from("unit_logs").select("*").order("created_at", { ascending: false }).limit(lim);
      if (pcId) q = q.eq("pc_id", Number(pcId));
      const { data, error } = await q;
      return error ? err(500, "log_error", error.message) : json({ logs: data || [] });
    }

    // Audit Logs
    if (path === "/api/audit" && method === "GET") {
      const u = await reqRole(req, "staff"); if (u instanceof Response) return u;
      const lim = Math.max(1, Math.min(300, Number(url.searchParams.get("limit") || 100)));
      return json({ logs: (await db.from("audit_logs").select("*").order("created_at", { ascending: false }).limit(lim)).data || [] });
    }

    // Smart Analytics
    if (path === "/api/analytics/smart" && method === "GET") {
      const u = await reqRole(req, "staff"); if (u instanceof Response) return u;
      const now = new Date(), mStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString();
      const s30 = new Date(Date.now() - 30 * 86400_000).toISOString();
      const [audR, shR, txR, posR, expR, pcsR, prodR] = await Promise.all([
        db.from("audit_logs").select("*").gte("created_at", s30).limit(300),
        db.from("shifts").select("*").eq("status", "tutup").gte("opened_at", s30),
        db.from("transactions").select("amount_paid,is_void").gte("sold_at", mStart),
        db.from("pos_sales").select("total").gte("sold_at", mStart),
        db.from("expenses").select("jumlah,status").gte("created_at", mStart),
        db.from("pcs").select("id").eq("is_hidden", false),
        db.from("products").select("nama,stok").eq("is_active", true).not("stok", "is", null).lte("stok", 5),
      ]);
      const riskMap = new Map<string, { actor: string; score: number; events: number; notes: string[] }>();
      for (const a of audR.data || []) {
        const k = String(a.actor || "system");
        const rec = riskMap.get(k) || { actor: k, score: 0, events: 0, notes: [] };
        rec.score = Math.min(100, rec.score + (Number(a.risk_points) || 0)); rec.events += 1;
        if (rec.notes.length < 5) rec.notes.push(`${a.action}: ${a.detail || a.target || ""}`);
        riskMap.set(k, rec);
      }
      for (const s of shR.data || []) {
        if (s.selisih && s.selisih < 0) {
          const k = String(s.closed_by || "kasir");
          const rec = riskMap.get(k) || { actor: k, score: 0, events: 0, notes: [] };
          rec.score = Math.min(100, rec.score + 15); rec.events += 1;
          rec.notes.push(`Selisih kas Rp${Number(s.selisih).toLocaleString("id-ID")}`);
          riskMap.set(k, rec);
        }
      }
      const revM = (txR.data || []).filter((t) => !t.is_void).reduce((a, t) => a + (t.amount_paid || 0), 0);
      const posM = (posR.data || []).reduce((a, s) => a + (s.total || 0), 0);
      const expM = (expR.data || []).filter((e) => e.status === "aktif").reduce((a, e) => a + (e.jumlah || 0), 0);
      const daysEl = Math.max(1, now.getUTCDate()), totRev = revM + posM, dailyAvg = Math.floor(totRev / daysEl);
      return json({
        fraud_audit: Array.from(riskMap.values()).sort((a, b) => b.score - a.score),
        financial: { omzet_bulan_ini: totRev, rata_rata_harian: dailyAvg, proyeksi_akhir_bulan: dailyAvg * 30, titik_impas_harian: expM > 0 ? Math.floor(expM / daysEl) : 0, pengeluaran_bulan_ini: expM },
        operational: { total_unit: (pcsR.data || []).length, stok_menipis: (prodR.data || []).map((p) => p.nama) },
      });
    }

    // Tax & Finance
    if (path === "/api/tax/summary" && method === "GET") {
      const u = await reqRole(req, "staff"); if (u instanceof Response) return u;
      const now = new Date();
      return json(await computeTax(Number(url.searchParams.get("year") || now.getUTCFullYear()), Number(url.searchParams.get("month") || now.getUTCMonth() + 1)));
    }
    if (path === "/api/tax/sptpd.csv" && method === "GET") {
      const u = await reqRole(req, "staff"); if (u instanceof Response) return u;
      const now = new Date(), data = await computeTax(Number(url.searchParams.get("year") || now.getUTCFullYear()), Number(url.searchParams.get("month") || now.getUTCMonth() + 1));
      const csv = ["Metrik,Nilai", ...Object.entries(data).map(([k, v]) => `${k},${v}`)].join("\n");
      return new Response(csv, { headers: { ...CORS, "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="sptpd-${data.periode}.csv"` } });
    }
    if (path === "/api/finance/summary" && method === "GET") {
      const u = await reqRole(req, "staff"); if (u instanceof Response) return u;
      const now = new Date(), mStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString();
      const [txR, posR, expR, asR, ptR, itR, prR] = await Promise.all([
        db.from("transactions").select("amount_paid,is_void").gte("sold_at", mStart),
        db.from("pos_sales").select("total").gte("sold_at", mStart),
        db.from("expenses").select("jumlah,status").gte("created_at", mStart),
        db.from("assets").select("nilai_beli"),
        db.from("partners").select("*"),
        db.from("pos_sale_items").select("product_id,nama,qty,subtotal"),
        db.from("products").select("id,hpp"),
      ]);
      const omzet_rental = (txR.data || []).filter((t) => !t.is_void).reduce((a, t) => a + (t.amount_paid || 0), 0);
      const omzet_fnb = (posR.data || []).reduce((a, s) => a + (s.total || 0), 0);
      const pengeluaran = (expR.data || []).filter((e) => e.status === "aktif").reduce((a, e) => a + (e.jumlah || 0), 0);
      const aset_tetap = (asR.data || []).reduce((a, x) => a + (x.nilai_beli || 0), 0);
      const modal_mitra = (ptR.data || []).reduce((a, p) => a + (p.modal || 0), 0);
      const hppMap = new Map<number, number>((prR.data || []).map((p: { id: number; hpp: number }) => [p.id, Number(p.hpp) || 0]));
      const fnbMap = new Map<string, { nama: string; qty: number; omzet: number; hpp: number; laba: number }>();
      let hpp_fnb = 0;
      for (const it of itR.data || []) {
        const hppSum = (hppMap.get(Number(it.product_id)) || 0) * (Number(it.qty) || 0);
        hpp_fnb += hppSum;
        const row = fnbMap.get(it.nama) || { nama: it.nama, qty: 0, omzet: 0, hpp: 0, laba: 0 };
        row.qty += it.qty || 0; row.omzet += it.subtotal || 0; row.hpp += hppSum; row.laba = row.omzet - row.hpp;
        fnbMap.set(it.nama, row);
      }
      const laba_bersih = omzet_rental + omzet_fnb - pengeluaran - hpp_fnb;
      return json({
        periode: `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}`,
        omzet_rental, omzet_fnb, hpp_fnb, pengeluaran, laba_bersih,
        neraca: { aset_tetap, kas_estimasi: Math.max(0, omzet_rental + omzet_fnb - pengeluaran), modal_mitra, ekuitas_bersih: aset_tetap + Math.max(0, laba_bersih) },
        fnb_profit: Array.from(fnbMap.values()).sort((a, b) => b.omzet - a.omzet),
        bagi_hasil: (ptR.data || []).map((p) => ({ nama: p.nama, porsi_persen: Number(p.porsi_persen) || 0, modal: p.modal || 0, estimasi_bagian: Math.round((Math.max(0, laba_bersih) * (Number(p.porsi_persen) || 0)) / 100) })),
      });
    }

    // Staff Attendance (Geofenced GPS) & Transparency Activity Feed
    if (path === "/api/attendance/me" && method === "GET") {
      const u = await reqRole(req, "staff"); if (u instanceof Response) return u;
      const gf = await getAttendanceGeofence();
      const uname = String(u.username || "");
      const [openR, recR] = await Promise.all([
        db.from("attendances").select("*").or(`user_id.eq.${u.id},username.eq.${uname}`).is("clock_out", null).order("clock_in", { ascending: false }).limit(1).maybeSingle(),
        db.from("attendances").select("*").or(`user_id.eq.${u.id},username.eq.${uname}`).order("clock_in", { ascending: false }).limit(20),
      ]);
      return json({
        user: { id: u.id, username: uname, full_name: String(u.full_name || uname), role: String(u.role) },
        open_attendance: openR.data || null,
        recent: recR.data || [],
        geofence: gf,
      });
    }
    if (path === "/api/attendance/check" && method === "POST") {
      const u = await reqRole(req, "staff"); if (u instanceof Response) return u;
      const b = await rBody(req);
      const coords = parseGpsCoords(b);
      if (!coords) {
        return err(422, "gps_required", "Izin lokasi GPS wajib aktif untuk absen di area rental.");
      }
      const gf = await getAttendanceGeofence();
      const dist = Math.round(haversineMeters(coords.lat, coords.lng, gf.lat, gf.lng));
      const uname = String(u.username || "");
      const fname = String(u.full_name || uname);
      if (dist > gf.radius_m) {
        await recordAudit(
          uname,
          "attendance_rejected_geofence",
          `Absen GPS (${dist}m)`,
          `Ditolak di luar radius rental (${dist}m > ${gf.radius_m}m) @ ${coords.lat.toFixed(6)},${coords.lng.toFixed(6)}`,
          5
        );
        return json({
          code: "outside_geofence",
          detail: `Di luar area rental (${dist} m dari titik rental, maksimal ${gf.radius_m} m). Absen hanya bisa dilakukan di lokasi rental.`,
          distance_m: dist,
          radius_m: gf.radius_m,
          rental_lat: gf.lat,
          rental_lng: gf.lng,
        }, 403);
      }
      const { data: openAtt } = await db
        .from("attendances")
        .select("*")
        .or(`user_id.eq.${u.id},username.eq.${uname}`)
        .is("clock_out", null)
        .order("clock_in", { ascending: false })
        .limit(1)
        .maybeSingle();
      if (openAtt) {
        if (isGenericKasir(uname)) {
          return err(409, "rename_required", "Wajib ganti username dari kasir1/kasir2 ke nama asli sebelum absen pulang (clock out).");
        }
        const { data: upd, error: uErr } = await db
          .from("attendances")
          .update({
            clock_out: nowIso(),
            clock_out_lat: coords.lat,
            clock_out_lng: coords.lng,
            clock_out_distance_m: dist,
          })
          .eq("id", openAtt.id)
          .select()
          .single();
        if (uErr) return err(500, "attendance_error", uErr.message);
        await recordAudit(uname, "attendance_clock_out", `Absen Pulang (${dist}m)`, `${fname} absen pulang (${dist}m dari rental)`, 0);
        const sr = await buildShiftReportForClockOut(Number(u.id), uname, fname);
        return json({ action: "clock_out", distance_m: dist, radius_m: gf.radius_m, attendance: upd, ...sr });
      }
      const { data: empMatch } = await db
        .from("employees")
        .select("id")
        .ilike("nama", `%${uname}%`)
        .eq("is_active", true)
        .limit(1)
        .maybeSingle();
      const { data: ins, error: iErr } = await db
        .from("attendances")
        .insert({
          employee_id: empMatch ? empMatch.id : null,
          user_id: u.id,
          username: uname,
          full_name: fname,
          clock_in: nowIso(),
          clock_in_lat: coords.lat,
          clock_in_lng: coords.lng,
          clock_in_distance_m: dist,
        })
        .select()
        .single();
      if (iErr) return err(500, "attendance_error", iErr.message);
      await recordAudit(uname, "attendance_clock_in", `Absen Masuk (${dist}m)`, `${fname} absen masuk (${dist}m dari rental)`, 0);
      return json({ action: "clock_in", distance_m: dist, radius_m: gf.radius_m, attendance: ins });
    }
    if (path === "/api/staff-activity" && method === "GET") {
      const u = await reqRole(req, "staff"); if (u instanceof Response) return u;
      const filterCashier = String(url.searchParams.get("cashier") || "").trim().toLowerCase();
      const lim = Math.max(10, Math.min(200, Number(url.searchParams.get("limit") || 80)));
      const [ordR, txR, posR, attR, audR] = await Promise.all([
        db.from("self_orders").select("id,order_code,pc_name,order_type,minutes,total_amount,status,approved_by,created_at,resolved_at").order("created_at", { ascending: false }).limit(60),
        db.from("transactions").select("id,pc_name,kind,tier,duration_minutes,amount_paid,pay_method,cashier,note,is_void,sold_at").order("sold_at", { ascending: false }).limit(60),
        db.from("pos_sales").select("id,seat,pay_method,total,cashier,note,sold_at").order("sold_at", { ascending: false }).limit(60),
        db.from("attendances").select("id,employee_id,user_id,username,full_name,clock_in,clock_out,clock_in_distance_m,clock_out_distance_m").order("clock_in", { ascending: false }).limit(60),
        db.from("audit_logs").select("id,actor,action,target,detail,risk_points,created_at").order("created_at", { ascending: false }).limit(60),
      ]);
      const items: Array<{ at: string; actor: string; kind: string; badge: string; detail: string; amount: number | null; status: string }> = [];
      const actorSet = new Set<string>(["kasir1", "kasir2", "owner"]);
      const summary: Record<string, { acc: number; reject: number; tx: number; pos: number; absen: number; total_rp: number }> = {};
      const touch = (a: string) => {
        if (!a) return;
        actorSet.add(a);
        if (!summary[a]) summary[a] = { acc: 0, reject: 0, tx: 0, pos: 0, absen: 0, total_rp: 0 };
      };
      for (const o of ordR.data || []) {
        const actor = o.approved_by ? normalizeActor(o.approved_by) : "member";
        if (actor !== "member") touch(actor);
        const st = String(o.status || "pending");
        const isAcc = st === "approved";
        const isRej = st === "rejected";
        if (isAcc && summary[actor]) { summary[actor].acc += 1; }
        if (isRej && summary[actor]) { summary[actor].reject += 1; }
        items.push({
          at: String(o.resolved_at || o.created_at || nowIso()),
          actor,
          kind: "order",
          badge: isAcc ? "ACC" : isRej ? "TOLAK" : "PENDING",
          detail: `${o.order_code} · ${o.pc_name || "-"} · ${o.order_type}${o.minutes ? ` ${o.minutes}m` : ""}`,
          amount: Number(o.total_amount) || 0,
          status: st,
        });
      }
      for (const t of txR.data || []) {
        const actor = normalizeActor(t.cashier || "kasir");
        touch(actor);
        if (!t.is_void && summary[actor]) { summary[actor].tx += 1; summary[actor].total_rp += Number(t.amount_paid) || 0; }
        items.push({
          at: String(t.sold_at || nowIso()),
          actor,
          kind: "rental",
          badge: t.is_void ? "VOID" : "LAYANI PS",
          detail: `${t.pc_name || "-"} · ${t.tier || t.kind || "Sesi"}${t.duration_minutes ? ` ${t.duration_minutes}m` : ""}${t.note ? ` (${t.note})` : ""}`,
          amount: Number(t.amount_paid) || 0,
          status: t.is_void ? "void" : "ok",
        });
      }
      for (const s of posR.data || []) {
        const actor = normalizeActor(s.cashier || "kasir");
        touch(actor);
        if (summary[actor]) { summary[actor].pos += 1; summary[actor].total_rp += Number(s.total) || 0; }
        items.push({
          at: String(s.sold_at || nowIso()),
          actor,
          kind: "fnb",
          badge: "LAYANI F&B",
          detail: `${s.seat || "Konter"} · ${s.pay_method || "tunai"}${s.note ? ` (${s.note})` : ""}`,
          amount: Number(s.total) || 0,
          status: "ok",
        });
      }
      for (const a of attR.data || []) {
        const actor = normalizeActor(a.username || a.full_name || `emp#${a.employee_id || a.id}`);
        touch(actor);
        if (summary[actor]) summary[actor].absen += 1;
        const dIn = a.clock_in_distance_m !== null && a.clock_in_distance_m !== undefined ? ` (${Math.round(Number(a.clock_in_distance_m))}m)` : "";
        items.push({
          at: String(a.clock_in || nowIso()),
          actor,
          kind: "absen",
          badge: "ABSEN MASUK",
          detail: `${a.full_name || actor}${dIn}`,
          amount: null,
          status: "ok",
        });
        if (a.clock_out) {
          const dOut = a.clock_out_distance_m !== null && a.clock_out_distance_m !== undefined ? ` (${Math.round(Number(a.clock_out_distance_m))}m)` : "";
          items.push({
            at: String(a.clock_out),
            actor,
            kind: "absen",
            badge: "ABSEN PULANG",
            detail: `${a.full_name || actor}${dOut}`,
            amount: null,
            status: "ok",
          });
        }
      }
      for (const au of audR.data || []) {
        const act = String(au.action || "");
        if (act === "attendance_clock_in" || act === "attendance_clock_out") continue;
        const actor = normalizeActor(au.actor);
        touch(actor);
        items.push({
          at: String(au.created_at || nowIso()),
          actor,
          kind: "audit",
          badge: act === "attendance_rejected_geofence" ? "GPS DITOLAK" : act === "tx_void" ? "VOID" : "AUDIT",
          detail: `${au.target || act}${au.detail ? `: ${au.detail}` : ""}`,
          amount: null,
          status: Number(au.risk_points) > 0 ? "warn" : "ok",
        });
      }
      items.sort((a, b) => new Date(b.at).getTime() - new Date(a.at).getTime());
      const byKind = (k: string) => items.filter((it) => it.kind === k && (!filterCashier || it.actor.toLowerCase() === filterCashier || it.actor.toLowerCase().includes(filterCashier)));
      const filtered = filterCashier
        ? items.filter((it) => it.actor.toLowerCase() === filterCashier || it.actor.toLowerCase().includes(filterCashier))
        : items;
      return json({
        items: filtered.slice(0, lim),
        orders: byKind("order").slice(0, lim),
        rentals: byKind("rental").slice(0, lim),
        fnb: byKind("fnb").slice(0, lim),
        attendances: byKind("absen").slice(0, lim),
        audits: byKind("audit").slice(0, lim),
        actors: Array.from(actorSet).sort(),
        summary,
      });
    }

    // HR: Employees, Absen PIN + GPS, Kasbon, Payroll (strip pin_code from list response!)
    if (path === "/api/employees" && method === "GET") {
      const u = await reqRole(req, "staff"); if (u instanceof Response) return u;
      const [emR, atR, kbR, pyR, gf] = await Promise.all([
        db.from("employees").select("id,nama,jabatan,gaji_pokok,is_active,created_at").eq("is_active", true).order("id"),
        db.from("attendances").select("*").order("clock_in", { ascending: false }).limit(50),
        db.from("kasbons").select("*").eq("lunas", false).order("created_at", { ascending: false }),
        db.from("payrolls").select("*").order("paid_at", { ascending: false }).limit(20),
        getAttendanceGeofence(),
      ]);
      return json({ employees: emR.data || [], attendances: atR.data || [], kasbons: kbR.data || [], payrolls: pyR.data || [], geofence: gf });
    }
    if (path === "/api/employees" && method === "POST") {
      const u = await reqRole(req, "owner"); if (u instanceof Response) return u;
      const b = await rBody(req), nama = String(b.nama || "").trim();
      if (!nama) return err(422, "invalid_name", "Nama karyawan wajib diisi.");
      const { data, error } = await db.from("employees").insert({ nama, jabatan: String(b.jabatan || "Kasir"), pin_code: String(b.pin_code || "1234"), gaji_pokok: Math.max(0, Math.floor(Number(b.gaji_pokok) || 0)) }).select("id,nama,jabatan,gaji_pokok,is_active,created_at").single();
      return error ? err(400, "employee_error", error.message) : json({ employee: data }, 201);
    }
    if (path === "/api/employees/absen" && method === "POST") {
      const u = await reqRole(req, "staff"); if (u instanceof Response) return u; const b = await rBody(req);
      const empIdNum = parsePosInt(b.employee_id, 1, 999999);
      if (!empIdNum) return err(422, "invalid_employee", "ID karyawan tidak valid.");
      const { data: rl } = await db.rpc("check_rate_limit", { p_bucket: `absen:pin:${empIdNum}`, p_limit: 8, p_window_seconds: 600 });
      if (rl && !rl.allowed) return err(429, "rate_limited", `Terlalu banyak percobaan PIN. Coba lagi dalam ${rl.retry_after || 60} detik.`);
      const { data: emp } = await db.from("employees").select("id,nama,pin_code").eq("id", empIdNum).maybeSingle();
      const { data: pinOk } = emp?.pin_code ? await db.rpc("pin_verify_pg", { p_pin: String(b.pin_code || ""), p_hash: String(emp.pin_code) }) : { data: false };
      if (!emp || !pinOk) return err(401, "wrong_pin", "PIN karyawan salah.");
      const coords = parseGpsCoords(b);
      if (!coords) return err(422, "gps_required", "Izin lokasi GPS wajib aktif untuk absen di area rental.");
      const gf = await getAttendanceGeofence();
      const dist = Math.round(haversineMeters(coords.lat, coords.lng, gf.lat, gf.lng));
      if (dist > gf.radius_m) {
        await recordAudit(
          String(u.username || emp.nama),
          "attendance_rejected_geofence",
          `Absen PIN ${emp.nama} (${dist}m)`,
          `Ditolak di luar radius rental (${dist}m > ${gf.radius_m}m)`,
          5
        );
        return json({
          code: "outside_geofence",
          detail: `Di luar area rental (${dist} m dari titik rental, maksimal ${gf.radius_m} m).`,
          distance_m: dist,
          radius_m: gf.radius_m,
        }, 403);
      }
      const { data: openAtt } = await db.from("attendances").select("*").eq("employee_id", emp.id).is("clock_out", null).order("clock_in", { ascending: false }).limit(1).maybeSingle();
      if (openAtt) {
        const upd = (await db.from("attendances").update({
          clock_out: nowIso(),
          clock_out_lat: coords.lat,
          clock_out_lng: coords.lng,
          clock_out_distance_m: dist,
        }).eq("id", openAtt.id).select().single()).data;
        await recordAudit(String(u.username || emp.nama), "attendance_clock_out", `Absen Pulang PIN ${emp.nama}`, `${dist}m dari rental`, 0);
        return json({ action: "clock_out", distance_m: dist, attendance: upd });
      }
      const ins = (await db.from("attendances").insert({
        employee_id: emp.id,
        user_id: u.id,
        username: String(u.username || ""),
        full_name: String(emp.nama),
        clock_in: nowIso(),
        clock_in_lat: coords.lat,
        clock_in_lng: coords.lng,
        clock_in_distance_m: dist,
      }).select().single()).data;
      await recordAudit(String(u.username || emp.nama), "attendance_clock_in", `Absen Masuk PIN ${emp.nama}`, `${dist}m dari rental`, 0);
      return json({ action: "clock_in", distance_m: dist, attendance: ins });
    }
    if (path === "/api/employees/kasbon" && method === "POST") {
      const u = await reqRole(req, "owner"); if (u instanceof Response) return u; const b = await rBody(req);
      const jml = parsePosInt(b.jumlah, 1000, 50_000_000); if (jml === null) return err(422, "invalid_amount", "Nominal kasbon minimal Rp1.000.");
      const { data, error } = await db.from("kasbons").insert({ employee_id: Number(b.employee_id), jumlah: jml, keterangan: b.keterangan ? String(b.keterangan) : null }).select().single();
      return error ? err(400, "kasbon_error", error.message) : json({ kasbon: data }, 201);
    }
    if (path === "/api/employees/payroll" && method === "POST") {
      const u = await reqRole(req, "owner"); if (u instanceof Response) return u; const b = await rBody(req);
      const { data: emp } = await db.from("employees").select("*").eq("id", Number(b.employee_id)).maybeSingle();
      if (!emp) return err(404, "not_found", "Karyawan tidak ditemukan.");
      const { data: kbs } = await db.from("kasbons").select("*").eq("employee_id", emp.id).eq("lunas", false);
      const pot = (kbs || []).reduce((a, k) => a + (k.jumlah || 0), 0), bonus = Math.max(0, Math.floor(Number(b.bonus) || 0));
      const { data: py } = await db.from("payrolls").insert({ employee_id: emp.id, periode: String(b.periode || nowIso().slice(0, 7)), gaji_pokok: emp.gaji_pokok || 0, bonus, potongan_kasbon: pot, total_diterima: Math.max(0, (emp.gaji_pokok || 0) + bonus - pot) }).select().single();
      if ((kbs || []).length) await db.from("kasbons").update({ lunas: true }).eq("employee_id", emp.id).eq("lunas", false);
      return json({ payroll: py }, 201);
    }

    // Playbox
    if (path === "/api/playbox" && method === "GET") {
      const u = await reqRole(req, "staff"); if (u instanceof Response) return u;
      const isOw = OWNER_ROLES.has(String(u.role));
      const [uR, rR] = await Promise.all([db.from("playbox_units").select("*").order("kode"), db.from("playbox_rentals").select("*").order("started_at", { ascending: false }).limit(100)]);
      const rawRentals = rR.data || [];
      let rentals = rawRentals;
      if (isOw && rawRentals.length) {
        const [hps, addrs] = await Promise.all([
          piiDecMany(rawRentals.map((r) => r.penyewa_hp)),
          piiDecMany(rawRentals.map((r) => r.penyewa_alamat)),
        ]);
        rentals = rawRentals.map((r, i) => ({ ...r, penyewa_hp: hps[i], penyewa_alamat: addrs[i], has_wa: Boolean(r.penyewa_hp) }));
      } else {
        rentals = rawRentals.map((r) => ({ ...r, penyewa_hp: null, penyewa_alamat: null, has_wa: Boolean(r.penyewa_hp) }));
      }
      return json({ units: uR.data || [], rentals });
    }
    if (path === "/api/playbox/units" && method === "POST") {
      const u = await reqRole(req, "owner"); if (u instanceof Response) return u; const b = await rBody(req);
      const { data, error } = await db.from("playbox_units").insert({ kode: String(b.kode || "").trim().toUpperCase(), nama: String(b.nama || "").trim(), tarif_hari: Math.max(0, Math.floor(Number(b.tarif_hari) || 120000)) }).select().single();
      return error ? err(400, "playbox_error", error.message) : json({ unit: data }, 201);
    }
    if (path === "/api/playbox/rentals" && method === "POST") {
      const u = await reqRole(req, "staff"); if (u instanceof Response) return u; const b = await rBody(req);
      const { data: unit } = await db.from("playbox_units").select("*").eq("id", Number(b.playbox_id)).maybeSingle();
      if (!unit || unit.status !== "tersedia") return err(409, "playbox_unavailable", "Unit Playbox tidak tersedia.");
      const jam = parsePosInt(b.durasi_jam ?? 24, 1, 720) ?? 24;
      const { data: rentalRaw, error } = await db.from("playbox_rentals").insert({ playbox_id: unit.id, penyewa_nama: String(b.penyewa_nama || "").trim(), penyewa_hp: String(b.penyewa_hp || "").trim(), total_biaya: Math.max(0, Math.floor(Number(b.total_biaya) || 0)), due_at: new Date(Date.now() + jam * 3600_000).toISOString(), cashier: u.username }).select().single();
      if (error) return err(400, "rental_error", "Gagal membuat sewa Playbox.");
      await db.from("playbox_units").update({ status: "disewa" }).eq("id", unit.id);
      const isOw = OWNER_ROLES.has(String(u.role));
      return json({ rental: { ...rentalRaw, penyewa_hp: isOw ? String(b.penyewa_hp || "").trim() : null, penyewa_alamat: null, has_wa: Boolean(rentalRaw.penyewa_hp) } }, 201);
    }
    const pbRetM = path.match(/^\/api\/playbox\/rentals\/(\d+)\/return$/);
    if (pbRetM && method === "POST") {
      const u = await reqRole(req, "staff"); if (u instanceof Response) return u;
      const denda = Math.max(0, Math.floor(Number(url.searchParams.get("denda") || 0)));
      const { data: r } = await db.from("playbox_rentals").select("*").eq("id", Number(pbRetM[1])).eq("status", "berjalan").maybeSingle();
      if (!r) return err(404, "not_found", "Sewa Playbox aktif tidak ditemukan.");
      const { data: upd } = await db.from("playbox_rentals").update({ status: "selesai", returned_at: nowIso(), denda }).eq("id", r.id).select().single();
      await db.from("playbox_units").update({ status: "tersedia" }).eq("id", r.playbox_id);
      return json({ rental: upd });
    }

    // Suppliers, Purchases, Assets, Ads, Vouchers, Queue, Tournaments, Void, Backup status
    if (path === "/api/suppliers" && method === "GET") {
      const u = await reqRole(req, "staff"); if (u instanceof Response) return u;
      const [sR, pR, mR] = await Promise.all([db.from("suppliers").select("*").order("nama"), db.from("purchases").select("*").order("purchased_at", { ascending: false }).limit(100), db.from("stock_mutations").select("*").order("created_at", { ascending: false }).limit(100)]);
      return json({ suppliers: sR.data || [], purchases: pR.data || [], mutations: mR.data || [] });
    }
    if (path === "/api/suppliers" && method === "POST") {
      const u = await reqRole(req, "staff"); if (u instanceof Response) return u; const b = await rBody(req);
      const { data, error } = await db.from("suppliers").insert({ nama: String(b.nama || "").trim(), kontak: b.kontak ? String(b.kontak) : null }).select().single();
      return error ? err(400, "supplier_error", error.message) : json({ supplier: data }, 201);
    }
    if (path === "/api/purchases" && method === "POST") {
      const u = await reqRole(req, "staff"); if (u instanceof Response) return u; const b = await rBody(req);
      const qty = parsePosInt(b.qty, 1, 10000); if (qty === null) return err(422, "invalid_qty", "Qty minimal 1.");
      const hrg = Math.max(0, Math.floor(Number(b.harga_satuan) || 0));
      const { data: prod } = await db.from("products").select("*").eq("id", Number(b.product_id)).maybeSingle();
      if (!prod) return err(404, "not_found", "Produk tidak ditemukan.");
      const oldStok = prod.stok || 0, newStok = oldStok + qty;
      const newHpp = newStok > 0 ? Math.round(((oldStok * (prod.hpp || 0)) + (qty * hrg)) / newStok) : hrg;
      await db.from("products").update({ stok: newStok, hpp: newHpp }).eq("id", prod.id);
      const { data: pur } = await db.from("purchases").insert({ supplier_nama: String(b.supplier_nama || "Umum"), product_id: prod.id, product_nama: prod.nama, qty, harga_satuan: hrg, total: qty * hrg, created_by: u.username }).select().single();
      await db.from("stock_mutations").insert({ product_id: prod.id, jenis: "masuk", qty_delta: qty, stok_akhir: newStok, keterangan: `Stok masuk dari ${b.supplier_nama || "Umum"}`, created_by: u.username });
      return json({ purchase: pur, new_stok: newStok, new_hpp: newHpp }, 201);
    }
    if (path === "/api/assets" && method === "GET") { const u = await reqRole(req, "staff"); if (u instanceof Response) return u; return json({ assets: (await db.from("assets").select("*").order("id", { ascending: false })).data || [] }); }
    if (path === "/api/assets" && method === "POST") {
      const u = await reqRole(req, "owner"); if (u instanceof Response) return u; const b = await rBody(req);
      const { data, error } = await db.from("assets").insert({ nama: String(b.nama || "").trim(), nilai_beli: Math.max(0, Math.floor(Number(b.nilai_beli) || 0)) }).select().single();
      return error ? err(400, "asset_error", error.message) : json({ asset: data }, 201);
    }
    if (path === "/api/ads" && method === "GET") { const u = await reqRole(req, "staff"); if (u instanceof Response) return u; return json({ ads: (await db.from("tv_ad_slides").select("*").order("sort_order").order("id")).data || [] }); }
    if (path === "/api/ads" && method === "POST") {
      const u = await reqRole(req, "owner"); if (u instanceof Response) return u; const b = await rBody(req);
      const imgUrl = String(b.image_url || "").trim();
      const safeImg = /^https?:\/\//i.test(imgUrl) || /^\/static\/[a-zA-Z0-9._-]+$/.test(imgUrl) || /^data:image\/(webp|jpeg|jpg|png);base64,[A-Za-z0-9+/=]+$/.test(imgUrl);
      if (!imgUrl || imgUrl.length > 1_048_576 || !safeImg) return err(422, "invalid_image_url", "URL gambar harus http/https, /static/..., atau data:image yang valid.");
      const { data, error } = await db.from("tv_ad_slides").insert({ title: String(b.title || "").trim().slice(0, 120), image_url: imgUrl }).select().single();
      return error ? err(400, "ad_error", "Gagal menyimpan iklan.") : json({ ad: data }, 201);
    }
    const adDelM = path.match(/^\/api\/ads\/(\d+)$/);
    if (adDelM && method === "DELETE") { const u = await reqRole(req, "owner"); if (u instanceof Response) return u; await db.from("tv_ad_slides").delete().eq("id", Number(adDelM[1])); return new Response(null, { status: 204, headers: CORS }); }
    if (path === "/api/vouchers" && method === "POST") {
      const u = await reqRole(req, "staff"); if (u instanceof Response) return u; const b = await rBody(req);
      const rawJenis = String(b.jenis || "bonus_menit").toLowerCase();
      const jenis = rawJenis === "gratis_menit" ? "bonus_menit" : rawJenis;
      if (!["bonus_menit", "bonus_item", "persen", "nominal"].includes(jenis)) {
        return err(422, "invalid_jenis", "Jenis promo tidak valid.");
      }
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
      const df = String(b.device_filter || "all").toLowerCase();
      const deviceFilter = ["all", "ps3", "ps4", "ps5"].includes(df) ? df : "all";
      const startsAt = b.starts_at ? new Date(String(b.starts_at)).toISOString() : null;
      const expiresAt = b.expires_at ? new Date(String(b.expires_at)).toISOString() : null;
      if (startsAt && expiresAt && new Date(expiresAt).getTime() <= new Date(startsAt).getTime()) {
        return err(422, "invalid_dates", "Tanggal berakhir harus setelah tanggal mulai.");
      }
      const kuota = b.kuota === null || b.kuota === undefined || b.kuota === "" ? null : Math.max(1, Math.floor(Number(b.kuota)));
      const row = {
        kode, nama, jenis, nilai,
        auto_apply: b.auto_apply !== undefined ? Boolean(b.auto_apply) : (jenis === "bonus_menit" || jenis === "bonus_item"),
        min_minutes: minMinutes,
        bonus_minutes: bonusMinutes,
        bonus_product_id: jenis === "bonus_item" ? bonusProductId : null,
        bonus_product_qty: bonusProductQty,
        kelipatan: b.kelipatan !== undefined ? Boolean(b.kelipatan) : true,
        device_filter: deviceFilter,
        starts_at: startsAt,
        expires_at: expiresAt,
        kuota,
        is_active: b.is_active !== undefined ? Boolean(b.is_active) : true,
        created_by: String(u.username),
      };
      const { data, error } = await db.from("vouchers").insert(row).select().single();
      if (error) return err(400, "voucher_error", error.message);
      await recordAudit(String(u.username), "promo_create", kode, `${nama} (${jenis})`, 0);
      return json({ voucher: data }, 201);
    }
    const vcPatchM = path.match(/^\/api\/vouchers\/(\d+)$/);
    if (vcPatchM && method === "PATCH") {
      const u = await reqRole(req, "staff"); if (u instanceof Response) return u; const b = await rBody(req);
      const vid = Number(vcPatchM[1]);
      const upd: Record<string, unknown> = {};
      if (b.nama !== undefined) upd.nama = String(b.nama).trim();
      if (b.is_active !== undefined) upd.is_active = Boolean(b.is_active);
      if (b.auto_apply !== undefined) upd.auto_apply = Boolean(b.auto_apply);
      if (b.kelipatan !== undefined) upd.kelipatan = Boolean(b.kelipatan);
      if (b.min_minutes !== undefined) upd.min_minutes = Math.max(0, Math.min(1440, Math.floor(Number(b.min_minutes) || 0)));
      if (b.bonus_minutes !== undefined) {
        upd.bonus_minutes = Math.max(0, Math.min(1440, Math.floor(Number(b.bonus_minutes) || 0)));
        if (b.jenis === "bonus_menit" || b.nilai === undefined) upd.nilai = upd.bonus_minutes;
      }
      if (b.bonus_product_id !== undefined) upd.bonus_product_id = b.bonus_product_id ? Number(b.bonus_product_id) : null;
      if (b.bonus_product_qty !== undefined) upd.bonus_product_qty = Math.max(1, Math.min(20, Math.floor(Number(b.bonus_product_qty) || 1)));
      if (b.device_filter !== undefined) {
        const df = String(b.device_filter || "all").toLowerCase();
        upd.device_filter = ["all", "ps3", "ps4", "ps5"].includes(df) ? df : "all";
      }
      if (b.starts_at !== undefined) upd.starts_at = b.starts_at ? new Date(String(b.starts_at)).toISOString() : null;
      if (b.expires_at !== undefined) upd.expires_at = b.expires_at ? new Date(String(b.expires_at)).toISOString() : null;
      if (b.kuota !== undefined) upd.kuota = b.kuota === null || b.kuota === "" ? null : Math.max(1, Math.floor(Number(b.kuota)));
      if (b.jenis !== undefined) {
        const j = String(b.jenis).toLowerCase() === "gratis_menit" ? "bonus_menit" : String(b.jenis).toLowerCase();
        if (["bonus_menit", "bonus_item", "persen", "nominal"].includes(j)) upd.jenis = j;
      }
      if (b.nilai !== undefined) upd.nilai = Math.max(0, Math.floor(Number(b.nilai) || 0));
      const { data, error } = await db.from("vouchers").update(upd).eq("id", vid).select().single();
      if (error) return err(400, "voucher_error", error.message);
      await recordAudit(String(u.username), "promo_update", String(data.kode), JSON.stringify(Object.keys(upd)), 0);
      return json({ voucher: data });
    }
    const vcDelM = path.match(/^\/api\/vouchers\/(\d+)$/);
    if (vcDelM && method === "DELETE") {
      const u = await reqRole(req, "staff"); if (u instanceof Response) return u;
      const vid = Number(vcDelM[1]);
      const { data: old } = await db.from("vouchers").select("kode,nama").eq("id", vid).maybeSingle();
      await db.from("vouchers").delete().eq("id", vid);
      await recordAudit(String(u.username), "promo_delete", String(old?.kode || vid), String(old?.nama || ""), 0);
      return new Response(null, { status: 204, headers: CORS });
    }
    if (path === "/api/queue" && method === "POST") {
      const u = await reqRole(req, "staff"); if (u instanceof Response) return u; const b = await rBody(req);
      const { data, error } = await db.from("lounge_queues").insert({ customer_name: String(b.customer_name || "").trim(), device_type: String(b.device_type || "ps") }).select().single();
      return error ? err(400, "queue_error", error.message) : json({ item: data }, 201);
    }
    const qDoneM = path.match(/^\/api\/queue\/(\d+)\/done$/);
    if (qDoneM && method === "POST") { const u = await reqRole(req, "staff"); if (u instanceof Response) return u; return json({ item: (await db.from("lounge_queues").update({ status: "masuk" }).eq("id", Number(qDoneM[1])).select().single()).data }); }
    if (path === "/api/tournaments" && method === "POST") {
      const u = await reqRole(req, "staff"); if (u instanceof Response) return u; const b = await rBody(req);
      const slug = `${String(b.nama || "turnamen").toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 28)}-${randHex(2)}`;
      const { data, error } = await db.from("tournaments").insert({ slug, nama: String(b.nama || "").trim(), game: String(b.game || "").trim(), hadiah: b.hadiah ? String(b.hadiah) : null, status: "pendaftaran" }).select().single();
      return error ? err(400, "tournament_error", error.message) : json({ tournament: data }, 201);
    }
    const txVoidM = path.match(/^\/api\/transactions\/(\d+)\/void$/);
    if (txVoidM && method === "POST") {
      const u = await reqRole(req, "owner"); if (u instanceof Response) return u; const b = await rBody(req);
      const reason = String(b.reason || "Dibatalkan owner").trim();
      const { data: oldTx } = await db.from("transactions").select("*").eq("id", Number(txVoidM[1])).maybeSingle();
      if (!oldTx) return err(404, "not_found", "Transaksi tidak ditemukan.");
      const { data: tx } = await db.from("transactions").update({ is_void: true, void_reason: reason }).eq("id", Number(oldTx.id)).eq("is_void", false).select().maybeSingle();
      if (!tx) return err(409, "already_void", "Transaksi sudah pernah di-void.");
      let ptsRev = { deducted: 0, shortfall: 0 };
      const pmLow = String(tx.pay_method || "").toLowerCase();
      if (tx.member_id && Number(tx.amount_paid || 0) > 0 && !["free", "saved_minutes", "poin"].includes(pmLow) && tx.kind !== "refund") {
        const { data: revData } = await db.rpc("deduct_member_points_on_refund_detail", {
          p_member_id: Number(tx.member_id), p_refund_amount: Number(tx.amount_paid),
          p_ref: `VOID-TX-${tx.id}`, p_actor: String(u.username), p_earned_at: tx.sold_at || null,
        });
        if (revData && typeof revData === "object") {
          ptsRev = { deducted: Number((revData as Record<string, unknown>).deducted || 0), shortfall: Number((revData as Record<string, unknown>).shortfall || 0) };
        }
      }
      const sfNote = ptsRev.shortfall > 0 ? ` | Poin kurang ${ptsRev.shortfall} pt (sudah terpakai!)` : "";
      await recordAudit(String(u.username), "tx_void", `TX #${tx.id} (${tx.pc_name})`, `Rp${Number(tx.amount_paid || 0).toLocaleString("id-ID")} - ${reason}${sfNote}`, 15 + (ptsRev.shortfall > 0 ? 10 : 0));
      return json({ transaction: tx, points_deducted: ptsRev.deducted, points_shortfall: ptsRev.shortfall });
    }
    if (path === "/api/backup/gdrive" && method === "GET") {
      const u = await reqRole(req, "staff"); if (u instanceof Response) return u;
      return json({ connected: false, keep_count: 4, cloud_mode: true });
    }

    // Smart Anti-Collision QRIS Notification Webhook (Android Owner App v1.5+)
    // Rules: strictly Kasir-gated (qris_auto_verify_enabled must be ON), deduped, FIFO unexpired, ambiguity-safe, atomic CAS.
    if (path === "/api/public/qris-webhook" && method === "POST") {
      const whIp = (req.headers.get("cf-connecting-ip") || (req.headers.get("x-forwarded-for") || "").split(",")[0] || "unknown").trim().slice(0, 64);
      const { data: whRl } = await db.rpc("check_rate_limit", { p_bucket: `qriswh:${whIp}`, p_limit: 30, p_window_seconds: 60 });
      if (whRl && !whRl.allowed) return err(429, "rate_limited", "Terlalu banyak request webhook.");
      const savedSec = String((await getSet("qris_webhook_secret", "")) || "").trim();
      const gotSec = (req.headers.get("x-webhook-secret") || "").trim();
      if (!savedSec || !gotSec || !tsEq(savedSec, gotSec)) return err(401, "invalid_secret", "Webhook secret tidak valid.");

      const b = await rBody(req);
      const pkg = String(b.package_name || "app").trim().slice(0, 80);
      const rawText = `${String(b.title || "")} ${String(b.text || "")}`.trim();
      const amount = parseRupiah(rawText);
      const autoOn = Boolean(await getSet("qris_auto_verify_enabled", false));
      if (!amount) return json({ matched: false, auto_approved: false, reason: "no_amount_detected" });

      const fp = notifFingerprint(pkg, rawText, b.notif_id, b.post_time);
      const dedupTag = `[fp:${fp}]`;
      const recentCutoff = new Date(Date.now() - 5 * 60_000).toISOString();
      const { data: dup } = await db
        .from("self_orders")
        .select("order_code,status")
        .ilike("notif_raw", `${dedupTag}%`)
        .gte("created_at", recentCutoff)
        .limit(1)
        .maybeSingle();
      if (dup) {
        return json({ matched: true, deduplicated: true, auto_approved: false, order_code: dup.order_code, amount });
      }

      const { data: candidates } = await db
        .from("self_orders")
        .select("*")
        .eq("status", "pending")
        .eq("pay_method", "qris_unik")
        .eq("total_amount", amount)
        .gt("expires_at", nowIso())
        .order("created_at", { ascending: true })
        .limit(5);

      const list = candidates || [];
      if (!list.length) return json({ matched: false, auto_approved: false, amount, reason: "no_matching_order" });

      // Ambiguity guard: if >1 pending unexpired order share the exact same total, NEVER auto-approve.
      if (list.length > 1) {
        const codes = list.map((o) => o.order_code).join(", ");
        await db.from("notifications").insert({
          category: "qris",
          severity: "warn",
          title: `Notif QRIS Ambigu (Rp${amount.toLocaleString("id-ID")})`,
          body: `Ada ${list.length} order pending bernominal sama (${codes}). Sistem menahan auto-ACC, kasir wajib cek manual.`,
          link_tab: "ops",
        });
        return json({ matched: true, ambiguous: true, auto_approved: false, count: list.length, order_codes: list.map((o) => o.order_code), amount });
      }

      const ord = list[0];
      const storedRaw = `${dedupTag} ${rawText}`.slice(0, 250);
      await db.from("self_orders").update({ notif_raw: storedRaw }).eq("id", ord.id);

      // Strict Kasir gate: auto-verify is OFF unless explicitly enabled by kasir/owner.
      if (!autoOn) {
        await db.from("notifications").insert({
          category: "qris",
          severity: "info",
          title: `Notif QRIS Cocok (${ord.order_code})`,
          body: `Rp${amount.toLocaleString("id-ID")} masuk. Mode otomatis mati, kasir silakan ACC manual.`,
          link_tab: "ops",
        });
        return json({ matched: true, auto_approved: false, reason: "auto_verify_disabled", order_code: ord.order_code, amount });
      }

      // Atomic CAS transition so concurrent webhooks can never double-credit F&B or TV time.
      const { data: claimed } = await db
        .from("self_orders")
        .update({ status: "approved", approved_by: `qris_auto:${pkg}`, resolved_at: nowIso(), notif_raw: storedRaw })
        .eq("id", ord.id)
        .eq("status", "pending")
        .select()
        .maybeSingle();
      if (!claimed) {
        return json({ matched: true, deduplicated: true, auto_approved: false, reason: "already_processed", order_code: ord.order_code, amount });
      }

      if (ord.order_type === "fnb") {
        const items = ord.items_json ? JSON.parse(ord.items_json) : [];
        const { data: sale } = await db.from("pos_sales").insert({ pay_method: "qris", seat: ord.pc_name, note: ord.order_code, total: ord.base_amount, cashier: "qris-auto", receipt_token: randHex(12), member_id: ord.member_id || null }).select().single();
        if (sale && items.length) {
          await db.from("pos_sale_items").insert(items.map((i: Record<string, unknown>) => ({ sale_id: sale.id, product_id: i.product_id, nama: i.nama, harga: i.harga, qty: i.qty, subtotal: i.subtotal })));
          for (const it of items) {
            const { data: pr } = await db.from("products").select("stok").eq("id", Number(it.product_id)).maybeSingle();
            if (pr && pr.stok !== null) await db.from("products").update({ stok: Math.max(0, pr.stok - Number(it.qty)) }).eq("id", Number(it.product_id));
          }
        }
      } else if (ord.pc_id) {
        const { data: pc } = await db.from("pcs").select("*").eq("id", ord.pc_id).maybeSingle();
        if (pc) {
          const ce = pc.session_expires_at ? new Date(pc.session_expires_at).getTime() : 0, bm = pc.status === "in_use" && ce > Date.now() ? ce : Date.now();
          await db.from("pcs").update({ status: "in_use", session_started_at: pc.status === "in_use" && ce > Date.now() ? pc.session_started_at : nowIso(), session_expires_at: new Date(bm + ord.minutes * 60_000).toISOString(), session_cashier: "qris-auto", session_minutes: (pc.session_minutes || 0) + ord.minutes }).eq("id", pc.id);
          await db.from("transactions").insert({ pc_id: pc.id, pc_name: pc.name, kind: "sale", tier: "Order", duration_minutes: ord.minutes, amount_paid: ord.base_amount, pay_method: "qris", cashier: "qris-auto", note: ord.order_code, member_id: ord.member_id, receipt_token: randHex(12) });
          if (ord.member_id && Number(ord.base_amount || 0) > 0) {
            try {
              await db.rpc("award_member_points_if_active", { p_member_id: Number(ord.member_id), p_amount_paid: Number(ord.base_amount), p_ref: `ORD-${ord.order_code}`, p_actor: "qris-auto" });
            } catch { /* non-blocking */ }
          }
        }
      }
      await db.from("notifications").insert({
        category: "qris",
        severity: "info",
        title: `QRIS Auto-ACC (${ord.order_code})`,
        body: `Rp${amount.toLocaleString("id-ID")} terverifikasi otomatis dari ${pkg}.`,
        link_tab: "ops",
      });
      return json({ matched: true, auto_approved: true, order_code: ord.order_code, amount, fingerprint: fp });
    }

    return err(404, "not_found", `Endpoint ${method} ${path} belum tersedia di ops-api.`);
  } catch (e) { console.error("ops-api error:", e); return err(500, "internal_error", "Terjadi kesalahan internal server."); }
  };
  return applyCors(await handle());
});
