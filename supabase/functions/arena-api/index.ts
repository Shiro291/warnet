// Supabase Edge Function: arena-api (v1.0.0)
// Phase 1-3 modular backend: Unit Tabs ("Bayar Nanti" Rental+F&B), KDS queue, Owner Mobile Pulse + Trust Score v2,
// Quick HPP/Stock bulk wizard, Expense quick-entry w/ receipt photo, Happy Hour dynamic pricing, Promo WA broadcast,
// Attendance-aware handover candidates, Member tier/streak/referral/Web Push, Public floor map + Booking DP (QRIS),
// TV Health & remote command queue, TV ad slides, Error telemetry & Export Center.
import { createClient } from "jsr:@supabase/supabase-js@2";
import { corsFor, withCors } from "../_shared/cors.ts";
import { csvCell, errRes, fetchWithTimeout, getApiPath, getClientIp, jsonRes, nowIso, parsePosInt, randHex, rBody } from "../_shared/http.ts";
import { computePrice, detectConsole, dynamicQris, invoiceUrl, maskPhone, normWa, pickHappyHourPrice, PUB_DEFAULT, wibDayBounds } from "../_shared/money.ts";
import { createEdgeHelpers, OWNER_ROLES } from "../_shared/auth.ts";
import { broadcastPing } from "../_shared/realtime.ts";

const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
  auth: { persistSession: false, autoRefreshToken: false },
});

