// index.html に、画面で使うモジュールの一覧（modulepreload）を書く。ファイルを足したら実行する。
//   node scripts/preload.mjs          … 書き直す
//   node scripts/preload.mjs --check  … 古ければ失敗する（npm run check で使う）
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join, posix } from "node:path";
import { fileURLToPath } from "node:url";
const pub = join(dirname(fileURLToPath(import.meta.url)), "../public"), page = join(pub, "index.html"), seen = new Set();
(function walk(path) { if (seen.has(path)) return; seen.add(path); const src = readFileSync(join(pub, path), "utf8"); for (const m of src.matchAll(/(?:from|import)\s*"(\.[^"]+)"/g)) walk(posix.join(posix.dirname(path), m[1])); })("/js/app.js");
const tags = [...seen].filter((p) => p !== "/js/app.js").sort().map((p) => `<link rel="modulepreload" href="${p}">`).join("\n"), html = readFileSync(page, "utf8");
const next = html.replace(/(<!-- modules:start[^>]*-->\n)[\s\S]*?(<!-- modules:end -->)/, `$1${tags}\n$2`);
if (process.argv.includes("--check")) { if (next !== html) { console.error("index.html の modulepreload が古いです。node scripts/preload.mjs を実行してください。"); process.exit(1); } } else if (next !== html) writeFileSync(page, next);
console.log(`${seen.size} modules`);
