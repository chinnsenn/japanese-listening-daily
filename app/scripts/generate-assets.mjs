// Regenerate src/assets.generated.js from public/.
// The deployed Worker has no ASSETS binding; it serves these embedded copies
// as a fallback (see src/index.js). Run after editing anything in public/:
//   node scripts/generate-assets.mjs
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const files = [
  ["/", "public/index.html", "text/html; charset=utf-8"],
  ["/index.html", "public/index.html", "text/html; charset=utf-8"],
  ["/styles.css", "public/styles.css", "text/css; charset=utf-8"],
  ["/app.js", "public/app.js", "text/javascript; charset=utf-8"],
  ["/manifest.webmanifest", "public/manifest.webmanifest", "application/manifest+json"],
  ["/ai-providers.json", "public/ai-providers.json", "application/json; charset=utf-8"],
  ["/icon.svg", "public/icon.svg", "image/svg+xml"],
];
const entries = files.map(([route, file, contentType]) => {
  const body = readFileSync(join(root, file), "utf8");
  return `  ${JSON.stringify(route)}: { contentType: ${JSON.stringify(contentType)}, body: ${JSON.stringify(body)} },`;
});
// PNG icons are embedded base64 (snapshot pushes are UTF-8 only).
const prevAssets = existsSync(join(root, "src/assets.generated.js"))
  ? readFileSync(join(root, "src/assets.generated.js"), "utf8") : "";
for (const name of ["icon-192.png", "icon-512.png", "icon-maskable-512.png", "apple-touch-icon.png"]) {
  const file = join(root, "public", name);
  // In CI the PNGs may be absent (UTF-8-only snapshot); reuse committed base64.
  const b64 = existsSync(file) ? readFileSync(file).toString("base64")
    : (prevAssets.match(new RegExp(`"/${name}": \\{[^}]*bodyBase64: "([^"]+)"`)) || [])[1];
  if (!b64) continue;
  entries.push(`  ${JSON.stringify("/" + name)}: { contentType: "image/png", bodyBase64: ${JSON.stringify(b64)} },`);
}
const out = [
  "// Generated from public/ by scripts/generate-assets.mjs. Do not edit by hand.",
  "export const ASSETS_MAP = {",
  ...entries,
  "};",
  "",
].join("\n");
writeFileSync(join(root, "src/assets.generated.js"), out);
// The Worker needs the provider config too (to bind each server-side API key
// to the exact baseUrl declared here), so mirror it as a JS module.
const aiConfig = JSON.parse(readFileSync(join(root, "public/ai-providers.json"), "utf8"));
writeFileSync(join(root, "src/ai-providers.generated.js"),
  "// Generated from public/ai-providers.json by scripts/generate-assets.mjs. Do not edit by hand.\n" +
  `export const AI_PROVIDERS = ${JSON.stringify(aiConfig)};\n`);
console.log(`assets.generated.js written (${out.length} bytes)`);
