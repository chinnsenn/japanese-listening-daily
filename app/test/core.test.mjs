// 画面とサーバーが一緒に使う計算（public/js/core）。
import test from "node:test";
import assert from "node:assert/strict";
import { stopTarget, splitParts, partAt, setA, setB, captureAt } from "../public/js/core/play.js";
import { listenScore, outputScore, oldDayScore, deriveStatus, wholeScore } from "../public/js/core/score.js";
import { writtenState, dictationDiff, markup, shortTitle } from "../public/js/core/text.js";
import { carryCandidates, pickCarry, afterCarry, GAP } from "../public/js/core/carry.js";
import { dayFrom, dayState, nextStep, partsOf } from "../public/js/core/day.js";
import { episode } from "./helpers.mjs";

test("止まる所：押した場所より後ろの合図だけ。部分を聞く時は、前の合図を見ない", () => {
  const o = { stops: [44, 76, 108], end: 116 };
  assert.deepEqual(stopTarget({ ...o, from: 20, auto: true }), { at: 44, why: "cue", i: 0 });
  assert.equal(stopTarget({ ...o, from: 44, auto: true }).at, 76, "止まった所から続けると、次の合図まで行く");
  assert.equal(stopTarget({ ...o, from: 109, auto: true }).why, "end");
  assert.equal(stopTarget({ ...o, from: 20, auto: false }).at, 116);
  assert.deepEqual(stopTarget({ ...o, from: 76, auto: true, range: { a: 76, b: 108, i: 2 } }), { at: 108, why: "range", i: 2 });
  assert.equal(stopTarget({ stops: [115.9], end: 116, from: 90, auto: true }).why, "end", "終わりとほとんど同じ合図では、2回止まらない");
});

test("部分：合図が2〜4個ならその場所、なければ3等分。最後は終わりまで", () => {
  const p = splitParts(20, 116, [{ t: 44, jp: "a" }, { t: 100, jp: "b" }]);
  assert.deepEqual(p.map((x) => [x.a, x.b]), [[20, 44], [44, 116]]);
  assert.deepEqual(splitParts(0, 90, []).map((x) => [x.a, x.b]), [[0, 30], [30, 60], [60, 90]]);
  assert.equal(partAt(p, 50), 1); assert.equal(partAt(p, 500), 1);
});

test("繰り返し：Bは必ずAより後ろ。押すまでの遅れは、区間の中だけで引く", () => {
  assert.ok(setB({ a: null, b: null }, 5).error); assert.ok(setB({ a: 5, b: null }, 5.2).error);
  assert.deepEqual(setB({ a: 5, b: null }, 8), { a: 5, b: 8 }); assert.deepEqual(setA({ a: 5, b: 8 }, 9), { a: 9, b: null });
  assert.equal(captureAt(30, 20, 116, 6), 24); assert.equal(captureAt(22, 20, 116, 6), 20); assert.equal(captureAt(400, 20, 116, 2), 114);
});

test("点数：重みは前と同じ。無い部分は除いて割り直す。聞き違いは1つ5点", () => {
  assert.equal(listenScore({ firstListenPct: 60, questionScore: 3, questionTotal: 4 }), 68);
  assert.equal(listenScore({ firstListenPct: 60 }), 60); assert.equal(listenScore({}), null);
  assert.equal(listenScore({ firstListenPct: 60, mishearCount: 2 }), 50); assert.equal(listenScore({ firstListenPct: 0, mishearCount: 9 }), 0);
  assert.equal(outputScore({ retellScore: 80, chunkScore: 100, shadowScore: 50, answerErrorCount: 1, aiErrorCount: 2 }), 76);
  assert.equal(outputScore({ chunkScore: 67 }), 67); assert.equal(outputScore({}), null);
  assert.equal(oldDayScore({ retellScore: 80, questionScore: 4, questionTotal: 4 }), 88);
});

test("完了：1回聞いて、1つ書けば（話せば）終わり。問題と④は要らない", () => {
  assert.equal(deriveStatus(null), "not_started"); assert.equal(deriveStatus({ blindDone: 1 }), "in_progress");
  assert.equal(deriveStatus({ blindDone: 1, chunkRetells: [{ i: 0 }] }), "done"); assert.equal(deriveStatus({ blindDone: 1, chunkRetells: [{ i: 0, skipped: true }] }), "in_progress");
  assert.equal(deriveStatus({ blindDone: 1, retellSkipped: true }), "done"); assert.equal(deriveStatus({ blindDone: 0, retellDone: true }), "in_progress");
  assert.equal(deriveStatus({ status: "done", blindDone: 0, retellDone: true }), "done", "前に終わった回は、終わったまま");
  assert.equal(deriveStatus({ status: "done", blindDone: 3 }), "in_progress", "送られてきた status だけでは終わりにしない");
});

