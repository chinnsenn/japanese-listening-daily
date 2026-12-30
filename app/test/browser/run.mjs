// すべての試験を、パソコンとスマホの大きさで動かす。 node test/browser/run.mjs [名前の一部] [--pc|--phone]
import { launch, serve, person, open, ctl } from "./lib.mjs";
import { stories } from "./stories.mjs";
const pr29 = await import("./lessons.mjs").then((m) => m.lessons, () => ({})), args = process.argv.slice(2), want = args.find((a) => !a.startsWith("--")) || "", sizes = args.includes("--pc") ? [false] : args.includes("--phone") ? [true] : [false, true];
const [part, of] = (process.env.SHARD || "1/1").split("/").map(Number); let at = 0; // SHARD=1/3 のように分けて、同時に動かせる（PORT も変える）
const s = await serve(), b = await launch(); let bad = 0, n = 0;
try { for (const phone of sizes) for (const [name, run] of Object.entries({ ...stories, ...pr29 })) {
  if (!name.includes(want) || at++ % of !== part - 1) continue; await ctl({ reset: 1 }); const c = await person(b, { phone, ...(run.with || {}) }), fails = [], ok = (v, what) => { n++; if (!v) fails.push(what); }; let p = null;
  try { p = await open(c); await run({ b, c, p, phone, ok, person, open }); if (p.errs.length) fails.push(`画面のエラー：${p.errs.join(" / ")}`); } catch (e) { fails.push(String(e.message).split("\n").slice(0, 3).join(" ")); }
  if (fails.length) { bad++; await p?.screenshot({ path: `/tmp/fail-${bad}.png` }).catch(() => {}); } console.log(`${fails.length ? "NG" : "ok"} ${phone ? "スマホ" : "PC"} ${name}${fails.length ? `\n     ${fails.join("\n     ")}` : ""}`); await c.close();
} } finally { await b.close(); s.kill(); }
console.log(`${n}項目、だめだった試験 ${bad}`); process.exit(bad ? 1 : 0);
