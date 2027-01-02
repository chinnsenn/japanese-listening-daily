// 1日の記録：欄ごとの保存、2台の食い違い、前の記録との行き来、昨日の続き、原文との比べ合わせ。
import test from "node:test";
import assert from "node:assert/strict";
import { env, seed, call, episode } from "./helpers.mjs";

const D = "2026-12-30", A = "a@example.com", B = "b@example.com", OWNER = "owner@example.com";
const put = (e, fields, { email = A, dev = "PC", now = Date.now(), date = D } = {}) => call(e, `/api/day/${date}`, { method: "PUT", email, body: { now, dev, fields } });
const detail = async (e, email = A, date = D, today = "") => (await call(e, `/api/episodes/${date}${today ? `?today=${today}` : ""}`, { email })).data;
const row = (text, extra = {}) => ({ text, mode: "type", sec: 0, ...extra });
const db = (e, sql, ...a) => e.DB._db.prepare(sql).all(...a);
const start = async (over) => { const e = env({ OWNER_EMAIL: OWNER }); const r = await seed(e, over); assert.equal(r.status, 201); return e; };

test("欄は1つずつ残る：3つの部分と全体の文は混ざらない", async () => {
  const e = await start(), t = Date.now();
  for (const [i, text] of ["一つ目の文です", "二つ目の文です", "三つ目の文です"].entries()) assert.equal((await put(e, [{ name: `row-${i}`, v: row(text), at: t + i, base: 0 }])).status, 200);
  await put(e, [{ name: "whole", v: row("全体の文です"), at: t + 9, base: 0 }]);
  const f = (await detail(e)).fields;
  assert.deepEqual([0, 1, 2].map((i) => f[`row-${i}`].v.text), ["一つ目の文です", "二つ目の文です", "三つ目の文です"]);
  assert.equal(f.whole.v.text, "全体の文です");
});

test("ログインしていない人は保存できない。ほかの人の記録は見えない", async () => {
  const e = await start();
  assert.equal((await put(e, [{ name: "row-0", v: row("私の文です"), at: 1, base: 0 }], { email: null })).status, 401);
  await put(e, [{ name: "row-0", v: row("私の秘密の文です"), at: Date.now(), base: 0 }, { name: "mark-m1", v: { t: 30, word: "ふじよし" }, at: Date.now(), base: 0 }]);
  const b = JSON.stringify(await detail(e, B));
  assert.ok(!b.includes("秘密") && !b.includes("ふじよし"));
  assert.ok(!JSON.stringify(await detail(e, null)).includes("秘密"));
  await put(e, [{ name: "row-0", v: row("Bの文です"), at: Date.now(), base: 0 }], { email: B });
  assert.equal((await detail(e)).fields["row-0"].v.text, "私の秘密の文です");
});

test("2台：古い端末の下書きは、新しい記録を消さない。古い文も選び直せる", async () => {
  const e = await start(), t = Date.now() - 60000;
  await put(e, [{ name: "row-1", v: row("スマホで先に書いた文"), at: t, base: 0 }], { dev: "スマホ" });
  await put(e, [{ name: "row-1", v: row("パソコンで書き直した新しい文"), at: t + 20000, base: t }], { dev: "PC" });
  // スマホは t の版しか見ていない。その後ネットが戻って、t+5000 の古い下書きを送る。
  const late = (await put(e, [{ name: "row-1", v: row("スマホの古い下書き"), at: t + 5000, base: t }], { dev: "スマホ" })).data;
  assert.equal(late.fields["row-1"].v.text, "パソコンで書き直した新しい文");
  assert.equal(late.fields["row-1"].other.v.text, "スマホの古い下書き");
  assert.equal(late.fields["row-1"].other.dev, "スマホ");
  // 「こちらを使う」
  const cur = late.fields["row-1"];
  const back = (await put(e, [{ name: "row-1", v: row("スマホの古い下書き"), at: Date.now(), base: cur.at, drop: true }], { dev: "PC" })).data;
  assert.equal(back.fields["row-1"].v.text, "スマホの古い下書き");
  assert.equal(back.fields["row-1"].other, null);
});

