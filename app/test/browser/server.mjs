// ブラウザの試験で使うサーバー。本物の Worker（src/index.js）を、本物の SQLite と一緒に動かす。
// 使い方： node test/browser/server.mjs [port]
//   だれで見るか：cookie の as=メール（無ければログインしていない人）
//   /__ctl?reset=1 記録を消す  fail=1 書き込みを失敗させる  delay=ms  ai=<JSON> AIの返事  sql=... 中を見る
import http from "node:http";
import { readFileSync, existsSync, statSync } from "node:fs";
import { join, extname, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { worker, makeDb, makeR2 } from "../helpers.mjs";
const pub = join(dirname(fileURLToPath(import.meta.url)), "../../public"), jst = (n = 0) => new Date(Date.now() + 9 * 3600e3 + n * 86400e3).toISOString().slice(0, 10);
const OWNER = "owner@example.com", env = { DB: makeDb(), RECORDINGS: makeR2(), OWNER_EMAIL: OWNER, ADMIN_TOKEN: "t", SESSION_SECRET: "s", AI_BASE_URL: "https://ai.example/v1", AI_API_KEY: "never-in-the-browser", AI_MODELS: "model-a,model-b", ASSETS: { fetch: async () => new Response("x", { status: 404 }) } };
// 作った話（原文は試験のために書いたもの）
const LINES = ["おはようございます。今日は少し寒いですね。", "今、山口県の岩国市というところに来ています。", "ここは大きい橋で有名なんです。", "橋の写真を撮るために、朝5時に家を出ました。", "駅から歩いて20分ぐらいかかります。", "あんまり人がいないんですけど、朝は静かでいいですね。", "お店はまだ開いていません。", "7時になったら、近くの店で朝ご飯を食べようと思います。", "この町の名物は、レンコンという野菜です。", "レンコンってのは、穴がたくさんある野菜なんですけど。", "食べると、シャキシャキします。", "今日は一日、この町を歩いてみます。"];
const T0 = 20, STEP = 8, line = (i) => ({ t: T0 + 1 + i * STEP, text: LINES[i] });
export const makeEpisode = (date, no, over = {}) => ({ date, issueNo: no, channel: "にほんごの朝", title: `#${100 + no} ${["橋の町を歩く", "雨の日の過ごし方", "新しい仕事の話", "朝ご飯は何を食べますか", "古い時計を直す"][no % 5]}！ / にほんごの朝`, youtubeUrl: `https://www.youtube.com/watch?v=video${String(no).padStart(6, "0")}`, videoId: `video${String(no).padStart(6, "0")}`,
  segmentStartSec: T0, segmentEndSec: T0 + 96, segmentLabel: "0:20–1:56", transcriptUrl: "https://example.com/notes", transcriptLocator: "はじめの部分", transcriptLines: [{ t: 5, text: "番組が始まります。" }, ...LINES.map((_, i) => line(i)), { t: 118, text: "橋の話はここまでです。" }, { t: 130, text: "次は、お店の話をします。" }],
  questions: [{ question: "話す人は、どこに来ていますか。", options: ["岩国市というところ", "東京の公園", "友達の家"], answer: 0, explanation: "「〜というところ」用来介绍地名。" }, { question: "なぜ朝5時に家を出ましたか。", options: ["仕事があるから", "橋の写真を撮るため", "朝ご飯を食べるため"], answer: 1, explanation: "「〜ために」表示目的。" }, { question: "朝の町はどうですか。", options: ["人が多い", "店が全部開いている", "人があまりいない"], answer: 2, explanation: "「あんまり〜ない」表示不太……。" }, { question: "レンコンは何ですか。", options: ["野菜", "店の名前", "橋の名前"], answer: 0, explanation: "「〜ってのは」用来解释词语。" }],
  expressions: [{ text: "○○というところに来ています。", reading: "", meaning: "来到叫……的地方", original: LINES[1], examples: ["今日は、浅草というところに来ています。", "箱根というところに来ています。"] }, { text: "あんまり○○ないんですけど、○○。", reading: "", meaning: "不太……，不过……", original: LINES[5], examples: ["あんまり時間がないんですけど、行ってみます。"] }, { text: "○○ってのは、○○なんですけど。", reading: "", meaning: "所谓……，就是……", original: LINES[9], examples: ["品出しってのは、商品を棚に出すことなんですけど。"] }],
  retellText: "話す人は岩国市というところに来ています。橋の写真を撮るために、朝5時に家を出ました。朝はあんまり人がいなくて静かです。", applyText: "私は週末に、鎌倉というところに行きました。", whyText: "选这一期，是因为语速适中，介绍地方的说法很多。",
  studyNotes: { patterns: [{ level: "N3", pattern: "〜ために", connection: "動詞の普通形＋ために", meaning: "为了……", examples: ["写真を撮るために、早く起きました。"] }], expressions: [{ text: "名物", reading: "めいぶつ", meaning: "有名的特产", example: "この町の名物はお茶です。" }], vocab: [{ level: "N3", text: "静か", reading: "しずか", meaning: "安静" }] },
  focusCards: [{ title: "「というところ」", hint: "場所の名前を聞いてください。", zh: "他到了什么地方" }, { title: "「ために」", hint: "何のために早く起きましたか。", zh: "为了什么早起" }, { title: "「あんまり」", hint: "朝の町は、どうですか。", zh: "早上的小镇怎么样" }],
  retellCheckpoints: [{ t: 44, jp: "どこに来ているか、一文で言ってください。", zh: "用一句话说他来到哪里" }, { t: 76, jp: "何のために早く起きたか、一文で言ってください。", zh: "用一句话说为什么早起" }, { t: 108, jp: "町の名物を、一文で言ってください。", zh: "用一句话说当地特产" }],
  stepPrompts: { retell: [{ jp: "どこに来ていますか。何で有名ですか。", zh: "来到哪里，因什么出名" }, { jp: "なぜ早く起きましたか。", zh: "为什么早起" }], apply: { jp: "あなたの町について言ってください。", zh: "说说你住的地方" }, frameTasks: ["「○○というところ」で、行きたい場所を言ってください。", "「あんまり〜ないんですけど」で、今日のことを言ってください。", "「○○ってのは」で、言葉を説明してください。"], frameQuestions: [{ jp: "今、どこに住んでいますか。", zh: "你现在住在哪里" }, { jp: "忙しいですか。", zh: "你忙吗" }, { jp: "あなたの国の名物は何ですか。", zh: "你家乡的特产是什么" }], shadow: [{ text: LINES[5], note: "「あんまり〜ない」の言い方です。" }, { text: LINES[3], note: "目的を言う文です。" }] },
  sentenceParse: [
    { chunks: [{ text: "今、", role: "mod" }, { text: "山口県の岩国市というところに", role: "obj" }, { text: "来ています", role: "pred" }, { text: "。", role: "mod" }],
      skeleton: "（私は）→ 来ています", mods: ["今：いつの話か"], pattern: "○○というところに来ています", cue: "「というところ」のあとに、場所の説明が来ます", zh: "现在来到山口县岩国市这个地方" },
    { chunks: [{ text: "ここは", role: "subj" }, { text: "大きい橋で", role: "mod" }, { text: "有名なんです", role: "pred" }, { text: "。", role: "mod" }],
      skeleton: "ここは → 有名なんです", mods: ["大きい橋で：有名な理由"], pattern: "○○は△△で有名なんです", cue: "「は」のあとが、その場所の説明です", zh: "这里以一座大桥出名" },
    { chunks: [{ text: "でも、", role: "conn" }, { text: "朝は", role: "subj" }, { text: "人が", role: "subj" }, { text: "あんまりいないんですけど", role: "pred" }, { text: "。", role: "mod" }],
      skeleton: "人が → いない", mods: ["でも：前の話と逆の向き"], pattern: "あんまり○○ないんですけど", cue: "「あんまり」が来たら、否定が来ます", zh: "不过早上人不太多" }],
  extraSegments: [{ startSec: 117, endSec: 180, label: "お店の話", retellCheckpoints: [{ t: 140, jp: "店の話を一文で言ってください。", zh: "用一句话说店的事" }, { t: 165, jp: "最後の話を一文で言ってください。", zh: "用一句话说最后的事" }], focusCards: [{ title: "「営業」", hint: "何時からですか。", zh: "几点开始" }, { title: "「おすすめ」", hint: "何ですか。", zh: "推荐什么" }, { title: "「予約」", hint: "必要ですか。", zh: "要不要预约" }] }], ...over });
const post = (p, b) => worker.fetch(new Request(`http://x${p}`, { method: "POST", headers: { authorization: "Bearer t", "content-type": "application/json" }, body: JSON.stringify(b) }), env);
const N = Number(process.env.EPISODES || 9), first = Number(process.env.LATEST || 0); for (let i = N - 1; i >= 0; i--) { const r = await post("/api/admin/episodes", makeEpisode(jst(first - i), N - i)); if (r.status !== 201) throw new Error(await r.text()); }
// AI は試験の中で決めた返事をする
let ai = null; const real = globalThis.fetch;
globalThis.fetch = async (u, o) => { if (!String(u).startsWith("https://ai.example")) return real(u, o); await new Promise((r) => setTimeout(r, 120)); const b = JSON.parse(o.body); log.push({ m: "AI", b }); const text = typeof ai === "string" ? ai : JSON.stringify(ai ?? { errors: [], verdict: "ok", usedFrame: true, comment: "意思清楚。" });
  if (b.stream) return new Response(new ReadableStream({ async start(c) { for (const x of text.match(/.{1,4}/gs)) { c.enqueue(new TextEncoder().encode(`data: ${JSON.stringify({ choices: [{ delta: { content: x } }] })}\n\n`)); await new Promise((r) => setTimeout(r, 15)); } c.enqueue(new TextEncoder().encode("data: [DONE]\n\n")); c.close(); } }), { headers: { "content-type": "text/event-stream" } });
  return new Response(JSON.stringify({ choices: [{ message: { content: text } }] }), { headers: { "content-type": "application/json" } }); };
const types = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml", ".webmanifest": "application/manifest+json" };
let fail = false, delay = 0; const log = [], port = Number(process.argv[2] || 8821);
http.createServer(async (q, s) => {
  const u = new URL(q.url, `http://localhost:${port}`), ch = []; for await (const c of q) ch.push(c); const body = Buffer.concat(ch), P = u.searchParams;
  if (u.pathname === "/__ctl") {
    if (P.has("fail")) fail = P.get("fail") === "1"; if (P.has("delay")) delay = Number(P.get("delay")); if (P.has("ai")) { try { ai = JSON.parse(P.get("ai")); } catch { ai = P.get("ai"); } }
    if (P.has("reset")) { for (const t of ["progress", "reviews", "uncertain_words", "free_sessions", "ai_corrections", "day_fields", "cards", "active_days"]) env.DB._db.exec(`DELETE FROM ${t}`); env.RECORDINGS._store.clear(); log.length = 0; fail = false; delay = 0; ai = null; }
    try { if (P.has("sql")) env.DB._db.prepare(P.get("sql")); } catch (e) { s.writeHead(400); s.end(JSON.stringify({ error: e.message })); return; }
    s.end(JSON.stringify(P.has("sql") ? env.DB._db.prepare(P.get("sql")).all() : log)); return;
  }
  if (u.pathname.startsWith("/api/")) {
    if (q.method !== "GET") log.push({ m: q.method, p: u.pathname, b: (q.headers["content-type"] || "").includes("json") ? JSON.parse(body.toString() || "null") : body.length }); if (delay) await new Promise((r) => setTimeout(r, delay));
    if (fail && q.method !== "GET") { s.writeHead(503, { "content-type": "application/json" }); s.end('{"error":"今は書き込めません。"}'); return; }
    const h = new Headers(); for (const [k, v] of Object.entries(q.headers)) if (k !== "cookie") h.set(k, String(v)); const who = decodeURIComponent((q.headers.cookie || "").match(/(?:^|; )as=([^;]+)/)?.[1] || ""); if (who) h.set("cf-access-authenticated-user-email", who); h.set("cf-connecting-ip", String(Math.random()));
    const r = await worker.fetch(new Request(u, { method: q.method, headers: h, body: ["GET", "HEAD"].includes(q.method) ? undefined : body }), env); s.writeHead(r.status, Object.fromEntries(r.headers));
    if (r.body) for await (const c of r.body) s.write(c); s.end(); return;
  }
  const f = join(pub, u.pathname === "/" ? "index.html" : decodeURIComponent(u.pathname)); if (!f.startsWith(pub) || !existsSync(f) || statSync(f).isDirectory()) { s.writeHead(404); s.end(); return; }
  s.writeHead(200, { "content-type": types[extname(f)] || "application/octet-stream", "cache-control": "no-cache" }); s.end(readFileSync(f));
}).listen(port, "127.0.0.1", () => console.log("up", port));
