// Shared non-PII Supabase Realtime Broadcast helper (zero anon RLS grants required)
import { fetchWithTimeout } from "./http.ts";

export type PingTarget = "pcs" | "shifts" | "orders" | "kds" | "notifications" | "bookings" | "tv" | "promos";

export async function broadcastPing(targets: PingTarget | PingTarget[], topic = "arena-pings"): Promise<void> {
  const url = Deno.env.get("SUPABASE_URL") || "";
  const srk = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
  if (!url || !srk) return;
  const list = Array.isArray(targets) ? targets : [targets];
  const ts = Date.now();
  try {
    const r = await fetchWithTimeout(`${url}/realtime/v1/api/broadcast`, {
      method: "POST",
      headers: {
        apikey: srk,
        Authorization: `Bearer ${srk}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        messages: list.map((target) => ({ topic, event: "invalidate", payload: { target, ts } })),
      }),
    }, 3500);
    if (!r.ok) {
      console.warn("broadcastPing HTTP", r.status, topic, list.join(","));
    }
  } catch (e) {
    console.warn("broadcastPing error:", e instanceof Error ? e.message : String(e));
  }
}
