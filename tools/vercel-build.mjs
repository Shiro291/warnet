// Vercel build: copies the single-file dashboard and bakes in the optional
// WARNET_API_BASE default (the server address can still be changed at runtime
// on the sign-in page, so this is only a convenience).
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const source = new URL("../server/app/static/index.html", import.meta.url);
const outDir = new URL("../dist/", import.meta.url);
const outFile = new URL("../dist/index.html", import.meta.url);
const marker = 'const BUILD_API_BASE = "";';

const DEFAULT_SUPABASE_API = "https://dgmltfhweiisxadmvhpm.supabase.co/functions/v1/portal-api";
const base = (process.env.WARNET_API_BASE || DEFAULT_SUPABASE_API).replace(/\/+$/, "");
let html = await readFile(source, "utf8");
if (!html.includes(marker)) {
  throw new Error(`BUILD_API_BASE marker not found in ${fileURLToPath(source)}`);
}
html = html.replace(marker, `const BUILD_API_BASE = ${JSON.stringify(base)};`);
html = html.replace("</head>", `<!-- built for Vercel; API default: ${base || "same origin"} -->\n</head>`);

await mkdir(outDir, { recursive: true });
await mkdir(new URL("../dist/static/", import.meta.url), { recursive: true });
await writeFile(outFile, html);
let pubHtml = await readFile(new URL("../server/app/static/public.html", import.meta.url), "utf8");
if (pubHtml.includes(marker)) {
  pubHtml = pubHtml.replace(marker, `const BUILD_API_BASE = ${JSON.stringify(base)};`);
}
await writeFile(new URL("../dist/public.html", import.meta.url), pubHtml);
for (const page of ["tv.html", "play.html", "invoice.html"]) {
  let pgHtml = await readFile(new URL(`../server/app/static/${page}`, import.meta.url), "utf8");
  if (pgHtml.includes(marker)) {
    pgHtml = pgHtml.replace(marker, `const BUILD_API_BASE = ${JSON.stringify(base)};`);
  }
  await writeFile(new URL(`../dist/${page}`, import.meta.url), pgHtml);
}
for (const asset of ["ui_modal.js", "thermal_receipt.js", "warnet_ext.js", "help_tour.js", "shift_pdf.js", "jsqr.min.js", "logo.png", "logo.jpg", "favicon.png", "qris.jpg", "tv-bg.jpg"]) {
  await copyFile(
    new URL(`../server/app/static/${asset}`, import.meta.url),
    new URL(`../dist/static/${asset}`, import.meta.url),
  );
}
console.log(`dashboard built -> ${fileURLToPath(outDir)}index.html (API default: ${base || "same origin"})`);
