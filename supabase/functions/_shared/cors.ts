// Shared CORS allowlist for all ArenaOS Edge Functions (race-free per-request headers)
export const ALLOWED_ORIGINS = new Set([
  "https://premiumgaming.vercel.app",
  "http://localhost:3000",
  "http://localhost:5173",
  "http://127.0.0.1:3000",
  "http://127.0.0.1:8000",
  "https://nnnsffafzfjgmzjimzul.supabase.co",
]);

export function corsFor(req?: Request, allowHeaders = "Authorization, Content-Type"): Record<string, string> {
  const origin = req?.headers.get("origin") || "";
  const ok =
    ALLOWED_ORIGINS.has(origin) ||
    /^https:\/\/premium-?gaming-[a-z0-9-]+\.vercel\.app$/.test(origin) ||
    /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin) ||
    origin === "https://localhost" ||
    origin === "capacitor://localhost";
  return {
    "Access-Control-Allow-Origin": ok ? origin : "https://premiumgaming.vercel.app",
    "Access-Control-Allow-Methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS",
    "Access-Control-Allow-Headers": allowHeaders,
    "Access-Control-Max-Age": "86400",
    "Vary": "Origin",
  };
}

export function withCors(res: Response, headers: Record<string, string>): Response {
  const h = new Headers(res.headers);
  for (const [k, v] of Object.entries(headers)) h.set(k, v);
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers: h });
}
