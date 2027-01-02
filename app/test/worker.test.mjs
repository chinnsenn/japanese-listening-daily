// サーバーの動き。本物の SQLite（schema.sql）で確かめる。
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { worker, env, req, jsonReq } from "./helpers.mjs";
import { deriveStatus, listenScore as computeListenScore, outputScore as computeOutputScore, chunkRetellScore, shadowScore } from "../public/js/core/score.js";

const setUpdated = (e, utc, email = null, epDate = null) => e.DB._db.prepare(
  `UPDATE progress SET updated_at = ? WHERE (? IS NULL OR user_email = ?) AND (? IS NULL OR episode_id = (SELECT id FROM episodes WHERE date = ?))`,
).run(utc, email, email, epDate, epDate);
const addCorrections = (e, ...rows) => { for (const r of rows) e.DB._db.prepare(
  `INSERT INTO ai_corrections (episode_id, user_email, kind, original_text, error_type, error_original, corrected_text, explanation) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
).run(r.episode_id, r.user_email, r.kind, r.original_text, r.error_type, r.error_original, r.corrected_text, r.explanation); };
const countCorrections = (e) => e.DB._db.prepare("SELECT COUNT(*) AS n FROM ai_corrections").get().n;

const episodeBody = {
  date: "2026-12-17", issueNo: 1, channel: "Learn Japanese with Noriko",
  title: "Season 3-37", youtubeUrl: "https://www.youtube.com/watch?v=K8EmFTqXdvg",
  videoId: "K8EmFTqXdvg", segmentStartSec: 295, segmentEndSec: 410,
  segmentLabel: "約5:00–6:50", transcriptUrl: "https://example.com/t",
  transcriptLocator: "定位", questions: [], expressions: [],
  retellText: "", applyText: "", whyText: "",
};

test("admin upsert, public read, calendar", async () => {
  const e = env();
  let res = await worker.fetch(jsonReq("/api/admin/episodes", "POST", episodeBody), e);
  assert.equal(res.status, 401);

  res = await worker.fetch(jsonReq("/api/admin/episodes", "POST", episodeBody,
    { authorization: "Bearer test-admin" }), e);
  assert.equal(res.status, 201);

  res = await worker.fetch(req("/api/episodes"), e);
  assert.equal(res.status, 200);
  assert.match(res.headers.get("cache-control"), /public/);
  const list = await res.json();
  assert.equal(list.episodes.length, 1);
  assert.equal(list.episodes[0].videoId, "K8EmFTqXdvg");

  res = await worker.fetch(req("/api/episodes/2026-12-17"), e);
  const detail = await res.json();
  assert.equal(detail.loggedIn, false);
  assert.equal(detail.progress, null);

  res = await worker.fetch(req("/api/calendar?month=2026-12"), e);
  assert.equal((await res.json()).tasks.length, 1);
  res = await worker.fetch(req("/api/calendar?month=bad"), e);
  assert.equal(res.status, 400);
});

test("login cookie gates writes; progress and uncertain words round-trip", async () => {
  const e = env();
  await worker.fetch(jsonReq("/api/admin/episodes", "POST", episodeBody,
    { authorization: "Bearer test-admin" }), e);

  let res = await worker.fetch(jsonReq("/api/progress/2026-12-17", "PUT", { status: "done" }), e);
  assert.equal(res.status, 401);

  res = await worker.fetch(jsonReq("/api/login", "POST", { password: "wrong" }), e);
  assert.equal(res.status, 401);

  res = await worker.fetch(jsonReq("/api/login", "POST", { password: "test-password" }), e);
  assert.equal(res.status, 200);
  const cookie = res.headers.get("set-cookie").split(";")[0];
  assert.match(res.headers.get("set-cookie"), /HttpOnly/);

  res = await worker.fetch(jsonReq("/api/progress/2026-12-17", "PUT", {
    answers: [1, 1, 0, 1], score: 4, blindDone: 3,
    shadowing: [true, true, false], missedWordsText: "割り切って",
    status: "in_progress", notes: "听写待核对",
  }, { cookie }), e);
  assert.equal(res.status, 200);

  res = await worker.fetch(jsonReq("/api/uncertain-words", "POST",
    { date: "2026-12-17", heardText: "リファレンス", context: "6:10 附近" }, { cookie }), e);
  assert.equal(res.status, 201);
  const { id } = await res.json();

  // Admin writes explanation back.
  res = await worker.fetch(req("/api/admin/uncertain-words",
    { headers: { authorization: "Bearer test-admin" } }), e);
  assert.equal((await res.json()).pending.length, 1);
  res = await worker.fetch(jsonReq(`/api/admin/uncertain-words/${id}`, "PATCH", {
    reading: "りふぁれんす", meaning: "推荐、证明人", difference: "推薦状是文件",
    example: "リファレンスをお願いしました。",
  }, { authorization: "Bearer test-admin" }), e);
  assert.equal(res.status, 200);

  res = await worker.fetch(req("/api/episodes/2026-12-17", { headers: { cookie } }), e);
  const detail = await res.json();
  assert.equal(detail.progress.score, 4);
  assert.equal(detail.uncertainWords[0].status, "已讲解");

  // Admin re-upsert must not wipe progress.
  await worker.fetch(jsonReq("/api/admin/episodes", "POST",
    { ...episodeBody, title: "Season 3-37 改" }, { authorization: "Bearer test-admin" }), e);
  res = await worker.fetch(req("/api/episodes/2026-12-17", { headers: { cookie } }), e);
  assert.equal((await res.json()).progress.notes, "听写待核对");

  res = await worker.fetch(req(`/api/uncertain-words/${id}`,
    { method: "DELETE", headers: { cookie } }), e);
  assert.equal(res.status, 200);
});

test("static fallback and unknown api", async () => {
  const e = env();
  let res = await worker.fetch(req("/"), e);
  assert.equal(await res.text(), "<html>app</html>");
  res = await worker.fetch(req("/api/nope"), e);
  assert.equal(res.status, 404);
});

test("two users are isolated by email; anonymous stays read-only", async () => {
  const e = env();
  await worker.fetch(jsonReq("/api/admin/episodes", "POST", episodeBody,
    { authorization: "Bearer test-admin" }), e);

  async function loginCookie(email) {
    const res = await worker.fetch(req("/api/login",
      { headers: { "cf-access-authenticated-user-email": email } }), e);
    assert.equal(res.status, 302);
    return res.headers.get("set-cookie").split(";")[0];
  }
  const cookieA = await loginCookie("a@example.com");
  const cookieB = await loginCookie("b@example.com");

  let res = await worker.fetch(req("/api/me", { headers: { cookie: cookieA } }), e);
  assert.deepEqual(await res.json(), { loggedIn: true, email: "a@example.com" });

  await worker.fetch(jsonReq("/api/progress/2026-12-17", "PUT",
    { score: 4, blindDone: 3, shadowing: [true, false, false], retellDone: true, missedWordsText: "A的词", notes: "A" },
    { cookie: cookieA }), e);
  await worker.fetch(jsonReq("/api/progress/2026-12-17", "PUT",
    { score: 1, status: "in_progress", missedWordsText: "B的词", notes: "B" },
    { cookie: cookieB }), e);

  res = await worker.fetch(jsonReq("/api/uncertain-words", "POST",
    { date: "2026-12-17", heardText: "Aのことば" }, { cookie: cookieA }), e);
  const { id: idA } = await res.json();
  await worker.fetch(jsonReq("/api/uncertain-words", "POST",
    { date: "2026-12-17", heardText: "Bのことば" }, { cookie: cookieB }), e);

  // Each sees only own progress / words / status.
  res = await worker.fetch(req("/api/episodes/2026-12-17", { headers: { cookie: cookieA } }), e);
  let detail = await res.json();
  assert.equal(detail.progress.notes, "A");
  assert.equal(detail.episode.status, "done");
  assert.deepEqual(detail.uncertainWords.map((w) => w.heardText), ["Aのことば"]);

  res = await worker.fetch(req("/api/episodes/2026-12-17", { headers: { cookie: cookieB } }), e);
  detail = await res.json();
  assert.equal(detail.progress.notes, "B");
  assert.equal(detail.episode.status, "in_progress");
  assert.deepEqual(detail.uncertainWords.map((w) => w.heardText), ["Bのことば"]);

  res = await worker.fetch(req("/api/episodes", { headers: { cookie: cookieB } }), e);
  assert.equal((await res.json()).episodes[0].status, "in_progress");
  res = await worker.fetch(req("/api/calendar?month=2026-12", { headers: { cookie: cookieA } }), e);
  assert.equal((await res.json()).tasks[0].status, "done");

  res = await worker.fetch(req("/api/uncertain-words", { headers: { cookie: cookieA } }), e);
  const wordsA = await res.json();
  assert.deepEqual(wordsA.uncertainWords.map((w) => w.heardText), ["Aのことば"]);
  assert.deepEqual(wordsA.missed.map((m) => m.text), ["A的词"]);

  // B cannot delete A's entry.
  await worker.fetch(req(`/api/uncertain-words/${idA}`,
    { method: "DELETE", headers: { cookie: cookieB } }), e);
  res = await worker.fetch(req("/api/uncertain-words", { headers: { cookie: cookieA } }), e);
  assert.equal((await res.json()).uncertainWords.length, 1);

  // Anonymous: public read, no records, writes rejected.
  res = await worker.fetch(req("/api/episodes/2026-12-17"), e);
  detail = await res.json();
  assert.equal(detail.loggedIn, false);
  assert.equal(detail.progress, null);
  assert.equal(detail.episode.status, "not_started");
  res = await worker.fetch(jsonReq("/api/progress/2026-12-17", "PUT",
    { status: "done" }), e);
  assert.equal(res.status, 401);
  res = await worker.fetch(req("/api/uncertain-words"), e);
  assert.equal(res.status, 401);
});

test("transcript text is owner-only", async () => {
  const e = env();
  const secret = "PRIVATE-TRANSCRIPT-TEXT";
  let res = await worker.fetch(jsonReq("/api/admin/episodes", "POST",
    { ...episodeBody, transcriptText: secret },
    { authorization: "Bearer test-admin" }), e);
  assert.equal(res.status, 201);
  assert.ok(!(await res.text()).includes(secret));

  // Anonymous: no field at all.
  res = await worker.fetch(req("/api/episodes/2026-12-17"), e);
  let detail = await res.json();
  assert.ok(!("transcriptText" in detail.episode));

  // Friend account: logged in, still no field.
  res = await worker.fetch(req("/api/episodes/2026-12-17",
    { headers: { "cf-access-authenticated-user-email": "friend@example.com" } }), e);
  detail = await res.json();
  assert.equal(detail.loggedIn, true);
  assert.ok(!("transcriptText" in detail.episode));

  // Owner: gets the text, no-store.
  res = await worker.fetch(req("/api/episodes/2026-12-17",
    { headers: { "cf-access-authenticated-user-email": "iamchinnsenn@gmail.com" } }), e);
  assert.match(res.headers.get("cache-control"), /no-store/);
  detail = await res.json();
  assert.equal(detail.episode.transcriptText, secret);

  // List and calendar never carry it, even for the owner.
  for (const path of ["/api/episodes", "/api/calendar?month=2026-12"]) {
    res = await worker.fetch(req(path,
      { headers: { "cf-access-authenticated-user-email": "iamchinnsenn@gmail.com" } }), e);
    assert.ok(!(await res.text()).includes(secret), path);
  }

  // Re-upsert without transcriptText keeps the stored text.
  await worker.fetch(jsonReq("/api/admin/episodes", "POST",
    { ...episodeBody, title: "Season 3-37 改" },
    { authorization: "Bearer test-admin" }), e);
  res = await worker.fetch(req("/api/episodes/2026-12-17",
    { headers: { "cf-access-authenticated-user-email": "iamchinnsenn@gmail.com" } }), e);
  assert.equal((await res.json()).episode.transcriptText, secret);
});

test("studyNotes round-trip publicly and survive rewrite without them", async () => {
  const e = env();
  const studyNotes = { patterns: [{ level: "N3", pattern: "〜ので" }],
    expressions: [{ text: "仕事始め" }], vocab: [{ word: "経験", level: "N4" }] };
  let res = await worker.fetch(jsonReq("/api/admin/episodes", "POST",
    { ...episodeBody, studyNotes }, { authorization: "Bearer test-admin" }), e);
  assert.equal(res.status, 201);
  res = await worker.fetch(req("/api/episodes/2026-12-17"), e);
  let data = await res.json();
  assert.deepEqual(data.episode.studyNotes, studyNotes);
  assert.equal("transcriptText" in data.episode, false);
  // Rewrite omitting studyNotes keeps existing notes (backward compatible).
  res = await worker.fetch(jsonReq("/api/admin/episodes", "POST",
    { ...episodeBody }, { authorization: "Bearer test-admin" }), e);
  assert.equal(res.status, 201);
  res = await worker.fetch(req("/api/episodes/2026-12-17"), e);
  data = await res.json();
  assert.deepEqual(data.episode.studyNotes, studyNotes);
});

test("sentenceParse is owner-only, round-trips, survives omission (issue #31)", async () => {
  const e = env();
  const sentenceParse = [{ chunks: [{ text: "家族が", role: "subj" }, { text: "料理を", role: "obj" }, { text: "囲みます", role: "pred" }, { text: "変な役", role: "evil" }],
    skeleton: "家族が → 囲みます", mods: ["お正月には：いつの話か"], pattern: "○○が△△を囲みます", cue: "「を」のあとに述語が来ます", zh: "家人围着菜肴" },
    { chunks: [], skeleton: "捨てる" }, "junk"];
  let res = await worker.fetch(jsonReq("/api/admin/episodes", "POST",
    { ...episodeBody, sentenceParse }, { authorization: "Bearer test-admin", "cf-connecting-ip": "203.0.113.31" }), e);
  assert.equal(res.status, 201);
  // Anonymous and friend accounts never receive it.
  for (const headers of [{ "cf-connecting-ip": "203.0.113.31" }, { "cf-access-authenticated-user-email": "friend@example.com", "cf-connecting-ip": "203.0.113.31" }]) {
    res = await worker.fetch(req("/api/episodes/2026-12-17", { headers }), e);
    assert.equal("sentenceParse" in (await res.json()).episode, false);
  }
  res = await worker.fetch(req("/api/episodes", { headers: { "cf-connecting-ip": "203.0.113.31" } }), e);
  assert.equal(JSON.stringify(await res.json()).includes("sentenceParse"), false);
  // Owner reads it back, sanitized: bad role -> mod, empty/junk dropped.
  const owner = { headers: { "cf-access-authenticated-user-email": "iamchinnsenn@gmail.com", "cf-connecting-ip": "203.0.113.31" } };
  res = await worker.fetch(req("/api/episodes/2026-12-17", owner), e);
  let data = await res.json();
  assert.equal(data.episode.sentenceParse.length, 1);
  assert.equal(data.episode.sentenceParse[0].chunks[3].role, "mod");
  assert.equal(data.episode.sentenceParse[0].skeleton, "家族が → 囲みます");
  // Rewrite omitting sentenceParse keeps the stored parse.
  res = await worker.fetch(jsonReq("/api/admin/episodes", "POST",
    { ...episodeBody, title: "Season 3-37 改" }, { authorization: "Bearer test-admin", "cf-connecting-ip": "203.0.113.31" }), e);
  assert.equal(res.status, 201);
  res = await worker.fetch(req("/api/episodes/2026-12-17", owner), e);
  data = await res.json();
  assert.equal(data.episode.sentenceParse.length, 1);
  // Explicit empty array clears it (old episodes read back as []).
  res = await worker.fetch(jsonReq("/api/admin/episodes", "POST",
    { ...episodeBody, sentenceParse: [] }, { authorization: "Bearer test-admin", "cf-connecting-ip": "203.0.113.31" }), e);
  assert.equal(res.status, 201);
  res = await worker.fetch(req("/api/episodes/2026-12-17", owner), e);
  assert.deepEqual((await res.json()).episode.sentenceParse, []);
});

test("focusCards round-trip and survive rewrite without them", async () => {
  const e = env();
  const focusCards = [
    { title: "二つの場合", hint: "二つの場合を比べています。違いはどこですか。", zh: "两种情况，区别在哪" },
    { title: "理由の向き", hint: "理由は「したい」ですか、「したくない」ですか。", zh: "理由的方向" },
    { title: "最後の考え", hint: "最後に何が大切だと言っていますか。", zh: "最后的结论信号" },
  ];
  let res = await worker.fetch(jsonReq("/api/admin/episodes", "POST",
    { ...episodeBody, focusCards }, { authorization: "Bearer test-admin" }), e);
  assert.equal(res.status, 201);
  res = await worker.fetch(req("/api/episodes/2026-12-17"), e);
  let data = await res.json();
  assert.deepEqual(data.episode.focusCards, focusCards);
  res = await worker.fetch(jsonReq("/api/admin/episodes", "POST",
    { ...episodeBody }, { authorization: "Bearer test-admin" }), e);
  assert.equal(res.status, 201);
  res = await worker.fetch(req("/api/episodes/2026-12-17"), e);
  data = await res.json();
  assert.deepEqual(data.episode.focusCards, focusCards);
});

test("review queue: due at +3/+7 days, overdue stays, per-user completion", async () => {
  const e = env();
  const body = { ...episodeBody,
    expressions: [{ text: "○○の経験がなかったので", meaning: "因为没有经验",
      original: "会社員の経験がなかったので", examples: ["例文です。"] }],
    transcriptLines: [{ t: 295, text: "会社員の経験がなかったので、最初はカフェで働きました。" },
      { t: 305, text: "次の文です。" }] };
  await worker.fetch(jsonReq("/api/admin/episodes", "POST", body,
    { authorization: "Bearer test-admin" }), e);
  await worker.fetch(jsonReq("/api/admin/episodes", "POST",
    { ...episodeBody, date: "2026-12-20", issueNo: 4 },
    { authorization: "Bearer test-admin" }), e);

  // B has practised nothing, so nothing is due for B. A practises both.
  const practise = (date, email) => worker.fetch(jsonReq(`/api/progress/${date}`, "PUT",
    { blindDone: 1, retellDone: true }, { "cf-access-authenticated-user-email": email }), e);
  for (const d of ["2026-12-17", "2026-12-20"]) await practise(d, "a@example.com");
  const none = await (await worker.fetch(req("/api/reviews?today=2026-12-24",
    { headers: { "cf-access-authenticated-user-email": "b@example.com" } }), e)).json();
  assert.equal(none.due.length, 0);
  await practise("2026-12-17", "b@example.com");

  // Day +2: nothing due, next due is 12-20 (12-17 + 3).
  let res = await worker.fetch(req("/api/reviews?today=2026-12-19"), e);
  let data = await res.json();
  assert.equal(data.due.length, 0);
  assert.equal(data.nextDueDate, "2026-12-20");

  // Day +3: round 1 due; original sentence timestamp resolved, no transcript leak.
  res = await worker.fetch(req("/api/reviews?today=2026-12-20"), e);
  const text = await res.text();
  assert.ok(!text.includes("カフェで働きました"));
  data = JSON.parse(text);
  assert.equal(data.due.length, 1);
  assert.equal(data.due[0].round, 1);
  assert.equal(data.due[0].overdueDays, 0);
  assert.equal(data.due[0].expressions[0].originalT, 295);
  assert.equal(data.due[0].expressions[0].originalNext, 305);

  // Anonymous cannot complete; future round rejected for logged-in user.
  res = await worker.fetch(jsonReq("/api/reviews/2026-12-17/3/complete", "POST",
    { today: "2026-12-20", sentences: ["文です。"] }), e);
  assert.equal(res.status, 401);
  const login = await worker.fetch(req("/api/login",
    { headers: { "cf-access-authenticated-user-email": "a@example.com" } }), e);
  const cookieA = login.headers.get("set-cookie").split(";")[0];
  res = await worker.fetch(jsonReq("/api/reviews/2026-12-17/7/complete", "POST",
    { today: "2026-12-20" }, { cookie: cookieA }), e);
  assert.equal(res.status, 400);

  // Draft save keeps it in queue with sentences; complete removes round 1 only.
  await worker.fetch(jsonReq("/api/reviews/2026-12-17/3", "PUT",
    { today: "2026-12-22", sentences: ["自分の文です。"] }, { cookie: cookieA }), e);
  res = await worker.fetch(req("/api/reviews?today=2026-12-22", { headers: { cookie: cookieA } }), e);
  data = await res.json();
  assert.equal(data.due[0].overdueDays, 2); // overdue stays, marked late
  assert.deepEqual(data.due[0].sentences, ["自分の文です。"]);

  res = await worker.fetch(jsonReq("/api/reviews/2026-12-17/3/complete", "POST",
    { today: "2026-12-22", sentences: ["自分の文です。"] }, { cookie: cookieA }), e);
  assert.equal(res.status, 200);
  // 12-24: round 2 of ep1 due for A; ep4 (12-20) round 1 due 12-23 also in queue.
  res = await worker.fetch(req("/api/reviews?today=2026-12-24", { headers: { cookie: cookieA } }), e);
  data = await res.json();
  assert.deepEqual(data.due.map((d) => `${d.date}:${d.round}`),
    ["2026-12-20:1", "2026-12-17:2"]);
  // Another user still sees round 1 of ep1 (isolation).
  res = await worker.fetch(req("/api/reviews?today=2026-12-24",
    { headers: { "cf-access-authenticated-user-email": "b@example.com" } }), e);
  data = await res.json();
  assert.ok(data.due.some((d) => d.date === "2026-12-17" && d.round === 1));
});

test("recording: per-user R2 storage, latest only, meta in detail and reviews", async () => {
  const e = env();
  await worker.fetch(jsonReq("/api/admin/episodes", "POST", episodeBody,
    { authorization: "Bearer test-admin" }), e);
  const audio = new Uint8Array([1, 2, 3, 4]);
  const put = (headers = {}) => worker.fetch(req("/api/recordings/2026-12-17?duration=42", {
    method: "PUT", headers: { "content-type": "audio/webm", ...headers }, body: audio }), e);

  assert.equal((await put()).status, 401); // anonymous
  const loginA = await worker.fetch(req("/api/login",
    { headers: { "cf-access-authenticated-user-email": "a@example.com" } }), e);
  const cookieA = loginA.headers.get("set-cookie").split(";")[0];
  let res = await put({ cookie: cookieA });
  assert.equal(res.status, 200);
  assert.equal((await res.json()).recording.durationSec, 42);

  // Bad type rejected.
  res = await worker.fetch(req("/api/recordings/2026-12-17", { method: "PUT",
    headers: { "content-type": "text/plain", cookie: cookieA }, body: audio }), e);
  assert.equal(res.status, 400);

  // Meta shows in episode detail for owner of the recording only.
  res = await worker.fetch(req("/api/episodes/2026-12-17", { headers: { cookie: cookieA } }), e);
  assert.equal((await res.json()).recording.durationSec, 42);
  res = await worker.fetch(req("/api/episodes/2026-12-17",
    { headers: { "cf-access-authenticated-user-email": "b@example.com" } }), e);
  assert.equal((await res.json()).recording, null);

  // B cannot fetch A's audio; A can.
  res = await worker.fetch(req("/api/recordings/2026-12-17",
    { headers: { "cf-access-authenticated-user-email": "b@example.com" } }), e);
  assert.equal(res.status, 404);
  res = await worker.fetch(req("/api/recordings/2026-12-17", { headers: { cookie: cookieA } }), e);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("content-type"), "audio/webm");

  // Review queue carries the recording meta for A, once the episode is practised.
  await worker.fetch(jsonReq("/api/progress/2026-12-17", "PUT", { blindDone: 1, retellDone: true }, { cookie: cookieA }), e);
  res = await worker.fetch(req("/api/reviews?today=2026-12-20", { headers: { cookie: cookieA } }), e);
  assert.equal((await res.json()).due[0].recording.durationSec, 42);

  // Re-record replaces; delete removes.
  await worker.fetch(req("/api/recordings/2026-12-17?duration=55", { method: "PUT",
    headers: { "content-type": "audio/mp4", cookie: cookieA },
    body: new Uint8Array([9, 9]) }), e);
  res = await worker.fetch(req("/api/episodes/2026-12-17", { headers: { cookie: cookieA } }), e);
  assert.equal((await res.json()).recording.durationSec, 55);
  await worker.fetch(req("/api/recordings/2026-12-17",
    { method: "DELETE", headers: { cookie: cookieA } }), e);
  res = await worker.fetch(req("/api/recordings/2026-12-17", { headers: { cookie: cookieA } }), e);
  assert.equal(res.status, 404);
});

test("ai ask: login required, secrets stay server-side, models listed", async () => {
  const e = env();
  e.AI_BASE_URL = "https://openrouter.ai/api/v1";
  e.AI_API_KEY = "sk-server-not-real";
  e.AI_MODELS = "openai/gpt-4o-mini, anthropic/claude-sonnet-4";
  e.AI_DEFAULT_MODEL = "openai/gpt-4o-mini";
  const body = {
    model: "openai/gpt-4o-mini",
    messages: [{ role: "user", content: "この文を説明してください" }],
    stream: true,
  };
  // Anonymous: both AI endpoints refuse (Access only guards /api/login).
  let res = await worker.fetch(jsonReq("/api/ai/chat", "POST", body), e);
  assert.equal(res.status, 401);
  res = await worker.fetch(req("/api/ai/models"), e);
  assert.equal(res.status, 401);

  const auth = { "cf-access-authenticated-user-email": "friend@example.com" };
  res = await worker.fetch(req("/api/ai/models", { headers: auth }), e);
  assert.equal(res.status, 200);
  const cfg = await res.json();
  assert.equal(cfg.configured, true);
  assert.deepEqual(cfg.models, ["openai/gpt-4o-mini", "anthropic/claude-sonnet-4"]);
  assert.equal(cfg.defaultModel, "openai/gpt-4o-mini");
  assert.ok(!JSON.stringify(cfg).includes("sk-server"));
  assert.ok(!JSON.stringify(cfg).includes("openrouter.ai"));

  const realFetch = globalThis.fetch;
  let seen = null;
  globalThis.fetch = async (url, opts) => {
    seen = { url, opts };
    return new Response('data: {"choices":[{"delta":{"content":"はい"}}]}\n\ndata: [DONE]\n', {
      status: 200, headers: { "content-type": "text/event-stream" },
    });
  };
  try {
    res = await worker.fetch(jsonReq("/api/ai/chat", "POST", body, auth), e);
    assert.equal(res.status, 200);
    assert.match(await res.text(), /はい/);
    assert.equal(seen.url, "https://openrouter.ai/api/v1/chat/completions");
    assert.equal(seen.opts.headers.authorization, "Bearer sk-server-not-real");
    assert.equal(JSON.parse(seen.opts.body).model, "openai/gpt-4o-mini");

    // Model outside AI_MODELS is refused before any upstream call.
    seen = null;
    res = await worker.fetch(jsonReq("/api/ai/chat", "POST",
      { ...body, model: "evil/model" }, auth), e);
    assert.equal(res.status, 400);
    assert.equal(seen, null);

    // Upstream errors pass through.
    globalThis.fetch = async () => new Response(
      JSON.stringify({ error: { message: "bad key" } }),
      { status: 401, headers: { "content-type": "application/json" } });
    res = await worker.fetch(jsonReq("/api/ai/chat", "POST", body, auth), e);
    assert.equal(res.status, 401);
  } finally {
    globalThis.fetch = realFetch;
  }

  // Not configured: clear error naming the secrets to add.
  const bare = env();
  res = await worker.fetch(jsonReq("/api/ai/chat", "POST", body, auth), bare);
  assert.equal(res.status, 503);
  assert.match((await res.json()).error, /AI_BASE_URL/);
  res = await worker.fetch(req("/api/ai/models", { headers: auth }), bare);
  assert.equal((await res.json()).configured, false);
});

test("ai models: upstream /models when AI_MODELS unset, cached, failure allows manual", async () => {
  const auth = { "cf-access-authenticated-user-email": "friend@example.com" };
  const e = env();
  e.AI_BASE_URL = "https://models.example.com/v1";
  e.AI_API_KEY = "sk-upstream";
  const realFetch = globalThis.fetch;
  let calls = 0;
  let seen = null;
  globalThis.fetch = async (url, opts) => {
    calls += 1;
    seen = { url, opts };
    return new Response(JSON.stringify({ data: [
      { id: "model-a" }, { id: "model-b" }, { id: "model-a" }, { id: "" }, {},
    ] }), { status: 200, headers: { "content-type": "application/json" } });
  };
  try {
    let res = await worker.fetch(req("/api/ai/models", { headers: auth }), e);
    assert.equal(res.status, 200);
    const cfg = await res.json();
    assert.equal(cfg.configured, true);
    assert.equal(cfg.source, "upstream");
    assert.deepEqual(cfg.models, ["model-a", "model-b"]);
    assert.equal(cfg.defaultModel, "model-a");
    assert.equal(seen.url, "https://models.example.com/v1/models");
    assert.equal(seen.opts.headers.authorization, "Bearer sk-upstream");
    assert.ok(!JSON.stringify(cfg).includes("sk-upstream"));

    // Second call hits the in-isolate cache, not upstream.
    res = await worker.fetch(req("/api/ai/models", { headers: auth }), e);
    assert.deepEqual((await res.json()).models, ["model-a", "model-b"]);
    assert.equal(calls, 1);

    // AI_DEFAULT_MODEL wins as default.
    e.AI_DEFAULT_MODEL = "model-b";
    res = await worker.fetch(req("/api/ai/models", { headers: auth }), e);
    assert.equal((await res.json()).defaultModel, "model-b");
    delete e.AI_DEFAULT_MODEL;

    // Chat with a manually typed model is allowed (no allowlist unset).
    globalThis.fetch = async () => new Response(
      JSON.stringify({ choices: [{ message: { content: "はい" } }] }),
      { status: 200, headers: { "content-type": "application/json" } });
    res = await worker.fetch(jsonReq("/api/ai/chat", "POST", {
      model: "manual/model", messages: [{ role: "user", content: "hi" }],
    }, auth), e);
    assert.equal(res.status, 200);

    // Upstream failure: clear error, empty list, manual entry still possible.
    const e2 = env();
    e2.AI_BASE_URL = "https://broken.example.com/v1";
    e2.AI_API_KEY = "sk-bad";
    globalThis.fetch = async () => new Response("nope", { status: 401 });
    res = await worker.fetch(req("/api/ai/models", { headers: auth }), e2);
    assert.equal(res.status, 200);
    const bad = await res.json();
    assert.deepEqual(bad.models, []);
    assert.match(bad.error, /モデルリストを取れませんでした/);
    assert.match(bad.error, /モデル名を書いて/);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("regression: blindDone clamped to 0..3, score to 0..100", async () => {
  const e = env();
  await worker.fetch(jsonReq("/api/admin/episodes", "POST", episodeBody,
    { authorization: "Bearer test-admin" }), e);
  const auth = { "cf-access-authenticated-user-email": "a@example.com" };
  for (const [given, want] of [[-5, 0], [0, 0], [2, 2], [3, 3], [4, 3], [99, 3], ["x", 0]]) {
    await worker.fetch(jsonReq("/api/progress/2026-12-17", "PUT",
      { blindDone: given, score: 999 }, auth), e);
    const res = await worker.fetch(req("/api/episodes/2026-12-17", { headers: auth }), e);
    const { progress } = await res.json();
    assert.equal(progress.blindDone, want, `blindDone=${given}`);
    assert.equal(progress.score, 100);
  }
});

test("regression: save route answers JSON 401, never a redirect (Access scope)", async () => {
  const e = env();
  await worker.fetch(jsonReq("/api/admin/episodes", "POST", episodeBody,
    { authorization: "Bearer test-admin" }), e);
  // Unauthenticated save: Worker itself refuses with JSON. If Access ever
  // intercepts /api/* again this becomes a 302 to a login page in prod;
  // the panel config is outside the repo (see INVARIANTS.md), but the
  // Worker-side contract and routing config are pinned here.
  let res = await worker.fetch(jsonReq("/api/progress/2026-12-17", "PUT",
    { status: "done" }), e);
  assert.equal(res.status, 401);
  assert.match(res.headers.get("content-type"), /application\/json/);
  const toml = readFileSync(new URL("../wrangler.toml", import.meta.url), "utf8");
  assert.match(toml, /run_worker_first\s*=\s*\[\s*"\/api\/\*"\s*\]/);
  // Transcript area contract: detail always carries isOwner/loggedIn so the
  // UI can explain instead of silently hiding (2026-12-18 "transcript gone").
  res = await worker.fetch(req("/api/episodes/2026-12-17"), e);
  const detail = await res.json();
  assert.equal(detail.isOwner, false);
  assert.equal(detail.loggedIn, false);
});

test("latest episode in one request; transcript still owner-only there", async () => {
  const e = env();
  const secret = "LATEST-SECRET";
  await worker.fetch(jsonReq("/api/admin/episodes", "POST",
    { ...episodeBody, date: "2020-01-01", issueNo: 1 },
    { authorization: "Bearer test-admin" }), e);
  await worker.fetch(jsonReq("/api/admin/episodes", "POST",
    { ...episodeBody, date: "2020-01-03", issueNo: 2, transcriptText: secret },
    { authorization: "Bearer test-admin" }), e);
  let res = await worker.fetch(req("/api/episodes/latest"), e);
  assert.equal(res.status, 200);
  const text = await res.text();
  assert.ok(!text.includes(secret));
  assert.equal(JSON.parse(text).episode.date, "2020-01-03");
  res = await worker.fetch(req("/api/episodes/latest",
    { headers: { "cf-access-authenticated-user-email": "iamchinnsenn@gmail.com" } }), e);
  assert.equal((await res.json()).episode.transcriptText, secret);
  // Empty DB: clean 404 JSON.
  res = await worker.fetch(req("/api/episodes/latest"), env());
  assert.equal(res.status, 404);
});

test("stats: streak, first-listen rating, recordings; per-email isolated", async () => {
  const e = env();
  const admin = { authorization: "Bearer test-admin" };
  for (const [date, issueNo] of [["2026-12-17", 1], ["2026-12-18", 2],
      ["2026-12-19", 3], ["2026-12-20", 4]]) {
    const res = await worker.fetch(jsonReq("/api/admin/episodes", "POST",
      { ...episodeBody, date, issueNo }, admin), e);
    assert.equal(res.status, 201);
  }
  async function loginCookie(email) {
    const res = await worker.fetch(req("/api/login",
      { headers: { "cf-access-authenticated-user-email": email } }), e);
    return res.headers.get("set-cookie").split(";")[0];
  }
  const cookieA = await loginCookie("a@example.com");
  const cookieB = await loginCookie("b@example.com");

  // Anonymous cannot see anyone's stats.
  let res = await worker.fetch(req("/api/stats?today=2026-12-20"), e);
  assert.equal(res.status, 401);

  // A practises 12-17, 12-18, 12-19 (JST), rates first listen, records once.
  const put = (date, body, cookie) => worker.fetch(
    jsonReq(`/api/progress/${date}`, "PUT", body, { cookie }), e);
  await put("2026-12-17", { status: "done", blindDone: 3, firstListenPct: 30 }, cookieA);
  await put("2026-12-18", { status: "in_progress", blindDone: 1, firstListenPct: 50 }, cookieA);
  await put("2026-12-19", { status: "done", blindDone: 3, firstListenPct: 140 }, cookieA);
  // B only touches 12-19, no rating.
  await put("2026-12-19", { status: "done", blindDone: 3 }, cookieB);
  // Backdate updated_at (UTC) so JST activity days are 17/18/19 for A, 19 for B.
  const setDay = (email, epDate, utc) => setUpdated(e, utc, email, epDate);
  setDay("a@example.com", "2026-12-17", "2026-12-17 01:00:00");
  setDay("a@example.com", "2026-12-18", "2026-12-17 16:00:00"); // JST 12-18 01:00
  setDay("a@example.com", "2026-12-19", "2026-12-19 01:00:00");
  setDay("b@example.com", "2026-12-19", "2026-12-19 01:00:00");
  await e.RECORDINGS.put("a@example.com/2026-12-17", new Uint8Array([1]),
    { customMetadata: { durationSec: "42", updatedAt: "2026-12-17T01:00:00Z" } });
  await e.RECORDINGS.put("b@example.com/2026-12-19", new Uint8Array([1]),
    { customMetadata: { durationSec: "9", updatedAt: "2026-12-19T01:00:00Z" } });

  // 12-20 not yet practised: streak survives until the day ends.
  res = await worker.fetch(req("/api/stats?today=2026-12-20",
    { headers: { cookie: cookieA } }), e);
  assert.equal(res.status, 200);
  let data = await res.json();
  assert.deepEqual(data.streak, { current: 3, longest: 3, totalDays: 3,
    todayDone: false, lastDate: "2026-12-19" });
  // Rating clamped to 100, ordered by episode date.
  assert.deepEqual(data.ratings.map((r) => [r.issueNo, r.pct]),
    [[1, 30], [2, 50], [3, 100]]);
  assert.deepEqual(data.recordings.map((r) => [r.date, r.issueNo, r.durationSec]),
    [["2026-12-17", 1, 42]]);

  // A missed day breaks the current streak, longest is kept.
  res = await worker.fetch(req("/api/stats?today=2026-12-21",
    { headers: { cookie: cookieA } }), e);
  data = await res.json();
  assert.equal(data.streak.current, 0);
  assert.equal(data.streak.longest, 3);

  // B sees only own numbers: 1 day, no ratings, own recording only.
  res = await worker.fetch(req("/api/stats?today=2026-12-20",
    { headers: { cookie: cookieB } }), e);
  data = await res.json();
  assert.equal(data.streak.current, 1);
  assert.deepEqual(data.ratings, []);
  assert.deepEqual(data.recordings.map((r) => r.date), ["2026-12-19"]);

  // Rating round-trips through episode detail; old rows stay null.
  res = await worker.fetch(req("/api/episodes/2026-12-18",
    { headers: { cookie: cookieA } }), e);
  assert.equal((await res.json()).progress.firstListenPct, 50);
  res = await worker.fetch(req("/api/episodes/2026-12-19",
    { headers: { cookie: cookieB } }), e);
  assert.equal((await res.json()).progress.firstListenPct, null);
});

test("speaking gate: done needs retell or skip; transcript stays private", async () => {
  const e = env();
  await worker.fetch(jsonReq("/api/admin/episodes", "POST", episodeBody,
    { authorization: "Bearer test-admin" }), e);
  const login = async (email) => {
    const res = await worker.fetch(req("/api/login",
      { headers: { "cf-access-authenticated-user-email": email } }), e);
    return res.headers.get("set-cookie").split(";")[0];
  };
  const cookieA = await login("a@example.com");
  const cookieB = await login("b@example.com");
  const put = (body, cookie) => worker.fetch(
    jsonReq("/api/progress/2026-12-17", "PUT", body, { cookie }), e);
  const statusOf = async (cookie) => {
    const res = await worker.fetch(req("/api/episodes/2026-12-17",
      { headers: cookie ? { cookie } : {} }), e);
    return res.json();
  };
  // Manual status is retired: claiming done does nothing by itself.
  await put({ status: "done" }, cookieA);
  assert.equal((await statusOf(cookieA)).episode.status, "not_started");
  // Skip alone is not completion either: the five steps decide.
  await put({ status: "done", retellSkipped: true }, cookieA);
  assert.equal((await statusOf(cookieA)).episode.status, "in_progress");
  await put({ blindDone: 3, score: 3, shadowing: [true, false, false],
    retellSkipped: true }, cookieA);
  assert.equal((await statusOf(cookieA)).episode.status, "done");
  // Speaking + all steps; score clamped; transcript round-trips to owner only.
  await put({ blindDone: 3, score: 4, shadowing: [true, false, false],
    retellDone: true, retellScore: 140,
    retellTranscript: "自分の言葉で話しました" }, cookieB);
  const detailB = await statusOf(cookieB);
  assert.equal(detailB.episode.status, "done");
  assert.equal(detailB.progress.retellScore, 100);
  assert.equal(detailB.progress.retellTranscript, "自分の言葉で話しました");
  const detailA = await statusOf(cookieA);
  assert.ok(!JSON.stringify(detailA).includes("自分の言葉で話しました"));
  const anon = await statusOf(null);
  assert.ok(!JSON.stringify(anon).includes("自分の言葉で話しました"));
  setUpdated(e, "2026-12-19 01:00:00");
  // Stats: scores + skip count, per-email, no transcript anywhere.
  let res = await worker.fetch(req("/api/stats?today=2026-12-20",
    { headers: { cookie: cookieA } }), e);
  let data = await res.json();
  assert.equal(data.skipCount, 1);
  assert.deepEqual(data.retellScores, []);
  assert.ok(!JSON.stringify(data).includes("自分の言葉"));
  res = await worker.fetch(req("/api/stats?today=2026-12-20",
    { headers: { cookie: cookieB } }), e);
  data = await res.json();
  assert.equal(data.skipCount, 0);
  assert.deepEqual(data.retellScores.map((r) => [r.issueNo, r.score]), [[1, 100]]);
});

test("stepPrompts round-trip, shadow timestamp derived, survive rewrite", async () => {
  const e = env();
  const stepPrompts = {
    retell: [{ jp: "なぜ気持ちが変わったか言ってください。", zh: "说说为什么心情变了" }],
    apply: { jp: "自分の仕事のことで言ってください。", zh: "套到自己的工作" },
    frameTasks: ["○○に自分の仕事を入れて言ってください。"],
    shadow: [{ text: "最初はカフェで働きました。", note: "关键句" }],
  };
  const body = { ...episodeBody, stepPrompts,
    transcriptLines: [{ t: 300, text: "最初はカフェで働きました。" },
                      { t: 308, text: "次の文です。" }] };
  let res = await worker.fetch(jsonReq("/api/admin/episodes", "POST", body,
    { authorization: "Bearer test-admin" }), e);
  assert.equal(res.status, 201);
  res = await worker.fetch(req(`/api/episodes/${episodeBody.date}`), e);
  let data = await res.json();
  assert.equal(data.episode.stepPrompts.retell[0].jp, stepPrompts.retell[0].jp);
  assert.equal(data.episode.stepPrompts.shadow[0].t, 300);
  assert.equal(data.episode.stepPrompts.shadow[0].next, 308);
  // rewrite without stepPrompts keeps existing (and transcript)
  res = await worker.fetch(jsonReq("/api/admin/episodes", "POST",
    { ...episodeBody }, { authorization: "Bearer test-admin" }), e);
  assert.equal(res.status, 201);
  res = await worker.fetch(req(`/api/episodes/${episodeBody.date}`), e);
  data = await res.json();
  assert.equal(data.episode.stepPrompts.apply.zh, "套到自己的工作");
  assert.equal(data.episode.stepPrompts.shadow[0].t, 300);
});

test("ai check: structured feedback saved per email, counts, re-check replaces", async () => {
  const e = env();
  e.AI_BASE_URL = "https://ai.example.com/v1";
  e.AI_API_KEY = "sk-test";
  await worker.fetch(jsonReq("/api/admin/episodes", "POST",
    { ...episodeBody, expressions: [{ text: "○○のために、○○をしました" }] },
    { authorization: "Bearer test-admin" }), e);
  const authA = { "cf-access-authenticated-user-email": "a@example.com" };
  const authB = { "cf-access-authenticated-user-email": "b@example.com" };
  const realFetch = globalThis.fetch;
  let sentBody = null;
  let reply = JSON.stringify({
    verdict: "wrong",
    errors: [
      { type: "particle", original: "仕事をため", corrected: "仕事のため",
        explanation: "「ため」の前は「の」です。" },
      { type: "bogus", original: "行きましたです", corrected: "行きました",
        explanation: "二重の丁寧です。" },
    ],
    corrected: "仕事のために、勉強をしました。",
    comment: "框架用对了，只改助词。",
  });
  globalThis.fetch = async (url, opts) => {
    sentBody = JSON.parse(opts.body);
    return new Response(JSON.stringify(
      { choices: [{ message: { content: reply } }] }),
      { status: 200, headers: { "content-type": "application/json" } });
  };
  try {
    // Unauthenticated: 401, nothing saved.
    let res = await worker.fetch(jsonReq("/api/ai/check", "POST",
      { date: "2026-12-17", kind: "frame", text: "仕事をために勉強しました" }), e);
    assert.equal(res.status, 401);
    // Empty text / bad kind: 400.
    res = await worker.fetch(jsonReq("/api/ai/check", "POST",
      { date: "2026-12-17", kind: "frame", text: "  " }, authA), e);
    assert.equal(res.status, 400);
    res = await worker.fetch(jsonReq("/api/ai/check", "POST",
      { date: "2026-12-17", kind: "nope", text: "文です" }, authA), e);
    assert.equal(res.status, 400);

    res = await worker.fetch(jsonReq("/api/ai/check", "POST", {
      date: "2026-12-17", kind: "frame", model: "m1",
      text: "仕事をために、勉強をしましたです",
      frameText: "○○のために、○○をしました", task: "自分の仕事のことで言ってください",
    }, authA), e);
    assert.equal(res.status, 200);
    const checked = await res.json();
    assert.equal(checked.verdict, "wrong");
    assert.equal(checked.saved, 2);
    assert.equal(checked.errors[1].type, "other"); // unknown type normalised
    // Prompt construction: frame, task, sentence, JSON-only, no Chinese IT words rule.
    const prompt = sentBody.messages.map((m) => m.content).join("\n");
    assert.match(prompt, /○○のために、○○をしました/);
    assert.match(prompt, /自分の仕事のことで言ってください/);
    assert.match(prompt, /仕事をために、勉強をしましたです/);
    assert.match(prompt, /只输出 JSON/);
    assert.match(prompt, /不要混入中文 IT 词汇/);
    assert.equal(sentBody.stream, false);

    // Own list + counts; other email sees nothing; stats carries summary.
    res = await worker.fetch(req("/api/corrections", { headers: authA }), e);
    let list = await res.json();
    assert.equal(list.total, 2);
    assert.equal(list.byType.particle, 1);
    assert.equal(list.corrections[0].originalText, "仕事をために、勉強をしましたです");
    assert.equal(list.corrections[0].correctedText, "仕事のために、勉強をしました。");
    res = await worker.fetch(req("/api/corrections", { headers: authB }), e);
    assert.equal((await res.json()).total, 0);
    res = await worker.fetch(req("/api/corrections"), e);
    assert.equal(res.status, 401);
    res = await worker.fetch(req("/api/stats", { headers: authA }), e);
    assert.equal((await res.json()).corrections.total, 2);
    // Public episode detail never carries corrections.
    res = await worker.fetch(req("/api/episodes/2026-12-17"), e);
    assert.ok(!(await res.text()).includes("仕事をために"));

    // Re-check same sentence, now clean (fenced JSON): old errors replaced.
    reply = "```json\n" + JSON.stringify({ verdict: "ok", errors: [],
      corrected: "仕事をために、勉強をしましたです", comment: "大丈夫です。" }) + "\n```";
    res = await worker.fetch(jsonReq("/api/ai/check", "POST", {
      date: "2026-12-17", kind: "frame", model: "m1",
      text: "仕事をために、勉強をしましたです",
    }, authA), e);
    assert.equal((await res.json()).saved, 0);
    res = await worker.fetch(req("/api/corrections", { headers: authA }), e);
    assert.equal((await res.json()).total, 0);

    // Unparseable upstream reply: 502, nothing saved.
    reply = "すみません、よく分かりません。";
    res = await worker.fetch(jsonReq("/api/ai/check", "POST", {
      date: "2026-12-17", kind: "retell", model: "m1", text: "カフェで働きました",
    }, authA), e);
    assert.equal(res.status, 502);
    assert.equal(countCorrections(e), 0);
    // Retell prompt tells the model ASR homophones are not errors.
    assert.match(sentBody.messages.map((m) => m.content).join("\n"),
      /音声認識の文字起こし/);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("frameQuestions: length gate, dropped whole, survive rewrite omission", async () => {
  const e = env();
  const expressions = [{ text: "○○のために、○○をしました" },
                       { text: "○○したので、○○です" }];
  const frameQuestions = [
    { jp: "何のために日本語を勉強していますか。", zh: "为什么学日语" },
    { jp: "最近、忙しかったですか。", zh: "最近忙吗" },
  ];
  const post = (body) => worker.fetch(jsonReq("/api/admin/episodes", "POST",
    body, { authorization: "Bearer test-admin" }), e);
  // Own IP: the shared in-memory GET bucket is near its limit by now.
  const detail = async () => (await (await worker.fetch(
    req(`/api/episodes/${episodeBody.date}`,
      { headers: { "cf-connecting-ip": "203.0.113.4" } }), e)).json()).episode;

  let res = await post({ ...episodeBody, expressions, stepPrompts: {
    frameTasks: ["課題1です。", "課題2です。"], frameQuestions } });
  assert.equal(res.status, 201);
  assert.deepEqual((await detail()).stepPrompts.frameQuestions, frameQuestions);

  // Rewrite carrying stepPrompts but omitting frameQuestions keeps them.
  res = await post({ ...episodeBody, expressions, stepPrompts: {
    frameTasks: ["新しい課題1です。", "新しい課題2です。"] } });
  assert.equal(res.status, 201);
  let ep = await detail();
  assert.deepEqual(ep.stepPrompts.frameQuestions, frameQuestions);
  assert.equal(ep.stepPrompts.frameTasks[0], "新しい課題1です。");

  // Rewrite omitting stepPrompts whole keeps them too (INVARIANTS 17).
  res = await post({ ...episodeBody, expressions });
  assert.equal(res.status, 201);
  assert.deepEqual((await detail()).stepPrompts.frameQuestions, frameQuestions);

  // Wrong length (or an empty jp) drops the whole list; the frontend
  // then falls back to frameTasks text.
  res = await post({ ...episodeBody, expressions, stepPrompts: {
    frameTasks: ["課題1です。", "課題2です。"],
    frameQuestions: [frameQuestions[0]] } });
  assert.equal(res.status, 201);
  assert.deepEqual((await detail()).stepPrompts.frameQuestions, []);
  res = await post({ ...episodeBody, expressions, stepPrompts: {
    frameQuestions: [frameQuestions[0], { jp: "  ", zh: "" }] } });
  assert.equal(res.status, 201);
  assert.deepEqual((await detail()).stepPrompts.frameQuestions, []);

  // Kept questions are still length-gated against new expressions.
  res = await post({ ...episodeBody, expressions, stepPrompts: { frameQuestions } });
  assert.equal(res.status, 201);
  res = await post({ ...episodeBody, expressions: [expressions[0]],
    stepPrompts: { frameTasks: ["課題1です。"] } });
  assert.equal(res.status, 201);
  ep = await detail();
  assert.deepEqual(ep.stepPrompts.frameQuestions, []);
});

