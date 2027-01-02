// ArenaOS Content-Hashed Static Builder (Phase 0.8 + Phase 2 Performance)
// 1. Copies static assets (WebP + PNG/JPG fallbacks + PWA manifest & service worker)
// 2. Content-hashes all JS files for immutable caching
// 3. Extracts inline <script> blocks into SHA-256 content-hashed external JS files
//    so vercel.json can enforce strict script-src 'self' https://accounts.google.com (NO 'unsafe-inline')!
import { createHash } from "node:crypto";
import { copyFile, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const STATIC_SRC = new URL("../server/app/static/", import.meta.url);
const OUT_DIR = new URL("../dist/", import.meta.url);
const OUT_STATIC = new URL("../dist/static/", import.meta.url);
const MARKER = 'const BUILD_API_BASE = "";';
const DEFAULT_SUPABASE_API = "https://nnnsffafzfjgmzjimzul.supabase.co/functions/v1/portal-api";
const API_BASE = (process.env.WARNET_API_BASE || DEFAULT_SUPABASE_API).replace(/\/+$/, "");

const sha8 = (buf) => createHash("sha256").update(buf).digest("hex").slice(0, 8);

await rm(OUT_DIR, { recursive: true, force: true });
await mkdir(OUT_STATIC, { recursive: true });

// 1. Hash & copy JS modules
const HASHED_JS = [
  "ui_modal.js",
  "thermal_receipt.js",
  "arena_realtime.js",
  "warnet_ext.js",
  "arena_enhancements.js",
  "help_tour.js",
  "shift_pdf.js",
  "jsqr.min.js",
];
const jsMap = new Map();
for (const name of HASHED_JS) {
  const srcUrl = new URL(name, STATIC_SRC);
  const raw = await readFile(srcUrl);
  const stem = name.replace(/\.js$/, "");
  const outName = `${stem}.${sha8(raw)}.js`;
  await writeFile(new URL(outName, OUT_STATIC), raw);
  jsMap.set(`/static/${name}`, `/static/${outName}`);
}

// 2. Copy unhashed stable assets (SW, manifest, images, WebP optimized)
const PLAIN_ASSETS = [
  "sw.js",
  "manifest.json",
  "logo.webp",
  "logo.png",
  "favicon.png",
  "qris.webp",
  "qris.jpg",
  "tv-bg.webp",
  "tv-bg.jpg",
];
for (const asset of PLAIN_ASSETS) {
  await copyFile(new URL(asset, STATIC_SRC), new URL(asset, OUT_STATIC));
}
// Copy compressed WebP menu product photos (/static/menu/*.webp)
const MENU_SRC = new URL("menu/", STATIC_SRC);
const MENU_OUT = new URL("menu/", OUT_STATIC);
await mkdir(MENU_OUT, { recursive: true });
let menuCount = 0;
for (const entry of await readdir(MENU_SRC)) {
  if (/\.(webp|png|jpg|jpeg)$/i.test(entry)) {
    await copyFile(new URL(entry, MENU_SRC), new URL(entry, MENU_OUT));
    menuCount++;
  }
}
// Root-level remote config for Android TV agent (read once per 30m or on backend error)
await copyFile(new URL("tv-config.json", STATIC_SRC), new URL("tv-config.json", OUT_DIR));

// 3. Process HTML pages: inject BUILD_API_BASE, rewrite JS refs to hashed names, extract inline <script>
const PAGES = ["index.html", "public.html", "tv.html", "play.html", "invoice.html"];
const inlineScriptRe = /<script(?![^>]*\bsrc=)([^>]*)>([\s\S]*?)<\/script>/gi;

for (const page of PAGES) {
  let html = await readFile(new URL(page, STATIC_SRC), "utf8");
  if (page === "index.html" && !html.includes(MARKER)) {
    throw new Error(`BUILD_API_BASE marker not found in ${fileURLToPath(new URL(page, STATIC_SRC))}`);
  }
  if (html.includes(MARKER)) {
    html = html.replace(MARKER, `const BUILD_API_BASE = ${JSON.stringify(API_BASE)};`);
  }
  if (page === "index.html") {
    html = html.replace("</head>", `<!-- built for Vercel (strict CSP, hashed bundles); API default: ${API_BASE || "same origin"} -->\n</head>`);
  }

  // Rewrite external /static/*.js to hashed versions
  for (const [orig, hashed] of jsMap.entries()) {
    html = html.split(`src="${orig}"`).join(`src="${hashed}"`);
  }

  // Extract inline <script> blocks into hashed external files (strict CSP!)
  let idx = 0;
  const extracts = [];
  html = html.replace(inlineScriptRe, (_full, attrs, body) => {
    const code = String(body || "").trim();
    if (!code) return "";
    const stem = page.replace(/\.html$/, "");
    const fname = `${stem}.inline-${++idx}.${sha8(Buffer.from(code, "utf8"))}.js`;
    extracts.push({ fname, code });
    const deferAttr = /\bdefer\b/i.test(attrs) ? " defer" : "";
    const asyncAttr = /\basync\b/i.test(attrs) ? " async" : "";
    return `<script src="/static/${fname}"${deferAttr}${asyncAttr}></script>`;
  });
  for (const ex of extracts) {
    await writeFile(new URL(ex.fname, OUT_STATIC), ex.code, "utf8");
  }

  await writeFile(new URL(page, OUT_DIR), html, "utf8");
  console.log(`built ${page} (${extracts.length} inline script(s) externalized)`);
}

console.log(`ArenaOS dist ready -> ${fileURLToPath(OUT_DIR)} (hashed JS: ${jsMap.size}, API: ${API_BASE || "same origin"})`);
