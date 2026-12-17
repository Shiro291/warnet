// Vercel build: copies the single-file dashboard and bakes in the optional
// WARNET_API_BASE default (the server address can still be changed at runtime
// on the sign-in page, so this is only a convenience).
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const source = new URL("../server/app/static/index.html", import.meta.url);
const outDir = new URL("../dist/", import.meta.url);
const outFile = new URL("../dist/index.html", import.meta.url);
const marker = 'const BUILD_API_BASE = "";';

const base = (process.env.WARNET_API_BASE || "").replace(/\/+$/, "");
let html = await readFile(source, "utf8");
if (!html.includes(marker)) {
  throw new Error(`BUILD_API_BASE marker not found in ${fileURLToPath(source)}`);
}
html = html.replace(marker, `const BUILD_API_BASE = ${JSON.stringify(base)};`);
html = html.replace("</head>", `<!-- built for Vercel; API default: ${base || "same origin"} -->\n</head>`);

await mkdir(outDir, { recursive: true });
await writeFile(outFile, html);
console.log(`dashboard built -> ${fileURLToPath(outDir)}index.html (API default: ${base || "same origin"})`);
