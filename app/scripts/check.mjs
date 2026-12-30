// すべての .js と .mjs の文法を確かめる（npm run check）。
import { execFileSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
const root = join(dirname(fileURLToPath(import.meta.url)), ".."), files = [];
for (const dir of ["src", "public/js", "scripts", "test"]) (function walk(d) { for (const e of readdirSync(d, { withFileTypes: true })) { const f = join(d, e.name); if (e.isDirectory()) walk(f); else if (/\.m?js$/.test(e.name)) files.push(f); } })(join(root, dir));
for (const f of files) execFileSync(process.execPath, ["--check", f], { stdio: "inherit" });
console.log(`${files.length} files ok`);
