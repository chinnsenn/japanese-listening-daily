// Regenerate src/assets.generated.js from public/.
// The deployed Worker has no ASSETS binding; it serves these embedded copies
// as a fallback (see src/index.js). Run after editing anything in public/:
//   node scripts/generate-assets.mjs
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const files = [
  ["/", "public/index.html", "text/html; charset=utf-8"],
  ["/index.html", "public/index.html", "text/html; charset=utf-8"],
  ["/styles.css", "public/styles.css", "text/css; charset=utf-8"],
  ["/app.js", "public/app.js", "text/javascript; charset=utf-8"],
];
const entries = files.map(([route, file, contentType]) => {
  const body = readFileSync(join(root, file), "utf8");
  return `  ${JSON.stringify(route)}: { contentType: ${JSON.stringify(contentType)}, body: ${JSON.stringify(body)} },`;
});
const out = [
  "// Generated from public/ by scripts/generate-assets.mjs. Do not edit by hand.",
  "export const ASSETS_MAP = {",
  ...entries,
  "};",
  "",
].join("\n");
writeFileSync(join(root, "src/assets.generated.js"), out);
console.log(`assets.generated.js written (${out.length} bytes)`);