const ALLOW_HEADERS = "Authorization, Content-Type, X-Tv-Token";
const MAX_PHOTO_LEN = 524_288; // 512 KB compressed receipt photo
const MODIFIER_PRICES: Record<string, number> = {
  "telur": 5000,
  "telur +rp 5k": 5000,
  "extra telur": 5000,
};
const validPhotoUrl = (v: unknown): string | null => {
  const s = String(v || "").trim();
  if (!s) return null;
  if (s.length > MAX_PHOTO_LEN) return null;
  if (/^data:image\/(webp|jpeg|jpg|png);base64,[A-Za-z0-9+/=]+$/.test(s) || /^https?:\/\//i.test(s)) return s;
  return null;
};

async function getBrand() {
  const { data: b } = await db.from("app_branding").select("cafe_name,tagline,cafe_address,cafe_phone,logo_url,qris_merchant_name,qris_nmid,qris_static_payload,running_text,public_url,maps_url,open_hours").eq("id", 1).maybeSingle();
  return {
    cafe_name: b?.cafe_name || "Premium Gaming",
    cafe_address: b?.cafe_address || "",
    cafe_phone: b?.cafe_phone || "",
    logo_url: b?.logo_url || "",
    qris_merchant_name: b?.qris_merchant_name || "Premium Gaming",
    qris_nmid: b?.qris_nmid || "",
    qris_static_payload: b?.qris_static_payload || "",
    running_text: b?.running_text || "",
    public_url: String(b?.public_url || PUB_DEFAULT).replace(/\/+$/, ""),
    maps_url: String(b?.maps_url || "https://maps.app.goo.gl/UjKERS8pBp5UwzxC6"),
    open_hours: String(b?.open_hours || "09:00 - 02:00 WIB"),
  };
}

const DEFAULT_TIER_BENEFITS = [
  { name: "Reguler", min_hours: 0, discount_hint: "Main 10 jam untuk naik ke Silver" },
  { name: "Silver", min_hours: 10, discount_hint: "Bonus streak mingguan" },
  { name: "Gold", min_hours: 40, discount_hint: "Akses Happy Hour spesial" },
  { name: "VIP", min_hours: 100, discount_hint: "Prioritas booking + bonus poin event" },
];
type TierBenefitCfg = { name: string; min_hours: number; discount_hint: string };
function normalizeTierBenefits(raw: unknown): TierBenefitCfg[] {
  const arr = Array.isArray(raw) ? raw : [];
  if (arr.length < 2) return DEFAULT_TIER_BENEFITS;
  const cleaned = arr
    .map((x) => {
      const o = (x && typeof x === "object") ? (x as Record<string, unknown>) : {};
      const name = String(o.name || "").trim().slice(0, 24);
      const minHours = Math.max(0, Math.min(10000, Math.floor(Number(o.min_hours) || 0)));
      const hint = String(o.discount_hint || "").trim().slice(0, 140);
      return name ? { name, min_hours: minHours, discount_hint: hint } : null;
    })
    .filter((x): x is TierBenefitCfg => Boolean(x))
    .sort((a, b) => a.min_hours - b.min_hours);
  return cleaned.length >= 2 ? cleaned : DEFAULT_TIER_BENEFITS;
}
function tierForMinutes(totalMinutes: number, tiersCfg?: unknown) {
  const tiers = normalizeTierBenefits(tiersCfg);
  const hrs = Math.floor(totalMinutes / 60);
  let idx = 0;
  for (let i = 0; i < tiers.length; i++) {
    if (hrs >= tiers[i].min_hours) idx = i;
  }
  const cur = tiers[idx];
  const nxt = tiers[idx + 1] || null;
  const span = nxt ? Math.max(1, nxt.min_hours - cur.min_hours) : 1;
  return {
    tier: cur.name,
    next: nxt ? { name: nxt.name, target_hours: nxt.min_hours, remaining_hours: Math.max(0, nxt.min_hours - hrs) } : null,
    progress_pct: nxt ? Math.min(100, Math.max(0, Math.round(((hrs - cur.min_hours) / span) * 100))) : 100,
    discount_hint: cur.discount_hint,
    all_tiers: tiers,
  };
}

Deno.serve(async (req: Request) => {
  const reqCors = corsFor(req, ALLOW_HEADERS);
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: reqCors });
  const h = createEdgeHelpers(db, () => reqCors);
  const json = (data: unknown, status = 200) => jsonRes(data, status, reqCors);
  const err = (status: number, code: string, detail: string) => errRes(status, code, detail, reqCors);

  const handle = async (): Promise<Response> => {
    const url = new URL(req.url);
    const path = getApiPath(url, "arena-api");
    const method = req.method;
    try {
      if (path === "/api/health" && method === "GET") {
        return json({ status: "ok", backend: "arena-api", version: "1.0.0", server_time: nowIso() });
      }

      // ---- 1. Feature Flags & Shift Handover Attendance Config ----
      if (path === "/api/config/modules" && method === "GET") {
        const u = await h.reqRole(req, "staff"); if (u instanceof Response) return u;
        const [mods, digestEn, digestHr, reqAtt] = await Promise.all([
          h.getSet("optional_modules", { playbox: false, tournaments: false, suppliers: false, tax: false, assets: false }),
          h.getSet("daily_digest_enabled", false),
          h.getSet("daily_digest_hour_wib", 0),
          h.getSet("handover_require_attendance", false),
        ]);
        return json({ optional_modules: mods, daily_digest_enabled: Boolean(digestEn), daily_digest_hour_wib: Number(digestHr || 0), handover_require_attendance: Boolean(reqAtt) });
      }
      if (path === "/api/config/modules" && method === "PATCH") {
        const u = await h.reqRole(req, "owner"); if (u instanceof Response) return u;
        const b = await rBody(req);
        if (b.optional_modules && typeof b.optional_modules === "object") {
          const m = b.optional_modules as Record<string, unknown>;
          await h.setSet("optional_modules", {
            playbox: Boolean(m.playbox),
            tournaments: Boolean(m.tournaments),
            suppliers: Boolean(m.suppliers),
            tax: Boolean(m.tax),
            assets: Boolean(m.assets),
          });
        }
        if (b.daily_digest_enabled !== undefined) await h.setSet("daily_digest_enabled", Boolean(b.daily_digest_enabled));
        if (b.daily_digest_hour_wib !== undefined) await h.setSet("daily_digest_hour_wib", Math.max(0, Math.min(23, Math.floor(Number(b.daily_digest_hour_wib) || 0))));
        if (b.handover_require_attendance !== undefined) await h.setSet("handover_require_attendance", Boolean(b.handover_require_attendance));
        await h.recordAudit(String(u.username), "config_modules_update", "Modul Opsional", JSON.stringify(b).slice(0, 200), 0);
        return json({ ok: true });
      }

      // ---- 2. Attendance-aware Handover Candidates ----
      if (path === "/api/handover/candidates-status" && method === "GET") {
        const u = await h.reqRole(req, "staff"); if (u instanceof Response) return u;
        const [{ data: users }, { data: openAtt }, reqAtt] = await Promise.all([
          db.from("users").select("id,username,full_name,role").in("role", ["cashier", "supervisor", "admin", "owner"]).eq("is_active", true).order("id"),
          db.from("attendances").select("user_id,username,clock_in,clock_in_distance_m").is("clock_out", null).order("clock_in", { ascending: false }),
          h.getSet("handover_require_attendance", false),
        ]);
        const attMap = new Map<number, Record<string, unknown>>();
        for (const a of openAtt || []) if (a.user_id && !attMap.has(Number(a.user_id))) attMap.set(Number(a.user_id), a);
        const candidates = (users || [])
          .filter((x) => Number(x.id) !== Number(u.id))
          .map((x) => {
            const a = attMap.get(Number(x.id));
            return {
              id: x.id,
              username: x.username,
              full_name: x.full_name,
              role: x.role,
              clocked_in: Boolean(a),
              clock_in_at: a?.clock_in || null,
              distance_m: a?.clock_in_distance_m != null ? Math.round(Number(a.clock_in_distance_m)) : null,
            };
          });
        return json({ require_attendance: Boolean(reqAtt), candidates });
      }

      // ---- 3. Unified Unit Tabs ("Bayar Nanti" Rental + F&B) ----
      if (path === "/api/unit-tabs" && method === "GET") {
        const u = await h.reqRole(req, "staff"); if (u instanceof Response) return u;
        const { data } = await db.from("unit_tab_items").select("*").eq("status", "open").order("created_at", { ascending: true });
        const byPc: Record<string, { pc_id: number; total: number; count: number; items: Array<Record<string, unknown>> }> = {};
        for (const row of data || []) {
          const k = String(row.pc_id);
          if (!byPc[k]) byPc[k] = { pc_id: Number(row.pc_id), total: 0, count: 0, items: [] };
          byPc[k].total += Number(row.subtotal || 0);
          byPc[k].count += Number(row.qty || 1);
          byPc[k].items.push(row);
        }
        return json({ tabs: byPc, open_items: data || [] });
      }

      const tabAddM = path.match(/^\/api\/pcs\/(\d+)\/tab$/);
      if (tabAddM && method === "POST") {
        const u = await h.reqRole(req, "staff"); if (u instanceof Response) return u;
        const pcId = Number(tabAddM[1]);
        const b = await rBody(req);
        const { data: pc } = await db.from("pcs").select("id,name,status,session_member_id").eq("id", pcId).maybeSingle();
        if (!pc) return err(404, "pc_not_found", "Unit tidak ditemukan.");
        const { data: sess } = await db.from("sessions").select("id").eq("pc_id", pcId).eq("status", "active").order("id", { ascending: false }).limit(1).maybeSingle();
        const itemsIn = Array.isArray(b.items) ? b.items : [{ product_id: b.product_id, qty: b.qty, modifiers: b.modifiers, note: b.note }];
        if (!itemsIn.length) return err(422, "empty_items", "Pilih minimal 1 menu.");
        const inserts: Array<Record<string, unknown>> = [];
        for (const it of itemsIn.slice(0, 20)) {
          const pid = parsePosInt(it?.product_id, 1, 999999);
          const qty = parsePosInt(it?.qty ?? 1, 1, 100);
          if (!pid || !qty) return err(422, "invalid_item", "Menu atau jumlah tidak valid.");
          const { data: pr } = await db.from("products").select("id,nama,harga,stok,is_active").eq("id", pid).maybeSingle();
          if (!pr || !pr.is_active) return err(404, "product_not_found", "Menu tidak ditemukan.");
          if (pr.stok !== null && Number(pr.stok) < qty) return err(409, "stock_insufficient", `Stok ${pr.nama} tidak cukup.`);
          const mods = String(it?.modifiers || "").trim().slice(0, 120);
          const extraRp = mods
            ? mods.split(",").map((x) => x.trim().toLowerCase()).reduce((sum, key) => sum + (MODIFIER_PRICES[key] || 0), 0)
            : 0;
          const unitPrice = Number(pr.harga) + extraRp;
          inserts.push({
            pc_id: pcId,
            session_id: sess?.id || null,
            product_id: pr.id,
            nama: pr.nama,
            harga: unitPrice,
            qty,
            subtotal: unitPrice * qty,
            modifiers: mods || null,
            note: it?.note ? String(it.note).trim().slice(0, 160) : null,
            kds_status: "pending",
            status: "open",
            created_by: String(u.username),
          });
        }
        const { data: created, error } = await db.from("unit_tab_items").insert(inserts).select();
        if (error) return err(500, "tab_error", "Gagal menambahkan item ke tab unit.");
        await broadcastPing(["kds", "pcs"]);
        return json({ items: created || [], pc_name: pc.name }, 201);
      }

      const tabDelM = path.match(/^\/api\/tab-items\/(\d+)$/);
      if (tabDelM && method === "DELETE") {
        const u = await h.reqRole(req, "staff"); if (u instanceof Response) return u;
        const { data } = await db.from("unit_tab_items").update({ status: "cancelled", kds_status: "cancelled" }).eq("id", Number(tabDelM[1])).eq("status", "open").select().maybeSingle();
        if (!data) return err(404, "not_found", "Item tab terbuka tidak ditemukan.");
        await h.recordAudit(String(u.username), "tab_item_cancel", String(data.nama), `pc=${data.pc_id} qty=${data.qty}`, 0);
        await broadcastPing(["kds", "pcs"]);
        return json({ cancelled: data });
      }

      const tabSettleM = path.match(/^\/api\/pcs\/(\d+)\/tab\/settle$/);
      if (tabSettleM && method === "POST") {
        const u = await h.reqRole(req, "staff"); if (u instanceof Response) return u;
        const pcId = Number(tabSettleM[1]);
        const b = await rBody(req);
        const pay = String(b.pay_method || "tunai").toLowerCase();
        const { data: sh } = await db.from("shifts").select("id").eq("status", "buka").order("id", { ascending: false }).limit(1).maybeSingle();
        const rTok = randHex(12);
        const { data: res, error } = await db.rpc("settle_unit_tab_atomic", {
          p_pc_id: pcId,
          p_pay_method: pay,
          p_cashier: String(u.username),
          p_shift_id: sh?.id || null,
          p_receipt_token: rTok,
          p_member_id: b.member_id ? Number(b.member_id) : null,
          p_note: b.note ? String(b.note).slice(0, 180) : null,
        });
        if (error) { await h.logError("arena-api", error.message, { pcId }, path, "settle_tab_rpc", String(u.username)); return err(500, "rpc_error", "Gagal menyelesaikan tab unit."); }
        if (!res?.ok) return err(Number(res?.status || 400), String(res?.code || "settle_failed"), String(res?.detail || "Gagal bayar tab."));
        const br = await getBrand();
        await h.recordAudit(String(u.username), "tab_settle", String(res.seat), `Rp${res.total} (${pay})`, 0);
        await broadcastPing(["kds", "pcs", "shifts"]);
        return json({ ...res, receipt_token: rTok, invoice_url: invoiceUrl(br.public_url, rTok) });
      }

      const uRecM = path.match(/^\/api\/pcs\/(\d+)\/unified-receipt$/);
      if (uRecM && method === "GET") {
        const u = await h.reqRole(req, "staff"); if (u instanceof Response) return u;
        const pcId = Number(uRecM[1]);
        const [{ data: pc }, { data: openTab }, { data: sess }, br] = await Promise.all([
          db.from("pcs").select("*").eq("id", pcId).maybeSingle(),
          db.from("unit_tab_items").select("*").eq("pc_id", pcId).eq("status", "open").order("id"),
          db.from("sessions").select("*").eq("pc_id", pcId).eq("status", "active").order("id", { ascending: false }).limit(1).maybeSingle(),
          getBrand(),
        ]);
        if (!pc) return err(404, "pc_not_found", "Unit tidak ditemukan.");
        const { data: tx } = sess?.id
          ? await db.from("transactions").select("*").eq("session_id", sess.id).eq("is_void", false).order("id", { ascending: true })
          : { data: [] };
        const rentalPaid = (tx || []).reduce((a: number, t: Record<string, unknown>) => a + Number(t.amount_paid || 0), 0);
        const rentalMins = (tx || []).reduce((a: number, t: Record<string, unknown>) => a + Number(t.duration_minutes || 0), 0);
        const tabTotal = (openTab || []).reduce((a: number, it: Record<string, unknown>) => a + Number(it.subtotal || 0), 0);
        return json({
          cafe_name: br.cafe_name,
          cashier: String(u.username),
          printed_at: nowIso(),
          pc_name: pc.name,
          tier: pc.active_tier || String(pc.console_model || "PS").toUpperCase(),
          rental_minutes: rentalMins,
          rental_total: rentalPaid,
          tab_items: openTab || [],
          tab_total: tabTotal,
          grand_total: rentalPaid + tabTotal,
          transactions: tx || [],
        });
      }

      // ---- 4. KDS Kitchen Order Board ----
      if (path === "/api/kds/orders" && method === "GET") {
        const u = await h.reqRole(req, "staff"); if (u instanceof Response) return u;
        const [{ data: tabRows }, { data: posRows }, { data: pcs }] = await Promise.all([
          db.from("unit_tab_items").select("*").in("kds_status", ["pending", "preparing", "ready"]).neq("status", "cancelled").order("created_at", { ascending: true }).limit(80),
          db.from("pos_sales").select("id,seat,note,total,cashier,sold_at,kds_status").in("kds_status", ["pending", "preparing", "ready"]).order("sold_at", { ascending: true }).limit(60),
          db.from("pcs").select("id,name"),
        ]);
        const pcMap = new Map<number, string>((pcs || []).map((p) => [Number(p.id), String(p.name)]));
        let posItemsMap = new Map<number, Array<Record<string, unknown>>>();
        if ((posRows || []).length) {
          const { data: psi } = await db.from("pos_sale_items").select("*").in("sale_id", (posRows || []).map((s) => s.id));
          for (const it of psi || []) {
            const k = Number(it.sale_id);
            if (!posItemsMap.has(k)) posItemsMap.set(k, []);
            posItemsMap.get(k)!.push(it);
          }
        }
        const orders = [
          ...(tabRows || []).map((r) => ({
            source: "tab", id: r.id, seat: pcMap.get(Number(r.pc_id)) || `Unit #${r.pc_id}`,
            label: `${r.qty}x ${r.nama}${r.modifiers ? ` [${r.modifiers}]` : ""}`,
            note: r.note || null, status: r.kds_status, cashier: r.created_by, created_at: r.created_at,
            subtotal: r.subtotal, tab_status: r.status,
          })),
          ...(posRows || []).map((s) => ({
            source: "pos", id: s.id, seat: s.seat || "Walk-in",
            label: (posItemsMap.get(Number(s.id)) || []).map((i) => `${i.qty}x ${i.nama}`).join(", ") || "Order F&B",
            note: s.note || null, status: s.kds_status, cashier: s.cashier, created_at: s.sold_at,
            subtotal: s.total, tab_status: "paid",
          })),
        ].sort((a, b) => new Date(String(a.created_at)).getTime() - new Date(String(b.created_at)).getTime());
        return json({ orders });
      }

      const kdsPatchM = path.match(/^\/api\/kds\/(tab|pos)\/(\d+)$/);
      if (kdsPatchM && method === "PATCH") {
        const u = await h.reqRole(req, "staff"); if (u instanceof Response) return u;
        const src = kdsPatchM[1], id = Number(kdsPatchM[2]);
        const b = await rBody(req);
        const st = String(b.status || "").toLowerCase();
        if (!["pending", "preparing", "ready", "served"].includes(st)) return err(422, "invalid_status", "Status KDS tidak valid.");
        const tbl = src === "tab" ? "unit_tab_items" : "pos_sales";
        const { data, error } = await db.from(tbl).update({ kds_status: st }).eq("id", id).select("id,kds_status").maybeSingle();
        if (error || !data) return err(404, "not_found", "Order KDS tidak ditemukan.");
        await broadcastPing("kds");
        return json({ order: data });
      }

      // ---- 5. Quick F&B HPP & Stock Bulk Wizard ----
      if (path === "/api/products/bulk-hpp" && method === "PATCH") {
        const u = await h.reqRole(req, "owner"); if (u instanceof Response) return u;
        const b = await rBody(req);
        const updates = Array.isArray(b.items) ? b.items : [];
        if (!updates.length || updates.length > 100) return err(422, "invalid_items", "Daftar update menu tidak valid.");
        let updated = 0;
        for (const it of updates) {
          const pid = parsePosInt(it?.id, 1, 999999);
          if (!pid) continue;
          const upd: Record<string, unknown> = { updated_at: nowIso() };
          if (it.hpp !== undefined && it.hpp !== "") {
            const hv = Math.max(0, Math.floor(Number(it.hpp) || 0));
            upd.hpp = hv;
          }
          if (it.stok !== undefined) {
            upd.stok = it.stok === "" || it.stok === null ? null : Math.max(0, Math.floor(Number(it.stok) || 0));
          }
          if (it.stok_min !== undefined) {
            upd.stok_min = it.stok_min === "" || it.stok_min === null ? 5 : Math.max(0, Math.floor(Number(it.stok_min) || 0));
          }
          const { error } = await db.from("products").update(upd).eq("id", pid);
          if (!error) updated++;
        }
        await h.recordAudit(String(u.username), "products_bulk_hpp", "F&B HPP/Stok", `${updated} menu diperbarui`, 0);
        return json({ updated });
      }

      // ---- 6. Expense Quick-Entry w/ Receipt Photo ----
      if (path === "/api/expenses/quick" && method === "POST") {
        const u = await h.reqRole(req, "staff"); if (u instanceof Response) return u;
        const b = await rBody(req);
        const namaItem = String(b.nama_item || b.keterangan || "").trim().slice(0, 120);
        const qty = Math.max(0.01, Number(b.qty || 1));
        const hargaSat = Math.max(0, Math.floor(Number(b.harga_satuan ?? b.jumlah ?? 0)));
        const jumlah = Math.round(qty * hargaSat);
        if (!namaItem || jumlah <= 0) return err(422, "invalid_expense", "Nama item dan nominal wajib diisi (> 0).");
        const sumber = String(b.sumber || "laci").toLowerCase() === "rekening" ? "rekening" : "laci";
        const { data: sh } = await db.from("shifts").select("id").eq("status", "buka").order("id", { ascending: false }).limit(1).maybeSingle();
        if (sumber === "laci" && !sh) return err(409, "shift_required_for_cash", "Buka shift terlebih dahulu sebelum mencatat pengeluaran laci.");
        const rawPhoto = b.receipt_photo_url ? String(b.receipt_photo_url).trim() : "";
        const photoUrl = rawPhoto ? validPhotoUrl(rawPhoto) : null;
        if (rawPhoto && !photoUrl) return err(422, "invalid_photo", "Foto nota harus JPG/PNG/WebP dan maks. 512 KB.");
        const { data: exp, error } = await db.from("expenses").insert({
          shift_id: sh?.id || null,
          kategori: String(b.kategori || "Operasional").slice(0, 40),
          nama_item: namaItem,
          qty,
          satuan: String(b.satuan || "pcs").slice(0, 20),
          harga_satuan: hargaSat,
          jumlah,
          keterangan: String(b.keterangan || namaItem).slice(0, 200),
          sumber,
          status: "aktif",
          created_by: String(u.username),
          receipt_photo_url: photoUrl,
        }).select().single();
        if (error) return err(500, "expense_error", "Gagal mencatat pengeluaran.");
        await broadcastPing("shifts");
        return json({ expense: exp }, 201);
      }

      // ---- 7. Owner Mobile Pulse, Trust Score v2, Heatmap & Daily Digest ----
      if (path === "/api/owner/pulse" && method === "GET") {
        const u = await h.reqRole(req, "owner"); if (u instanceof Response) return u;
        const { ymd, startIso, endIso } = wibDayBounds(url.searchParams.get("date"));
        const d7Iso = new Date(new Date(startIso).getTime() - 6 * 86400_000).toISOString();
        const d1Iso = new Date(Date.now() - 86400_000).toISOString();
        const [tx7R, pos7R, shR, expR, prodsR, trustR, errR, geoR, openShift] = await Promise.all([
          db.from("transactions").select("amount_paid,pay_method,sold_at,is_void,duration_minutes,kind").gte("sold_at", d7Iso).lte("sold_at", endIso),
          db.from("pos_sales").select("total,pay_method,sold_at").gte("sold_at", d7Iso).lte("sold_at", endIso),
          db.from("shifts").select("id,status,selisih,kas_awal,kas_fisik,opened_at").gte("opened_at", d7Iso),
          db.from("expenses").select("jumlah,sumber,status,created_at").gte("created_at", startIso).lte("created_at", endIso),
          db.from("products").select("id,nama,hpp,stok,stok_min,is_active").eq("is_active", true),
          db.rpc("compute_cashier_trust_scores", { p_days: 30 }),
          db.from("error_logs").select("id", { count: "exact", head: true }).gte("created_at", d1Iso),
          db.from("audit_logs").select("id", { count: "exact", head: true }).eq("action", "attendance_rejected_geofence").gte("created_at", d7Iso),
          db.from("shifts").select("id,opened_by,opened_at,kas_awal").eq("status", "buka").order("id", { ascending: false }).limit(1).maybeSingle(),
        ]);
        const isPaid = (pm: unknown) => !["free", "poin", "saved_minutes"].includes(String(pm || "").toLowerCase());
        const txs = tx7R.data || [];
        const poss = pos7R.data || [];
        const todayStartMs = new Date(startIso).getTime();
        let todayTunai = 0, todayQris = 0, todayOther = 0, todayFree = 0, todayVoid = 0, weekTotal = 0;
        const hourHits = Array(24).fill(0);
        for (const t of txs) {
          const ms = new Date(String(t.sold_at)).getTime();
          const pm = String(t.pay_method || "").toLowerCase();
          if (t.is_void) { if (ms >= todayStartMs) todayVoid++; continue; }
          if (isPaid(pm)) {
            weekTotal += Number(t.amount_paid || 0);
            const hWib = new Date(ms + 7 * 3600_000).getUTCHours();
            hourHits[hWib] += Math.max(1, Math.round(Number(t.duration_minutes || 60) / 60));
            if (ms >= todayStartMs) {
              if (pm === "tunai") todayTunai += Number(t.amount_paid || 0);
              else if (pm === "qris") todayQris += Number(t.amount_paid || 0);
              else todayOther += Number(t.amount_paid || 0);
            }
          } else if (pm === "free" && ms >= todayStartMs && t.kind !== "bonus") {
            todayFree++;
          }
        }
        let todayFnb = 0;
        for (const s of poss) {
          const ms = new Date(String(s.sold_at)).getTime();
          const pm = String(s.pay_method || "").toLowerCase();
          if (!isPaid(pm)) continue;
          weekTotal += Number(s.total || 0);
          if (ms >= todayStartMs) {
            todayFnb += Number(s.total || 0);
            if (pm === "tunai") todayTunai += Number(s.total || 0);
            else if (pm === "qris") todayQris += Number(s.total || 0);
            else todayOther += Number(s.total || 0);
          }
        }
        const todayTotal = todayTunai + todayQris + todayOther;
        const avg7d = Math.round(weekTotal / 7);
        const expToday = (expR.data || []).filter((e) => e.status === "aktif").reduce((a, e) => a + Number(e.jumlah || 0), 0);
        const selisihAlerts = (shR.data || []).filter((s) => Number(s.selisih || 0) !== 0).length;
        const prods = prodsR.data || [];
        let activeShiftSummary: Record<string, unknown> | null = null;
        if (openShift.data) {
          const { data: sum } = await db.rpc("compute_shift_cash_summary", { p_shift_id: openShift.data.id });
          const { data: su } = await db.from("users").select("username,full_name").eq("id", openShift.data.opened_by).maybeSingle();
          activeShiftSummary = { ...openShift.data, cashier: su?.full_name || su?.username || "Kasir", summary: sum || null };
        }
        const maxHit = Math.max(1, ...hourHits);
        return json({
          date: ymd,
          today_total: todayTotal,
          avg_7d: avg7d,
          delta_pct: avg7d > 0 ? Math.round(((todayTotal - avg7d) / avg7d) * 100) : 0,
          split: { tunai: todayTunai, qris: todayQris, other: todayOther, fnb: todayFnb },
          expenses_today: expToday,
          anomalies: { selisih_7d: selisihAlerts, void_today: todayVoid, manual_free_today: todayFree, outside_geofence_7d: geoR.count || 0 },
          heatmap_hours: hourHits.map((count, hour) => ({ hour, count, intensity: Math.round((count / maxHit) * 100) })),
          active_shift: activeShiftSummary,
          trust_scores: trustR.data || [],
          fnb_health: {
            active_total: prods.length,
            missing_hpp: prods.filter((p) => !Number(p.hpp || 0)).length,
            missing_stok: prods.filter((p) => p.stok === null).length,
            low_stock_items: prods.filter((p) => p.stok !== null && Number(p.stok) <= Number(p.stok_min ?? 5)).map((p) => ({ id: p.id, nama: p.nama, stok: p.stok, stok_min: p.stok_min ?? 5 })),
          },
          error_logs_24h: errR.count || 0,
        });
      }

      if (path === "/api/owner/daily-digest/send" && method === "POST") {
        const u = await h.reqRole(req, "owner"); if (u instanceof Response) return u;
        const br = await getBrand();
        const ownerWa = normWa(br.cafe_phone);
        if (!ownerWa) return err(422, "owner_wa_missing", "Isi nomor WhatsApp toko/owner di Pengaturan Branding terlebih dahulu.");
        const { ymd, startIso, endIso } = wibDayBounds(null);
        const [txR, posR, expR] = await Promise.all([
          db.from("transactions").select("amount_paid,pay_method,is_void").gte("sold_at", startIso).lte("sold_at", endIso),
          db.from("pos_sales").select("total,pay_method").gte("sold_at", startIso).lte("sold_at", endIso),
          db.from("expenses").select("jumlah,status").gte("created_at", startIso).lte("created_at", endIso),
        ]);
        const paid = (pm: unknown) => !["free", "poin", "saved_minutes"].includes(String(pm || "").toLowerCase());
        const sewa = (txR.data || []).filter((t) => !t.is_void && paid(t.pay_method)).reduce((a, t) => a + Number(t.amount_paid || 0), 0);
        const fnb = (posR.data || []).filter((s) => paid(s.pay_method)).reduce((a, s) => a + Number(s.total || 0), 0);
        const exp = (expR.data || []).filter((e) => e.status === "aktif").reduce((a, e) => a + Number(e.jumlah || 0), 0);
        const msg = `*Ringkasan Harian ${br.cafe_name}* (${ymd})\n\nSewa Unit: Rp${sewa.toLocaleString("id-ID")}\nF&B POS: Rp${fnb.toLocaleString("id-ID")}\nPengeluaran: Rp${exp.toLocaleString("id-ID")}\n*Net Estimasi: Rp${(sewa + fnb - exp).toLocaleString("id-ID")}*\n\nDikirim otomatis oleh ArenaOS.`;
        const srk = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
        const waRes = await fetchWithTimeout(`${Deno.env.get("SUPABASE_URL")}/functions/v1/wa-api/api/wa/send`, {
          method: "POST",
          headers: { Authorization: `Bearer ${srk}`, "Content-Type": "application/json" },
          body: JSON.stringify({ receiver: ownerWa, message: msg }),
        }, 10_000);
        const waJson = await waRes.json().catch(() => ({}));
        return json({ sent: Boolean(waJson?.ok), to: maskPhone(ownerWa), detail: waJson?.reason || "ok" });
      }

      // Scheduled cron / alert tick (daily digest, low stock alert, member 10-min reminder)
      if (path === "/api/owner/cron/tick" && method === "POST") {
        const srk = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
        const authHdr = req.headers.get("authorization") || "";
        const isSrk = srk && authHdr === `Bearer ${srk}`;
        if (!isSrk) { const u = await h.reqRole(req, "owner"); if (u instanceof Response) return u; }
        const actions: string[] = [];
        const br = await getBrand();
        const ownerWa = normWa(br.cafe_phone);
        const wibNow = new Date(Date.now() + 7 * 3600_000);
        const ymd = wibNow.toISOString().slice(0, 10);
        const hrWib = wibNow.getUTCHours();

        // 1) Daily digest WA if enabled & hour matches & not sent today
        const [digEn, digHr, digLast, lowDef] = await Promise.all([
          h.getSet("daily_digest_enabled", false),
          h.getSet("daily_digest_hour_wib", 0),
          h.getSet("daily_digest_last_date", ""),
          h.getSet("owner_alert_low_stock", 5),
        ]);
        if (digEn && ownerWa && hrWib === Number(digHr || 0) && String(digLast) !== ymd) {
          const { startIso, endIso } = wibDayBounds(ymd);
          const [txR, posR, expR] = await Promise.all([
            db.from("transactions").select("amount_paid,pay_method,is_void,kind").gte("sold_at", startIso).lte("sold_at", endIso),
            db.from("pos_sales").select("total,pay_method").gte("sold_at", startIso).lte("sold_at", endIso),
            db.from("expenses").select("jumlah,status").gte("created_at", startIso).lte("created_at", endIso),
          ]);
          const paid = (pm: unknown) => !["free", "poin", "saved_minutes"].includes(String(pm || "").toLowerCase());
          const sewa = (txR.data || []).filter((t) => !t.is_void && t.kind !== "topup" && paid(t.pay_method)).reduce((a, t) => a + Number(t.amount_paid || 0), 0);
          const topup = (txR.data || []).filter((t) => !t.is_void && t.kind === "topup").reduce((a, t) => a + Number(t.amount_paid || 0), 0);
          const fnb = (posR.data || []).filter((s) => paid(s.pay_method)).reduce((a, s) => a + Number(s.total || 0), 0);
          const exp = (expR.data || []).filter((e) => e.status === "aktif").reduce((a, e) => a + Number(e.jumlah || 0), 0);
          const msg = `*Ringkasan Harian ${br.cafe_name}* (${ymd})\nSewa: Rp${sewa.toLocaleString("id-ID")}\nTop-up Saldo: Rp${topup.toLocaleString("id-ID")}\nF&B: Rp${fnb.toLocaleString("id-ID")}\nPengeluaran: Rp${exp.toLocaleString("id-ID")}\n*Net Operasional: Rp${(sewa + fnb - exp).toLocaleString("id-ID")}*`;
          await fetchWithTimeout(`${Deno.env.get("SUPABASE_URL")}/functions/v1/wa-api/api/wa/send`, {
            method: "POST", headers: { Authorization: `Bearer ${srk}`, "Content-Type": "application/json" },
            body: JSON.stringify({ receiver: ownerWa, message: msg }),
          }, 9000).catch(() => null);
          await h.setSet("daily_digest_last_date", ymd);
          actions.push("daily_digest_sent");
        }

        // 2) Low-stock WA alert (once per day)
        const lowLast = String(await h.getSet("low_stock_alert_last_date", ""));
        if (ownerWa && lowLast !== ymd) {
          const { data: prods } = await db.from("products").select("nama,stok,stok_min").eq("is_active", true).not("stok", "is", null);
          const low = (prods || []).filter((p) => Number(p.stok) <= Number(p.stok_min ?? lowDef ?? 5));
          if (low.length) {
            const listTxt = low.slice(0, 12).map((p) => `- ${p.nama}: sisa ${p.stok}`).join("\n");
            await fetchWithTimeout(`${Deno.env.get("SUPABASE_URL")}/functions/v1/wa-api/api/wa/send`, {
              method: "POST", headers: { Authorization: `Bearer ${srk}`, "Content-Type": "application/json" },
              body: JSON.stringify({ receiver: ownerWa, message: `*Peringatan Stok Menipis ${br.cafe_name}*\n${listTxt}` }),
            }, 9000).catch(() => null);
            await h.setSet("low_stock_alert_last_date", ymd);
            actions.push(`low_stock_alert:${low.length}`);
          }
        }

        // 3) Member 10-min remaining WA reminders (opted-in members only, once per session)
        const nowMs = Date.now();
        const { data: pcs } = await db.from("pcs").select("id,name,session_member_id,session_expires_at").eq("status", "in_use").eq("is_open_billing", false).not("session_member_id", "is", null).gte("session_expires_at", new Date(nowMs + 4 * 60_000).toISOString()).lte("session_expires_at", new Date(nowMs + 11 * 60_000).toISOString());
        for (const pc of pcs || []) {
          const { data: m } = await db.from("members").select("id,nama,hp,wa_remind_10m").eq("id", pc.session_member_id).maybeSingle();
          if (!m?.wa_remind_10m || !m.hp) continue;
          const bucket = `rem10:${pc.id}:${String(pc.session_expires_at).slice(0, 16)}`;
          const lim = await h.checkRate(bucket, 1, 1800);
          if (lim) continue;
          const mWa = normWa(await h.piiDec(m.hp));
          if (!mWa) continue;
          const minsLeft = Math.max(1, Math.round((new Date(String(pc.session_expires_at)).getTime() - nowMs) / 60_000));
          await fetchWithTimeout(`${Deno.env.get("SUPABASE_URL")}/functions/v1/wa-api/api/wa/send`, {
            method: "POST", headers: { Authorization: `Bearer ${srk}`, "Content-Type": "application/json" },
            body: JSON.stringify({ receiver: mWa, message: `Halo ${m.nama}, waktu main di *${pc.name}* tinggal *~${minsLeft} menit*. Mau tambah waktu? Buka ${br.public_url}/member` }),
          }, 9000).catch(() => null);
          actions.push(`remind_10m:${pc.id}`);
        }
        return json({ ok: true, actions });
      }

      // ---- 8. Export Center (Owner-only, CSV formula-safe & PII-masked) ----
      if (path === "/api/owner/export" && method === "GET") {
        const u = await h.reqRole(req, "owner"); if (u instanceof Response) return u;
        const type = String(url.searchParams.get("type") || "transactions");
        const format = String(url.searchParams.get("format") || "csv");
        const days = Math.max(1, Math.min(365, Math.floor(Number(url.searchParams.get("days") || 30))));
        const since = new Date(Date.now() - days * 86400_000).toISOString();
        let rows: Array<Record<string, unknown>> = [];
        let cols: string[] = [];
        if (type === "transactions") {
          cols = ["id", "sold_at", "pc_name", "kind", "tier", "duration_minutes", "amount_paid", "discount_amount", "pay_method", "shift_id", "cashier", "is_void", "note"];
          rows = ((await db.from("transactions").select(cols.join(",")).gte("sold_at", since).order("id", { ascending: false }).limit(5000)).data || []) as unknown as Array<Record<string, unknown>>;
        } else if (type === "pos_sales") {
          cols = ["id", "sold_at", "seat", "pay_method", "total", "cashier", "shift_id", "kds_status", "note"];
          rows = ((await db.from("pos_sales").select(cols.join(",")).gte("sold_at", since).order("id", { ascending: false }).limit(5000)).data || []) as unknown as Array<Record<string, unknown>>;
        } else if (type === "shifts") {
          cols = ["id", "opened_at", "closed_at", "status", "kas_awal", "kas_seharusnya", "kas_fisik", "selisih", "kas_ditinggal", "setoran", "handover_to", "catatan"];
          rows = ((await db.from("shifts").select(cols.join(",")).gte("opened_at", since).order("id", { ascending: false }).limit(1000)).data || []) as unknown as Array<Record<string, unknown>>;
        } else if (type === "expenses") {
          cols = ["id", "created_at", "shift_id", "kategori", "nama_item", "qty", "satuan", "harga_satuan", "jumlah", "sumber", "status", "created_by"];
          rows = ((await db.from("expenses").select(cols.join(",")).gte("created_at", since).order("id", { ascending: false }).limit(2000)).data || []) as unknown as Array<Record<string, unknown>>;
        } else if (type === "members") {
          cols = ["id", "kode", "nama", "tier", "saldo", "poin", "saved_minutes", "saved_credit_rp", "referral_code", "is_active", "created_at"];
          rows = ((await db.from("members").select(cols.join(",")).order("id", { ascending: false }).limit(2000)).data || []) as unknown as Array<Record<string, unknown>>;
        } else return err(422, "invalid_export_type", "Tipe export tidak dikenal.");
        if (format === "json") return json({ type, days, count: rows.length, rows });
        const csv = [cols.map(csvCell).join(","), ...rows.map((r) => cols.map((c) => csvCell(r[c])).join(","))].join("\r\n");
        return new Response("\ufeff" + csv, {
          status: 200,
          headers: { ...reqCors, "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="arenaos-${type}-${days}d.csv"` },
        });
      }

      // ---- 9. Observability / Error Logs ----
      if (path === "/api/telemetry/error" && method === "POST") {
        const lim = await h.checkRate(`err:ip:${getClientIp(req)}`, 15, 60);
        if (lim) return lim;
        const b = await rBody(req);
        await h.logError(String(b.source || "web-client"), String(b.message || "unknown error"), { ua: req.headers.get("user-agent")?.slice(0, 120) }, b.route ? String(b.route) : undefined, b.code ? String(b.code) : undefined, undefined, "error");
        return json({ ok: true });
      }
      if (path === "/api/owner/error-logs" && method === "GET") {
        const u = await h.reqRole(req, "owner"); if (u instanceof Response) return u;
        const { data } = await db.from("error_logs").select("*").order("created_at", { ascending: false }).limit(100);
        return json({ logs: data || [] });
      }

      // ---- 10. Happy Hour Dynamic Pricing ----
      if (path === "/api/happy-hours" && method === "GET") {
        const { data } = await db.from("happy_hour_rules").select("*").order("tier_id").order("start_hour");
        return json({ rules: data || [] });
      }
      if (path === "/api/happy-hours" && method === "POST") {
        const u = await h.reqRole(req, "owner"); if (u instanceof Response) return u;
        const b = await rBody(req);
        const startH = parsePosInt(b.start_hour, 0, 23);
        const endH = parsePosInt(b.end_hour, 1, 24);
        const pph = Math.max(0, Math.floor(Number(b.price_per_hour) || 0));
        if (!b.nama || startH === null || endH === null || endH <= startH || pph <= 0) {
          return err(422, "invalid_rule", "Nama, jam mulai/selesai (valid), dan harga/jam wajib diisi.");
        }
        const days = Array.isArray(b.days_of_week) ? b.days_of_week.map(Number).filter((d) => d >= 0 && d <= 6) : [1, 2, 3, 4, 5];
        const { data, error } = await db.from("happy_hour_rules").insert({
          nama: String(b.nama).trim().slice(0, 80),
          tier_id: b.tier_id ? Number(b.tier_id) : null,
          days_of_week: days.length ? days : [1, 2, 3, 4, 5],
          start_hour: startH, end_hour: endH, price_per_hour: pph, is_active: true, created_by: String(u.username),
        }).select().single();
        if (error) return err(400, "hh_error", error.message);
        await broadcastPing("promos");
        return json({ rule: data }, 201);
      }
      const hhM = path.match(/^\/api\/happy-hours\/(\d+)$/);
      if (hhM && method === "PATCH") {
        const u = await h.reqRole(req, "owner"); if (u instanceof Response) return u;
        const hhId = parsePosInt(hhM[1], 1, 999999999);
        if (!hhId) return err(422, "invalid_id", "ID Happy Hour tidak valid.");
        const b = await rBody(req), upd: Record<string, unknown> = {};
        if (b.is_active !== undefined) upd.is_active = Boolean(b.is_active);
        if (b.price_per_hour !== undefined) {
          const pph = Math.floor(Number(b.price_per_hour));
          if (!Number.isFinite(pph) || pph < 0 || pph > 1_000_000) return err(422, "invalid_price", "Harga/jam tidak valid.");
          upd.price_per_hour = pph;
        }
        if (b.nama !== undefined) upd.nama = String(b.nama).trim().slice(0, 80);
        if (!Object.keys(upd).length) return err(422, "empty_update", "Tidak ada perubahan.");
        const { data } = await db.from("happy_hour_rules").update(upd).eq("id", hhId).select().maybeSingle();
        if (!data) return err(404, "not_found", "Aturan Happy Hour tidak ditemukan.");
        await broadcastPing("promos");
        return json({ rule: data });
      }
      if (hhM && method === "DELETE") {
        const u = await h.reqRole(req, "owner"); if (u instanceof Response) return u;
        const hhId = parsePosInt(hhM[1], 1, 999999999);
        if (!hhId) return err(422, "invalid_id", "ID Happy Hour tidak valid.");
        const { data } = await db.from("happy_hour_rules").delete().eq("id", hhId).select("id").maybeSingle();
        if (!data) return err(404, "not_found", "Aturan Happy Hour tidak ditemukan.");
        await broadcastPing("promos");
        return json({ deleted: true });
      }

      // ---- 11. Member Tier Progression, Streak, Referral & Web Push ----
      if (path === "/api/member/progression" && method === "GET") {
        const u = await h.reqRole(req, "member"); if (u instanceof Response) return u;
        const mid = Number(u.member_id);
        const [{ data: m }, { data: refRows }, { data: txMins }, tierCfg, refBonusRaw] = await Promise.all([
          db.from("members").select("id,kode,nama,tier,poin,saldo,saved_minutes,saved_credit_rp,referral_code,referred_by_member_id,total_minutes_played,streak_days,wa_remind_10m").eq("id", mid).maybeSingle(),
          db.from("members").select("id,nama,total_minutes_played,referral_rewarded_at").eq("referred_by_member_id", mid).order("id", { ascending: false }).limit(20),
          db.from("transactions").select("duration_minutes").eq("member_id", mid).eq("is_void", false),
          h.getSet("member_tier_benefits", DEFAULT_TIER_BENEFITS),
          h.getSet("referral_bonus_points", 1000),
        ]);
        if (!m) return err(404, "member_not_found", "Member tidak ditemukan.");
        const playedMin = Math.max(Number(m.total_minutes_played || 0), (txMins || []).reduce((a, t) => a + Number(t.duration_minutes || 0), 0));
        const prog = tierForMinutes(playedMin, tierCfg);
        const refBonusPts = Math.max(0, Math.min(50000, Math.floor(Number(refBonusRaw) || 0)));
        const maskName = (s: unknown) => { const t = String(s || "Member").trim(); return t.length <= 2 ? t[0] + "*" : t.slice(0, 2) + "***"; };
        return json({
          member_id: m.id,
          referral_code: m.referral_code,
          referral_bonus_points: refBonusPts,
          referral_count: (refRows || []).length,
          referrals: (refRows || []).map((r) => ({
            label: maskName(r.nama),
            minutes_played: Number(r.total_minutes_played || 0),
            completed_1h: Number(r.total_minutes_played || 0) >= 60,
            rewarded: Boolean(r.referral_rewarded_at),
          })),
          has_referrer: Boolean(m.referred_by_member_id),
          wa_remind_10m: Boolean(m.wa_remind_10m),
          total_minutes_played: playedMin,
          total_hours_played: Math.round((playedMin / 60) * 10) / 10,
          streak_days: Number(m.streak_days || 0),
          saved_credit_rp: Number(m.saved_credit_rp || 0),
          ...prog,
          points_active_at: "2027-01-06T00:00:00+07:00",
        });
      }

      if (path === "/api/member/preferences" && method === "PATCH") {
        const u = await h.reqRole(req, "member"); if (u instanceof Response) return u;
        const b = await rBody(req);
        if (b.wa_remind_10m === undefined) return err(422, "empty_update", "Tidak ada perubahan.");
        const val = Boolean(b.wa_remind_10m);
        await db.from("members").update({ wa_remind_10m: val, updated_at: nowIso() }).eq("id", Number(u.member_id));
        return json({ ok: true, wa_remind_10m: val });
      }

      if (path === "/api/member/bookings" && method === "GET") {
        const u = await h.reqRole(req, "member"); if (u instanceof Response) return u;
        const [{ data: rows }, { data: pcs }, br] = await Promise.all([
          db.from("bookings").select("id,kode,pc_id,start_at,duration_minutes,dp_amount,status,hold_expires_at,created_at").eq("member_id", Number(u.member_id)).order("created_at", { ascending: false }).limit(20),
          db.from("pcs").select("id,name"),
          getBrand(),
        ]);
        const pcMap = new Map<number, string>((pcs || []).map((p) => [Number(p.id), String(p.name)]));
        return json({
          bookings: (rows || []).map((r) => ({
            ...r,
            pc_name: pcMap.get(Number(r.pc_id)) || `Unit #${r.pc_id}`,
            qris_payload: r.status === "pending_dp" ? dynamicQris(br.qris_static_payload, Number(r.dp_amount || 0)) : null,
          })),
        });
      }

      if (path === "/api/member/apply-referral" && method === "POST") {
        const u = await h.reqRole(req, "member"); if (u instanceof Response) return u;
        const lim = await h.checkRate(`ref:u:${u.id}`, 5, 300); if (lim) return lim;
        const b = await rBody(req);
        const code = String(b.code || "").trim().toUpperCase();
        if (!code || code.length < 4) return err(422, "invalid_code", "Masukkan kode referral teman yang valid.");
        const { data: me } = await db.from("members").select("id,referral_code,referred_by_member_id").eq("id", Number(u.member_id)).maybeSingle();
        if (!me) return err(404, "member_not_found", "Member tidak ditemukan.");
        if (me.referred_by_member_id) return err(409, "already_referred", "Akun ini sudah menggunakan kode referral sebelumnya.");
        if (String(me.referral_code || "").toUpperCase() === code) return err(422, "self_referral", "Tidak bisa memakai kode referral milik sendiri.");
        const { data: inv } = await db.from("members").select("id,nama").ilike("referral_code", code).eq("is_active", true).maybeSingle();
        if (!inv) return err(404, "code_not_found", "Kode referral tidak ditemukan.");
        await db.from("members").update({ referred_by_member_id: inv.id, updated_at: nowIso() }).eq("id", me.id).is("referred_by_member_id", null);
        return json({ ok: true, referred_by: inv.nama, note: "Bonus poin referral otomatis diberikan setelah 1 jam main berbayar (berlaku mulai 6 Januari 2027)." });
      }

      if (path === "/api/member/push-subscribe" && method === "POST") {
        const u = await h.reqRole(req, "member"); if (u instanceof Response) return u;
        const b = await rBody(req);
        const endpoint = String(b.endpoint || "").trim();
        const keys = (b.keys && typeof b.keys === "object") ? (b.keys as Record<string, unknown>) : {};
        const p256dh = String(keys.p256dh || "");
        const auth = String(keys.auth || "");
        if (!endpoint.startsWith("https://") || !p256dh || !auth) return err(422, "invalid_subscription", "Data push subscription tidak valid.");
        await db.from("push_subscriptions").upsert({ user_id: Number(u.id), member_id: Number(u.member_id), endpoint, p256dh, auth, last_error: null }, { onConflict: "endpoint" });
        return json({ ok: true });
      }

      // ---- 12. Public Interactive Floor Map & Member-Only Online Booking (QRIS DP Hold) ----
      if (path === "/api/public/floor-status" && method === "GET") {
        const nowMs = Date.now();
        const in6h = new Date(nowMs + 6 * 3600_000).toISOString();
        const [br, pcsR, tiersR, hhR, bkR, slR, vR, prodR, qR] = await Promise.all([
          getBrand(),
          db.from("pcs").select("id,name,device_type,console_model,default_tier_id,kategori,status,is_hidden,is_open_billing,session_expires_at,cleaning_until,sort_order").eq("is_hidden", false).order("sort_order").order("id"),
          db.from("pricing").select("id,tier_name,price_per_hour,normal_price_per_hour,is_active,sort_order").eq("is_active", true).order("sort_order"),
          db.from("happy_hour_rules").select("*").eq("is_active", true).order("tier_id").order("start_hour"),
          db.from("bookings").select("id,pc_id,start_at,duration_minutes,status,hold_expires_at").in("status", ["pending_dp", "confirmed"]).gte("start_at", new Date(nowMs - 3600_000).toISOString()).lte("start_at", in6h),
          db.from("tv_ad_slides").select("id,title,image_url,duration_seconds,sort_order").eq("is_active", true).order("sort_order").order("id"),
          db.from("vouchers").select("kode,nama,bonus_minutes,min_minutes,bonus_items_json,device_filter,expires_at,priority").eq("is_active", true).eq("auto_apply", true).order("priority", { ascending: true }).limit(6),
          db.from("products").select("id,nama,kategori,harga,deskripsi,image_url").eq("is_active", true).order("kategori").order("sort_order").order("nama"),
          db.from("lounge_queues").select("id", { count: "exact", head: true }).in("status", ["antre", "ditahan"]),
        ]);
        const tierMap = new Map<number, Record<string, unknown>>((tiersR.data || []).map((t) => [Number(t.id), t]));
        const rules = hhR.data || [];
        const seats = (pcsR.data || []).map((p) => {
          const exp = p.session_expires_at ? new Date(String(p.session_expires_at)).getTime() : 0;
          const active = p.status === "in_use" && (Boolean(p.is_open_billing) || exp > nowMs);
          const rem = active && !p.is_open_billing ? Math.max(0, Math.floor((exp - nowMs) / 1000)) : 0;
          const tier = tierMap.get(Number(p.default_tier_id));
          const hh = pickHappyHourPrice(rules, p.default_tier_id ? Number(p.default_tier_id) : null, Number(tier?.price_per_hour || 0), nowMs);
          const unitBookings = (bkR.data || []).filter((bk) => Number(bk.pc_id) === Number(p.id) && (bk.status === "confirmed" || !bk.hold_expires_at || new Date(String(bk.hold_expires_at)).getTime() > nowMs));
          return {
            id: p.id, name: p.name, device_type: p.device_type,
            console_model: p.console_model || detectConsole(String(p.name), String(p.device_type)),
            kategori: p.kategori, status: active ? "in_use" : "available",
            remaining_seconds: rem, is_open_billing: Boolean(p.is_open_billing),
            tier_name: tier?.tier_name || "PS",
            price_per_hour: hh.price, happy_hour_name: hh.rule_name,
            upcoming_bookings: unitBookings.map((b) => ({ start_at: b.start_at, duration_minutes: b.duration_minutes, status: b.status })),
          };
        });
        const availCount = seats.filter((s) => s.status === "available").length;
        const activeRems = seats.filter((s) => s.status === "in_use" && !s.is_open_billing && s.remaining_seconds > 0).map((s) => s.remaining_seconds);
        const estWaitMin = availCount > 0 ? 0 : (activeRems.length ? Math.max(1, Math.ceil(Math.min(...activeRems) / 60)) : null);
        return json({
          cafe_name: br.cafe_name, cafe_address: br.cafe_address, cafe_phone: br.cafe_phone,
          maps_url: br.maps_url, open_hours: br.open_hours,
          running_text: br.running_text, logo_url: br.logo_url,
          seats, tiers: tiersR.data || [], slides: slR.data || [],
          happy_hours: rules, public_menu: prodR.data || [],
          queue_count: qR.count || 0, est_wait_minutes: estWaitMin,
          promos: (vR.data || []).filter((v) => !v.expires_at || new Date(String(v.expires_at)).getTime() > nowMs),
          server_time: nowIso(),
        });
      }

      if (path === "/api/public/booking/status" && method === "GET") {
        const lim = await h.checkRate(`bkst:ip:${getClientIp(req)}`, 10, 60); if (lim) return lim;
        const kode = String(url.searchParams.get("kode") || "").trim().toUpperCase();
        const hp4 = String(url.searchParams.get("hp4") || "").replace(/\D+/g, "");
        if (!/^BK-[A-Z0-9]{4,10}$/.test(kode) || hp4.length !== 4) {
          return err(422, "invalid_lookup", "Masukkan kode booking (mis. BK-XXXXXX) dan 4 digit akhir WA.");
        }
        const { data: bk } = await db.from("bookings").select("id,kode,pc_id,customer_name,customer_hp,start_at,duration_minutes,dp_amount,status,hold_expires_at").eq("kode", kode).maybeSingle();
        if (!bk) return err(404, "not_found", "Booking tidak ditemukan atau 4 digit WA tidak cocok.");
        const realHp = String((await h.piiDec(bk.customer_hp)) || "").replace(/\D+/g, "");
        if (!realHp.endsWith(hp4)) return err(404, "not_found", "Booking tidak ditemukan atau 4 digit WA tidak cocok.");
        const [{ data: pc }, br] = await Promise.all([db.from("pcs").select("name").eq("id", bk.pc_id).maybeSingle(), getBrand()]);
        return json({
          booking: {
            kode: bk.kode, pc_name: pc?.name || `Unit #${bk.pc_id}`, customer_name: bk.customer_name,
            start_at: bk.start_at, duration_minutes: bk.duration_minutes, dp_amount: bk.dp_amount,
            status: bk.status, hold_expires_at: bk.hold_expires_at,
          },
          qris_payload: bk.status === "pending_dp" ? dynamicQris(br.qris_static_payload, Number(bk.dp_amount || 0)) : null,
        });
      }

      if (path === "/api/public/booking" && method === "POST") {
        // Member-only booking policy!
        const u = await h.reqRole(req, "member");
        if (u instanceof Response) {
          return err(401, "member_required", "Silakan daftar atau masuk sebagai member terlebih dahulu untuk melakukan booking.");
        }
        const lim = await h.checkRate(`bk:u:${u.id}`, 6, 60); if (lim) return lim;
        const b = await rBody(req);
        if (b.website && String(b.website).trim() !== "") return err(422, "invalid_booking", "Permintaan tidak dapat diproses.");
        const { data: member } = await db.from("members").select("id,nama,hp,is_active").eq("id", Number(u.member_id)).maybeSingle();
        if (!member || !member.is_active) return err(403, "member_inactive", "Akun member tidak aktif.");
        const pcId = parsePosInt(b.pc_id, 1, 999999);
        const durMin = parsePosInt(b.duration_minutes ?? 120, 60, 720);
        const cName = String(member.nama || b.customer_name || "").trim().slice(0, 60);
        const decHp = await h.piiDec(member.hp);
        const cHp = normWa(b.customer_hp || decHp);
        const startAt = b.start_at ? new Date(String(b.start_at)) : null;
        if (!pcId || !durMin || !cName || !cHp || !startAt || isNaN(startAt.getTime())) {
          return err(422, "invalid_booking", "Unit, nama, nomor WA aktif, jam mulai, dan durasi (60-720m) wajib valid.");
        }
        if (startAt.getTime() < Date.now() - 60_000 || startAt.getTime() > Date.now() + 7 * 86400_000) {
          return err(422, "invalid_start_time", "Jam booking harus antara sekarang hingga 7 hari ke depan.");
        }
        const { data: pc } = await db.from("pcs").select("id,name,device_type,console_model,default_tier_id,is_hidden").eq("id", pcId).maybeSingle();
        if (!pc || pc.is_hidden) return err(404, "pc_not_found", "Unit tidak tersedia.");
        const endMs = startAt.getTime() + durMin * 60_000;
        const { data: existing } = await db.from("bookings").select("id,start_at,duration_minutes,status,hold_expires_at").eq("pc_id", pcId).in("status", ["pending_dp", "confirmed"]);
        const overlap = (existing || []).some((e) => {
          if (e.status === "pending_dp" && e.hold_expires_at && new Date(String(e.hold_expires_at)).getTime() <= Date.now()) return false;
          const es = new Date(String(e.start_at)).getTime();
          const ee = es + Number(e.duration_minutes || 60) * 60_000;
          return startAt.getTime() < ee && endMs > es;
        });
        if (overlap) return err(409, "slot_conflict", `Unit ${pc.name} sudah dibooking pada jam tersebut.`);
        const [{ data: tier }, { data: hhRules }] = await Promise.all([
          pc.default_tier_id ? db.from("pricing").select("id,price_per_hour").eq("id", pc.default_tier_id).maybeSingle() : Promise.resolve({ data: null }),
          db.from("happy_hour_rules").select("*").eq("is_active", true),
        ]);
        const effRate = pickHappyHourPrice(hhRules || [], tier?.id ? Number(tier.id) : null, Number(tier?.price_per_hour || 10000), startAt.getTime());
        const fullEst = computePrice(effRate.price, durMin);
        const dpAmt = Math.max(10_000, Math.round((fullEst * 0.3) / 1000) * 1000);
        const encHp = await h.piiEnc(cHp);
        const kode = `BK-${randHex(3).toUpperCase()}`;
        const rTok = randHex(12);
        const holdExp = new Date(Date.now() + 15 * 60_000).toISOString();
        const { data: bk, error } = await db.from("bookings").insert({
          kode, pc_id: pcId, member_id: member.id, customer_name: cName, customer_hp: encHp || cHp,
          device_type: pc.device_type || "ps", start_at: startAt.toISOString(),
          duration_minutes: durMin, dp_amount: dpAmt, status: "pending_dp",
          note: b.note ? String(b.note).trim().slice(0, 160) : null,
          receipt_token: rTok, pay_method: "qris", hold_expires_at: holdExp,
        }).select("id,kode,pc_id,member_id,customer_name,start_at,duration_minutes,dp_amount,status,hold_expires_at").single();
        if (error) return err(500, "booking_error", "Gagal menyimpan booking.");
        const br = await getBrand();
        const qrisPayload = dynamicQris(br.qris_static_payload, dpAmt);
        await broadcastPing(["bookings", "notifications"]);
        return json({ booking: bk, pc_name: pc.name, est_total: fullEst, happy_hour_name: effRate.rule_name, qris_payload: qrisPayload }, 201);
      }

      if (path === "/api/bookings" && method === "GET") {
        const u = await h.reqRole(req, "staff"); if (u instanceof Response) return u;
        const isOw = OWNER_ROLES.has(String(u.role));
        const [{ data: rows }, { data: pcs }] = await Promise.all([
          db.from("bookings").select("*").order("start_at", { ascending: false }).limit(80),
          db.from("pcs").select("id,name"),
        ]);
        const pcMap = new Map<number, string>((pcs || []).map((p) => [Number(p.id), String(p.name)]));
        const out = [];
        for (const r of rows || []) {
          const hp = isOw ? await h.piiDec(r.customer_hp) : null;
          out.push({ ...r, pc_name: pcMap.get(Number(r.pc_id)) || `Unit #${r.pc_id}`, customer_hp: hp ? maskPhone(hp) : null });
        }
        return json({ bookings: out });
      }
      const bkM = path.match(/^\/api\/bookings\/(\d+)$/);
      if (bkM && method === "PATCH") {
        const u = await h.reqRole(req, "staff"); if (u instanceof Response) return u;
        const b = await rBody(req);
        const st = String(b.status || "").toLowerCase();
        if (!["confirmed", "cancelled", "seated", "completed"].includes(st)) return err(422, "invalid_status", "Status booking tidak valid.");
        const { data } = await db.from("bookings").update({ status: st, updated_at: nowIso() }).eq("id", Number(bkM[1])).select().maybeSingle();
        if (!data) return err(404, "not_found", "Booking tidak ditemukan.");
        await broadcastPing("bookings");
        return json({ booking: data });
      }

      // ---- 13. TV Health Dashboard & Remote Command Queue + TV Ad Slides ----
      if (path === "/api/tv-health" && method === "GET") {
        const u = await h.reqRole(req, "staff"); if (u instanceof Response) return u;
        const [{ data: pcs }, { data: cmds }] = await Promise.all([
          db.from("pcs").select("id,name,console_model,status,ip_address,agent_version,agent_locked,last_seen_at,tv_wifi_rssi,tv_screen_state,tv_power_mode,catatan").eq("is_hidden", false).order("sort_order").order("id"),
          db.from("tv_commands").select("*").order("created_at", { ascending: false }).limit(30),
        ]);
        const nowMs = Date.now();
        const parseTvState = (raw: unknown) => {
          const s = String(raw || "");
          const vm = s.match(/vol=(\d{1,3})/);
          const mm = s.match(/m=([01])/);
          const sm = s.match(/scr=(on|off)/);
          return {
            volume_pct: vm ? Math.min(100, Math.max(0, Number(vm[1]))) : null,
            is_muted: mm ? mm[1] === "1" : null,
            screen_awake: sm ? sm[1] === "on" : null,
          };
        };
        return json({
          units: (pcs || []).map((p) => {
            const latestCmd = (cmds || []).find((c) => Number(c.pc_id) === Number(p.id) && c.result_note);
            const fromNote = parseTvState(latestCmd?.result_note);
            const fromScr = parseTvState(p.tv_screen_state);
            return {
              ...p,
              volume_pct: fromNote.volume_pct ?? fromScr.volume_pct,
              is_muted: fromNote.is_muted ?? fromScr.is_muted,
              screen_awake: fromScr.screen_awake ?? fromNote.screen_awake,
              online: Boolean(p.last_seen_at && nowMs - new Date(String(p.last_seen_at)).getTime() < 120_000),
              pending_commands: (cmds || []).filter((c) => Number(c.pc_id) === Number(p.id) && c.status === "pending").length,
            };
          }),
          recent_commands: cmds || [],
        });
      }

      const tvCmdM = path.match(/^\/api\/tv-health\/(\d+)\/command$/);
      if (tvCmdM && method === "POST") {
        const u = await h.reqRole(req, "staff"); if (u instanceof Response) return u;
        const pcId = Number(tvCmdM[1]);
        const b = await rBody(req);
        const cmd = String(b.command || "").toLowerCase();
        const allowedCmds = ["restart_app", "screenshot", "force_lock", "force_unlock", "update_apk", "ping", "hdmi_switch", "volume_set", "volume_up", "volume_down", "volume_mute", "wake_screen", "sleep_screen"];
        if (!allowedCmds.includes(cmd)) {
          return err(422, "invalid_command", "Perintah TV tidak dikenal.");
        }
        const rawPl = (b.payload && typeof b.payload === "object") ? (b.payload as Record<string, unknown>) : {};
        const cleanPl: Record<string, unknown> = {};
        if (cmd === "volume_set") {
          const lvl = Number(rawPl.level);
          if (!Number.isFinite(lvl)) return err(422, "invalid_volume", "Level volume 0-100 wajib diisi.");
          cleanPl.level = Math.max(0, Math.min(100, Math.round(lvl)));
        } else if (cmd === "volume_up" || cmd === "volume_down") {
          const stp = rawPl.step != null ? Number(rawPl.step) : 10;
          cleanPl.step = Number.isFinite(stp) ? Math.max(1, Math.min(50, Math.round(stp))) : 10;
        } else if (cmd === "volume_mute" && rawPl.muted !== undefined) {
          cleanPl.muted = Boolean(rawPl.muted);
        }
        const { data, error } = await db.from("tv_commands").insert({
          pc_id: pcId, command: cmd, payload: cleanPl,
          status: "pending", requested_by: String(u.username),
        }).select().single();
        if (error) return err(400, "cmd_error", error.message);
        await h.recordAudit(String(u.username), "tv_command", `pc:${pcId}`, `${cmd}${Object.keys(cleanPl).length ? " " + JSON.stringify(cleanPl) : ""}`, 0);
        await broadcastPing("tv");
        return json({ command: data }, 201);
      }

      const tvHbM = path.match(/^\/api\/tv\/([a-zA-Z0-9_-]+)\/heartbeat$/);
      if (tvHbM && method === "POST") {
        const tok = tvHbM[1];
        const lim = await h.checkRate(`tvhb:${getClientIp(req)}:${tok.slice(0, 12)}`, 12, 60); if (lim) return lim;
        const b = await rBody(req);
        const { data: pc } = await db.from("pcs").select("id,name").eq("tv_token", tok).maybeSingle();
        if (!pc) return err(404, "tv_unknown", "Token TV tidak ditemukan.");
        const rssiRaw = b.wifi_rssi != null && b.wifi_rssi !== "" ? Number(b.wifi_rssi) : NaN;
        const rssiClean = Number.isFinite(rssiRaw) && rssiRaw >= -150 && rssiRaw <= 0 ? Math.round(rssiRaw) : undefined;
        const volPctRaw = b.volume_pct != null && b.volume_pct !== "" ? Number(b.volume_pct) : NaN;
        const screenStr = b.screen_state ? String(b.screen_state).slice(0, 64) : (Number.isFinite(volPctRaw) ? `vol=${Math.max(0, Math.min(100, Math.round(volPctRaw)))}|m=${b.is_muted ? 1 : 0}` : undefined);
        await db.from("pcs").update({
          last_seen_at: nowIso(),
          agent_version: b.agent_version ? String(b.agent_version).slice(0, 32) : undefined,
          tv_wifi_rssi: rssiClean,
          tv_screen_state: screenStr,
          agent_locked: b.agent_locked !== undefined ? Boolean(b.agent_locked) : undefined,
          ip_address: b.ip_address ? String(b.ip_address).slice(0, 45) : undefined,
        }).eq("id", pc.id);
        const { data: pending } = await db.from("tv_commands").select("id,command,payload").eq("pc_id", pc.id).eq("status", "pending").order("id").limit(5);
        return json({ ok: true, commands: pending || [], server_time: nowIso() });
      }

      const tvAckM = path.match(/^\/api\/tv\/([a-zA-Z0-9_-]+)\/command-ack$/);
      if (tvAckM && method === "POST") {
        const tok = tvAckM[1];
        const lim = await h.checkRate(`tvack:${getClientIp(req)}:${tok.slice(0, 12)}`, 20, 60); if (lim) return lim;
        const b = await rBody(req);
        const { data: pc } = await db.from("pcs").select("id").eq("tv_token", tok).maybeSingle();
        if (!pc) return err(404, "tv_unknown", "Token TV tidak ditemukan.");
        const cid = parsePosInt(b.command_id, 1, 999999999);
        if (!cid) return err(422, "invalid_id", "command_id wajib diisi.");
        const st = b.ok === false ? "failed" : "acked";
        await db.from("tv_commands").update({ status: st, acked_at: nowIso(), result_note: b.note ? String(b.note).slice(0, 200) : null }).eq("id", cid).eq("pc_id", pc.id);
        await broadcastPing("tv");
        return json({ ok: true });
      }

      if (path === "/api/tv-slides" && method === "GET") {
        const { data } = await db.from("tv_ad_slides").select("*").order("sort_order").order("id");
        return json({ slides: data || [] });
      }
      if (path === "/api/tv-slides" && method === "POST") {
        const u = await h.reqRole(req, "owner"); if (u instanceof Response) return u;
        const b = await rBody(req);
        const title = String(b.title || "").trim().slice(0, 80);
        const img = validPhotoUrl(b.image_url);
        if (!title || !img) return err(422, "invalid_slide", "Judul dan URL/gambar (maks. 512 KB) wajib diisi.");
        const { data, error } = await db.from("tv_ad_slides").insert({
          title, image_url: img,
          duration_seconds: Math.max(4, Math.min(60, Math.floor(Number(b.duration_seconds) || 8))),
          sort_order: Math.floor(Number(b.sort_order) || 0),
          is_active: true,
        }).select().single();
        if (error) return err(400, "slide_error", error.message);
        await broadcastPing(["tv", "promos"]);
        return json({ slide: data }, 201);
      }
      const slDelM = path.match(/^\/api\/tv-slides\/(\d+)$/);
      if (slDelM && method === "DELETE") {
        const u = await h.reqRole(req, "owner"); if (u instanceof Response) return u;
        const slId = parsePosInt(slDelM[1], 1, 999999999);
        if (!slId) return err(422, "invalid_id", "ID slide tidak valid.");
        const { data } = await db.from("tv_ad_slides").delete().eq("id", slId).select("id").maybeSingle();
        if (!data) return err(404, "not_found", "Slide tidak ditemukan.");
        await broadcastPing(["tv", "promos"]);
        return json({ deleted: true });
      }

      return err(404, "not_found", `Endpoint ${method} ${path} belum tersedia di arena-api.`);
    } catch (e) {
      console.error("arena-api error:", e);
      await h.logError("arena-api", e instanceof Error ? e.message : String(e), {}, path, "unhandled");
      return err(500, "internal_error", "Terjadi kesalahan internal server.");
    }
  };

  return withCors(await handle(), reqCors);
});
