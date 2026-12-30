// 完了の判定と点数。画面（public/js）とサーバー（src）が同じこのファイルを使う。
// 重みは issue #7 のまま。足りない部分は除いて、残りの重みで割り直す。
import { normJa } from "./text.js";
export const clamp100 = (n) => Math.max(0, Math.min(100, Number(n) || 0));
export const chunkGateDone = (chunks) => Array.isArray(chunks) && chunks.some((c) => c && !c.skipped);
const given = (x) => x !== null && x !== undefined;

// 最小の完了＝1回聞いた＋（区切りを1つ／全体／今日はとばす のどれか）。
export function deriveStatus(p) {
  if (!p) return "not_started";
  const gate = Boolean(p.retellDone || p.retellSkipped || chunkGateDone(p.chunkRetells));
  if (p.status === "done" && gate) return "done";
  if (gate && (p.blindDone || 0) >= 1) return "done";
  const active = (p.blindDone || 0) > 0 || gate || given(p.score) || given(p.firstListenPct) || given(p.retellScore) ||
    (Array.isArray(p.shadowing) && p.shadowing.some(Boolean)) || (Array.isArray(p.chunkRetells) && p.chunkRetells.length > 0) ||
    (Array.isArray(p.answers) && p.answers.some(given));
  return active ? "in_progress" : "not_started";
}
export function chunkRetellScore(chunks, total) {
  const list = (Array.isArray(chunks) ? chunks : []).filter((c) => c && typeof c === "object");
  if (!list.length) return null;
  const n = Number(total) > 0 ? Number(total) : Math.max(3, list.length);
  return Math.round(clamp100(list.filter((c) => !c.skipped).length / n * 100));
}
export function shadowScore(list) {
  if (!Array.isArray(list) || !list.some(Boolean)) return null;
  return Math.round(clamp100(list.filter(Boolean).length / list.length * 100));
}
function weighted(parts) {
  if (!parts.length) return null;
  const w = parts.reduce((a, x) => a + x[0], 0);
  return Math.round(clamp100(parts.reduce((a, x) => a + x[0] * x[1], 0) / w));
}
const minus = (count, each) => Math.max(0, 100 - each * (Number(count) || 0));
const quiz = (o) => clamp100((Number(o.questionScore) || 0) / Number(o.questionTotal) * 100);
const hasQuiz = (o) => given(o.questionScore) && Number(o.questionTotal) > 0;

// 聞き取り：1回目の自己評価50＋問題50。聞き違いは1つで5点引く。
export function listenScore(o) {
  const parts = [];
  if (given(o.firstListenPct)) parts.push([50, clamp100(o.firstListenPct)]);
  if (hasQuiz(o)) parts.push([50, quiz(o)]);
  const base = weighted(parts);
  return base === null ? null : Math.round(clamp100(base - 5 * (Number(o.mishearCount) || 0)));
}
// アウトプット：全体30・区切り20・真似／書き取り15・質問の答え15・AIの直し20。
export function outputScore(o) {
  const parts = [];
  if (given(o.retellScore)) parts.push([30, clamp100(o.retellScore)]);
  if (given(o.chunkScore)) parts.push([20, clamp100(o.chunkScore)]);
  if (given(o.shadowScore)) parts.push([15, clamp100(o.shadowScore)]);
  if (given(o.answerErrorCount)) parts.push([15, minus(o.answerErrorCount, 20)]);
  if (given(o.aiErrorCount)) parts.push([20, minus(o.aiErrorCount, 20)]);
  return weighted(parts);
}
// 旧「今日の点数」。/api/stats の dayScores 互換のためだけに残す。
export function oldDayScore(o) {
  const parts = [];
  if (given(o.retellScore)) parts.push([50, clamp100(o.retellScore)]);
  if (hasQuiz(o)) parts.push([30, quiz(o)]);
  if (given(o.aiErrorCount)) parts.push([20, minus(o.aiErrorCount, 20)]);
  return weighted(parts);
}
// フレームの中で意味を持つ部分。○の前後の助詞は外す。
export const frameKeywords = (text) => String(text || "").split(/○+/)
  .map((c) => normJa(c).replace(/^[はがをにのへともで]+/, "").replace(/(です|ます|でした|ました|だ)$/, "")).filter((c) => c.length >= 2);
export function frameHits(text, frames) {
  const body = normJa(text);
  return frames.map((f) => {
    const keys = frameKeywords(f), hit = keys.filter((k) => body.includes(k));
    return keys.length > 0 && (hit.some((k) => k.length >= 3) || hit.length >= 2 || hit.length === keys.length);
  });
}
// 全体の点。書いた時は長さ、話した時は時間と長さ。フレームは半分。
export function wholeScore({ text, sec, mode, frames }) {
  const hits = frameHits(text, frames), n = normJa(text).length;
  const cover = frames.length ? 50 * hits.filter(Boolean).length / frames.length : 25;
  if (mode === "voice") {
    const time = Math.min((Number(sec) || 0) / 45, 1);
    if (n < 5) return { score: Math.round(60 * time), hits }; // 文字起こしが無いブラウザは時間だけ
    return { score: Math.round(clamp100(cover + 30 * time + 20 * Math.min(n / 120, 1))), hits };
  }
  return { score: Math.round(clamp100(cover + 50 * Math.min(n / 150, 1))), hits };
}
