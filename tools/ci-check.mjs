// ArenaOS CI Verification Gate
// Checks: JS syntax, strict CSP (HTML + JS template strings + vercel.json),
// Edge Function hygiene (CORS allowlist, no global mutable let CORS, no duplicate rBody/getPath/b64uDec),
// static asset references, and secret hygiene across source folders.
import { existsSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { join } from "node:path";

const root = process.cwd();
const fail = (msg) => { console.error("CI FAIL:", msg); process.exit(1); };

// 1. Check all static JS & built hashed JS syntax
for (const dir of ["server/app/static", "dist/static"]) {
  const files = (await readdir(join(root, dir))).filter((f) => f.endsWith(".js"));
  for (const f of files) {
    execFileSync(process.execPath, ["--check", join(root, dir, f)]);
  }
  console.log(`syntax ok: ${dir} (${files.length} js files)`);
}

// 2. Verify zero inline <script> blocks and zero inline on*= handlers in dist HTML
const inlineHandlerRe = /\bon(click|change|error|input|submit|keydown)=/gi;
const pages = (await readdir(join(root, "dist"))).filter((f) => f.endsWith(".html"));
for (const p of pages) {
  const html = await readFile(join(root, "dist", p), "utf8");
  const inlineScripts = html.match(/<script(?![^>]*\bsrc=)[^>]*>/gi) || [];
  if (inlineScripts.length) fail(`${p} still has ${inlineScripts.length} inline <script> tag(s)`);
  const inlineHandlers = html.match(inlineHandlerRe) || [];
  if (inlineHandlers.length) fail(`${p} still has inline event handler(s): ${inlineHandlers.join(", ")}`);
}
console.log(`strict CSP html ok: ${pages.join(", ")}`);

// 3. Verify zero inline on*= handlers inside our JS template strings too
const srcJsFiles = (await readdir(join(root, "server/app/static"))).filter((f) => f.endsWith(".js") && f !== "jsqr.min.js");
for (const f of srcJsFiles) {
  const txt = await readFile(join(root, "server/app/static", f), "utf8");
  const hits = txt.match(inlineHandlerRe) || [];
  if (hits.length) fail(`server/app/static/${f} contains inline event handler(s): ${hits.join(", ")}`);
}
console.log(`strict CSP js templates ok: ${srcJsFiles.length} files`);

// 4. Verify vercel.json has NO 'unsafe-inline' in script-src and allows WSS Realtime + SW scope
const vj = JSON.parse(await readFile(join(root, "vercel.json"), "utf8"));
const csp = (vj.headers.flatMap((h) => h.headers).find((x) => x.key === "Content-Security-Policy") || {}).value || "";
const scriptSrc = (csp.match(/script-src[^;]+/) || [""])[0];
if (!scriptSrc || scriptSrc.includes("unsafe-inline")) fail(`script-src is unsafe: ${scriptSrc}`);
if (!csp.includes("wss://nnnsffafzfjgmzjimzul.supabase.co")) fail("CSP connect-src missing Realtime WSS origin");
const swAllowed = vj.headers.flatMap((h) => h.headers).some((x) => x.key === "Service-Worker-Allowed" && x.value === "/");
if (!swAllowed) fail("vercel.json missing Service-Worker-Allowed: / header");
console.log(`strict CSP & SW header ok: ${scriptSrc}`);

// 5. Verify all /static/<file> references in HTML exist in dist/static/ (ignore hashed refs already generated)
for (const p of pages) {
  const html = await readFile(join(root, "dist", p), "utf8");
  const refs = new Set([...html.matchAll(/["'(]\/static\/([a-zA-Z0-9_.-]+)/g)].map((m) => m[1]));
  for (const r of refs) {
    if (!existsSync(join(root, "dist/static", r))) fail(`${p} references missing /static/${r}`);
  }
}
console.log("dist static asset integrity ok");

// 6. Verify Edge Function security & DRY hygiene
const fnRoot = join(root, "supabase/functions");
const fnDirs = (await readdir(fnRoot, { withFileTypes: true }))
  .filter((d) => d.isDirectory() && d.name !== "_shared")
  .map((d) => d.name);
for (const fn of fnDirs) {
  const code = await readFile(join(fnRoot, fn, "index.ts"), "utf8");
  if (/Access-Control-Allow-Origin['"]?\s*[:=]\s*['"]\*/.test(code)) fail(`${fn} uses wildcard CORS '*'`);
  if (/\blet\s+CORS\b/.test(code)) fail(`${fn} uses race-prone mutable global 'let CORS'`);
  if (/const\s+(b64uDec|rBody|tsEq|parsePosInt)\s*=/.test(code)) fail(`${fn} redefines helper from _shared/http.ts`);
  if (!code.includes("../_shared/cors.ts")) fail(`${fn} does not import _shared/cors.ts`);
}
console.log(`edge function hygiene ok: ${fnDirs.join(", ")}`);

// 7. Security & A11y link/image hygiene across static HTML & JS
for (const dir of ["server/app/static"]) {
  const files = (await readdir(join(root, dir))).filter((f) => /\.(html|js)$/i.test(f) && f !== "jsqr.min.js");
  for (const f of files) {
    const txt = await readFile(join(root, dir, f), "utf8");
    const lines = txt.split(/\r?\n/);
    lines.forEach((ln, idx) => {
      if (/^\s*(\/\/|\*|\/\*)/.test(ln)) return;
      if (/target=["']_blank["']/.test(ln) && !/noopener/.test(ln)) {
        fail(`${dir}/${f}:${idx + 1} has target="_blank" without rel="noopener"`);
      }
      if (/<img\b[^>]*>/.test(ln) && !/\balt=/.test(ln)) {
        fail(`${dir}/${f}:${idx + 1} has <img> missing alt attribute`);
      }
    });
  }
}
console.log("a11y/link hygiene ok: target=_blank & img[alt]");

// 8. Secret pattern scan across tracked source folders
const secretRe = /(krm_[a-zA-Z0-9]{20,}|5jMW7c[a-zA-Z0-9]+|ZCthRx[a-zA-Z0-9]+|477e05fd[a-f0-9]+|ghp_[a-zA-Z0-9]{20,}|github_pat_[a-zA-Z0-9_]{20,})/;
for (const dir of ["server/app/static", "supabase/functions", "supabase/migrations", "tools", ".github"]) {
  const entries = await readdir(join(root, dir), { recursive: true });
  for (const e of entries) {
    if (!/\.(js|ts|mjs|html|json|sql|yml|yaml)$/i.test(e)) continue;
    const txt = await readFile(join(root, dir, e), "utf8");
    if (secretRe.test(txt)) fail(`potential secret token found in ${dir}/${e}`);
  }
}
console.log("secret scan ok: 0 hits");
