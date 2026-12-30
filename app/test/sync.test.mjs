// 端末側の保存。2台の端末と本物のサーバーで、文が消えないことを確かめる。
import test from "node:test";
import assert from "node:assert/strict";
import { createSync, createOutbox } from "../public/js/core/sync.js";
import { env, seed, call } from "./helpers.mjs";
const D = "2026-12-30", A = "a@example.com";
const storage = () => { const m = new Map(); return { get length() { return m.size; }, key: (i) => [...m.keys()][i], getItem: (k) => m.get(k) ?? null, setItem: (k, v) => { m.set(k, String(v)); }, removeItem: (k) => { m.delete(k); }, _m: m }; };
const row = (text) => ({ text, mode: "type", sec: 0 });
function device(e, dev, { store = storage(), email = A } = {}) {
  const x = { store, online: true, busy: null, states: [], hook: null };
  const send = async (date, body) => { if (!x.online) return { ok: false, status: 0 }; const r = await call(e, `/api/day/${date}`, { method: "PUT", body, email }); await x.hook?.(); return { ok: r.status === 200, status: r.status, data: r.data }; };
  x.sync = createSync({ store, send, dev, busy: (n) => n === x.busy, onState: (s) => x.states.push(s), timer: () => null, untimer: () => {} });
  if (email) x.sync.login(email);
  x.pull = async () => x.sync.load(D, (await call(e, `/api/episodes/${D}`, { email })).data.fields);
  x.text = (n = "row-1") => x.sync.get(D)[n]?.v.text; x.write = (t, n = "row-1") => x.sync.set(D, n, row(t));
  return x;
}
const start = async () => { const e = env(); await seed(e); return e; };
const later = () => new Promise((r) => setTimeout(r, 4));

test("書いて送ると、別の端末で続きが読める。端末には残さない", async () => {
  const e = await start(), pc = device(e, "PC"), ph = device(e, "スマホ");
  pc.write("朝4時に起きました"); assert.equal(pc.store.length, 1); await pc.sync.flush();
  assert.equal(pc.store.length, 0); assert.equal(pc.states.at(-1), "saved");
  await ph.pull(); assert.equal(ph.text(), "朝4時に起きました");
});
test("ネットが切れても残り、開き直しても残り、つながったら送る", async () => {
  const e = await start(), a = device(e, "PC"); a.online = false; a.write("切れている間の文"); assert.equal(await a.sync.flush(), false); assert.equal(a.states.at(-1), "local");
  const b = device(e, "PC", { store: a.store }); await b.pull(); assert.equal(b.text(), "切れている間の文"); // 再読み込み
  await b.sync.flush(); const c = device(e, "スマホ"); await c.pull(); assert.equal(c.text(), "切れている間の文");
});
test("古い下書きは、別の端末の新しい記録を消さない。食い違いは両方残る", async () => {
  const e = await start(), ph = device(e, "スマホ"), pc = device(e, "PC");
  ph.write("最初の文です"); await ph.sync.flush(); await pc.pull();
  ph.online = false; ph.write("スマホの古い下書き"); await later(); pc.write("PCで書いた新しい文"); await pc.sync.flush();
  ph.online = true; await ph.sync.flush();
  assert.equal(ph.text(), "PCで書いた新しい文"); assert.equal(ph.sync.get(D)["row-1"].other.v.text, "スマホの古い下書き");
  await pc.pull(); assert.equal(pc.text(), "PCで書いた新しい文");
  // こちらを使う
  const o = ph.sync.get(D)["row-1"].other; ph.sync.set(D, "row-1", o.v, { drop: true }); await ph.sync.flush(); await pc.pull();
  assert.equal(pc.text(), "スマホの古い下書き"); assert.equal(pc.sync.get(D)["row-1"].other, null);
});
test("書いている欄は、ほかの端末の文で置き換わらない。離れた時に入る", async () => {
  const e = await start(), pc = device(e, "PC"), ph = device(e, "スマホ"); pc.write("元の文です"); await pc.sync.flush(); await ph.pull();
  pc.busy = "row-1"; ph.write("スマホで直した文"); await ph.sync.flush(); await pc.pull(); assert.equal(pc.text(), "元の文です");
  pc.busy = null; pc.sync.release(D, "row-1"); assert.equal(pc.text(), "スマホで直した文");
});
test("送っている間に書き足した字も消えない", async () => {
  const e = await start(), pc = device(e, "PC"); pc.write("朝4時"); pc.hook = () => { pc.hook = null; pc.write("朝4時に起きました"); };
  await pc.sync.flush(); assert.equal(pc.text(), "朝4時に起きました"); await pc.sync.flush();
  const ph = device(e, "スマホ"); await ph.pull(); assert.equal(ph.text(), "朝4時に起きました"); assert.equal(ph.sync.get(D)["row-1"].other, null);
});
test("送っている間に書き足し、しかも別の端末が先に書いていた時は、両方残る", async () => {
  const e = await start(), pc = device(e, "PC"), ph = device(e, "スマホ"); pc.write("1"); await pc.sync.flush(); await ph.pull(); await later();
  pc.online = false; pc.write("PCの古い文"); await later(); ph.write("スマホの新しい文"); await ph.sync.flush(); pc.online = true; await later();
  pc.hook = () => { pc.hook = null; pc.write("PCの古い文に書き足した"); }; await pc.sync.flush(); await pc.sync.flush();
  const f = pc.sync.get(D)["row-1"]; assert.equal(f.v.text, "PCの古い文に書き足した"); assert.equal(f.other.v.text, "スマホの新しい文");
});
test("ログイン前に書いたものは、ログインした人の記録に入る", async () => {
  const e = await start(), s = storage(), g = device(e, "PC", { store: s, email: null }); g.write("ログイン前の文"); assert.equal(g.states.at(-1), "guest"); assert.equal(await g.sync.flush(), false);
  const a = device(e, "PC", { store: s }); await a.sync.flush(); await a.pull(); assert.equal(a.text(), "ログイン前の文"); assert.equal(s.length, 0);
});
test("2つのタブ：片方の書きかけを、もう片方が消さない", async () => {
  const e = await start(), s = storage(), a = device(e, "PC", { store: s }), b = device(e, "PC", { store: s }); await a.pull(); await b.pull(); a.online = b.online = false;
  a.write("一つ目", "row-0"); b.write("二つ目", "row-1"); b.sync.heard(`jld2:${A}:${D}`); a.sync.heard(`jld2:${A}:${D}`);
  const c = device(e, "PC", { store: s }); await c.pull(); assert.equal(c.text("row-0"), "一つ目"); assert.equal(c.text("row-1"), "二つ目"); assert.equal(a.text("row-1"), "二つ目");
});
test("待たせている記録は順番に送り、だめな物で止まらない", async () => {
  const s = storage(), log = []; let up = false; const o = createOutbox({ store: s, send: async (j) => { if (!up) return { ok: false, status: 0 }; log.push(j.path); return j.path === "/bad" ? { ok: false, status: 404 } : { ok: true, status: 200 }; } });
  await o.add("/a", "POST", {}); await o.add("/bad", "POST", {}); await o.add("/b", "POST", {}); assert.equal(o.size, 3); up = true; await o.flush(); assert.deepEqual(log, ["/a", "/bad", "/b"]); assert.equal(o.size, 0);
});