test("端末の時計がずれていても、後から書いた方が残る", async () => {
  const e = await start(), now = Date.now(), fast = now + 3600e3;
  const a = (await put(e, [{ name: "row-0", v: row("時計が1時間進んだ端末の文"), at: fast, base: 0 }], { now: fast })).data.fields["row-0"];
  assert.ok(a.at <= Date.now());
  const b = (await put(e, [{ name: "row-0", v: row("その後で書いた文です"), at: Date.now() + 5, base: a.at }])).data.fields["row-0"];
  assert.equal(b.v.text, "その後で書いた文です");
});

test("今までの progress にも写す：完了・点数・一覧が同じ形で動く", async () => {
  const e = await start(), t = Date.now();
  let r = await put(e, [{ name: "listened", v: 1, at: t, base: 0 }, { name: "rating", v: 50, at: t, base: 0 }]);
  assert.equal(r.data.status, "in_progress");
  r = await put(e, [{ name: "row-0", v: row("今日は藤岡市に来ています"), at: t, base: 0 }]);
  assert.equal(r.data.status, "done");
  const d = await detail(e);
  assert.equal(d.progress.chunkRetells[0].transcript, "今日は藤岡市に来ています");
  assert.equal(d.progress.chunkRetells[0].mode, "type");
  assert.equal(d.progress.firstListenPct, 50);
  assert.equal((await call(e, "/api/episodes", { email: A })).data.episodes[0].status, "done");
  // 活動日は保存した実日（JST）で残る。回の日付（D）で聞くと、実行日が D でない日に連続が切れて見える。
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Tokyo" }).format(new Date());
  const s = (await call(e, `/api/stats?today=${today}`, { email: A })).data;
  assert.equal(s.listenScores[0].score, 50); assert.equal(s.outputScores[0].score, 33); assert.equal(s.streak.current, 1);
});

test("書きかけや、ローマ字だけの文では完了にならない", async () => {
  const e = await start(), t = Date.now();
  await put(e, [{ name: "listened", v: 1, at: t, base: 0 }]);
  for (const text of ["お客", "kyouha", "朝4時に"]) assert.equal((await put(e, [{ name: "row-0", v: row(text), at: Date.now(), base: 0 }])).data.status, "in_progress", text);
});

test("前からある記録は、欄が無くても見える。1つ直しても、ほかは変わらない", async () => {
  const e = await start();
  await call(e, `/api/progress/${D}`, { method: "PUT", email: A, body: { blindDone: 3, firstListenPct: 70, answers: [0, 1, 2, 1], score: 3, retellDone: true, retellScore: 88, retellTranscript: "前の全体の文です", notes: "前のメモ",
    chunkRetells: [{ i: 0, durationSec: 0, transcript: "前の文です", mode: "type", typingSec: 9, at: "2026-12-30T01:00:00Z" }, { i: 1, durationSec: 0, transcript: "", skipped: true }], shadowing: [true, false, false] } });
  await call(e, "/api/uncertain-words", { method: "POST", email: A, body: { date: D, heardText: "ふじよし", atSec: 28 } });
  let d = await detail(e);
  assert.equal(d.fields["row-0"].v.text, "前の文です"); assert.equal(d.fields.whole.v.text, "前の全体の文です"); assert.equal(d.fields.rating.v, 70); assert.equal(d.fields.note.v, "前のメモ");
  const mark = Object.entries(d.fields).find(([n]) => n.startsWith("mark-u")); assert.equal(mark[1].v.word, "ふじよし"); assert.equal(mark[1].v.t, 28);
  await put(e, [{ name: "row-1", v: row("新しい二つ目の文です"), at: Date.now(), base: 0 }]);
  d = await detail(e);
  assert.equal(d.progress.retellTranscript, "前の全体の文です"); assert.equal(d.progress.retellScore, 88); assert.equal(d.progress.score, 3); assert.equal(d.progress.notes, "前のメモ");
  assert.deepEqual(d.progress.chunkRetells.map((c) => c.transcript), ["前の文です", "新しい二つ目の文です"]);
  // 前からある言葉を消す・直す
  await put(e, [{ name: mark[0], v: { t: 28, word: "ふじおか" }, at: Date.now(), base: 0 }]);
  assert.deepEqual(db(e, "SELECT heard_text AS w, status FROM uncertain_words").map((x) => ({ ...x })), [{ w: "ふじおか", status: "待讲解" }]);
  await put(e, [{ name: mark[0], v: { gone: true }, at: Date.now(), base: 0 }]);
  assert.equal(db(e, "SELECT * FROM uncertain_words").length, 0);
});

