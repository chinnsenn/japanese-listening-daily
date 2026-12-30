// 本物の SQLite（schema.sql）で Worker を動かす。SQL の書き間違いもここで分かる。
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import worker from "../src/index.js";
export { worker };
const schema = readFileSync(new URL("../schema.sql", import.meta.url), "utf8");
const norm = (a) => a.map((v) => v === undefined ? null : typeof v === "boolean" ? Number(v) : v);
export function makeDb() {
  const db = new DatabaseSync(":memory:"); db.exec(schema);
  const DB = { _db: db, prepare(sql) {
    let args = [];
    const st = { bind(...a) { args = norm(a); return st; },
      async first() { return db.prepare(sql).get(...args) ?? null; },
      async all() { return { results: db.prepare(sql).all(...args) }; },
      async run() { const r = db.prepare(sql).run(...args); return { meta: { last_row_id: Number(r.lastInsertRowid), changes: Number(r.changes) } }; } };
    return st;
  }, async batch(list) { db.exec("BEGIN"); try { const out = []; for (const s of list) out.push(await s.run()); db.exec("COMMIT"); return out; } catch (e) { db.exec("ROLLBACK"); throw e; } } };
  return DB;
}
export function makeR2() {
  const store = new Map();
  return {
    async put(key, buf, opts = {}) { store.set(key, { body: buf, size: buf.byteLength ?? buf.length, httpMetadata: opts.httpMetadata || {}, customMetadata: opts.customMetadata || {} }); },
    async get(key) { return store.get(key) || null; },
    async head(key) { return store.get(key) || null; },
    async delete(key) { store.delete(key); },
    async list({ prefix = "" } = {}) { return { objects: [...store.entries()].filter(([k]) => k.startsWith(prefix)).map(([key, v]) => ({ key, size: v.size, customMetadata: v.customMetadata, httpMetadata: v.httpMetadata })), truncated: false }; },
    _store: store,
  };
}
export const env = (extra = {}) => ({ DB: makeDb(), RECORDINGS: makeR2(), APP_PASSWORD: "test-password", SESSION_SECRET: "test-secret", ADMIN_TOKEN: "test-admin",
  ASSETS: { fetch: async () => new Response("<html>app</html>") }, ...extra });
export const req = (path, options = {}) => new Request(`https://listening.example${path}`, options);
export const jsonReq = (path, method, body, headers = {}) => req(path, { method, headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
export const as = (email) => ({ "cf-access-authenticated-user-email": email });
// 画面と同じ形の1回分。原文は testing 用に作った文だけ。
export const episode = (over = {}) => ({
  date: "2026-12-30", issueNo: 14, channel: "Test Channel", title: "冬に咲く桜", youtubeUrl: "https://www.youtube.com/watch?v=abcdefghijk", videoId: "abcdefghijk",
  segmentStartSec: 10, segmentEndSec: 110, segmentLabel: "0:10–1:50",
  transcriptLines: [{ t: 12, text: "今日はいい天気です。" }, { t: 25, text: "群馬県の藤岡市というところに来ています。" }, { t: 45, text: "写真を撮るために、朝4時に起きました。" }, { t: 65, text: "あんまり咲いてないんですけど。" }, { t: 85, text: "三分咲きぐらいですね。" }],
  questions: [0, 1, 2, 3].map((i) => ({ question: `問題${i + 1}`, options: ["あ", "い", "う"], answer: i % 3, explanation: "中文讲解" })),
  expressions: [{ text: "○○というところに来ています。", meaning: "来到叫……的地方", original: "群馬県の藤岡市というところに来ています。", examples: ["例1"] }, { text: "あんまり○○てないんですけど。", meaning: "不太", original: "あんまり咲いてないんですけど。", examples: ["例2"] }],
  retellText: "参考の文です。", applyText: "", whyText: "", studyNotes: { patterns: [], expressions: [], vocab: [] },
  focusCards: [1, 2, 3].map((i) => ({ title: `カード${i}`, hint: "ヒント", zh: "提示" })),
  retellCheckpoints: [{ t: 40, jp: "場所を一文で言ってください。", zh: "说地点" }, { t: 62, jp: "理由を言ってください。", zh: "说理由" }, { t: 95, jp: "花の様子を言ってください。", zh: "说花的情况" }],
  stepPrompts: { retell: [{ jp: "どこですか。", zh: "哪里" }], apply: { jp: "自分のこと", zh: "自己" }, frameTasks: ["作ってください。", "作ってください。"], frameQuestions: [{ jp: "どこに来ていますか。", zh: "在哪" }, { jp: "忙しいですか。", zh: "忙吗" }], shadow: [{ text: "あんまり咲いてないんですけど。", note: "", t: 65, next: 72 }, { text: "三分咲きぐらいですね。", note: "", t: 85, next: 92 }] },
  extraSegments: [{ startSec: 110, endSec: 175, label: "続きの話です" }], ...over });
export const seed = (e, over) => worker.fetch(jsonReq("/api/admin/episodes", "POST", episode(over), { authorization: "Bearer test-admin" }), e);
export const call = async (e, path, { method = "GET", body, email, headers = {} } = {}) => { const r = await worker.fetch(method === "GET" ? req(path, { headers: { ...(email ? as(email) : {}), ...headers } }) : jsonReq(path, method, body ?? {}, { ...(email ? as(email) : {}), ...headers }), e); const type = r.headers.get("content-type") || ""; return { status: r.status, headers: r.headers, data: type.includes("json") ? await r.json() : await r.text() }; };
