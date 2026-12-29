// Shared HTTP, crypto, and validation helpers for ArenaOS Edge Functions
export const enc = new TextEncoder();

export const jsonRes = (data: unknown, status = 200, cors: Record<string, string> = {}) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { ...cors, "Content-Type": "application/json; charset=utf-8" },
  });

export const errRes = (status: number, code: string, detail: string, cors: Record<string, string> = {}) =>
  jsonRes({ code, detail }, status, cors);

export const toHex = (b: Uint8Array) => Array.from(b).map((x) => x.toString(16).padStart(2, "0")).join("");

export const b64uDec = (s: string) =>
  Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/") + (s.length % 4 ? "=".repeat(4 - (s.length % 4)) : "")), (c) => c.charCodeAt(0));

export const tsEq = (a: string, b: string) => {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
};

export const randHex = (n: number) => {
  const b = new Uint8Array(n);
  crypto.getRandomValues(b);
  return toHex(b);
};

export const nowIso = () => new Date().toISOString();

export const rBody = async (req: Request): Promise<Record<string, unknown>> => {
  try {
    const v = await req.json();
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
};

export function getApiPath(u: URL, fnName: string): string {
  let p = u.pathname;
  const idx = p.indexOf("/api/");
  p = idx >= 0
    ? p.slice(idx)
    : p.endsWith("/api")
    ? "/api"
    : p.replace(new RegExp(`^/functions/v1/${fnName}`), "").replace(new RegExp(`^/${fnName}`), "") || "/";
  return p.length > 1 ? p.replace(/\/+$/, "") : p;
}

export function getClientIp(req: Request): string {
  const cf = req.headers.get("cf-connecting-ip");
  if (cf) return cf.trim().slice(0, 64);
  const xff = req.headers.get("x-forwarded-for");
  if (xff) return xff.split(",")[0].trim().slice(0, 64);
  return (req.headers.get("x-real-ip") || "unknown").trim().slice(0, 64);
}

export function parsePosInt(v: unknown, min: number, max: number): number | null {
  const n = Number(v);
  return Number.isFinite(n) && Number.isInteger(n) && n >= min && n <= max ? n : null;
}

export function csvCell(v: unknown): string {
  const s = v == null ? "" : String(v);
  const safe = /^[=+\-@\t\r]/.test(s) ? "'" + s : s;
  return `"${safe.replace(/"/g, '""')}"`;
}

export async function fetchWithTimeout(input: string | URL, init: RequestInit = {}, timeoutMs = 8000): Promise<Response> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(new Error(`timeout_${timeoutMs}ms`)), timeoutMs);
  try {
    return await fetch(input, { ...init, signal: init.signal || ctrl.signal });
  } finally {
    clearTimeout(timer);
  }
}