test("前の画面が開いたままの端末から保存しても、新しい画面の文は消えない", async () => {
  const e = await start();
  await put(e, [{ name: "row-0", v: row("新しい画面で書いた文"), at: Date.now() - 60000, base: 0 }]);
  await call(e, `/api/progress/${D}`, { method: "PUT", email: A, body: { blindDone: 1, chunkRetells: [{ i: 0, durationSec: 0, transcript: "前の画面の文です", mode: "type", at: new Date(Date.now() - 1000).toISOString() }] } });
  const f = (await detail(e)).fields["row-0"];
  assert.equal(f.v.text, "前の画面の文です"); assert.equal(f.other.v.text, "新しい画面で書いた文");
});

test("印と言葉は「聞き取れなかった言葉」に入り、消すと消える", async () => {
  const e = await start(), t = Date.now();
  await put(e, [{ name: "mark-m1", v: { t: 28, word: "" }, at: t, base: 0 }, { name: "mark-m2", v: { t: 47, word: "さつえい" }, at: t, base: 0 }]);
  assert.deepEqual(db(e, "SELECT heard_text AS w, at_sec AS t FROM uncertain_words").map((x) => ({ ...x })), [{ w: "さつえい", t: 47 }]);
  const d = await detail(e); assert.equal(Object.keys(d.fields).filter((n) => n.startsWith("mark-")).length, 2); // 二重に出ない
  await put(e, [{ name: "mark-m2", v: { gone: true, t: 47, word: "さつえい" }, at: Date.now(), base: t }]);
  assert.equal(db(e, "SELECT * FROM uncertain_words").length, 0);
});

test("直しは聞き違い・打ち間違い・文法に分けて残り、聞き違いだけ聞き取りから引く", async () => {
  const e = await start(), t = Date.now();
  await put(e, [{ name: "listened", v: 1, at: t, base: 0 }, { name: "rating", v: 70, at: t, base: 0 }, { name: "row-0", v: row("藤よし市というところです"), at: t, base: 0 },
    { name: "check", v: { at: t, fixes: [{ id: "0-m", row: 0, kind: "mishear", wrong: "藤よし市", right: "藤岡市", zh: "听错了", t: 25, end: 45 }, { id: "0-t", row: 0, kind: "typo", wrong: "です", right: "でした", zh: "", t: null }, { id: "0-x", row: 0, kind: "missing", wrong: "", right: "場所", zh: "" }] }, at: t, base: 0 }]);
  const c = (await call(e, "/api/corrections", { email: A })).data; assert.deepEqual(c.byType, { mishear: 1, typo: 1 });
  let s = (await call(e, `/api/stats?today=${D}`, { email: A })).data; assert.equal(s.listenScores[0].score, 65); assert.equal(s.outputScores[0].aiErrors, 1);
  await put(e, [{ name: "check", v: { at: t, fixes: [] }, at: Date.now(), base: t }]); // 「これは違うと思う」
  s = (await call(e, `/api/stats?today=${D}`, { email: A })).data; assert.equal(s.listenScores[0].score, 70);
  assert.equal(db(e, "SELECT * FROM ai_corrections").length, 0);
});