test("次にすること：いつも1つだけ", () => {
  const ep = episode(), at = (f) => nextStep(dayFrom(Object.fromEntries(Object.entries(f).map(([k, v]) => [k, { v, at: 1 }])), ep)).stage;
  const rows = Object.fromEntries(partsOf(ep).map((_, i) => [`row-${i}`, { text: "話す人は町に来ています。" }]));
  assert.equal(at({}), "listen"); assert.equal(at({ listened: 1 }), "listen"); assert.equal(at({ listened: 1, rating: 50 }), "write");
  assert.equal(at({ listened: 1, rating: 50, ...rows }), "check"); assert.equal(at({ listened: 1, rating: 50, ...rows, opened: true }), "use");
  assert.equal(dayState(dayFrom({ listened: { v: 1, at: 1 }, "row-0": { v: rows["row-0"], at: 1 } }, ep)).finished, true);
});

test("文として数えるか：途中・短い・ローマ字だけは、まだ", () => {
  for (const [x, y] of [["", "empty"], ["hashi no", "romaji"], ["はし", "short"], ["橋の写真を撮るために、", "open"], ["朝5時に家を出ました", "ok"], ["人がいないので", "ok"]]) assert.equal(writtenState(x), y, x);
  assert.equal(wholeScore({ text: "", sec: 45, mode: "voice", frames: [] }).score, 60, "文字起こしが無いブラウザは、長さだけで出す");
});

test("書き取りの答え合わせと、直しの重ね方", () => {
  const r = dictationDiff("朝は、静かです。", "朝は静です"); assert.equal(r.pct, 83); assert.deepEqual(r.marks.filter(([, ok]) => !ok).map(([c]) => c), ["か"]);
  assert.equal(dictationDiff("あ", "").pct, 0);
  assert.deepEqual(markup("藤い市に来た", [{ wrong: "藤い市" }]).map((x) => [x.text, Boolean(x.fix)]), [["藤い市", true], ["に来た", false]]);
  assert.equal(shortTitle("#103 新しい仕事の話！ / にほんごの朝", "にほんごの朝"), "新しい仕事の話！");
  for (const [t, y] of [["Season 3-37『イギリスでの仕事の経験について』", "イギリスでの仕事の経験について"], ["仕事と人生 Japanese Listening Practice N3・N2レベル【中級】Ep.681", "仕事と人生"], ["日本のクリスマス / Christmas in Japan🎄【日本語ポッドキャスト】", "日本のクリスマス"], ["Japanese Podcast 359. やっぱり猫が好き", "やっぱり猫が好き"], ["597 日本の食・文化・習慣「なぜ細い人が多い？」 #日本語ポッドキャスト", "日本の食・文化・習慣「なぜ細い人が多い？」"], ["日本語ポッドキャスト", "日本語ポッドキャスト"]]) assert.equal(shortTitle(t, "Noriko"), y);
});

test("明日もう一度：聞き違いが先、3枚まで。同じ所の印は1枚にする。2回続けて分かったら終わり", () => {
  const ep = episode(), a = ep.segmentStartSec, lines = [{ t: a, text: "今、岩国市というところに来ています。" }, { t: a + 10, text: "名物はレンコンです。" }, { t: a + 40, text: "食べるとシャキシャキします。" }];
  const put = (v) => ({ v, at: 1 }), d = dayFrom({ "row-0": put({ text: "藤い市に来た" }), check: put({ fixes: [{ id: "1", row: 0, kind: "grammar", wrong: "来た", right: "来ました", t: null }, { id: "2", row: 0, kind: "mishear", wrong: "藤い市", right: "岩国市", t: a }] }),
    "mark-a": put({ t: a + 1, word: "ふじいし" }), "mark-b": put({ t: a + 10, word: "でんこん" }), "mark-c": put({ t: a + 41 }) }, ep);
  const c = carryCandidates(d, lines, a + 90);
  assert.deepEqual(c.map((x) => x.kind), ["mishear", "word", "mark", "grammar"]); assert.ok(c[0].front.includes(GAP) && !c[0].front.includes("岩国市"));
  assert.equal(pickCarry(c).length, 3); assert.deepEqual(pickCarry(c, ["f-1"]).map((x) => x.answer), ["来ました"]); assert.deepEqual(pickCarry(c, []), []);
  let k = afterCarry({ streak: 0 }, true); assert.equal(k.done, false); k = afterCarry(k, true); assert.equal(k.done, true); assert.equal(afterCarry({ streak: 1 }, false).streak, 0);
});
