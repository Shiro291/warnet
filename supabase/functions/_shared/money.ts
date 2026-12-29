// Shared pricing, WIB date, phone normalization, and QRIS helpers
export const PUB_DEFAULT = "https://premiumgaming.vercel.app";
export const DEFAULT_QRIS = "00020101021126610016ID.CO.SHOPEE.WWW01189360091800245327800208245327800303UMI51440014ID.CO.QRIS.WWW0215ID10266707592280303UMI5204581653033605802ID5914Premium Gaming6013JAKARTA PUSAT61051061062070703A01630446A4";

export const computePrice = (pph: number, m: number) =>
  m <= 0 || pph <= 0 ? 0 : Math.round(((pph * m) / 60) / 100) * 100;

export function wibDayBounds(dateStr?: string | null) {
  const clean = dateStr && /^\d{4}-\d{2}-\d{2}$/.test(dateStr.trim()) ? dateStr.trim() : null;
  const ymd = clean || new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10);
  return {
    ymd,
    startIso: new Date(`${ymd}T00:00:00+07:00`).toISOString(),
    endIso: new Date(`${ymd}T23:59:59.999+07:00`).toISOString(),
  };
}

export function normWa(raw?: unknown): string | null {
  if (!raw) return null;
  let d = String(raw).replace(/\D+/g, "");
  if (d.startsWith("00")) d = d.slice(2);
  if (d.startsWith("08")) d = "62" + d.slice(1);
  else if (d.startsWith("8") && d.length >= 9) d = "62" + d;
  return d.startsWith("628") && d.length >= 10 && d.length <= 15 ? d : null;
}

export const maskPhone = (raw?: string | null): string => {
  const d = String(raw || "").replace(/\D+/g, "");
  return d.length < 6 ? "***" : `${d.slice(0, 3)}***${d.slice(-3)}`;
};

export const detectConsole = (name: string, deviceType = "ps"): string => {
  const s = `${name}`.toLowerCase();
  if (s.includes("ps5") || s.includes("ps 5")) return "ps5";
  if (s.includes("ps4") || s.includes("ps 4")) return "ps4";
  if (s.includes("ps3") || s.includes("ps 3")) return "ps3";
  if (deviceType === "pc") return "pc";
  return s.includes("vip") ? "ps5" : "ps4";
};

export const invoiceUrl = (pubUrl: string, tok: string) =>
  `${pubUrl.replace(/\/+$/, "")}/invoice/${tok}`;

export function crc16(payload: string): string {
  let c = 0xffff;
  for (let i = 0; i < payload.length; i++) {
    c ^= payload.charCodeAt(i) << 8;
    for (let j = 0; j < 8; j++) c = c & 0x8000 ? ((c << 1) ^ 0x1021) & 0xffff : (c << 1) & 0xffff;
  }
  return c.toString(16).toUpperCase().padStart(4, "0");
}

export function dynamicQris(staticPayload: string, amount?: number): string {
  const clean = (staticPayload || DEFAULT_QRIS).trim();
  if (!amount || amount <= 0) return clean;
  let body = clean;
  if (body.length > 8 && body.slice(-8, -4) === "6304") body = body.slice(0, -8);
  body = body.replace(/^010211/, "010212");
  let idx = 0, out = "", inserted = false;
  const amtStr = String(Math.round(amount));
  const tag54 = `54${String(amtStr.length).padStart(2, "0")}${amtStr}`;
  while (idx + 4 <= body.length) {
    const tag = body.slice(idx, idx + 2);
    const len = parseInt(body.slice(idx + 2, idx + 4), 10);
    if (!Number.isFinite(len) || idx + 4 + len > body.length) return clean;
    const chunk = body.slice(idx, idx + 4 + len);
    idx += 4 + len;
    if (tag === "54") continue;
    if (tag === "58" && !inserted) { out += tag54; inserted = true; }
    out += chunk;
  }
  if (!inserted) out += tag54;
  const full = `${out}6304`;
  return full + crc16(full);
}

export function pickHappyHourPrice(
  rules: Array<Record<string, unknown>>,
  tierId: number | null,
  fallback: number,
  atMs = Date.now(),
): { price: number; rule_name: string | null } {
  const wib = new Date(atMs + 7 * 3600_000);
  const dow = wib.getUTCDay(); // 0=Sun..6=Sat
  const hr = wib.getUTCHours();
  for (const r of rules) {
    if (!r.is_active) continue;
    if (r.tier_id != null && Number(r.tier_id) !== Number(tierId)) continue;
    const days = Array.isArray(r.days_of_week) ? r.days_of_week.map(Number) : [];
    if (days.length && !days.includes(dow)) continue;
    if (hr >= Number(r.start_hour) && hr < Number(r.end_hour)) {
      return { price: Number(r.price_per_hour), rule_name: String(r.nama || "Happy Hour") };
    }
  }
  return { price: fallback, rule_name: null };
}