test("昨日の続き：翌日に出て、2回続けて分かったら終わる。同じ日に2回送っても1回だけ", async () => {
  const e = await start(), t = Date.now(), card = (id, answer) => ({ id, kind: "mishear", front: "＿＿＿＿です", answer, reading: "", mine: "x", full: `${answer}です`, zh: "", t: 25, end: 45 });
  await put(e, [{ name: "carry", v: { ids: null, cards: [card("a", "藤岡市"), card("b", "三分"), card("c", "冬"), card("d", "雪")] }, at: t, base: 0 }]);
  const rows = db(e, "SELECT id, due_date FROM cards ORDER BY id"); assert.equal(rows.length, 3);
  const due = rows[0].due_date, day = (n) => new Date(Date.parse(`${due}T00:00:00Z`) + n * 86400e3).toISOString().slice(0, 10);
  assert.equal((await detail(e, A, D, day(-1))).cards.length, 0);
  assert.equal((await detail(e, A, D, day(0))).cards.length, 3);
  assert.equal((await detail(e, B, D, day(0))).cards.length, 0);
  const ans = (id, ok, today, email = A) => call(e, `/api/cards/${id}`, { method: "POST", email, body: { ok, today } });
  assert.equal((await ans(rows[0].id, true, day(0), B)).status, 404);
  assert.equal((await ans(rows[0].id, true, day(0))).data.card.streak, 1);
  assert.equal((await ans(rows[0].id, true, day(0))).data.card.streak, 1);
  assert.equal((await ans(rows[0].id, true, day(1))).data.card.done, true);
  await ans(rows[1].id, true, day(0)); await ans(rows[1].id, false, day(1));
  const left = (await detail(e, A, D, day(2))).cards; assert.deepEqual(left.map((c) => [c.answer, c.streak]), [["冬", 0], ["三分", 0]]);
  // 選び直しても、もう始めたカードは消えない
  await put(e, [{ name: "carry", v: { ids: [], cards: [] }, at: Date.now(), base: t }]);
  assert.deepEqual(db(e, "SELECT card_json FROM cards ORDER BY id").map((r) => JSON.parse(r.card_json).answer), ["藤岡市", "三分"]);
});

test("復習は、練習した回だけ。質問も一緒に渡す", async () => {
  const e = await start(); await seed(e, { date: "2026-12-29", issueNo: 13 });
  assert.equal((await call(e, "/api/reviews?today=2027-01-10", { email: A })).data.due.length, 0);
  await put(e, [{ name: "listened", v: 1, at: 1, base: 0 }, { name: "row-0", v: row("一つ書いた文です"), at: 1, base: 0 }]);
  const due = (await call(e, "/api/reviews?today=2027-01-10", { email: A })).data.due;
  assert.deepEqual([...new Set(due.map((d) => d.date))], [D]); assert.equal(due[0].frameQuestions[0].jp, "どこに来ていますか。");
});

test("変な名前・大きすぎる中身は保存しない", async () => {
  const e = await start();
  await put(e, [{ name: "row-9", v: row("x"), at: 1, base: 0 }, { name: "../x", v: 1, at: 1, base: 0 }, { name: "whole", v: row("あ".repeat(9000)), at: 1, base: 0 }]);
  assert.equal(db(e, "SELECT * FROM day_fields").length, 0);
});

test("連続日数：古い回を直しても、その日が消えない", async () => {
  const e = await start(); const day = e.DB._db.prepare("INSERT INTO active_days (user_email, day) VALUES (?, ?)");
  for (const d of ["2026-12-27", "2026-12-28", "2026-12-29"]) day.run(A, d);
  const s = (await call(e, "/api/stats?today=2026-12-29", { email: A })).data; assert.equal(s.streak.current, 3);
});

// ---- AI：原文と比べる ----
const ai = async (e, reply, fn) => { const real = globalThis.fetch; let sent = null; globalThis.fetch = async (u, o) => { sent = JSON.parse(o.body); return new Response(JSON.stringify({ choices: [{ message: { content: reply } }] }), { status: 200, headers: { "content-type": "application/json" } }); }; try { return [await fn(), sent]; } finally { globalThis.fetch = real; } };
const aiEnv = { AI_BASE_URL: "https://ai.example/v1", AI_API_KEY: "secret-key", AI_MODELS: "m1" };
const check = (e, texts, email = A) => call(e, "/api/ai/day-check", { method: "POST", email, body: { date: D, model: "m1", texts } });

