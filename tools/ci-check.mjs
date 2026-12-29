// ArenaOS automated build, CSP, JS syntax, and secret-hygiene verification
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
const pages = (await readdir(join(root, "dist"))).filter((f) => f.endsWith(".html"));
for (const p of pages) {
  const html = await readFile(join(root, "dist", p), "utf8");
  const inlineScripts = html.match(/<script(?![^>]*\bsrc=)[^>]*>/gi) || [];
  if (inlineScripts.length) fail(`${p} still has ${inlineScripts.length} inline <script> tag(s)`);
  const inlineHandlers = html.match(/\bon(click|change|error|input|submit|keydown)=/gi) || [];
  if (inlineHandlers.length) fail(`${p} still has inline event handler(s): ${inlineHandlers.join(", ")}`);
}
console.log(`strict CSP html ok: ${pages.join(", ")}`);

// 3. Verify vercel.json has NO 'unsafe-inline' in script-src and allows WSS Realtime
const vj = JSON.parse(await readFile(join(root, "vercel.json"), "utf8"));
const csp = (vj.headers.flatMap((h) => h.headers).find((x) => x.key === "Content-Security-Policy") || {}).value || "";
const scriptSrc = (csp.match(/script-src[^;]+/) || [""])[0];
if (!scriptSrc || scriptSrc.includes("unsafe-inline")) fail(`script-src is unsafe: ${scriptSrc}`);
if (!csp.includes("wss://dgmltfhweiisxadmvhpm.supabase.co")) fail("CSP connect-src missing Realtime WSS origin");
console.log(`strict CSP header ok: ${scriptSrc}`);

// 4. Secret pattern scan across tracked source folders
const secretRe = /(krm_[a-zA-Z0-9]{20,}|5jMW7c[a-zA-Z0-9]+|ZCthRx[a-zA-Z0-9]+|477e05fd[a-f0-9]+|ghp_[a-zA-Z0-9]{20,}|github_pat_[a-zA-Z0-9_]{20,})/;
for (const dir of ["server/app/static", "supabase/functions", "tools"]) {
  const entries = await readdir(join(root, dir), { recursive: true });
  for (const e of entries) {
    if (!/\.(js|ts|mjs|html|json|sql)$/i.test(e)) continue;
    const txt = await readFile(join(root, dir, e), "utf8");
    if (secretRe.test(txt)) fail(`potential secret token found in ${dir}/${e}`);
  }
}
console.log("secret scan ok: 0 hits");