test("ai check answer: usedFrame parsed/defaulted, per-email, re-check replaces, 502 keeps rows", async () => {
  const e = env();
  e.AI_BASE_URL = "https://ai.example.com/v1";
  e.AI_API_KEY = "test-key";
  await worker.fetch(jsonReq("/api/admin/episodes", "POST",
    { ...episodeBody, expressions: [{ text: "○○のために、○○をしました" }] },
    { authorization: "Bearer test-admin" }), e);
  const ip = { "cf-connecting-ip": "203.0.113.4" };
  const authA = { "cf-access-authenticated-user-email": "a@example.com", ...ip };
  const authB = { "cf-access-authenticated-user-email": "b@example.com", ...ip };
  const realFetch = globalThis.fetch;
  let sentBody = null;
  let reply = JSON.stringify({
    verdict: "minor", usedFrame: true,
    errors: [{ type: "particle", original: "仕事をため",
      corrected: "仕事のため", explanation: "「ため」の前は「の」です。" }],
    corrected: "仕事のために、日本語を勉強しています。",
    comment: "框架用上了。",
  });
  globalThis.fetch = async (url, opts) => {
    sentBody = JSON.parse(opts.body);
    return new Response(JSON.stringify(
      { choices: [{ message: { content: reply } }] }),
      { status: 200, headers: { "content-type": "application/json" } });
  };
  const answer = (headers) => worker.fetch(jsonReq("/api/ai/check", "POST", {
    date: "2026-12-17", kind: "answer", model: "m1",
    text: "仕事をために、日本語を勉強しています",
    frameText: "○○のために、○○をしました",
    task: "何のために日本語を勉強していますか。",
  }, headers), e);
  try {
    // Unauthenticated: 401. Unknown kind: still rejected.
    assert.equal((await answer({})).status, 401);
    let res = await worker.fetch(jsonReq("/api/ai/check", "POST",
      { date: "2026-12-17", kind: "nope", text: "文です" }, authA), e);
    assert.equal(res.status, 400);

    res = await answer(authA);
    assert.equal(res.status, 200);
    const checked = await res.json();
    assert.equal(checked.usedFrame, true);
    assert.equal(checked.saved, 1);
    // Prompt: spoken-answer transcript, homophones not errors, judge
    // whether the question was answered and the frame used.
    const prompt = sentBody.messages.map((m) => m.content).join("\n");
    assert.match(prompt, /声で答えた文の音声認識の文字起こし/);
    assert.match(prompt, /同音の漢字の違い/);
    assert.match(prompt, /質問に答えているか/);
    assert.match(prompt, /フレームを使っているか/);
    assert.match(prompt, /"usedFrame":true/);
    assert.match(prompt, /何のために日本語を勉強していますか/);

    // Saved per email under kind=answer; the other email sees nothing.
    res = await worker.fetch(req("/api/corrections", { headers: authA }), e);
    let list = await res.json();
    assert.equal(list.total, 1);
    assert.equal(list.corrections[0].kind, "answer");
    res = await worker.fetch(req("/api/corrections", { headers: authB }), e);
    assert.equal((await res.json()).total, 0);

    // Re-check the same sentence: missing usedFrame reads as false and
    // the old error is replaced, not double-counted.
    reply = JSON.stringify({
      verdict: "wrong",
      errors: [{ type: "meaning", original: "仕事をために",
        corrected: "仕事のために", explanation: "框架没用对。" }],
      corrected: "仕事のために、日本語を勉強しています。",
      comment: "再试一次。",
    });
    res = await answer(authA);
    assert.equal((await res.json()).usedFrame, false);
    res = await worker.fetch(req("/api/corrections", { headers: authA }), e);
    list = await res.json();
    assert.equal(list.total, 1);
    assert.equal(list.corrections[0].type, "meaning");

    // Unparseable upstream reply: 502 and the saved row stays.
    reply = "すみません、よく分かりません。";
    res = await answer(authA);
    assert.equal(res.status, 502);
    assert.equal(countCorrections(e), 1);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("quick capture: atSec saved, duplicates merge, edit resets explanation", async () => {
  const e = env();
  await worker.fetch(jsonReq("/api/admin/episodes", "POST", episodeBody,
    { authorization: "Bearer test-admin" }), e);
  async function loginCookie(email) {
    const res = await worker.fetch(req("/api/login",
      { headers: { "cf-access-authenticated-user-email": email } }), e);
    return res.headers.get("set-cookie").split(";")[0];
  }
  const cookieA = await loginCookie("a@example.com");
  const cookieB = await loginCookie("b@example.com");

  // Quick capture while listening carries the playback position.
  let res = await worker.fetch(jsonReq("/api/uncertain-words", "POST",
    { date: "2026-12-17", heardText: "割り切って", atSec: 321.6 },
    { cookie: cookieA }), e);
  assert.equal(res.status, 201);
  const { id, atSec } = await res.json();
  assert.equal(atSec, 322); // rounded whole seconds

  // Same word again (step 5 form / right-click): merged, not duplicated,
  // and the first position is kept.
  res = await worker.fetch(jsonReq("/api/uncertain-words", "POST",
    { date: "2026-12-17", heardText: "割り切って", context: "前後の文", atSec: 350 },
    { cookie: cookieA }), e);
  assert.equal(res.status, 200);
  const merged = await res.json();
  assert.equal(merged.id, id);
  assert.equal(merged.deduped, true);
  assert.equal(merged.atSec, 322);
  res = await worker.fetch(req("/api/episodes/2026-12-17",
    { headers: { cookie: cookieA } }), e);
  let detail = await res.json();
  assert.equal(detail.uncertainWords.length, 1);
  assert.equal(detail.uncertainWords[0].atSec, 322);
  assert.equal(detail.uncertainWords[0].context, "前後の文");

  // A word first noted without a position gains one on re-capture.
  res = await worker.fetch(jsonReq("/api/uncertain-words", "POST",
    { date: "2026-12-17", heardText: "推薦" }, { cookie: cookieA }), e);
  const id2 = (await res.json()).id;
  res = await worker.fetch(jsonReq("/api/uncertain-words", "POST",
    { date: "2026-12-17", heardText: "推薦", atSec: 400 }, { cookie: cookieA }), e);
  assert.equal((await res.json()).atSec, 400);

  // Garbage positions become null, never an error; old rows read as null.
  res = await worker.fetch(jsonReq("/api/uncertain-words", "POST",
    { date: "2026-12-17", heardText: "変な値", atSec: "abc" }, { cookie: cookieA }), e);
  assert.equal((await res.json()).atSec, null);

  // Admin explanation, then user edits the word: explanation is cleared.
  await worker.fetch(jsonReq(`/api/admin/uncertain-words/${id}`, "PATCH", {
    reading: "わりきって", meaning: "想开", difference: "", example: "割り切って考えます。",
  }, { authorization: "Bearer test-admin" }), e);
  res = await worker.fetch(jsonReq(`/api/uncertain-words/${id}`, "PATCH",
    { heardText: "割り切る", context: "直した" }, { cookie: cookieA }), e);
  assert.equal(res.status, 200);
  res = await worker.fetch(req("/api/episodes/2026-12-17",
    { headers: { cookie: cookieA } }), e);
  detail = await res.json();
  const edited = detail.uncertainWords.find((w) => w.id === id);
  assert.equal(edited.heardText, "割り切る");
  assert.equal(edited.status, "待讲解");
  assert.equal(edited.meaning, "");
  assert.equal(edited.atSec, 322); // position kept when not sent

  // Editing into an existing word conflicts; other users cannot edit.
  res = await worker.fetch(jsonReq(`/api/uncertain-words/${id}`, "PATCH",
    { heardText: "推薦" }, { cookie: cookieA }), e);
  assert.equal(res.status, 409);
  res = await worker.fetch(jsonReq(`/api/uncertain-words/${id2}`, "PATCH",
    { heardText: "乗っ取り" }, { cookie: cookieB }), e);
  assert.equal(res.status, 404);
  res = await worker.fetch(jsonReq(`/api/uncertain-words/${id2}`, "PATCH",
    { heardText: "乗っ取り" }), e);
  assert.equal(res.status, 401);
});

test("step5 queue: context lines owner-only, status mark per-user", async () => {
  const e = env();
  const body = { ...episodeBody, transcriptLines: [
    { t: 295, text: "前の文です。" },
    { t: 305, text: "カフェで働きました。" },
    { t: 315, text: "次の文です。" },
    { t: 325, text: "最後の文です。" }] };
  const up = await worker.fetch(jsonReq("/api/admin/episodes", "POST", body,
    { authorization: "Bearer test-admin" }), e);
  assert.equal(up.status, 201, await up.text());
  const owner = { "cf-access-authenticated-user-email": "iamchinnsenn@gmail.com" };
  const friend = { "cf-access-authenticated-user-email": "friend@example.com" };
  let res = await worker.fetch(jsonReq("/api/uncertain-words", "POST",
    { date: "2026-12-17", heardText: "カフェ", atSec: 308 }, owner), e);
  assert.equal(res.status, 201);
  const { id } = await res.json();

  // Anonymous 401; owner gets prev/current/next with current flagged.
  assert.equal((await worker.fetch(req(`/api/uncertain-words/${id}/context`), e)).status, 401);
  res = await worker.fetch(req(`/api/uncertain-words/${id}/context`, { headers: owner }), e);
  let data = await res.json();
  assert.equal(data.lines.length, 3);
  assert.equal(data.lines[1].text, "カフェで働きました。");
  assert.equal(data.lines[1].current, true);
  // Friend cannot read owner's word context at all.
  res = await worker.fetch(req(`/api/uncertain-words/${id}/context`, { headers: friend }), e);
  assert.equal(res.status, 404);
  // Friend's own word: no transcript lines (owner-only material).
  res = await worker.fetch(jsonReq("/api/uncertain-words", "POST",
    { date: "2026-12-17", heardText: "カフェ", atSec: 308 }, friend), e);
  const fid = (await res.json()).id;
  res = await worker.fetch(req(`/api/uncertain-words/${fid}/context`, { headers: friend }), e);
  data = await res.json();
  assert.deepEqual(data.lines, []);
  assert.equal(data.ownerOnly, true);

  // Status-only mark: owner marks done; friend cannot mark owner's word.
  res = await worker.fetch(jsonReq(`/api/uncertain-words/${id}`, "PATCH",
    { status: "已讲解" }, friend), e);
  assert.equal(res.status, 404);
  res = await worker.fetch(jsonReq(`/api/uncertain-words/${id}`, "PATCH",
    { status: "已讲解" }, owner), e);
  assert.equal(res.status, 200);
  res = await worker.fetch(req("/api/episodes/2026-12-17", { headers: owner }), e);
  assert.equal((await res.json()).uncertainWords[0].status, "已讲解");
});

test("stats dayScores: weighted, AI errors counted, per-email", async () => {
  const e = env();
  const body = { ...episodeBody,
    questions: [1, 2, 3, 4].map((i) => ({ question: `q${i}`,
      options: ["a", "b"], answer: 0, explanation: "" })) };
  await worker.fetch(jsonReq("/api/admin/episodes", "POST", body,
    { authorization: "Bearer test-admin" }), e);
  const login = async (email) => {
    const res = await worker.fetch(req("/api/login",
      { headers: { "cf-access-authenticated-user-email": email } }), e);
    return res.headers.get("set-cookie").split(";")[0];
  };
  const cookieA = await login("a@example.com");
  const cookieB = await login("b@example.com");
  await worker.fetch(jsonReq("/api/progress/2026-12-17", "PUT",
    { blindDone: 3, score: 3, shadowing: [true], retellDone: true,
      retellScore: 80 }, { cookie: cookieA }), e);
  setUpdated(e, "2026-12-19 01:00:00");
  // Two AI errors for A via direct correction rows in mock state.
  addCorrections(e,
    { id: 1, episode_id: 1, user_email: "a@example.com", kind: "frame",
      original_text: "x", error_type: "particle", error_original: "x",
      corrected_text: "y", explanation: "", created_at: "now" },
    { id: 2, episode_id: 1, user_email: "a@example.com", kind: "frame",
      original_text: "z", error_type: "tense", error_original: "z",
      corrected_text: "y", explanation: "", created_at: "now" });
  let res = await worker.fetch(req("/api/stats?today=2026-12-20",
    { headers: { cookie: cookieA } }), e);
  let data = await res.json();
    // (50*80 + 30*75 + 20*60) / 100 = 74.5 -> 75? Math.round(74.5)=75? 7450/100=74.5
  assert.deepEqual(data.dayScores.map((r) => [r.issueNo, r.score]),
    [[1, Math.round((50 * 80 + 30 * 75 + 20 * 60) / 100)]]);
  res = await worker.fetch(req("/api/stats?today=2026-12-20",
    { headers: { cookie: cookieB } }), e);
  data = await res.json();
  assert.deepEqual(data.dayScores, []);
});

test("retellCheckpoints round-trip and survive rewrite without them", async () => {
  const e = env();
  const retellCheckpoints = [
    { t: 330, jp: "ここまでの移動を一文で言ってください。", zh: "说移动" },
    { t: 370, jp: "ここまでの気持ちを一文で言ってください。", zh: "说感受" },
    { t: 409, jp: "最後までを一文で言ってください。", zh: "说结尾" }, // segEnd-1 is allowed
  ];
  let res = await worker.fetch(jsonReq("/api/admin/episodes", "POST",
    { ...episodeBody, retellCheckpoints },
    { authorization: "Bearer test-admin" }), e);
  assert.equal(res.status, 201);
  res = await worker.fetch(req("/api/episodes/2026-12-17"), e);
  let data = await res.json();
  assert.deepEqual(data.episode.retellCheckpoints, retellCheckpoints);
  // rewrite without the field keeps the old value
  res = await worker.fetch(jsonReq("/api/admin/episodes", "POST", episodeBody,
    { authorization: "Bearer test-admin" }), e);
  assert.equal(res.status, 201);
  res = await worker.fetch(req("/api/episodes/latest"), e);
  data = await res.json();
  assert.deepEqual(data.episode.retellCheckpoints, retellCheckpoints);
});

test("invalid retellCheckpoints are dropped whole, detail returns []", async () => {
  const cp = (t) => ({ t, jp: "一文で言ってください。", zh: "" });
  const invalid = [
    [cp(330)],                                            // 1 point
    [cp(310), cp(340), cp(370), cp(395), cp(410)],        // 5 points
    [cp(370), cp(330)],                                   // not increasing
    [cp(299), cp(370)],                                   // before start+5
    [cp(330), cp(410)],                                   // last point at segEnd (races end handling)
    [cp(330), cp(411)],                                   // past segment end
    [cp(330), cp(340)],                                   // gap < 15s
    [cp(330), { t: 370, jp: "  ", zh: "" }],              // empty jp
    "nope",
  ];
  for (const retellCheckpoints of invalid) {
    const e = env();
    const res = await worker.fetch(jsonReq("/api/admin/episodes", "POST",
      { ...episodeBody, retellCheckpoints },
      { authorization: "Bearer test-admin" }), e);
    assert.equal(res.status, 201);
    const detail = await (await worker.fetch(
      req("/api/episodes/2026-12-17"), e)).json();
    assert.deepEqual(detail.episode.retellCheckpoints, [],
      JSON.stringify(retellCheckpoints));
  }
});

test("chunkRetells only in own progress, never public/other/stats", async () => {
  const e = env();
  await worker.fetch(jsonReq("/api/admin/episodes", "POST", episodeBody,
    { authorization: "Bearer test-admin" }), e);
  const authA = { "cf-access-authenticated-user-email": "a@example.com" };
  const authB = { "cf-access-authenticated-user-email": "b@example.com" };
  const chunkRetells = [
    { i: 0, durationSec: 8, transcript: "駅まで歩きました。", at: "2026-12-21T00:00:00Z" },
    { i: 1, durationSec: 999, transcript: "x".repeat(500), at: "" },
    { i: 2, durationSec: 0, transcript: "", skipped: true, at: "2026-12-21T00:01:00Z" },
    { i: 1, durationSec: 3, transcript: "dup", at: "" },
    { i: 9, durationSec: 3, transcript: "bad index", at: "" },
  ];
  let res = await worker.fetch(jsonReq("/api/progress/2026-12-17", "PUT",
    { blindDone: 1, chunkRetells }, authA), e);
  assert.equal(res.status, 200);
  // own progress: capped at 4, transcript <= 400, duration clamped, deduped
  res = await worker.fetch(req("/api/episodes/2026-12-17", { headers: authA }), e);
  let data = await res.json();
  assert.equal(data.progress.chunkRetells.length, 3);
  assert.equal(data.progress.chunkRetells[0].transcript, "駅まで歩きました。");
  assert.equal(data.progress.chunkRetells[1].durationSec, 180);
  assert.equal(data.progress.chunkRetells[1].transcript.length, 400);
  // skipped point persists (refresh must not stop there again)
  assert.equal(data.progress.chunkRetells[2].skipped, true);
  // omission on later save preserves chunk retells
  await worker.fetch(jsonReq("/api/progress/2026-12-17", "PUT",
    { blindDone: 2 }, authA), e);
  res = await worker.fetch(req("/api/episodes/2026-12-17", { headers: authA }), e);
  data = await res.json();
  assert.equal(data.progress.chunkRetells.length, 3);
  // public detail: no transcript anywhere
  res = await worker.fetch(req("/api/episodes/2026-12-17"), e);
  assert.ok(!(await res.text()).includes("駅まで歩きました"));
  // other account: own (empty) progress, no A transcript
  res = await worker.fetch(req("/api/episodes/2026-12-17", { headers: authB }), e);
  const textB = await res.text();
  assert.ok(!textB.includes("駅まで歩きました"));
  // stats: no transcript for A either
  res = await worker.fetch(req("/api/stats?today=2026-12-21", { headers: authA }), e);
  assert.ok(!(await res.text()).includes("駅まで歩きました"));
  // unauthenticated write rejected
  res = await worker.fetch(jsonReq("/api/progress/2026-12-17", "PUT",
    { chunkRetells }), e);
  assert.equal(res.status, 401);
});

test("shadow recordings: per-email isolation, 5 cap replaces oldest, limits", async () => {
  const e = env();
  await worker.fetch(jsonReq("/api/admin/episodes", "POST", episodeBody,
    { authorization: "Bearer test-admin" }), e);
  const audio = new Uint8Array([1, 2, 3, 4]);
  const ip = { "cf-connecting-ip": "203.0.113.3" }; // own rate-limit bucket
  const authA = { "cf-access-authenticated-user-email": "a@example.com", ...ip };
  const authB = { "cf-access-authenticated-user-email": "b@example.com", ...ip };
  const put = (a, headers = ip, qs = "duration=5&b=" + (a + 5), body = audio) =>
    worker.fetch(req(`/api/recordings/2026-12-17/shadow/${a}?${qs}`, {
      method: "PUT", headers: { "content-type": "audio/webm", ...headers }, body }), e);

  assert.equal((await put(300)).status, 401); // anonymous
  let res = await worker.fetch(req("/api/recordings/2026-12-17/shadow", { headers: ip }), e);
  assert.equal(res.status, 401);
  res = await put(300, authA);
  assert.equal(res.status, 200);
  assert.equal((await res.json()).recording.a, 300);
  // other user: list empty, audio 404; owner can play
  res = await worker.fetch(req("/api/recordings/2026-12-17/shadow", { headers: authB }), e);
  assert.deepEqual((await res.json()).recordings, []);
  res = await worker.fetch(req("/api/recordings/2026-12-17/shadow/300", { headers: authB }), e);
  assert.equal(res.status, 404);
  res = await worker.fetch(req("/api/recordings/2026-12-17/shadow/300", { headers: authA }), e);
  assert.equal(res.status, 200);
  // limits: duration > 30s, range > 30s, body > 2MB; exactly 30s passes
  assert.equal((await put(305, authA, "duration=30&b=335")).status, 200);
  assert.equal((await put(310, authA, "duration=31&b=315")).status, 413);
  assert.equal((await put(310, authA, "duration=5&b=341")).status, 413);
  assert.equal((await put(310, authA, "duration=5&b=315",
    new Uint8Array(2 * 1024 * 1024 + 1))).status, 413);
  // fill to 5, then 6th replaces oldest (300)
  for (const a of [310, 320, 330, 340]) assert.equal((await put(a, authA)).status, 200);
  // distinct updatedAt ordering: rewrite oldest marker via direct R2 meta
  res = await put(350, authA);
  assert.equal(res.status, 200);
  const list = (await res.json()).recordings;
  assert.equal(list.length, 5);
  assert.ok(!list.some((r) => r.a === 300), "oldest replaced");
  assert.ok(list.some((r) => r.a === 350));
  res = await worker.fetch(req("/api/recordings/2026-12-17/shadow/300", { headers: authA }), e);
  assert.equal(res.status, 404);
  // retelling recording interface unchanged alongside shadow keys
  res = await worker.fetch(req("/api/recordings/2026-12-17?duration=42", {
    method: "PUT", headers: { "content-type": "audio/webm", ...authA }, body: audio }), e);
  assert.equal(res.status, 200);
  res = await worker.fetch(req("/api/recordings/2026-12-17", { headers: authA }), e);
  assert.equal(res.status, 200);
  res = await worker.fetch(req("/api/recordings/2026-12-17/shadow", { headers: authA }), e);
  assert.equal((await res.json()).recordings.length, 5);
  // delete own shadow recording
  res = await worker.fetch(req("/api/recordings/2026-12-17/shadow/350",
    { method: "DELETE", headers: authA }), e);
  assert.equal(res.status, 200);
  res = await worker.fetch(req("/api/recordings/2026-12-17/shadow/350", { headers: authA }), e);
  assert.equal(res.status, 404);
});

test("extraSegments: validation, dropped invalid, survive rewrite omission", async () => {
  const admin = { authorization: "Bearer test-admin",
    "cf-connecting-ip": "203.0.113.5" };
  const detail = async (e) => (await (await worker.fetch(
    req("/api/episodes/2026-12-17",
      { headers: { "cf-connecting-ip": "203.0.113.5" } }), e)).json()).episode;
  // main segment is 295-410. Adjacent (touching) segments are kept,
  // sorted by start; transcript fields never ride along.
  {
    const e = env();
    const extraSegments = [
      { startSec: 410, endSec: 520, label: "続き", transcriptText: "秘密の文",
        retellCheckpoints: [
          { t: 445, jp: "ここまでを一文で言ってください。", zh: "" },
          { t: 485, jp: "ここまでを一文で言ってください。", zh: "" }],
        focusCards: [
          { title: "誰が", hint: "誰がしましたか。", zh: "" },
          { title: "否定", hint: "どこで否定しましたか。", zh: "" },
          { title: "理由", hint: "なぜですか。", zh: "" }] },
      { startSec: 175, endSec: 295, label: "前" },
    ];
    let res = await worker.fetch(jsonReq("/api/admin/episodes", "POST",
      { ...episodeBody, extraSegments }, admin), e);
    assert.equal(res.status, 201);
    const ep = await detail(e);
    assert.deepEqual(ep.extraSegments.map((s) => [s.startSec, s.endSec]),
      [[175, 295], [410, 520]]);
    assert.equal(ep.extraSegments[1].retellCheckpoints.length, 2);
    assert.equal(ep.extraSegments[1].focusCards.length, 3);
    res = await worker.fetch(req("/api/episodes/2026-12-17",
      { headers: { "cf-connecting-ip": "203.0.113.5" } }), e);
    assert.ok(!(await res.text()).includes("秘密の文"),
      "public detail carries no transcript");
    // rewrite omitting extraSegments keeps them; explicit [] clears
    await worker.fetch(jsonReq("/api/admin/episodes", "POST", episodeBody, admin), e);
    assert.equal((await detail(e)).extraSegments.length, 2);
    await worker.fetch(jsonReq("/api/admin/episodes", "POST",
      { ...episodeBody, extraSegments: [] }, admin), e);
    assert.deepEqual((await detail(e)).extraSegments, []);
  }
  // invalid segments dropped one by one; at most 2 kept
  const cases = [
    // 3 valid -> first 2 kept, 3rd dropped
    [[410, 520], [520, 640], [640, 760]],
    // overlap with main dropped, valid neighbour kept
    [[400, 500], [410, 520]],
    // overlap with each other: second dropped, adjacent third kept
    [[410, 520], [500, 610], [520, 640]],
    // <60s and >150s dropped; exactly 60/150 kept
    [[410, 469], [410, 561], [410, 470], [470, 620]],
    // before main overlapping main start dropped
    [[200, 320]],
  ];
  const kept = [[[410, 520], [520, 640]], [[410, 520]],
    [[410, 520], [520, 640]], [[410, 470], [470, 620]], []];
  for (let c = 0; c < cases.length; c++) {
    const e = env();
    const extraSegments = cases[c].map(([startSec, endSec]) =>
      ({ startSec, endSec, label: "" }));
    const res = await worker.fetch(jsonReq("/api/admin/episodes", "POST",
      { ...episodeBody, extraSegments }, admin), e);
    assert.equal(res.status, 201);
    assert.deepEqual((await detail(e)).extraSegments
      .map((s) => [s.startSec, s.endSec]), kept[c], JSON.stringify(cases[c]));
  }
  // invalid checkpoints/cards drop only those fields, segment stays;
  // old episodes without extra segments return []
  {
    const e = env();
    await worker.fetch(jsonReq("/api/admin/episodes", "POST",
      { ...episodeBody, extraSegments: [{ startSec: 410, endSec: 520,
        label: "続き",
        retellCheckpoints: [{ t: 411, jp: "言ってください。", zh: "" }],
        focusCards: [{ title: "誰が", hint: "誰がしましたか。", zh: "" }] }] },
      admin), e);
    const ep = await detail(e);
    assert.equal(ep.extraSegments.length, 1);
    assert.equal(ep.extraSegments[0].retellCheckpoints, undefined);
    assert.equal(ep.extraSegments[0].focusCards, undefined);
    const e2 = env();
    await worker.fetch(jsonReq("/api/admin/episodes", "POST", episodeBody, admin), e2);
    assert.deepEqual((await detail(e2)).extraSegments, []);
  }
});

test("extraProgress: per-email, never changes main status or day score", async () => {
  const e = env();
  const admin = { authorization: "Bearer test-admin" };
  const questions = [0, 1, 2, 3].map((i) => ({
    question: `質問${i}`, options: ["a", "b", "c"], answer: 0, explanation: "" }));
  await worker.fetch(jsonReq("/api/admin/episodes", "POST",
    { ...episodeBody, questions,
      extraSegments: [{ startSec: 410, endSec: 520, label: "続き" }] }, admin), e);
  const authA = { "cf-access-authenticated-user-email": "a@example.com",
    "cf-connecting-ip": "203.0.113.6" };
  const authB = { "cf-access-authenticated-user-email": "b@example.com",
    "cf-connecting-ip": "203.0.113.6" };
  const mainDone = { answers: [0, 0, 1, 1], score: 2, blindDone: 3,
    shadowing: [true, false, false], retellDone: true, retellScore: 80 };
  const extraDone = [{ i: 0, blindDone: 9,
    chunkRetells: [{ i: 0, durationSec: 8, transcript: "続きを言いました。",
      at: "2026-12-21T00:00:00Z" }],
    doneAt: "2026-12-21T01:00:00Z" },
    { i: 0, blindDone: 0, chunkRetells: [], doneAt: null }, // duplicate i
    { i: 5, blindDone: 2, chunkRetells: [], doneAt: null }]; // bad index
  let res = await worker.fetch(jsonReq("/api/progress/2026-12-17", "PUT",
    mainDone, authA), e);
  assert.equal(res.status, 200);
  setUpdated(e, "2026-12-21 01:00:00", "a@example.com");
  const statsBefore = await (await worker.fetch(
    req("/api/stats?today=2026-12-21", { headers: authA }), e)).json();
  res = await worker.fetch(jsonReq("/api/progress/2026-12-17", "PUT",
    { ...mainDone, extraProgress: extraDone }, authA), e);
  assert.equal(res.status, 200);
  setUpdated(e, "2026-12-21 01:00:00", "a@example.com");
  const statsAfter = await (await worker.fetch(
    req("/api/stats?today=2026-12-21", { headers: authA }), e)).json();
  assert.deepEqual(statsAfter.dayScores, statsBefore.dayScores,
    "finishing an extra segment does not change the day score");
  assert.ok(statsBefore.dayScores.length > 0);
  // own progress: clamped blindDone (2 passes), deduped, transcript private
  let data = await (await worker.fetch(
    req("/api/episodes/2026-12-17", { headers: authA }), e)).json();
  assert.equal(data.progress.status, "done");
  assert.equal(data.progress.extraProgress.length, 1);
  assert.equal(data.progress.extraProgress[0].blindDone, 2);
  assert.equal(data.progress.extraProgress[0].doneAt, "2026-12-21T01:00:00Z");
  // omission on a later save preserves extra progress
  await worker.fetch(jsonReq("/api/progress/2026-12-17", "PUT", mainDone, authA), e);
  data = await (await worker.fetch(
    req("/api/episodes/2026-12-17", { headers: authA }), e)).json();
  assert.equal(data.progress.extraProgress.length, 1);
  // other account and public detail never see A's extra transcript
  res = await worker.fetch(req("/api/episodes/2026-12-17", { headers: authB }), e);
  assert.ok(!(await res.text()).includes("続きを言いました"));
  res = await worker.fetch(req("/api/episodes/2026-12-17",
    { headers: { "cf-connecting-ip": "203.0.113.6" } }), e);
  assert.ok(!(await res.text()).includes("続きを言いました"));
  // extra done alone never completes the main segment
  await worker.fetch(jsonReq("/api/progress/2026-12-17", "PUT",
    { blindDone: 1, extraProgress: extraDone }, authB), e);
  data = await (await worker.fetch(
    req("/api/episodes/2026-12-17", { headers: authB }), e)).json();
  assert.equal(data.progress.status, "in_progress");
  assert.equal(data.progress.extraProgress[0].doneAt, "2026-12-21T01:00:00Z");
  // unauthenticated write rejected
  res = await worker.fetch(jsonReq("/api/progress/2026-12-17", "PUT",
    { extraProgress: extraDone }), e);
  assert.equal(res.status, 401);
});

test("extraProgress activity counts for the streak, rule otherwise unchanged", async () => {
  const e = env();
  const admin = { authorization: "Bearer test-admin" };
  await worker.fetch(jsonReq("/api/admin/episodes", "POST",
    { ...episodeBody,
      extraSegments: [{ startSec: 410, endSec: 520, label: "続き" }] }, admin), e);
  const authA = { "cf-access-authenticated-user-email": "a@example.com",
    "cf-connecting-ip": "203.0.113.7" };
  const authB = { "cf-access-authenticated-user-email": "b@example.com",
    "cf-connecting-ip": "203.0.113.7" };
  // A only does the extra segment: progress row has activity, main untouched.
  await worker.fetch(jsonReq("/api/progress/2026-12-17", "PUT",
    { extraProgress: [{ i: 0, blindDone: 2, chunkRetells: [],
      doneAt: "2026-12-20T01:00:00Z" }] }, authA), e);
  setUpdated(e, "2026-12-20 01:00:00", "a@example.com"); // JST 2026-12-20 10:00
  let data = await (await worker.fetch(
    req("/api/stats?today=2026-12-20", { headers: authA }), e)).json();
  assert.equal(data.streak.current, 1);
  assert.equal(data.streak.todayDone, true);
  assert.equal(data.streak.lastDate, "2026-12-20");
  // B did nothing: no streak.
  data = await (await worker.fetch(
    req("/api/stats?today=2026-12-20", { headers: authB }), e)).json();
  assert.equal(data.streak.current, 0);
  assert.equal(data.streak.totalDays, 0);
});

test("free sessions: per-email, progress/reviews/streak untouched (issue #6)", async () => {
  const e = env();
  const admin = { authorization: "Bearer test-admin" };
  const questions = [0, 1, 2, 3].map((i) => ({
    question: `質問${i}`, options: ["a", "b", "c"], answer: 0, explanation: "" }));
  await worker.fetch(jsonReq("/api/admin/episodes", "POST",
    { ...episodeBody, questions }, admin), e);
  const authA = { "cf-access-authenticated-user-email": "a@example.com",
    "cf-connecting-ip": "203.0.113.8" };
  const authB = { "cf-access-authenticated-user-email": "b@example.com",
    "cf-connecting-ip": "203.0.113.8" };
  // A has finished the episode; snapshot everything free practice must
  // not move: progress fields, day score, streak, review queue.
  await worker.fetch(jsonReq("/api/progress/2026-12-17", "PUT",
    { answers: [0, 0, 1, 1], score: 2, blindDone: 3,
      shadowing: [true, false, false], retellDone: true, retellScore: 80,
      notes: "A" }, authA), e);
  setUpdated(e, "2026-12-20 01:00:00", "a@example.com"); // JST 2026-12-20
  const progressBefore = (await (await worker.fetch(
    req("/api/episodes/2026-12-17", { headers: authA }), e)).json()).progress;
  const statsBefore = await (await worker.fetch(
    req("/api/stats?today=2026-12-20", { headers: authA }), e)).json();
  const reviewsBefore = await (await worker.fetch(
    req("/api/reviews?today=2026-12-20", { headers: authA }), e)).json();
  assert.equal(reviewsBefore.due.length, 1); // +3 round is due
  assert.ok(statsBefore.dayScores.length > 0);
  assert.deepEqual(statsBefore.freeWeekly.map((b) => b.count), [0, 0, 0, 0]);
  assert.equal(statsBefore.freeThisWeek, 0);

  // Anonymous cannot record or list; bad mode / unknown episode rejected.
  let res = await worker.fetch(jsonReq("/api/free-sessions/2026-12-17",
    "POST", { mode: "listen", durationSec: 60 },
    { "cf-connecting-ip": "203.0.113.8" }), e);
  assert.equal(res.status, 401);
  res = await worker.fetch(req("/api/free-sessions",
    { headers: { "cf-connecting-ip": "203.0.113.8" } }), e);
  assert.equal(res.status, 401);
  res = await worker.fetch(jsonReq("/api/free-sessions/2026-12-17",
    "POST", { mode: "sing", durationSec: 60 }, authA), e);
  assert.equal(res.status, 400);
  res = await worker.fetch(jsonReq("/api/free-sessions/2026-12-18",
    "POST", { mode: "listen", durationSec: 60 }, authA), e);
  assert.equal(res.status, 404);
  res = await worker.fetch(req("/api/free-sessions?from=bad",
    { headers: authA }), e);
  assert.equal(res.status, 400);
  res = await worker.fetch(
    req("/api/free-sessions?from=2026-12-21&to=2026-12-20",
      { headers: authA }), e);
  assert.equal(res.status, 400);

  // Two sessions; duration is clamped to 0-3600.
  res = await worker.fetch(jsonReq("/api/free-sessions/2026-12-17",
    "POST", { mode: "retell", durationSec: 99999 }, authA), e);
  assert.equal(res.status, 201);
  let data = await res.json();
  assert.equal(data.session.date, "2026-12-17");
  assert.equal(data.session.mode, "retell");
  assert.equal(data.session.durationSec, 3600);
  assert.ok(data.freeThisWeek >= 1);
  res = await worker.fetch(jsonReq("/api/free-sessions/2026-12-17",
    "POST", { mode: "shadow", durationSec: -5 }, authA), e);
  assert.equal((await res.json()).session.durationSec, 0);

  // Progress row is field-for-field identical; score/streak/reviews same.
  const progressAfter = (await (await worker.fetch(
    req("/api/episodes/2026-12-17", { headers: authA }), e)).json()).progress;
  assert.deepEqual(progressAfter, progressBefore);
  const statsAfter = await (await worker.fetch(
    req("/api/stats?today=2026-12-20", { headers: authA }), e)).json();
  assert.deepEqual(statsAfter.dayScores, statsBefore.dayScores);
  assert.deepEqual(statsAfter.streak, statsBefore.streak);
  const reviewsAfter = await (await worker.fetch(
    req("/api/reviews?today=2026-12-20", { headers: authA }), e)).json();
  assert.deepEqual(reviewsAfter.due, reviewsBefore.due);
  assert.equal(reviewsAfter.nextDueDate, reviewsBefore.nextDueDate);

  // List is own-only and carries the episode date; from/to filter by the
  // JST recording date.
  data = await (await worker.fetch(
    req("/api/free-sessions", { headers: authA }), e)).json();
  assert.equal(data.sessions.length, 2);
  assert.deepEqual(data.sessions.map((s) => s.mode).sort(),
    ["retell", "shadow"]);
  assert.ok(data.sessions.every((s) => s.date === "2026-12-17"));
  data = await (await worker.fetch(
    req("/api/free-sessions", { headers: authB }), e)).json();
  assert.equal(data.sessions.length, 0);
  const statsB = await (await worker.fetch(
    req("/api/stats?today=2026-12-20", { headers: authB }), e)).json();
  assert.equal(statsB.freeThisWeek, 0);

  // Weekly buckets: last 4x7 days ending today (JST), oldest first.
  // created_at is UTC; +9h decides the JST date.
  const setMade = e.DB._db.prepare("UPDATE free_sessions SET created_at = ? WHERE id = (SELECT id FROM free_sessions ORDER BY id LIMIT 1 OFFSET ?)");
  setMade.run("2026-12-20 16:30:00", 0); // JST 2026-12-21 01:30
  setMade.run("2026-12-13 15:00:00", 1); // JST 2026-12-14 00:00
  const stats = await (await worker.fetch(
    req("/api/stats?today=2026-12-21", { headers: authA }), e)).json();
  assert.deepEqual(stats.freeWeekly, [
    { from: "2026-11-24", to: "2026-11-30", count: 0 },
    { from: "2026-12-01", to: "2026-12-07", count: 0 },
    { from: "2026-12-08", to: "2026-12-14", count: 1 },
    { from: "2026-12-15", to: "2026-12-21", count: 1 },
  ]);
  assert.equal(stats.freeThisWeek, 1);
  data = await (await worker.fetch(
    req("/api/free-sessions?from=2026-12-15&to=2026-12-21",
      { headers: authA }), e)).json();
  assert.equal(data.sessions.length, 1);
  assert.equal(data.sessions[0].mode, "retell");

  // Free practice alone never starts a streak (progress-only rule).
  const authC = { "cf-access-authenticated-user-email": "c@example.com",
    "cf-connecting-ip": "203.0.113.8" };
  res = await worker.fetch(jsonReq("/api/free-sessions/2026-12-17",
    "POST", { mode: "listen", durationSec: 300 }, authC), e);
  assert.equal(res.status, 201);
  const statsC = await (await worker.fetch(
    req("/api/stats", { headers: authC }), e)).json();
  assert.equal(statsC.streak.current, 0);
  assert.equal(statsC.streak.totalDays, 0);
  assert.equal(statsC.streak.todayDone, false);
  assert.ok(statsC.freeThisWeek >= 1);
});

test("split scores: missing parts renormalize, all missing null, clamped", () => {
  // 聞き取り = self-rating 50 + questions 50.
  assert.equal(computeListenScore({}), null);
  assert.equal(computeListenScore({ firstListenPct: 60 }), 60);
  assert.equal(computeListenScore({ questionScore: 3, questionTotal: 4 }), 75);
  assert.equal(computeListenScore({ firstListenPct: 60, questionScore: 3,
    questionTotal: 4 }), 68); // (50*60 + 50*75) / 100 = 67.5 -> 68
  assert.equal(computeListenScore({ firstListenPct: 250 }), 100);
  assert.equal(computeListenScore({ firstListenPct: -5 }), 0);
  assert.equal(computeListenScore({ questionScore: 9, questionTotal: 4 }), 100);
  // アウトプット = retell 30 + chunk 20 + shadow 15 + answer 15 + AI 20.
  assert.equal(computeOutputScore({}), null);
  assert.equal(computeOutputScore({ retellScore: 80 }), 80);
  assert.equal(computeOutputScore({ chunkScore: 67 }), 67);
  assert.equal(computeOutputScore({ answerErrorCount: 1 }), 80);
  assert.equal(computeOutputScore({ aiErrorCount: 9 }), 0);
  assert.equal(computeOutputScore({ retellScore: 80, chunkScore: 67,
    shadowScore: 33, answerErrorCount: 1, aiErrorCount: 2 }), 66);
  assert.equal(computeOutputScore({ retellScore: 300, shadowScore: -10 }),
    Math.round((30 * 100 + 15 * 0) / 45));
  // Component helpers.
  assert.equal(chunkRetellScore([], 3), null);
  assert.equal(chunkRetellScore([{ i: 0 }, { i: 1, skipped: true }], 3), 33);
  assert.equal(chunkRetellScore([{ i: 0, skipped: true }], 3), 0);
  assert.equal(chunkRetellScore([{ i: 0 }, { i: 1 }], 2), 100);
  assert.equal(shadowScore([false, false, false]), null);
  assert.equal(shadowScore([true, false, false]), 33);
  assert.equal(shadowScore([true, true]), 100);
});

test("minimum completion; old done episodes stay done (5 profiles)", () => {
  // Pre-#7 rule, copied here only to prove old done never regresses.
  const oldDerive = (p) => {
    if (!p) return "not_started";
    const gate = Boolean(p.retellDone || p.retellSkipped);
    if (p.status === "done" && gate) return "done";
    const shadow = Array.isArray(p.shadowing) && p.shadowing.some(Boolean);
    if (gate && (p.blindDone || 0) >= 1 && p.score !== null &&
        p.score !== undefined && shadow) return "done";
    return "in_progress";
  };
  const fiveOldDone = [
    { blindDone: 3, retellDone: true, score: 4, shadowing: [true, true, false] },
    { blindDone: 2, retellDone: true, score: 3, shadowing: [true, false, false] },
    { blindDone: 1, retellSkipped: true, score: 2, shadowing: [false, true, false] },
    { status: "done", retellDone: true, blindDone: 3 },
    { status: "done", retellSkipped: true },
  ];
  for (const p of fiveOldDone) {
    assert.equal(oldDerive(p), "done");
    assert.equal(deriveStatus(p), "done");
  }
  // Monotonic over the whole input grid: old done => new done.
  for (const blindDone of [0, 1, 3])
    for (const retellDone of [false, true])
      for (const retellSkipped of [false, true])
        for (const score of [null, 0, 3])
          for (const shadowing of [[false], [true]])
            for (const status of [undefined, "done"]) {
              const p = { blindDone, retellDone, retellSkipped, score,
                shadowing, status };
              if (oldDerive(p) === "done")
                assert.equal(deriveStatus(p), "done", JSON.stringify(p));
            }
  // Acceptance trio.
  assert.equal(deriveStatus({ blindDone: 1,
    chunkRetells: [{ i: 0, durationSec: 8, transcript: "言いました" }] }),
    "done");
  assert.equal(deriveStatus({ blindDone: 1 }), "in_progress");
  assert.equal(deriveStatus({ blindDone: 1, retellSkipped: true }), "done");
});

test("stats split scores: listen/output series, dayScores kept, isolated", async () => {
  const e = env();
  const body = { ...episodeBody,
    questions: [1, 2, 3, 4].map((i) => ({ question: `q${i}`,
      options: ["a", "b"], answer: 0, explanation: "" })) };
  await worker.fetch(jsonReq("/api/admin/episodes", "POST", body,
    { authorization: "Bearer test-admin" }), e);
  const login = async (email) => {
    const res = await worker.fetch(req("/api/login",
      { headers: { "cf-access-authenticated-user-email": email } }), e);
    return res.headers.get("set-cookie").split(";")[0];
  };
  const cookieA = await login("a@example.com");
  const cookieB = await login("b@example.com");
  // Anonymous: 401 (INVARIANTS 15). Checked first: the module-level
  // rate limiter counts anonymous GETs across tests.
  let res = await worker.fetch(req("/api/stats?today=2026-12-20",
    { headers: { "cf-connecting-ip": "203.0.113.7" } }), e);
  assert.equal(res.status, 401);
  // Minimum completion through the real PUT: blind 1 + one chunk retell.
  res = await worker.fetch(jsonReq("/api/progress/2026-12-17", "PUT",
    { blindDone: 1,
      chunkRetells: [{ i: 0, durationSec: 8, transcript: "言いました" }] },
    { cookie: cookieB }), e);
  assert.equal(res.status, 200);
  res = await worker.fetch(req("/api/episodes/2026-12-17",
    { headers: { cookie: cookieB, "cf-connecting-ip": "203.0.113.7" } }), e);
  assert.equal((await res.json()).progress.status, "done");
  // Full components for A.
  await worker.fetch(jsonReq("/api/progress/2026-12-17", "PUT",
    { blindDone: 3, firstListenPct: 60, score: 3, retellDone: true,
      retellScore: 80, shadowing: [true, false, false],
      chunkRetells: [{ i: 0, durationSec: 8, transcript: "a" },
        { i: 1, durationSec: 9, transcript: "b" },
        { i: 2, durationSec: 0, transcript: "", skipped: true }] },
    { cookie: cookieA }), e);
  setUpdated(e, "2026-12-19 01:00:00");
  addCorrections(e,
    { id: 1, episode_id: 1, user_email: "a@example.com", kind: "answer",
      original_text: "x", error_type: "particle", error_original: "x",
      corrected_text: "y", explanation: "", created_at: "now" },
    { id: 2, episode_id: 1, user_email: "a@example.com", kind: "frame",
      original_text: "z", error_type: "tense", error_original: "z",
      corrected_text: "y", explanation: "", created_at: "now" },
    { id: 3, episode_id: 1, user_email: "a@example.com", kind: "frame",
      original_text: "w", error_type: "other", error_original: "w",
      corrected_text: "y", explanation: "", created_at: "now" });
  res = await worker.fetch(req("/api/stats?today=2026-12-20",
    { headers: { cookie: cookieA, "cf-connecting-ip": "203.0.113.7" } }), e);
  let data = await res.json();
  assert.deepEqual(data.listenScores, [{ date: "2026-12-17", issueNo: 1,
    score: 68 }], JSON.stringify(data));
  // (30*80 + 20*67 + 15*33 + 15*80 + 20*60) / 100 = 66.35 -> 66
  assert.deepEqual(data.outputScores, [{ date: "2026-12-17", issueNo: 1,
    score: 66, mode: "voice", answerErrors: 1, aiErrors: 2 }]);
  // Deprecated dayScores: old formula, all 3 AI errors counted.
  assert.deepEqual(data.dayScores, [{ date: "2026-12-17", issueNo: 1,
    score: Math.round((50 * 80 + 30 * 75 + 20 * 40) / 100) }]);
  // B: chunk-only output (1 of 3 checkpoints), no listen score, isolated.
  res = await worker.fetch(req("/api/stats?today=2026-12-20",
    { headers: { cookie: cookieB, "cf-connecting-ip": "203.0.113.7" } }), e);
  data = await res.json();
  assert.deepEqual(data.listenScores, []);
  assert.deepEqual(data.outputScores, [{ date: "2026-12-17", issueNo: 1,
    score: 33, mode: "voice", answerErrors: 0, aiErrors: 0 }]);
  assert.deepEqual(data.dayScores, []);
});

test("learner summary: admin-only, owner-only, windowed, no transcripts (issue #8)", async () => {
  const e = env();
  const admin = { authorization: "Bearer test-admin" };
  const owner = { "cf-access-authenticated-user-email": "iamchinnsenn@gmail.com" };
  const friend = { "cf-access-authenticated-user-email": "friend@example.com" };
  const today = new Intl.DateTimeFormat("en-CA",
    { timeZone: "Asia/Tokyo" }).format(new Date());
  const shift = (n) => {
    const d = new Date(`${today}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + n);
    return d.toISOString().slice(0, 10);
  };
  const [d40, d10, d2] = [shift(-40), shift(-10), shift(-2)];
  const questions = [0, 1, 2, 3].map((i) => ({
    question: `q${i}`, options: ["a", "b", "c"], answer: 0, explanation: "x" }));
  const post = (date, issueNo, channel, start, end, extra = {}) =>
    worker.fetch(jsonReq("/api/admin/episodes", "POST", {
      ...episodeBody, date, issueNo, channel, questions,
      segmentStartSec: start, segmentEndSec: end, ...extra }, admin), e);
  await post(d40, 40, "OldChan", 0, 100);
  await post(d10, 10, "MidChan", 0, 110);
  await post(d2, 2, "SlowChan", 100, 220,
    { transcriptText: "SECRET_TRANSCRIPT_D2" });
  await post(today, 3, "FastChan", 0, 140,
    { transcriptText: "SECRET_TRANSCRIPT_TODAY" });
  const put = (date, body, headers) => worker.fetch(
    jsonReq(`/api/progress/${date}`, "PUT", body, headers), e);
  // Owner: today done with full parts; d2 blind only; older days done.
  await put(today, { blindDone: 3, firstListenPct: 80, score: 3,
    retellDone: true, retellScore: 90, shadowing: [true, true, false],
    retellTranscript: "SECRET_RETELL_TODAY",
    chunkRetells: [
      { i: 0, durationSec: 8, transcript: "SECRET_CHUNK_TODAY" },
      { i: 1, durationSec: 9, transcript: "b" },
      { i: 2, durationSec: 0, transcript: "", skipped: true }] }, owner);
  await put(d2, { blindDone: 1, firstListenPct: 40, score: 2 }, owner);
  await put(d10, { blindDone: 1, firstListenPct: 100, score: 4,
    retellSkipped: true }, owner);
  await put(d40, { blindDone: 1, firstListenPct: 0, score: 0,
    retellSkipped: true }, owner);
  // A second user on the same episodes must never leak into the summary.
  await put(today, { blindDone: 3, firstListenPct: 5, score: 0,
    retellDone: true, retellScore: 10 }, friend);
  const word = (date, heardText, headers) => worker.fetch(
    jsonReq("/api/uncertain-words", "POST", { date, heardText }, headers), e);
  await word(today, "割り切る", owner);
  await word(d2, "割り切る", owner);
  await word(d2, "あいまい", owner);
  await word(d10, "古い言葉", owner);
  await word(d40, "もっと古い言葉", owner);
  await word(today, "フレンドの言葉", friend);
  // Episode ids follow insertion order: d40=1, d10=2, d2=3, today=4.
  let cid = 1;
  const correction = (episode_id, user_email, kind, error_type, tag) => ({
    id: cid++, episode_id, user_email, kind, error_type,
    original_text: `orig-${tag}`, corrected_text: `corr-${tag}`,
    error_original: "", explanation: "", created_at: "now" });
  addCorrections(e,
    correction(4, "iamchinnsenn@gmail.com", "answer", "particle", "A1"),
    correction(4, "iamchinnsenn@gmail.com", "frame", "tense", "F1"),
    correction(4, "iamchinnsenn@gmail.com", "frame", "particle", "F2"),
    correction(3, "iamchinnsenn@gmail.com", "frame", "tense", "F3"),
    correction(3, "iamchinnsenn@gmail.com", "apply", "collocation", "F4"),
    correction(3, "iamchinnsenn@gmail.com", "answer", "meaning", "F5"),
    correction(2, "iamchinnsenn@gmail.com", "frame", "particle", "OLD10"),
    correction(1, "iamchinnsenn@gmail.com", "frame", "particle", "OLD40"),
    correction(4, "friend@example.com", "frame", "particle", "FRIEND"));

  // Auth: no token, wrong token, and a logged-in owner without the
  // admin token are all 401 (INVARIANTS 5: the key never ships out).
  let res = await worker.fetch(req("/api/admin/learner-summary"), e);
  assert.equal(res.status, 401);
  res = await worker.fetch(req("/api/admin/learner-summary",
    { headers: { authorization: "Bearer wrong" } }), e);
  assert.equal(res.status, 401);
  res = await worker.fetch(req("/api/admin/learner-summary",
    { headers: owner }), e);
  assert.equal(res.status, 401);

  const get = async (qs) => {
    const r = await worker.fetch(
      req(`/api/admin/learner-summary${qs}`, { headers: admin }), e);
    assert.equal(r.status, 200);
    return r;
  };
  res = await get("?days=7");
  const raw = await res.text();
  // No transcript / retell / chunk text, and no such keys at all.
  for (const secret of ["SECRET_TRANSCRIPT_D2", "SECRET_TRANSCRIPT_TODAY",
      "SECRET_RETELL_TODAY", "SECRET_CHUNK_TODAY", "transcript_text",
      "transcriptText", "retell_transcript", "retellTranscript",
      "chunk_retells", "chunkRetells", "フレンドの言葉", "FRIEND"])
    assert.ok(!raw.includes(secret), `summary leaked ${secret}`);
  const data = JSON.parse(raw);
  assert.equal(data.days, 7);
  assert.equal(data.from, shift(-6));
  assert.equal(data.to, today);
  assert.deepEqual(data.episodes.map((x) => x.date), [d2, today]);
  const [epD2, epToday] = data.episodes;
  assert.deepEqual(
    { channel: epToday.channel, segmentSeconds: epToday.segmentSeconds,
      firstListenPct: epToday.firstListenPct, completed: epToday.completed },
    { channel: "FastChan", segmentSeconds: 140, firstListenPct: 80,
      completed: true });
  // 聞き取り today (80+75)/2=78, d2 (40+50)/2=45.
  assert.equal(epToday.listenScore, 78);
  assert.equal(epD2.listenScore, 45);
  // アウトプット today: (30*90+20*67+15*67+15*80+20*60)/100=74;
  // d2 has only AI parts: (15*80+20*60)/35=69.
  assert.equal(epToday.outputScore, 74);
  assert.equal(epD2.outputScore, 69);
  assert.equal(epD2.completed, false);
  assert.equal(data.listenScoreAvg, 62);
  assert.equal(data.outputScoreAvg, 72);
  assert.equal(data.completedCount, 1);
  assert.deepEqual(data.missedWords, [
    { word: "割り切る", count: 2, lastDate: today },
    { word: "あいまい", count: 1, lastDate: d2 }]);
  assert.deepEqual(data.aiErrors.byType,
    { particle: 2, tense: 2, collocation: 1, meaning: 1 });
  assert.equal(data.aiErrors.total, 6);
  assert.equal(data.aiErrors.recent.length, 5);
  assert.deepEqual(data.aiErrors.recent[0], { date: d2, issueNo: 2,
    kind: "answer", type: "meaning",
    originalText: "orig-F5", correctedText: "corr-F5" });

  // days clamps to 1-30; missing/invalid falls back to 7.
  let clamped = await (await get("?days=0")).json();
  assert.equal(clamped.days, 1);
  assert.deepEqual(clamped.episodes.map((x) => x.date), [today]);
  assert.deepEqual(clamped.missedWords,
    [{ word: "割り切る", count: 1, lastDate: today }]);
  assert.equal(clamped.aiErrors.total, 3);
  clamped = await (await get("?days=999")).json();
  assert.equal(clamped.days, 30);
  assert.deepEqual(clamped.episodes.map((x) => x.date), [d10, d2, today]);
  assert.ok(clamped.missedWords.some((w) => w.word === "古い言葉"));
  assert.ok(!clamped.missedWords.some((w) => w.word === "もっと古い言葉"));
  assert.equal(clamped.aiErrors.total, 7);
  assert.equal(clamped.aiErrors.byType.particle, 3);
  assert.equal((await (await get("")).json()).days, 7);
  assert.equal((await (await get("?days=abc")).json()).days, 7);

  // Asking for another email still returns only the owner's data.
  const spoofed = await (await get(
    "?days=7&email=friend@example.com")).json();
  assert.equal(spoofed.episodes.at(-1).firstListenPct, 80);
  assert.ok(!spoofed.missedWords.some((w) => w.word === "フレンドの言葉"));
});

test("quiet mode: typed progress round-trip, isolation, omit keeps (issue #25)", async () => {
  const e = env();
  const admin = { authorization: ["Bearer", "test-admin"].join(" ") };
  await worker.fetch(jsonReq("/api/admin/episodes", "POST", episodeBody, admin), e);
  const login = async (email) => {
    const res = await worker.fetch(req("/api/login",
      { headers: { "cf-access-authenticated-user-email": email } }), e);
    return res.headers.get("set-cookie").split(";")[0];
  };
  const cookieA = await login("a@example.com");
  const cookieB = await login("b@example.com");
  let res = await worker.fetch(jsonReq("/api/progress/2026-12-17", "PUT", {
    status: "in_progress", blindDone: 1, retellDone: true, retellMode: "type",
    retellTranscript: "全体を書きました。",
    chunkRetells: [
      { i: 0, transcript: "合図を書きました", durationSec: 0, mode: "type",
        typingSec: 9999, at: "2026-12-17T00:00:00Z" },
      { i: 1, transcript: "x".repeat(500), durationSec: 0, mode: "type",
        typingSec: 12 },
      { i: 2, skipped: true },
    ],
    dictations: [
      { i: 0, text: "聞こえた文です", self: "partly", at: "t" },
      { i: 0, text: "重複です", self: "ok" },
      { i: 1, text: "y".repeat(300), self: "miss" },
      { i: 2, text: "不正です", self: "bogus" },
      { i: 9, text: "範囲外です", self: "miss" },
    ],
  }, { cookie: cookieA, "cf-connecting-ip": "203.0.113.25" }), e);
  assert.equal(res.status, 200);
  res = await worker.fetch(req("/api/episodes/2026-12-17",
    { headers: { cookie: cookieA, "cf-connecting-ip": "203.0.113.25" } }), e);
  const mine = (await res.json()).progress;
  assert.equal(mine.retellMode, "type");
  assert.equal(mine.chunkRetells[0].mode, "type");
  assert.equal(mine.chunkRetells[0].typingSec, 600);
  assert.equal(mine.chunkRetells[1].transcript.length, 400);
  assert.equal(mine.dictations.length, 2);
  assert.equal(mine.dictations[0].self, "partly");
  assert.equal(mine.dictations[1].self, "miss");
  assert.equal(mine.dictations[1].text.length, 200);
  // Other user and public detail never see typed text.
  res = await worker.fetch(req("/api/episodes/2026-12-17",
    { headers: { cookie: cookieB, "cf-connecting-ip": "203.0.113.26" } }), e);
  assert.ok(!(await res.text()).includes("合図を書きました"));
  res = await worker.fetch(req("/api/episodes/2026-12-17"), e);
  const pub = await res.text();
  assert.ok(!pub.includes("合図を書きました") && !pub.includes("聞こえた文です"));
  // Omitting retellMode/dictations keeps stored values.
  res = await worker.fetch(jsonReq("/api/progress/2026-12-17", "PUT",
    { status: "in_progress", blindDone: 2 }, { cookie: cookieA, "cf-connecting-ip": "203.0.113.25" }), e);
  assert.equal(res.status, 200);
  res = await worker.fetch(req("/api/episodes/2026-12-17",
    { headers: { cookie: cookieA, "cf-connecting-ip": "203.0.113.25" } }), e);
  const kept = (await res.json()).progress;
  assert.equal(kept.retellMode, "type");
  assert.equal(kept.dictations.length, 2);
  // Illegal retellMode normalises to voice.
  await worker.fetch(jsonReq("/api/progress/2026-12-17", "PUT",
    { status: "in_progress", retellMode: "bogus" }, { cookie: cookieA, "cf-connecting-ip": "203.0.113.25" }), e);
  res = await worker.fetch(req("/api/episodes/2026-12-17",
    { headers: { cookie: cookieA, "cf-connecting-ip": "203.0.113.25" } }), e);
  assert.equal((await res.json()).progress.retellMode, "voice");
  // Stats mode for A is type/mixed, and carries no typed text.
  await worker.fetch(jsonReq("/api/progress/2026-12-17", "PUT",
    { status: "in_progress", retellMode: "type" }, { cookie: cookieA, "cf-connecting-ip": "203.0.113.25" }), e);
  res = await worker.fetch(req("/api/stats?today=2026-12-20",
    { headers: { cookie: cookieA, "cf-connecting-ip": "203.0.113.28" } }), e);
  const statsText = await res.text();
  assert.ok(!statsText.includes("合図を書きました"));
  assert.equal(res.status, 200, statsText);
  const stats = JSON.parse(statsText);
  assert.ok(stats.outputScores.length >= 1);
  assert.equal(stats.outputScores[0].mode, "type");
});

test("quiet mode: AI check inputMode prompt + storage, free session (issue #25)", async () => {
  const e = env();
  const admin = { authorization: ["Bearer", "test-admin"].join(" ") };
  await worker.fetch(jsonReq("/api/admin/episodes", "POST", episodeBody, admin), e);
  const cookieA = undefined;
  const authA = { "cf-access-authenticated-user-email": "a@example.com", "cf-connecting-ip": "203.0.113.27" };
  e.AI_BASE_URL = "https://ai.example.com/v1";
  e.AI_API_KEY = ["test", "key"].join("-");
  const realFetch = globalThis.fetch;
  let sentBody = null;
  globalThis.fetch = async (url, opts) => {
    sentBody = JSON.parse(opts.body);
    return new Response(JSON.stringify({ choices: [{ message: { content:
      JSON.stringify({ verdict: "ok", errors: [], corrected: "文です。",
        comment: "大丈夫です。" }) } }] }),
      { status: 200, headers: { "content-type": "application/json" } });
  };
  try {
    let res = await worker.fetch(jsonReq("/api/ai/check", "POST", {
      date: "2026-12-17", kind: "answer", inputMode: "type", model: "m1",
      text: "しごとのためにべんきょうしました",
      frameText: "○○のために", task: "なぜ勉強していますか。",
    }, authA), e);
    assert.equal(res.status, 200);
    const prompt = sentBody.messages.map((m) => m.content).join("\n");
    assert.match(prompt, /打った文です/);
    assert.match(prompt, /質問に答えているか/);
    // Voice prompt is unchanged.
    res = await worker.fetch(jsonReq("/api/ai/check", "POST", {
      date: "2026-12-17", kind: "retell", model: "m1",
      text: "全体を言いました。",
    }, authA), e);
    assert.equal(res.status, 200);
    const voicePrompt = sentBody.messages.map((m) => m.content).join("\n");
    assert.match(voicePrompt, /音声認識の文字起こし/);
    assert.ok(!voicePrompt.includes("打った文です"));
    // Stored correction carries inputMode; list is owner-only.
    res = await worker.fetch(jsonReq("/api/ai/check", "POST", {
      date: "2026-12-17", kind: "retell", inputMode: "type", model: "m1",
      text: "まちがえた文です",
    }, authA), e);
    assert.equal(res.status, 200);
  } finally {
    globalThis.fetch = realFetch;
  }
  // Free session records inputMode and writes no progress.
  let res = await worker.fetch(jsonReq("/api/free-sessions/2026-12-17", "POST",
    { mode: "shadow", durationSec: 120, inputMode: "type" },
    authA), e);
  assert.equal(res.status, 201);
  const free = await res.json();
  assert.equal(free.session.inputMode, "type");
  res = await worker.fetch(req("/api/episodes/2026-12-17",
    { headers: authA }), e);
  assert.equal((await res.json()).progress, null);
});

test("quiet mode: learner summary fields, no typed text (issue #25)", async () => {
  const e = env();
  const admin = { authorization: ["Bearer", "test-admin"].join(" ") };
  await worker.fetch(jsonReq("/api/admin/episodes", "POST", episodeBody, admin), e);
  const cookie = undefined;
  const authOwner = { "cf-access-authenticated-user-email": "iamchinnsenn@gmail.com" };
  await worker.fetch(jsonReq("/api/progress/2026-12-17", "PUT", {
    status: "in_progress", blindDone: 1, retellDone: true, retellMode: "type",
    retellTranscript: "秘密の全体です。",
    chunkRetells: [{ i: 0, transcript: "秘密の合図です", durationSec: 0,
      mode: "type", typingSec: 30 }],
    dictations: [{ i: 0, text: "秘密の書き取りです", self: "miss" }],
  }, authOwner), e);
  const res = await worker.fetch(
    req("/api/admin/learner-summary?days=3650", { headers: admin }), e);
  assert.equal(res.status, 200);
  const text = await res.text();
  assert.ok(!text.includes("秘密の合図です"));
  assert.ok(!text.includes("秘密の書き取りです"));
  assert.ok(!text.includes("秘密の全体です"));
  const data = JSON.parse(text);
  const ep = data.episodes.find((x) => x.date === "2026-12-17");
  assert.equal(ep.outputMode, "type");
  assert.equal(ep.typedChunkAvgSec, 30);
  assert.deepEqual(ep.dictationSelf, { ok: 0, partly: 0, miss: 1 });
  assert.equal(data.typedDays, 1);
  assert.equal(data.voiceDays, 0);
});