test("聞き違いは、原文に本当にある言葉にだけ直す。無い言葉や、自分の文に無い所は捨てる", async () => {
  const e = env({ ...aiEnv, OWNER_EMAIL: OWNER }); await seed(e);
  
  const reply = "```json\n" + JSON.stringify({ errors: [
    { part: 1, kind: "mishear", wrong: "藤よし市", right: "藤岡市", reading: "ふじおかし", zh: "听错了地名" },
    { part: 1, kind: "mishear", wrong: "暖かい朝", right: "寒い夜", zh: "编的" },
    { part: 1, kind: "grammar", wrong: "無い言葉", right: "ある言葉", zh: "不在学生文里" },
    { part: 2, kind: "typo", wrong: "起きした", right: "起きました", zh: "漏字" },
    { part: 3, kind: "missing", right: "花の様子", zh: "没写到花" }, { part: 9, kind: "typo", wrong: "a", right: "b" }] }) + "\n```";
  const [r, sent] = await ai(e, reply, () => check(e, [{ row: 0, text: "暖かい朝に、藤よし市というところに来ています", mode: "type" }, { row: 1, text: "写真のために朝4時に起きした", mode: "type" }, { row: 2, text: "桜はきれいです", mode: "type" }], OWNER));
  assert.equal(r.status, 200);
  assert.deepEqual(r.data.fixes.map((f) => [f.row, f.kind, f.wrong, f.right]), [[0, "mishear", "藤よし市", "藤岡市"], [1, "typo", "起きした", "起きました"], [2, "missing", "", "花の様子"]]);
  assert.equal(r.data.fixes[0].t, 25); assert.equal(r.data.fixes[0].end, 45);
  const prompt = sent.messages.map((m) => m.content).join("\n"); assert.ok(prompt.includes("群馬県の藤岡市")); assert.ok(prompt.includes("藤よし市"));
});
test("原文は本人（サイトの持ち主）の時だけ使う。ほかの人には公開の文だけ。返事にも原文を入れない", async () => {
  const e = env({ ...aiEnv, OWNER_EMAIL: OWNER }); await seed(e);
  const [r, sent] = await ai(e, '{"errors":[]}', () => check(e, [{ row: 0, text: "藤岡市に来ています", mode: "type" }], B));
  assert.equal(r.status, 200); const p = sent.messages.map((m) => m.content).join("\n");
  assert.ok(!p.includes("朝4時に起きました")); assert.ok(!JSON.stringify(r.data).includes("天気"));
  assert.ok(p.includes("三分咲きぐらいですね。"));
});
test("声の文に「打ち間違い」は出さない。読めない返事は、直しを消さずに知らせる", async () => {
  const e = env({ ...aiEnv, OWNER_EMAIL: OWNER }); await seed(e);
  let [r] = await ai(e, '{"errors":[{"part":1,"kind":"typo","wrong":"来ています","right":"来てます","zh":""}]}', () => check(e, [{ row: 0, text: "藤岡市に来ています", mode: "voice" }]));
  assert.deepEqual(r.data.fixes, []);
  [r] = await ai(e, "よく分かりません", () => check(e, [{ row: 0, text: "藤岡市に来ています", mode: "type" }])); assert.equal(r.status, 502);
  assert.equal((await check(e, [{ row: 0, text: "x", mode: "type" }], null)).status, 401);
  assert.equal((await check(e, [])).status, 400);
});
test("学習のまとめに、聞き違えた言葉が足される。前からある項目はそのまま", async () => {
  const e = env({ OWNER_EMAIL: OWNER }), t = Date.now(); await seed(e);
  await put(e, [{ name: "row-0", v: row("藤よし市です。朝です。"), at: t, base: 0 }, { name: "check", v: { fixes: [{ id: "a", row: 0, kind: "mishear", wrong: "藤よし市", right: "藤岡市", zh: "" }] }, at: t, base: 0 }], { email: OWNER });
  const s = (await call(e, "/api/admin/learner-summary?days=7", { headers: { authorization: "Bearer test-admin" } })).data;
  assert.deepEqual(s.misheard, [{ date: D, word: "藤岡市", heard: "藤よし市" }]);
  for (const k of ["days", "from", "to", "listenScoreAvg", "outputScoreAvg", "completedCount", "voiceDays", "typedDays", "episodes", "missedWords", "aiErrors"]) assert.ok(k in s, k);
});
