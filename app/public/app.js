"use strict";

/* pure-logic:start — DOMに触らない判定だけ。test/worker.test.mjs が抽出して検証する */
// 焦点カード：本期の3枚が揃ったときだけ使い、欠けたら汎用カードへ戻す
// Onboarding：見た記録がなければ出す
function onboardShouldShow(saved) { return saved !== "1"; }
function pickFocusCards(cards, generic) {
  const list = (Array.isArray(cards) ? cards : [])
    .filter((c) => c && c.title && c.hint).slice(0, 3);
  return list.length === 3 ? list : generic;
}
// AB：Aを動かしてBより後ろになったらBだけ解除（不変条件 A<B）
function abSetA(a, b, t, segStart, segEnd) {
  const nextA = Math.min(segEnd, Math.max(segStart, t));
  return { a: nextA, b: (b !== null && b <= nextA) ? null : b };
}
// AB：BはAより0.3秒以上後ろでなければ拒否
function abSetB(a, t, segStart, segEnd) {
  if (a === null) return { ok: false, reason: "no-a" };
  const nextB = Math.min(segEnd, Math.max(segStart, t));
  if (nextB <= a + 0.3) return { ok: false, reason: "too-close" };
  return { ok: true, b: nextB };
}
// 右键菜单：内容区でテキスト選択中・入力欄外・タッチ以外でのみ出す
function ctxShouldOpen(o) {
  if (o.inMenu) return false;
  if (o.pointerType === "touch" || o.lastPointer === "touch") return false;
  if (o.inInput) return false;
  if (!o.inApp) return false;
  if (!o.selectionText || !o.anchorInApp) return false;
  return true;
}
// 自動seekの判定。seekはYouTubeのqoe統計を発生させるので、
// 「タイマー経由・冷却明け・未処理」のときだけ許可する（2026-12-20 假死事故：
// 区間終了で毎tick seek→onStateChange→再seekの無限ループでqoe洪水になった）
function pbAutoAction(o) {
  if (o.suppressAuto) return null; // 対比切替・カード表示と同じtickでは自動seekしない
  if (!o.fromTimer || !o.cooldownOk) return null;
  if (o.state !== 1 && o.state !== 0) return null; // 再生中/終了のみ。バッファ中は触らない
  const ab = o.abA !== null && o.abB !== null;
  if (ab && o.state === 1 && o.t >= o.abB - 0.08) return "ab";
  if (o.freeUntil === null && o.t >= o.segEnd - 0.08) {
    if (ab) return "ab"; // Bが区間の終わりと同じとき
    if (o.loopAll) return "loop";
    if (!o.ended && o.t >= o.segEnd) return "end"; // 終了処理は1回だけ（闩）
  }
  return null;
}

// ---- 声に出す関門と採点（ステップ2）----
// 関門：全体の復述（15秒以上の録音）・区切り復述を1つ・「今日はスキップ」
// のどれかで、この回を完了にできる（issue #7 で区切り復述も関門に入った）
function retellGateOk(progress, recordingDurationSec) {
  if (!progress) return false;
  return Boolean(progress.retellDone || progress.retellSkipped ||
    chunkGateDone(progress.chunkRetells) ||
    (Number(recordingDurationSec) || 0) >= 15);
}
function normJa(x) {
  return String(x || "").replace(/[\s、。！？!?「」『』・…ー,.;:：；]/g, "");
}
// フレーム文「○○のためだけじゃなく、○○も欲しいです」から照合用の核を取り出す
function frameKeywords(text) {
  return String(text || "").split(/○+/)
    .map((c) => normJa(c)
      .replace(/^[はがをにのへともで]+/, "")
      .replace(/(です|ます|でした|ました|だ)$/, ""))
    .filter((c) => c.length >= 2);
}
// 採点：文字起こしがあれば フレーム網羅50＋長さ30（45秒で満点）＋字数20（120字で満点）。
// なければ 長さ60＋自己評価40（selfRate 0-100、未入力なら score は null で保留）。
function scoreRetell(o) {
  const dur = Math.max(0, Math.min(180, Number(o.durationSec) || 0));
  const frames = Array.isArray(o.frames) ? o.frames : [];
  const transcript = normJa(o.transcript);
  const clamp100 = (n) => Math.max(0, Math.min(100, Math.round(n)));
  if (transcript.length >= 5) {
    const hits = frames.map((f) => {
      const keys = frameKeywords(f && f.text);
      if (!keys.length) return false;
      const hitKeys = keys.filter((k) => transcript.includes(k));
      return hitKeys.some((k) => k.length >= 3) || hitKeys.length >= 2 ||
        hitKeys.length === keys.length;
    });
    const hitCount = hits.filter(Boolean).length;
    const coverage = frames.length ? hitCount / frames.length : null;
    const coveragePts = frames.length ? 50 * coverage : 25;
    const durationPts = 30 * Math.min(dur / 45, 1);
    const lengthPts = 20 * Math.min(transcript.length / 120, 1);
    return { mode: "asr", score: clamp100(coveragePts + durationPts + lengthPts),
      coverage, hits, missing: hits.map((h, i) => h ? -1 : i).filter((i) => i >= 0),
      chars: transcript.length, durationSec: dur };
  }
  const durationPts = 60 * Math.min(dur / 45, 1);
  const hasSelf = o.selfRate !== null && o.selfRate !== undefined;
  const selfPts = hasSelf ? 40 * Math.max(0, Math.min(100, Number(o.selfRate) || 0)) / 100 : null;
  return { mode: "fallback",
    score: hasSelf ? clamp100(durationPts + selfPts) : null,
    coverage: null, hits: frames.map(() => false),
    missing: frames.map((_, i) => i), chars: transcript.length, durationSec: dur };
}
// ---- AIチェック（自由産出の添削）----
// 間違いの種類：サーバーの error_type と対応する表示名（日本語＋中国語）
const AI_ERROR_LABELS = {
  particle: ["助詞", "助词"], tense: ["時制", "时态"],
  conjugation: ["活用", "活用"], collocation: ["組み合わせ", "搭配"],
  word_order: ["語順", "语序"], meaning: ["意味", "意思"],
  other: ["その他", "其他"],
};
const AI_CHECK_KIND_LABELS = {
  retell: "声に出した文", frame: "フレームの文",
  apply: "自分のことの文", review: "復習の文",
  answer: "質問への答え",
};
// 声で答える質問（issue #4）：frameQuestions が expressions と同じ数だけ
// あるときだけ使い、なければ frameTasks の文字を質問にする。
function pickFrameQuestion(stepPrompts, i, expressionCount) {
  const qs = stepPrompts && Array.isArray(stepPrompts.frameQuestions)
    ? stepPrompts.frameQuestions : [];
  if (qs.length === expressionCount && qs[i] && qs[i].jp)
    return { jp: String(qs[i].jp), zh: String(qs[i].zh || "") };
  const tasks = stepPrompts && Array.isArray(stepPrompts.frameTasks)
    ? stepPrompts.frameTasks : [];
  if (tasks[i]) return { jp: String(tasks[i]), zh: "" };
  return { jp: "このフレームを使って、自分のことを言ってください。", zh: "" };
}
// 音声認識が無いブラウザでは、最初から書いて答える形にする。
function frameAnswerMode(hasSpeechRecognition) {
  return hasSpeechRecognition ? "voice" : "type";
}
function frameUsedLabel(usedFrame) {
  return usedFrame
    ? "フレームを使いました。"
    : "フレームを使っていません。";
}
// 送信内容の組み立て。空の文は送らない（null）。
function buildCheckRequest(o) {
  const text = String(o?.text || "").trim().slice(0, 2000);
  if (!text || !o?.date || !AI_CHECK_KIND_LABELS[o.kind]) return null;
  return {
    date: o.date, kind: o.kind, text,
    task: String(o.task || "").slice(0, 500),
    frameText: String(o.frameText || "").slice(0, 300),
    model: String(o.model || "").slice(0, 200),
    inputMode: o.inputMode === "type" ? "type" : "voice",
  };
}
// 边听边记：听到词→反应→开始打字暂停，中间隔了几秒，冻结时刻已经
// 放过该词。所以时间戳自动回退 6 秒（反应+打字延迟的估计），钳制不
// 早于片段起点；点播从回退点播约 8 秒，正好覆盖该词。界面显示的
// 也是回退后时间。播放器没准备好（now 为空）则不带时间戳。
const MEMO_REWIND_SEC = 6;
function captureAtSec(now, segStart, segEnd) {
  const t = Number(now);
  if (!Number.isFinite(t) || !(segEnd > segStart)) return null;
  const clamped = Math.min(segEnd, Math.max(segStart, t));
  return Math.round(Math.max(segStart, clamped - MEMO_REWIND_SEC));
}
// 速メモの自動一時停止：書き始めたら止め、保存／取消で、止める前に
// 再生していたときだけ再開する。保存に失敗したら止めたまま（再試行できる）。
// 手動で再生操作をしたら再開予約は消す（保存時に勝手に再生しない）。
function memoPauseTransition(pendingResume, event) {
  const pending = pendingResume === true;
  switch (event?.type) {
    case "start":
      return event.playing
        ? { pendingResume: true, pause: true, resume: false }
        : { pendingResume: pending, pause: false, resume: false };
    case "done":
    case "cancel":
      return { pendingResume: false, pause: false, resume: pending };
    case "fail":
      return { pendingResume: pending, pause: false, resume: false };
    case "manual":
      return { pendingResume: false, pause: false, resume: false };
    default:
      return { pendingResume: pending, pause: false, resume: false };
  }
}
// 第5步合并去重：止まった言葉（missedWordsText）里与已记词重复的行不再重复显示/保存
function dedupeMissedWords(missedWordsText, uncertainWords) {
  const known = new Set((uncertainWords || [])
    .map((w) => String(w?.heardText || "").trim()).filter(Boolean));
  const seen = new Set();
  return String(missedWordsText || "").split("\n")
    .map((x) => x.trim()).filter(Boolean)
    .filter((x) => !known.has(x) && !seen.has(x) && seen.add(x));
}
// Memo 抽屉の既定の開閉（<1100px）：保存した選択があればそれを、なければ閉じた状態。デスクトップは停靠カードで常時表示。
function memoDefaultCollapsed(saved, isMobile) {
  if (saved === "1") return true;
  if (saved === "0") return false;
  return Boolean(isMobile);
}

// ---- 完了の自動判定と点数（issue #7：聞き取り／アウトプットに分ける）----
// 手動の状態ボタンは廃止。最小の完了＝聞いた（盲听1回以上）＋声に出した
// 関門（全体の復述・区切り復述を1つ・「今日はスキップ」のどれか）。
// 問題とシャドーイングは加点で、完了の条件ではない。
// 旧データで完了済み（関門通過）の回は、そのまま完了として残す。
// この区画は src/index.js の scoring-logic 区画と一字一句同じに保つ
// （test が両方を抽出して、同じ入力で同じ結果になるか確かめる）。
function clampScore100(n) {
  return Math.max(0, Math.min(100, Number(n) || 0));
}
function chunkGateDone(chunkRetells) {
  return Array.isArray(chunkRetells) &&
    chunkRetells.some((c) => c && !c.skipped);
}
function deriveStatus(p) {
  if (!p) return "not_started";
  const gate = Boolean(p.retellDone || p.retellSkipped ||
    chunkGateDone(p.chunkRetells));
  if (p.status === "done" && gate) return "done";
  if (gate && (p.blindDone || 0) >= 1) return "done";
  const shadow = Array.isArray(p.shadowing) && p.shadowing.some(Boolean);
  const active = (p.blindDone || 0) > 0 || gate ||
    (p.score !== null && p.score !== undefined) ||
    (p.firstListenPct !== null && p.firstListenPct !== undefined) ||
    (p.retellScore !== null && p.retellScore !== undefined) || shadow ||
    (Array.isArray(p.chunkRetells) && p.chunkRetells.length > 0) ||
    (Array.isArray(p.answers) && p.answers.some((a) => a !== null && a !== undefined));
  return active ? "in_progress" : "not_started";
}
// 区切り復述の点数：済んだ区切り／区切りの総数。記録が無ければ null
// （スキップだけの記録は0点。総数が分からなければ既定の3つで数える）。
function chunkRetellScore(chunkRetells, checkpointTotal) {
  const list = (Array.isArray(chunkRetells) ? chunkRetells : [])
    .filter((c) => c && typeof c === "object");
  if (!list.length) return null;
  const total = Number(checkpointTotal) > 0
    ? Number(checkpointTotal) : Math.max(3, list.length);
  return Math.round(clampScore100(
    list.filter((c) => !c.skipped).length / total * 100));
}
// シャドーイングの点数：チェックした文／文の総数。1つも無ければ
// まだやっていないものとして null（0点にはしない）。
function shadowScore(shadowing) {
  const list = Array.isArray(shadowing) ? shadowing : [];
  if (!list.length || !list.some(Boolean)) return null;
  return Math.round(clampScore100(
    list.filter(Boolean).length / list.length * 100));
}
function weightedScore(parts) {
  if (!parts.length) return null;
  const w = parts.reduce((a, x) => a + x[0], 0);
  return Math.round(clampScore100(
    parts.reduce((a, x) => a + x[0] * x[1], 0) / w));
}
// 聞き取り：1回目の自己評価50＋構造の問題50。無い部分は除いて、
// 残りの重みで割り直す。全部なければ null。
function computeListenScore(o) {
  const parts = [];
  if (o && o.firstListenPct !== null && o.firstListenPct !== undefined)
    parts.push([50, clampScore100(o.firstListenPct)]);
  if (o && o.questionScore !== null && o.questionScore !== undefined &&
      Number(o.questionTotal) > 0)
    parts.push([50, clampScore100(
      (Number(o.questionScore) || 0) / Number(o.questionTotal) * 100)]);
  return weightedScore(parts);
}
// アウトプット：全体の復述30＋区切り復述20＋シャドーイング15＋
// フレームの口頭回答15＋AIチェック20。口頭回答とAIチェックは
// 間違い1件で20点引く（0点まで）。無い部分は除いて割り直す。
function computeOutputScore(o) {
  const parts = [];
  if (o && o.retellScore !== null && o.retellScore !== undefined)
    parts.push([30, clampScore100(o.retellScore)]);
  if (o && o.chunkScore !== null && o.chunkScore !== undefined)
    parts.push([20, clampScore100(o.chunkScore)]);
  if (o && o.shadowScore !== null && o.shadowScore !== undefined)
    parts.push([15, clampScore100(o.shadowScore)]);
  if (o && o.answerErrorCount !== null && o.answerErrorCount !== undefined)
    parts.push([15, Math.max(0, 100 - 20 * (Number(o.answerErrorCount) || 0))]);
  if (o && o.aiErrorCount !== null && o.aiErrorCount !== undefined)
    parts.push([20, Math.max(0, 100 - 20 * (Number(o.aiErrorCount) || 0))]);
  return weightedScore(parts);
}
// 旧「今日の点数」（復述50＋問題30＋AI20）。/api/stats の dayScores
// 互換のためだけに残す。新規の表示は聞き取り／アウトプットを使う。
function computeDayScore(o) {
  const parts = [];
  if (o && o.retellScore !== null && o.retellScore !== undefined)
    parts.push([50, clampScore100(o.retellScore)]);
  if (o && o.questionScore !== null && o.questionScore !== undefined &&
      Number(o.questionTotal) > 0)
    parts.push([30, clampScore100(
      (Number(o.questionScore) || 0) / Number(o.questionTotal) * 100)]);
  if (o && o.aiErrorCount !== null && o.aiErrorCount !== undefined)
    parts.push([20, Math.max(0, 100 - 20 * (Number(o.aiErrorCount) || 0))]);
  return weightedScore(parts);
}
// ---- 2回目の区切り復述（issue #2）----
// 管理者が点を書いていない回は、区間を3つに分けた既定の点を使う。
function defaultCheckpoints(segStart, segEnd) {
  const start = Number(segStart) || 0, end = Number(segEnd) || 0;
  if (!(end > start)) return [];
  const dur = end - start;
  const jp = "ここまでを、一文で言ってください。";
  const zh = "用一句话说刚才这一小段";
  // 最後の点は終点の1秒前まで。終点ちょうどだと、終了判定
  // （segEnd-0.08〜）と競合して約1/3の確率でカードが開かない。
  return [1, 2, 3].map((k) => ({
    t: Math.min(Math.round(start + (dur * k) / 3), end - 1), jp, zh,
  }));
}
// 次に止まる点。AB繰り返し中・メモ入力中は止まらない（不変条件7・19）。
// 済んだ点は、前に戻って聞き直しても二度と止まらない。
function nextCheckpoint(o) {
  if (!o || o.abActive || o.memoTyping) return null;
  const list = Array.isArray(o.checkpoints) ? o.checkpoints : [];
  const done = new Set(Array.isArray(o.done) ? o.done : []);
  const t = Number(o.t);
  if (!Number.isFinite(t)) return null;
  for (let i = 0; i < list.length; i++) {
    if (done.has(i)) continue;
    if (t >= Number(list[i]?.t)) return { ...list[i], i };
    return null; // まだ次の点に届いていない
  }
  return null;
}
// ---- 3回目のシャドーイング（issue #3）----
// AB区間の判定：未設定は録音できない、30秒を超えたら短くしてもらう。
function shadowRangeState(a, b) {
  if (a === null || a === undefined || b === null || b === undefined)
    return { ok: false, reason: "no-ab" };
  if (!(Number(b) > Number(a))) return { ok: false, reason: "no-ab" };
  if (Number(b) - Number(a) > 30) return { ok: false, reason: "too-long" };
  return { ok: true, a: Math.round(Number(a)), b: Number(b) };
}
// 大切な文の自動チェック：録音のA点が文のtの前後1秒以内なら済み。
function shadowAutoChecks(lines, recordings) {
  const list = Array.isArray(lines) ? lines : [];
  const recs = Array.isArray(recordings) ? recordings : [];
  return list.map((l) => typeof l?.t === "number" &&
    recs.some((r) => Math.abs(Number(r?.a) - l.t) <= 1));
}
// 自動チェックを既存の手動チェックに重ねる（手動で付けたものは消さない）。
// deriveStatus はこの shadowing を見るので、手動と自動で判定は同じになる。
function mergeShadowChecks(shadowing, lines, recordings) {
  const auto = shadowAutoChecks(lines, recordings);
  const base = Array.isArray(shadowing) ? [...shadowing] : [];
  auto.forEach((hit, i) => { if (hit) base[i] = true; });
  return base;
}
// ---- もう一段（issue #5）----
// 加練区間はサーバーで検証済み（最大2つ・60–150秒・重ならない）。
// ここでは形だけ確かめて、壊れた値は今日の区間に戻す。
function pickExtraSegments(ep) {
  const list = ep && Array.isArray(ep.extraSegments) ? ep.extraSegments : [];
  return list.filter((s) => s && Number.isFinite(Number(s.startSec)) &&
    Number(s.endSec) > Number(s.startSec)).slice(0, 2);
}
// 今聞く区間。extraIndex が null／範囲外なら今日の区間。
// AB・メモの時刻・終了判定は全部この区間を基準にする。
function segmentBounds(ep, extraIndex) {
  const extras = pickExtraSegments(ep);
  if (Number.isInteger(extraIndex) && extras[extraIndex]) {
    const s = extras[extraIndex];
    return { start: Number(s.startSec), end: Number(s.endSec),
      label: String(s.label || ""), extraIndex };
  }
  return { start: Number(ep?.segmentStartSec) || 0,
    end: Number(ep?.segmentEndSec) || 0, label: "", extraIndex: null };
}
// 「もう一段」の入口は、今日の区間が完了して、加練区間があるときだけ。
function extraEntryVisible(progress, ep) {
  return deriveStatus(progress) === "done" && pickExtraSegments(ep).length > 0;
}
function extraProgressEntry(list, i) {
  const found = (Array.isArray(list) ? list : []).find((e) => e && e.i === i);
  return found || { i, blindDone: 0, chunkRetells: [], doneAt: null };
}
// ---- 自由練習（issue #6）----
// 前の回をいつでももう一度練習できる。記録は free_sessions に別に残り、
// その回の progress・点数・復習・連続日数は変わらない。
const FREE_MODE_LABELS = { listen: "聞く", retell: "言う", shadow: "真似する" };
function freeModeLabel(mode) {
  return FREE_MODE_LABELS[mode] || FREE_MODE_LABELS.listen;
}
// 静かモード（issue #25）では自由練習の名前も書く形になる。
function freeModeLabelFor(mode, outputMode) {
  if (outputMode === "type") {
    if (mode === "retell") return "聞いて書く";
    if (mode === "shadow") return "書き取る";
  }
  return freeModeLabel(mode);
}
// 入口は前の回だけ。今日と未来の回には出さない。
function freeEntryVisible(date, today) {
  return Boolean(date && today && date < today);
}
function freeAddDays(date, n) {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
// 直近4週（今日で終わる7日×4）の回数。古い週から新しい週の順。
// サーバーの freeWeeklyBuckets と同じ数え方（日付はJST）。
function freeWeeklyCounts(dates, today) {
  const buckets = [0, 1, 2, 3].map((i) => {
    const from = freeAddDays(today, -27 + i * 7);
    return { from, to: freeAddDays(from, 6), count: 0 };
  });
  for (const d of Array.isArray(dates) ? dates : []) {
    const bucket = buckets.find((b) => d >= b.from && d <= b.to);
    if (bucket) bucket.count += 1;
  }
  return buckets;
}

// ---- 今日の4段（issue #10）：①聞く→②聞いて言う→③真似する→確かめる ----
// 旧データの blindDone/chunkRetells/answers/shadowing をそのまま段の完了に写す。
// ①②で最小完了（issue #7）。③と確かめるは加点で、飛ばしても完了は残る。
const ROUND_ORDER = ["start", "listen", "speak", "shadow", "check", "result"];
function roundCheckpointTotal(episode) {
  const list = episode && Array.isArray(episode.retellCheckpoints)
    ? episode.retellCheckpoints : [];
  return list.length >= 2 && list.length <= 4 ? list.length : 3;
}
function roundState(progress, episode) {
  const p = progress || {};
  const blind = Number(p.blindDone) || 0;
  const chunks = Array.isArray(p.chunkRetells) ? p.chunkRetells : [];
  const chunkRecorded = new Set(chunks.filter((c) => c && Number.isInteger(c.i))
    .map((c) => c.i)).size;
  const total = roundCheckpointTotal(episode);
  const gate = Boolean(p.retellDone || p.retellSkipped || chunkGateDone(chunks));
  const listen = blind >= 1;
  // ②の完了：全ての合図に記録がある、全体を言った、スキップした、のどれか。
  // 小復述1つだけでも関門は通る（最小完了）が、段としては途中。
  const speak = Boolean(p.retellDone || p.retellSkipped || chunkRecorded >= total);
  const shadow = blind >= 3 ||
    (Array.isArray(p.shadowing) && p.shadowing.some(Boolean));
  const qTotal = episode && Array.isArray(episode.questions) && episode.questions.length
    ? episode.questions.length : 4;
  const answered = Array.isArray(p.answers)
    ? p.answers.filter((a) => a !== null && a !== undefined).length : 0;
  const check = (p.score !== null && p.score !== undefined) || answered >= qTotal;
  const done = { listen, speak, shadow, check };
  const minimumDone = listen && gate;
  let round = "start";
  if (check) round = "result";
  else if (shadow) round = "check";
  else if (speak) round = "shadow";
  else if (listen) round = "speak";
  else if (blind > 0 || (p.firstListenPct !== null &&
      p.firstListenPct !== undefined) || chunks.length) round = "listen";
  return { round, done, minimumDone, gate, chunkRecorded,
    checkpointTotal: total };
}
function canEnter(round, progress, episode) {
  const st = roundState(progress, episode);
  switch (round) {
    case "start": case "listen": return true;
    case "speak": return st.done.listen;
    case "shadow": return st.done.speak || st.gate;
    case "check": return st.done.shadow || st.done.check;
    case "result": return st.minimumDone || st.done.check;
    default: return false;
  }
}
// 進めない段を押したときの説明（issue #23）。進める段は null。
// ②は①を聞き終わって自己評価を選んでから（自己評価は①の一部）。
function roundEnterBlock(round, progress, episode) {
  const st = roundState(progress, episode);
  const pct = progress ? progress.firstListenPct : null;
  switch (round) {
    case "start": case "listen": return null;
    case "speak":
      if (!st.done.listen) return "先に①を最後まで聞いてください。";
      if (pct === null || pct === undefined)
        return "「どのくらい分かりましたか」を選んでから進んでください。";
      return null;
    case "shadow":
      return (st.done.speak || st.gate) ? null
        : "②が終わってから進んでください。";
    case "check":
      if (st.done.shadow || st.done.check) return null;
      return (st.done.speak || st.gate)
        ? "③が終わってから進んでください。"
        : "②が終わってから進んでください。";
    case "result":
      return (st.minimumDone || st.done.check) ? null
        : "①と②が終わると結果が見られます。";
    default: return "前の段が終わってから進んでください。";
  }
}
// 合図の刻度は、合図で止まる場面だけ出す（issue #23）：
// 今日の②、もう一段の2回目、自由練習の「聞いて言う」。①③確かめるは出さない。
function checkpointMarkersVisible(o) {
  if (!o || !o.chunkModeOn) return false;
  if (o.freeMode) return o.freeModeKind === "retell";
  if (o.curExtra !== null && o.curExtra !== undefined)
    return o.extraBlind === 1;
  return o.curRound === "speak";
}
// ③で真似する文（最大2つ）：②で短く言った／言わなかった合図の近くを先に、
// 次にメモした言葉の近く。どちらも無ければ大切な文の先頭から。
function pickShadowTargets(o) {
  const lines = (o && Array.isArray(o.shadowLines) ? o.shadowLines : [])
    .filter((l) => l && typeof l.t === "number");
  if (!lines.length) return [];
  const checkpoints = o && Array.isArray(o.checkpoints) ? o.checkpoints : [];
  const chunks = o && Array.isArray(o.chunkRetells) ? o.chunkRetells : [];
  const words = o && Array.isArray(o.uncertainWords) ? o.uncertainWords : [];
  const picked = [];
  const addNear = (t, reason) => {
    if (picked.length >= 2 || typeof t !== "number") return;
    let best = null;
    for (const l of lines) {
      if (picked.some((x) => x.t === l.t)) continue;
      const d = Math.abs(l.t - t);
      if (!best || d < best.d) best = { line: l, d };
    }
    if (best) picked.push({ ...best.line, reason });
  };
  for (const c of chunks) {
    if (!c || !(c.skipped || (Number(c.durationSec) || 0) < 4)) continue;
    const cp = checkpoints[c.i];
    if (cp) addNear(Number(cp.t), "chunk");
  }
  for (const w of words) addNear(w && w.atSec, "memo");
  for (const l of lines) {
    if (picked.length >= 2) break;
    if (!picked.some((x) => x.t === l.t)) picked.push({ ...l, reason: "default" });
  }
  return picked.slice(0, 2);
}
// ---- 静かモード（issue #25）：声の代わりに書く ----
// 出し方は端末ごとに覚える。保存がなければ声、録音できない
// ブラウザでは最初から書く形にする。
function outputModeOf(saved, hasRecorder) {
  if (saved === "type" || saved === "voice") return saved;
  return hasRecorder ? "voice" : "type";
}
// 区切りで書いた一文の判定：空は書かなかった扱い、1–3字と
// ローマ字だけは記録にしないで、書き直してもらう。
function typedChunkVerdict(text) {
  const t = String(text || "").trim();
  if (!t) return "skip";
  if (/[A-Za-z]/.test(t) && !/[ぁ-んァ-ヶ一-龯]/.test(t)) return "romaji";
  if (normJa(t).length <= 3) return "short";
  return "ok";
}
// 変換中の Enter では進まない。Safari で変換を決める Enter は
// keyCode 229 を連れてくることがあるので、それも止める。
function imeEnterShouldSubmit(o) {
  if (!o || o.key !== "Enter") return false;
  if (o.isComposing || o.composing || o.keyCode === 229) return false;
  return true;
}
// 全体を書いたときの採点：フレーム網羅50＋字数50（150字で満点）。
// フレームがなければ網羅は25。声の採点と同じ重みで数える。
function scoreRetellTyped(o) {
  const frames = Array.isArray(o?.frames) ? o.frames : [];
  const text = normJa(o?.text);
  const clamp100 = (n) => Math.max(0, Math.min(100, Math.round(n)));
  const hits = frames.map((f) => {
    const keys = frameKeywords(f && f.text);
    if (!keys.length) return false;
    const hitKeys = keys.filter((k) => text.includes(k));
    return hitKeys.some((k) => k.length >= 3) || hitKeys.length >= 2 ||
      hitKeys.length === keys.length;
  });
  const hitCount = hits.filter(Boolean).length;
  const coverage = frames.length ? hitCount / frames.length : null;
  const coveragePts = frames.length ? 50 * coverage : 25;
  const lengthPts = 50 * Math.min(text.length / 150, 1);
  return { mode: "type", score: clamp100(coveragePts + lengthPts),
    coverage, hits, missing: hits.map((h, i) => h ? -1 : i).filter((i) => i >= 0),
    chars: text.length };
}
// 書き取りの答え合わせ：空白と「、。」を除いて、元の文の字が
// 書いた文に順番どおり出てくるか（LCS）で印を付ける。
function dictationDiff(target, typed) {
  const clean = (x) => [...String(x || "").replace(/[\s、。]/g, "")];
  const a = clean(target), b = clean(typed);
  const dp = Array.from({ length: a.length + 1 },
    () => new Array(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i--)
    for (let j = b.length - 1; j >= 0; j--)
      dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1
        : Math.max(dp[i + 1][j], dp[i][j + 1]);
  const marks = [];
  let i = 0, j = 0, matched = 0;
  while (i < a.length) {
    if (j < b.length && a[i] === b[j]) {
      marks.push({ ch: a[i], hit: true }); matched += 1; i += 1; j += 1;
    } else if (j < b.length && dp[i][j + 1] > dp[i + 1][j]) {
      j += 1;
    } else {
      marks.push({ ch: a[i], hit: false }); i += 1;
    }
  }
  return { marks, matched, total: a.length,
    pct: a.length ? Math.round(matched / a.length * 100) : 0 };
}
// その日の出し方：区切り・全体・書き取りの記録から決める。
// 出した記録がなければ null。スキップだけでは決めない。
function dayOutputMode(progress) {
  if (!progress) return null;
  let voice = false, type = false;
  for (const c of Array.isArray(progress.chunkRetells) ? progress.chunkRetells : []) {
    if (!c || c.skipped) continue;
    if (c.mode === "type") type = true; else voice = true;
  }
  if (progress.retellDone || progress.retellTranscript) {
    if (progress.retellMode === "type") type = true; else voice = true;
  }
  if (Array.isArray(progress.dictations) && progress.dictations.length)
    type = true;
  if (voice && type) return "mixed";
  if (type) return "type";
  if (voice) return "voice";
  return null;
}
// 下書き（issue #27）：保存形式は {text, at}。旧形式（文字列だけ）も読める。
function draftKeyOf(date, kind, i) { return `jld-draft-${date}-${kind}-${i}`; }
function parseDraft(raw) {
  if (!raw) return { text: "", at: null };
  try {
    const j = JSON.parse(raw);
    if (j && typeof j.text === "string")
      return { text: j.text, at: typeof j.at === "number" ? j.at : null };
  } catch {}
  return { text: String(raw), at: null }; // 旧 jld-free-* の素の文字列
}
function draftSavedText(at) {
  if (!at) return "";
  const d = new Date(at);
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  return `下書き保存済み ${hh}:${mm}`;
}
// 合図の聞き直しは「前の合図点から」。最初の合図は区間のはじめから。
function chunkReplayStart(checkpoints, i, segStart) {
  if (!Array.isArray(checkpoints) || i <= 0) return segStart;
  const prev = checkpoints[i - 1];
  return prev && typeof prev.t === "number" ? prev.t : segStart;
}
/* pure-logic:end */

const app = document.getElementById("app");
const authArea = document.getElementById("auth-area");
const playerbar = document.getElementById("playerbar");
function setPlayerbarVisible(visible) {
  playerbar.hidden = !visible;
  document.body.classList.toggle("player-open", Boolean(visible));
}
let ytPlayer = null, ytReady = false, segStart = 0, segEnd = 0, segVideoId = "", pbTimer = null, pbSeeking = false;
let abA = null, abB = null, loopAll = false, freeUntil = null, nowLineT = null, pendingLine = null;
let pbEnded = false, pbAutoSeekAt = 0; // 終了闩と自動seek冷却（qoe洪水防止） // freeUntil: スクリプトの文を押したとき、その文の終わりまで区間外でも再生 // AB 点（絶対秒）。回が変わると解除。loopAll は区間全体の繰り返し。
let memoPendingResume = false; // 速メモで止めた再生を、保存／取消で再開するか
// 2回目の区切り復述：済んだ点（録音・スキップ）と、今開いているカード
let chunkDone = new Set();
let chunkActive = null; // 開いている合図行 { i, t, jp, zh } | null（issue #27：常駐）
let chunkPausedAt = null; // 自動で止まった合図の番号（null＝止まっていない）
let chunkPassed = new Set(); // 自分で再生して通り過ぎた合図（記録は作らない）
let chunkReplayTarget = null; // 聞き直しで止まる合図の番号
let chunkRowModes = {}; // 合図ごとの出し方（声/書く）。切替で下書きは消えない
let chunkModeOn = true;
// 3回目のシャドーイング（issue #3）：録音中・最後の録音・原音→自分再生中
let shadowCapture = null, shadowPending = null, shadowLast = null, shadowCompare = null;
let shadowHold = null, shadowKeysBound = false;
function bindShadowKeysOnce() {
  if (shadowKeysBound) return;
  shadowKeysBound = true;
  document.addEventListener("keydown", (e) => {
    if (curRound !== "shadow" || quietOn() || e.repeat || e.metaKey || e.ctrlKey || e.altKey) return;
    const el = e.target;
    if (el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.isContentEditable)) return;
    if (e.key.toLowerCase() === "r") { e.preventDefault(); shadowHold?.start(e); }
  });
  document.addEventListener("keyup", (e) => {
    if (curRound !== "shadow" || quietOn()) return;
    if (e.key.toLowerCase() === "r") { e.preventDefault(); shadowHold?.stop(); }
  });
}
// もう一段（issue #5）：null＝今日の区間、0/1＝加練区間。
// 切り替えは segStart/segEnd と再生位置だけ。iframe は作り直さない。
let curExtra = null;
// 自由練習（issue #6）：前の回の再練習中だけ true。この間 progress は
// 絶対に書かない（scheduleSave は何もしない）。盲听のチェックと
// 小さい復述はこの画面の中だけの状態で、録音も保存しない。
let freeMode = false;
let freeBlind = 0; // 自由練習の盲听チェック数（ローカルだけ）
let freeChunkList = []; // 自由練習の小さい復述（ローカルだけ）
let freeState = null; // { date, mode, startedAt, timer } | null
try { chunkModeOn = localStorage.getItem("jld-chunk-mode") !== "0"; } catch {}
// 今日の4段（issue #10）の画面状態。進み具合そのものは progress が持つ。
let curRound = "start";
let unlockedRounds = new Set(["start", "listen"]);
let listenPassActive = false, speakPassActive = false, listenStarted = false;
let beepedCheckpoints = new Set();
let shadowLoopCount = 0, shadowTargetIdx = 0;
let resultInjectedFor = "";
let pendingExtraIndex = null;
let beepOn = true; // 静かモードの初期値で下で決める（issue #25）
// 静かモード（issue #25）：声の代わりに書く。端末ごとに覚える。
// 録音できないブラウザでは、最初から書く形で始める。
let outputMode = outputModeOf(
  (() => { try { return localStorage.getItem("jld-output-mode"); }
    catch { return null; } })(),
  Boolean(navigator.mediaDevices?.getUserMedia &&
    typeof MediaRecorder !== "undefined"));
let outputModeSaved = outputMode; // 端末に覚えた出し方
let outputModeTemp = false; // 「声でもう一度」中だけの一時的な出し方
let chunkCardMode = null; // 開いている合図カードだけの出し方
let chunkOpenedAt = 0;
let chunkComposing = false;
let dictationState = {}; // target index -> {text, revealed, self}
function quietOn() { return outputMode === "type"; }
// 提示音：保存した設定があればそれを、なければ静かモードでは出さない。
try {
  const savedBeep = localStorage.getItem("jld-beep");
  beepOn = savedBeep === null ? !quietOn() : savedBeep === "1";
} catch { beepOn = !quietOn(); }
function playCheckpointBeep() {
  if (!beepOn) return;
  try {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return;
    playCheckpointBeep.ctx = playCheckpointBeep.ctx || new Ctx();
    const ctx = playCheckpointBeep.ctx;
    const osc = ctx.createOscillator(), gain = ctx.createGain();
    osc.frequency.value = 880;
    gain.gain.setValueAtTime(0.0001, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.12, ctx.currentTime + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.14);
    osc.connect(gain).connect(ctx.destination);
    osc.start(); osc.stop(ctx.currentTime + 0.16);
  } catch {}
}
function renderCheckpointMarkers() {
  const box = document.getElementById("pb-checkpoints");
  if (!box || !current) return;
  const extraBlind = curExtra !== null
    ? extraProgressEntry(current.progress.extraProgress, curExtra).blindDone
    : null;
  if (!checkpointMarkersVisible({ chunkModeOn, freeMode,
      freeModeKind: freeState?.mode, curExtra, extraBlind, curRound })) {
    box.innerHTML = "";
    return;
  }
  const dur = Math.max(1, segEnd - segStart);
  const cps = chunkCheckpoints();
  box.innerHTML = cps.map((cp, i) => {
    const left = Math.min(100, Math.max(0, ((cp.t - segStart) / dur) * 100));
    const cls = chunkDone.has(i) ? "jl-cp--done"
      : chunkActive && chunkActive.i === i ? "jl-cp--current" : "jl-cp--todo";
    return `<button type="button" class="jl-cp ${cls}" data-cp="${i}" style="left:${left}%" aria-label="合図${i + 1}へ行く"><i aria-hidden="true"></i><b>${i + 1}</b></button>`;
  }).join("");
  box.querySelectorAll("[data-cp]").forEach((b) => {
    b.onclick = () => {
      const i = Number(b.dataset.cp);
      const cp = chunkCheckpoints()[i];
      if (!cp) return;
      chunkReplayTarget = null; chunkPausedAt = null;
      selectChunk(i);
      try { ytPlayer?.pauseVideo?.(); } catch {}
      pbSeek(cp.t, false); pbUpdate();
    };
  });
}
function chunkCheckpoints() {
  const list = curExtra === null
    ? current?.episode?.retellCheckpoints
    : pickExtraSegments(current?.episode)[curExtra]?.retellCheckpoints;
  return Array.isArray(list) && list.length >= 2 && list.length <= 4
    ? list : defaultCheckpoints(segStart, segEnd);
}
// 区切り復述の保存先：今日の区間は chunkRetells、加練は extraProgress。
// 自由練習では画面の中だけのリストで、progress には触らない。
function currentChunkList() {
  if (freeMode) return freeChunkList;
  if (!current) return [];
  return curExtra === null
    ? (current.progress.chunkRetells || [])
    : (extraProgressEntry(current.progress.extraProgress, curExtra)
        .chunkRetells || []);
}
function setCurrentChunkList(list) {
  if (freeMode) { freeChunkList = list; return; }
  if (!current) return;
  if (curExtra === null) { current.progress.chunkRetells = list; return; }
  const entry = { ...extraProgressEntry(current.progress.extraProgress, curExtra),
    chunkRetells: list };
  const rest = (current.progress.extraProgress || []).filter((e) => e.i !== curExtra);
  current.progress.extraProgress = [...rest, entry].sort((a, b) => a.i - b.i);
}
function chunkPass2() {
  // 2回目＝1回目のチェックが済んで、2回目がまだの間だけ止まる。
  // 加練も同じ（盲听は2回まで）。自由練習はローカルのチェック数で見る。
  if (!chunkModeOn || !current) return false;
  if (freeMode) return freeBlind === 1;
  if (curExtra !== null)
    return extraProgressEntry(current.progress.extraProgress, curExtra)
      .blindDone === 1;
  return curRound === "speak" && speakPassActive;
}
function memoTypingNow() {
  // 「入力中」だけを見る。未保存の文字が残っているだけでは止めない
  // （残り文字で全ての区切り点が不発になるのを防ぐ）。
  const input = document.getElementById("memo-input");
  return Boolean(memoPendingResume ||
    (input && document.activeElement === input));
}
function fmtClock(sec) { sec = Math.max(0, Math.round(sec)); return `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, "0")}`; }
function pbNow() { try { return ytPlayer.getCurrentTime() || segStart; } catch { return segStart; } }
function pbSeek(t, play) {
  beepedCheckpoints = new Set([...beepedCheckpoints]
    .filter((i) => (chunkCheckpoints()[i]?.t ?? Infinity) <= t));
  if (!ytPlayer || !ytReady) return;
  try { ytPlayer.seekTo(Math.min(segEnd, Math.max(segStart, t)), true); if (play) ytPlayer.playVideo(); } catch {}
}
function abActive() { return abA !== null && abB !== null; }
// 速メモ用：再生中（バッファ中も含む）なら止めて再開を予約する。
// 止める前に時刻を凍結できるよう、呼び出し側が先に pbNow() を読む。
function memoPauseForTyping() {
  let state = -1; try { state = ytPlayer?.getPlayerState?.(); } catch {}
  const r = memoPauseTransition(memoPendingResume,
    { type: "start", playing: state === 1 || state === 3 });
  memoPendingResume = r.pendingResume;
  const note = document.getElementById("pb-note");
  if (note) note.hidden = !memoPendingResume;
  if (r.pause) { try { ytPlayer.pauseVideo(); } catch {} pbUpdate(); }
}
function memoFinishTyping(type) { // "done" | "cancel" | "fail"
  const r = memoPauseTransition(memoPendingResume, { type });
  memoPendingResume = r.pendingResume;
  const note = document.getElementById("pb-note");
  if (note) note.hidden = !memoPendingResume;
  // 未完了の区切り点を飛び越えて再開しない：点に届いていたらカードを開く
  if (r.resume && chunkPass2()) {
    const cp = nextCheckpoint({ checkpoints: chunkCheckpoints(), t: pbNow(),
      done: [...chunkDone, ...chunkPassed], abActive: abActive(),
      memoTyping: false });
    if (cp) { arriveChunk(cp); return; }
  }
  if (r.resume && ytPlayer && ytReady) {
    try { ytPlayer.playVideo(); } catch {}
    startPbTimer(); pbUpdate();
  }
}
function memoManualPlayback() {
  memoPendingResume = memoPauseTransition(memoPendingResume, { type: "manual" }).pendingResume;
}
function renderAB() {
  const dur = Math.max(1, segEnd - segStart);
  const pct = (t) => `${Math.min(100, Math.max(0, ((t - segStart) / dur) * 100))}%`;
  const zone = document.getElementById("pb-ab-zone");
  const mA = document.getElementById("pb-marker-a");
  const mB = document.getElementById("pb-marker-b");
  const status = document.getElementById("pb-ab-status");
  const clear = document.getElementById("pb-clear-ab");
  if (mA) { mA.hidden = abA === null; if (abA !== null) mA.style.left = pct(abA); }
  if (mB) { mB.hidden = abB === null; if (abB !== null) mB.style.left = pct(abB); }
  if (zone) {
    zone.hidden = !abActive();
    if (abActive()) { zone.style.left = pct(abA); zone.style.width = `${((abB - abA) / dur) * 100}%`; }
  }
  // 解除ボタンは常時場所を確保し、表示だけ切り替える（028：隣が動かない）
  if (clear) clear.style.visibility = (abA === null && abB === null) ? "hidden" : "visible";
  document.getElementById("pb-set-a")?.classList.toggle("on", abA !== null);
  document.getElementById("pb-set-b")?.classList.toggle("on", abB !== null);
  renderShadowBox();
  if (status) status.textContent = abActive()
    ? `A–B ${fmtClock(abA - segStart)}–${fmtClock(abB - segStart)}`
    : abA !== null ? `A ${fmtClock(abA - segStart)}` : "";
}
// AB／繰り返しの通常操作は状態表示（ボタンとステータス欄）で足りるので toast は出さない（016）
function clearAB() {
  if (abA === null && abB === null) return;
  abA = null; abB = null; renderAB();
}
function pbUpdate(fromTimer = false) {
  if (!ytPlayer || !ytReady) return;
  let t = pbNow();
  let state = -1; try { state = ytPlayer.getPlayerState(); } catch {}
  let shadowSwitched = false;
  if (shadowCompare && state === 1 && t >= shadowCompare.b - 0.08) {
    try { ytPlayer.pauseVideo(); ytPlayer.seekTo(shadowCompare.b, true); } catch {}
    shadowCompare = null; freeUntil = null; shadowSwitched = true;
    const au = document.getElementById("shadow-audio");
    if (au) { au.hidden = false; au.currentTime = 0; au.play().catch(() => {}); }
    const m = document.getElementById("shadow-msg");
    if (m) m.textContent = "原音の次は、自分の録音です。";
  } else if (freeUntil !== null && state === 1 && t >= freeUntil) { try { ytPlayer.pauseVideo(); } catch {} freeUntil = null; }
  // スクリプトの今の文を光らせる
  const tlines = document.querySelectorAll(".tline");
  if (tlines.length) { let cur = null; tlines.forEach((el) => { if (Number(el.dataset.t) <= t + 0.1) cur = el; });
    const curT = cur ? cur.dataset.t : null;
    if (curT !== nowLineT) { nowLineT = curT; tlines.forEach((el) => el.classList.toggle("now", el === cur));
      // 015：今の文が画面の外なら、見えるところまでそっと運ぶ（開いているときだけ・切れる）
      const follow = document.getElementById("t-follow");
      if (cur && state === 1 && follow?.checked && cur.closest("details")?.open) {
        const r = cur.getBoundingClientRect();
        if (r.top < 70 || r.bottom > innerHeight - 150)
          cur.scrollIntoView({ block: "center",
            behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
      } } }
  if (t < segEnd - 1.5) pbEnded = false; // 区間内に戻ったら終了闩を解く
  if (state === 1 && curRound === "listen" && curExtra === null && !freeMode)
    listenPassActive = true;
  if (state === 1 && curRound === "speak" && curExtra === null && !freeMode)
    speakPassActive = true;
  // 合図の0.3秒前に短い提示音（設定で消せる。reduced-motionとは無関係）
  if (fromTimer && state === 1 && chunkPass2()) {
    const cps = chunkCheckpoints();
    cps.forEach((cp, i) => {
      if (!chunkDone.has(i) && !beepedCheckpoints.has(i) &&
          t >= cp.t - 0.35 && t < cp.t) {
        beepedCheckpoints.add(i); playCheckpointBeep();
      }
    });
  }
  // 2回目の区切り復述：点に届いたら止めてカードを開く（タイマー経由だけ）
  let openedChunk = false;
  // 聞き直しの目標合図に届いたら止める（済んだ合図でも止まる。記録は変えない）
  if (fromTimer && state === 1 && chunkReplayTarget !== null) {
    const cp = chunkCheckpoints()[chunkReplayTarget];
    if (cp && t >= cp.t - 0.05) {
      chunkReplayTarget = null;
      try { ytPlayer.pauseVideo(); } catch {}
      arriveChunk(cp);
      openedChunk = true;
    }
  }
  if (!openedChunk && fromTimer && state === 1 && freeUntil === null &&
      chunkPass2()) {
    const cp = nextCheckpoint({ checkpoints: chunkCheckpoints(), t,
      done: [...chunkDone, ...chunkPassed], abActive: abActive(),
      memoTyping: memoTypingNow() });
    if (cp) {
      try { ytPlayer.pauseVideo(); } catch {}
      arriveChunk(cp);
      openedChunk = true; // 同じtickで区間繰り返し等を走らせない
    }
  }
  // 自動seekはタイマー経由だけ。onStateChange経由でseekすると
  // seek→状態変化→seek の無限ループになり、qoe統計が洪水になる。
  const action = pbAutoAction({ suppressAuto: openedChunk || shadowSwitched,
    state, t, segStart, segEnd, abA, abB, loopAll,
    freeUntil, ended: pbEnded, fromTimer,
    cooldownOk: Date.now() - pbAutoSeekAt >= 900 });
  if (action) {
    pbAutoSeekAt = Date.now();
    if (action === "ab") { shadowLoopCount += 1; renderShadowLoopCount(); pbSeek(abA, true); t = abA; }
    else if (action === "loop") { pbSeek(segStart, true); t = segStart; }
    else { pbEnded = true; try { ytPlayer.pauseVideo(); ytPlayer.seekTo(segEnd, true); } catch {} t = segEnd;
      if (curExtra === null && !freeMode && curRound === "listen" && listenPassActive)
        completeListenPass();
      if (curExtra === null && !freeMode && curRound === "speak" && speakPassActive)
        completeSpeakPass();
    }
  }
  // 再生していない間は輪詢を止める（再生開始はonStateChangeで再開）
  if (state !== 1 && state !== 3) stopPbTimer();
  const dur = Math.max(1, segEnd - segStart);
  const range = document.getElementById("pb-range");
  if (range && !pbSeeking) { range.max = dur; range.value = Math.min(dur, Math.max(0, t - segStart)); }
  const time = document.getElementById("pb-time");
  if (time && !pbSeeking) time.textContent = `${fmtClock(t - segStart)} / ${fmtClock(dur)}`;
  const btn = document.getElementById("pb-play");
  if (btn) { btn.textContent = state === 1 ? "❚❚" : "▶"; btn.setAttribute("aria-label", state === 1 ? "止める" : "再生"); }
  const listenBtn = document.getElementById("listen-play-btn");
  if (listenBtn && curExtra === null && !freeMode) {
    const doneListen = (current?.progress?.blindDone || 0) >= 1;
    listenBtn.textContent = state === 1 ? "❚❚ 止める"
      : doneListen && t >= segEnd - 1 ? "▶ もう一度聞く"
      : listenStarted && t > segStart + 1 && t < segEnd - 1 ? "▶ 続きから聞く"
      : doneListen ? "▶ もう一度聞く" : "▶ 最初から聞く";
  }
}
function startPbTimer() {
  if (!pbTimer) pbTimer = setInterval(() => pbUpdate(true), 250);
}
function stopPbTimer() {
  if (pbTimer) { clearInterval(pbTimer); pbTimer = null; }
}
function setupPlayer(ep) {
  curExtra = null;
  segStart = ep.segmentStartSec; segEnd = ep.segmentEndSec;
  abA = null; abB = null; // AB は今の回だけ。回が変わったら解除（ステップ移動では消えない）
  setPlayerbarVisible(true);
  const range = document.getElementById("pb-range");
  if (range) { range.max = Math.max(1, segEnd - segStart); range.value = 0; }
  const time = document.getElementById("pb-time");
  if (time) time.textContent = `0:00 / ${fmtClock(segEnd - segStart)}`;
  renderAB();
  renderCheckpointMarkers();
  const init = () => {
    // iframe は index.html の播放条内に常驻し、画面の再描画で消えない。
    // 動画の表示/非表示は CSS の切り替えだけ（再構築しない＝再生が途切れない）。
    const holder = document.getElementById("player");
    if (ytPlayer && !ytReady && segVideoId === ep.videoId) return; // 読み込み中は作り直さない
    if (ytPlayer && ytReady && holder && holder.tagName === "IFRAME") {
      if (segVideoId !== ep.videoId) { segVideoId = ep.videoId; ytPlayer.cueVideoById({ videoId: ep.videoId, startSeconds: segStart, endSeconds: segEnd }); }
      else { try { ytPlayer.pauseVideo(); ytPlayer.seekTo(segStart, true); } catch {} }
      applyPendingLine();
      return;
    }
    segVideoId = ep.videoId; ytReady = false;
    try { ytPlayer?.destroy?.(); } catch {} // 再描画で置き換わった旧iframeを片付ける
    ytPlayer = new YT.Player("player", {
      host: "https://www.youtube-nocookie.com",
      videoId: ep.videoId,
      playerVars: { start: segStart, end: segEnd, rel: 0, cc_load_policy: 0, playsinline: 1 },
      events: { onReady: (e) => { ytReady = true; applyPendingLine(); try { e.target.unloadModule("captions"); e.target.setPlaybackRate(pbRate); } catch {} pbUpdate(); },
                onStateChange: (e) => { if (e.data === 1 || e.data === 3) startPbTimer(); pbUpdate(false); } },
    });
  };
  if (window.YT && YT.Player) init();
  else { window.onYouTubeIframeAPIReady = init;
    if (!document.getElementById("yt-api")) { const sc = document.createElement("script"); sc.id = "yt-api"; sc.src = "https://www.youtube.com/iframe_api"; document.head.appendChild(sc); } }
  pbEnded = false; pbAutoSeekAt = 0; memoPendingResume = false;
  stopPbTimer(); startPbTimer();
}
function applyPendingLine() {
  if (!pendingLine || !ytPlayer || !ytReady) return;
  const { t, next } = pendingLine; pendingLine = null;
  let tries = 0;
  const go = () => { try { ytPlayer.seekTo(t, true); ytPlayer.playVideo(); } catch {}
    if (++tries < 6 && Math.abs(pbNow() - t) > 2) setTimeout(go, 400); };
  freeUntil = next; setTimeout(go, 350);
}
function togglePlay() {
  memoManualPlayback();
  if (!ytPlayer || !ytReady) return;
  const state = ytPlayer.getPlayerState();
  if (state === 1) { ytPlayer.pauseVideo(); return; }
  // 止まった合図で自分で再生したら、そのまま聞き続ける（記録は作らない）
  if (chunkPausedAt !== null) {
    chunkPassed.add(chunkPausedAt); chunkPausedAt = null;
    renderChunkRows();
  }
  pbEnded = false;
  const t = pbNow();
  if (abActive() && (t < abA || t >= abB - 0.08)) pbSeek(abA, true);
  else if (t >= segEnd - 0.3) pbSeek(segStart, true);
  else ytPlayer.playVideo();
  pbUpdate();
}
function skipBy(delta) {
  memoManualPlayback();
  if (!ytPlayer || !ytReady) return;
  let t = pbNow() + delta;
  // AB 中は AB の中だけ動く。出たいときは「解除」を押す。
  if (abActive()) t = Math.min(abB - 0.1, Math.max(abA, t));
  pbSeek(t, false);
  pbUpdate();
}
document.getElementById("pb-play").onclick = togglePlay;
// 動画は既定で隠す。表示は yt-stage の class 切替だけ（iframe 再構築なし）。
let videoShown = false;
try { videoShown = localStorage.getItem("jld-video") === "1"; } catch {}
function setVideoShown(on) {
  videoShown = on;
  document.getElementById("yt-stage")?.classList.toggle("on", on);
  document.querySelectorAll("[data-video-toggle]").forEach((b) => {
    b.textContent = on ? "動画を隠す" : "動画を表示";
    b.setAttribute("aria-expanded", String(on));
  });
  try { localStorage.setItem("jld-video", on ? "1" : "0"); } catch {}
  requestAnimationFrame(() => syncMemoDock());
}
document.getElementById("pb-video-toggle").dataset.videoToggle = "";
document.getElementById("pb-video-toggle").onclick = () => setVideoShown(!videoShown);
setVideoShown(videoShown);
document.addEventListener("click", (e) => {
  const btn = e.target.closest(".tstamp"); if (!btn || !ytPlayer || !ytReady) return;
  memoManualPlayback();
  const t = Number(btn.dataset.t), next = Number(btn.dataset.next) || t + 15;
  const state = ytPlayer.getPlayerState(); const now = pbNow();
  if (state === 1 && now >= t && now < next) { ytPlayer.pauseVideo(); freeUntil = null; return; }
  clearAB(); freeUntil = next; nowLineT = null;
  try { ytPlayer.seekTo(t, true); ytPlayer.playVideo(); } catch {}
});
document.addEventListener("change", (e) => {
  if (e.target.id === "t-follow")
    try { localStorage.setItem("jld-t-follow", e.target.checked ? "1" : "0"); } catch {}
});
document.getElementById("pb-restart").onclick = () => { clearAB(); pbSeek(segStart, true); };
document.getElementById("pb-back").onclick = () => skipBy(-5);
document.getElementById("pb-fwd").onclick = () => skipBy(5);
document.getElementById("pb-loop").onclick = (e) => {
  loopAll = !loopAll;
  e.currentTarget.classList.toggle("on", loopAll);
  e.currentTarget.setAttribute("aria-pressed", String(loopAll));
};
document.getElementById("pb-set-a").onclick = () => {
  if (!ytPlayer || !ytReady) return;
  ({ a: abA, b: abB } = abSetA(abA, abB, pbNow(), segStart, segEnd));
  if (abActive()) pbSeek(abA, true);
  renderAB();
};
document.getElementById("pb-set-b").onclick = () => {
  if (!ytPlayer || !ytReady) return;
  // 操作できないときだけ理由を出す（016：通常操作は無言、エラーだけ通知）
  const r = abSetB(abA, pbNow(), segStart, segEnd);
  if (!r.ok) { showToast(r.reason === "no-a" ? "先にAを決めてください" : "BはAより後ろにしてください"); return; }
  abB = r.b; renderAB();
  pbSeek(abA, true); // 決めたらすぐ A から繰り返し再生
};
document.getElementById("pb-clear-ab").onclick = () => clearAB();
function bindSeekRange(el, timeId) {
  if (!el) return;
  el.addEventListener("pointerdown", () => { pbSeeking = true; });
  el.addEventListener("input", () => { pbSeeking = true; const time = document.getElementById(timeId);
    if (time) time.textContent = `${fmtClock(Number(el.value))} / ${fmtClock(segEnd - segStart)}`; });
  el.addEventListener("change", () => {
    pbSeeking = false;
    memoManualPlayback();
    const target = segStart + Number(el.value);
    // AB の外へドラッグしたら AB を解除する（止めずにそのまま聞ける）
    if (abActive() && (target < abA || target > abB)) clearAB();
    pbSeek(target, false);
    pbUpdate();
  });
}
bindSeekRange(document.getElementById("pb-range"), "pb-time");
// 倍速：押すたびに 0.5→0.75→1→1.25 と循環（020：現在値が常に見える）
const PB_RATES = [0.5, 0.75, 1, 1.25];
let pbRate = 1;
document.getElementById("pb-rate").onclick = (e) => {
  pbRate = PB_RATES[(PB_RATES.indexOf(pbRate) + 1) % PB_RATES.length];
  e.currentTarget.textContent = `${pbRate}×`;
  e.currentTarget.setAttribute("aria-label", `再生の速さ：${pbRate}倍。押すと変わります`);
  if (ytPlayer && ytReady) { try { ytPlayer.setPlaybackRate(pbRate); } catch {} }
};
// キーボード：スペース＝再生／止める、←→＝5秒。入力中は効かない。
document.addEventListener("keydown", (e) => {
  if (playerbar.hidden || e.metaKey || e.ctrlKey || e.altKey) return;
  const el = e.target;
  if (el && (el.tagName === "INPUT" && el.type !== "range" || el.tagName === "TEXTAREA" ||
             el.tagName === "SELECT" || el.isContentEditable)) return;
  if (chunkActive && chunkCardMode === "voice" && (curRound === "speak" || curExtra !== null || freeMode) && e.code === "Space") return; // ②の長押し録音が扱う
  if (e.code === "Space") { e.preventDefault(); togglePlay(); }
  else if (curRound === "shadow" && e.key === "ArrowLeft") { e.preventDefault(); moveShadowTarget(-1); }
  else if (curRound === "shadow" && e.key === "ArrowRight") { e.preventDefault(); moveShadowTarget(1); }
  else if (e.key === "ArrowLeft") { e.preventDefault(); skipBy(-5); }
  else if (e.key === "ArrowRight") { e.preventDefault(); skipBy(5); }
});
let loggedIn = false;
let userEmail = "";
let current = null; // { episode, progress, uncertainWords, checked }
let saveTimer = null;
let timerId = null;

const STATUS_LABEL = { not_started: "○ まだ", in_progress: "● 途中", done: "✓ 完了" };
// Uncertain-word status is stored in Chinese in the DB; display it in Japanese.
const WORD_STATUS_LABEL = { "待讲解": "解説待ち", "已讲解": "解説済み" };
function fmtDate(date) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(date || ""));
  return m ? `${m[1]}年${Number(m[2])}月${Number(m[3])}日` : String(date || "");
}
const ROUNDS = [
  { id: "listen", no: "①", name: "聞く", min: "約2分" },
  { id: "speak", no: "②", name: "聞いて言う", min: "約3分" },
  { id: "shadow", no: "③", name: "真似する", min: "約3分", bonus: true },
  { id: "check", no: "✓", name: "確かめる", min: "約5分", bonus: true },
];
// 顶部进度条 5 段（issue #23）：每段带文字，結果も含む。
const PROGRESS_ROUNDS = [...ROUNDS,
  { id: "result", no: "◎", name: "結果", min: "" }];

function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  }[c]));
}

// Highlight ○○ slots in frame sentences (escape first, then wrap).
function frameHtml(text) {
  return esc(text).replace(/○○/g, '<span class="slot">○○</span>');
}

// 精读提取（第 5 步后折叠）：文型分级 / 常用表达 / 关键词。旧数据无此字段时不渲染。
// 漸進的開示：説明は「やり方」に畳み、画面には今の作業だけ残す
function howHtml(body) {
  return `<details class="how"><summary>やり方</summary><p>${body}</p></details>`;
}
function studyHtml(ep) {
  const sn = ep.studyNotes || {};
  const patterns = Array.isArray(sn.patterns) ? sn.patterns : [];
  const exprs = Array.isArray(sn.expressions) ? sn.expressions : [];
  const vocab = Array.isArray(sn.vocab) ? sn.vocab : [];
  if (!patterns.length && !exprs.length && !vocab.length) return "";
  const badge = (lv) => lv ? `<span class="lv jl-tag lv-${esc(String(lv).slice(0, 2).toLowerCase())}">${esc(lv)}</span>` : "";
  return `
        <details class="study jl-card jl-card--outline">
          <summary>詳しい解説（結果で見てください）<span class="study-count">文型 ${patterns.length}・表現 ${exprs.length}・言葉 ${vocab.length}</span></summary>
          <p class="hint">JLPTのレベルに合わせた文型と、よく使う表現です。覚えなくて大丈夫です。見たことがある、で十分です。元の文は1つだけ載せています。例文を自分の生活に変えて、声に出して言ってみてください。</p>
          ${patterns.length ? `<h3 class="section-title">文型</h3>
          ${patterns.map((x) => `
          <div class="study-item jl-card jl-card--sm">
            <p class="study-head">${badge(x.level)}<span class="jp study-pattern">${esc(x.pattern)}</span></p>
            ${x.connection ? `<p class="study-sub">使い方：<span class="jp">${esc(x.connection)}</span></p>` : ""}
            <p class="study-mean" lang="zh">${esc(x.meaning)}</p>
            ${x.original ? `<p class="study-orig jp">元の文：${esc(x.original)}</p>` : ""}
            ${(x.examples || []).map((ex) => `<p class="study-ex jp">例：${esc(ex)}</p>`).join("")}
          </div>`).join("")}` : ""}
          ${exprs.length ? `<h3 class="section-title">よく使う表現</h3>
          ${exprs.map((x) => `
          <div class="study-item jl-card jl-card--sm">
            <p class="study-head"><span class="jp study-pattern">${esc(x.text)}</span>${x.reading ? `<span class="study-reading jp">${esc(x.reading)}</span>` : ""}</p>
            <p class="study-mean" lang="zh">${esc(x.meaning)}</p>
            ${x.example ? `<p class="study-ex jp">例：${esc(x.example)}</p>` : ""}
          </div>`).join("")}` : ""}
          ${vocab.length ? `<h3 class="section-title">大切な言葉（読めれば大丈夫です）</h3>
          <div class="vocab-grid">
          ${vocab.map((x) => `<p class="vocab-item jl-card jl-card--sm">${badge(x.level)}<span class="jp vocab-word">${esc(x.word)}</span><span class="jp study-reading">${esc(x.reading || "")}</span><span class="vocab-mean" lang="zh">${esc(x.meaning)}</span></p>`).join("")}
          </div>` : ""}
        </details>`;
}

async function api(path, options = {}) {
  let res;
  try {
    res = await fetch(path, {
      headers: { "content-type": "application/json" },
      ...options,
    });
  } catch {
    throw new Error("ネットにつながっていません。通信を確認して、もう一度試してください。");
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(res.status === 401
      ? "ログインの期限が切れました。もう一度ログインしてから保存してください。"
      : data.error || `うまくいきませんでした（${res.status}）`);
    err.status = res.status;
    throw err;
  }
  return data;
}

function todayStr() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

// ---- theme ----
function renderThemeBtn() {
  document.querySelectorAll("[data-theme-choice]").forEach((b) => {
    const on = b.dataset.themeChoice === document.documentElement.dataset.theme;
    b.classList.toggle("on", on);
    b.setAttribute("aria-pressed", String(on));
  });
}
document.querySelectorAll("[data-theme-choice]").forEach((b) => {
  b.onclick = () => {
    document.documentElement.dataset.theme = b.dataset.themeChoice;
    try { localStorage.setItem("jld-theme", b.dataset.themeChoice); } catch (e) { /* private mode */ }
    renderThemeBtn();
const themeToggle = document.getElementById("theme-toggle");
if (themeToggle) themeToggle.onclick = () => {
  const next = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
  document.documentElement.dataset.theme = next;
  try { localStorage.setItem("jld-theme", next); } catch (e) { /* private mode */ }
  renderThemeBtn();
};
  };
});
renderThemeBtn();

// 静かモードの頂欄 chip と、スマホのキーボード対策（issue #25）。
document.getElementById("quiet-chip")?.addEventListener("click", () =>
  setOutputMode(quietOn() ? "voice" : "type"));
document.addEventListener("focusin", (e) => {
  if (e.target?.classList?.contains("quiet-input"))
    document.body.classList.add("typing-quiet");
});
document.addEventListener("focusout", (e) => {
  if (e.target?.classList?.contains("quiet-input"))
    setTimeout(() => {
      if (!document.activeElement?.classList?.contains("quiet-input"))
        document.body.classList.remove("typing-quiet");
    }, 60);
});
if (window.visualViewport) {
  const syncKeyboard = () => {
    const covered = Math.max(0,
      window.innerHeight - window.visualViewport.height -
      window.visualViewport.offsetTop);
    document.documentElement.style.setProperty(
      "--keyboard-covered", `${Math.round(covered)}px`);
    // issue #27：キーボードで画面を勝手に動かさない（入力位置はそのまま）
  };
  window.visualViewport.addEventListener("resize", syncKeyboard);
  window.visualViewport.addEventListener("scroll", syncKeyboard);
}
applyQuietMode();

// ---- shared UI helpers: skeleton / empty / error / toast ----
function skeletonToday() {
  return `<div class="wrap" aria-hidden="true">
    <div class="jl-skel skel-line" style="width:22%"></div>
    <div class="jl-skel skel-title" style="width:62%"></div>
    <div class="jl-skel skel-line" style="width:38%"></div>
    <div class="jl-skel skel-line" style="width:80%"></div>
    <div class="jl-skel skel-card"></div></div>`;
}
function skeletonSheet(cards = 4) {
  return `<div class="sheet" aria-hidden="true"><div class="jl-skel skel-title" style="width:40%"></div>${
    Array.from({ length: cards }, () => `<div class="jl-skel skel-card"></div>`).join("")}</div>`;
}
function emptyState(glyph, title, text, actionsHtml = "") {
  return `<div class="empty-state view-in"><p class="glyph">${glyph}</p>
    <h2>${title}</h2><p>${text}</p>
    ${actionsHtml ? `<div class="actions">${actionsHtml}</div>` : ""}</div>`;
}
function errorState(err, retryId) {
  return emptyState("!", "このページを開けませんでした", `${esc(err.message)} 記録は消えていません。`,
    `<button type="button" class="jl-btn jl-btn--primary" id="${retryId}">もう一度試す</button>
     <button type="button" class="jl-btn jl-btn--secondary" data-go-today>今日の練習に戻る</button>`);
}
function bindEmptyActions(retryFn) {
  const retry = app.querySelector("[id$='-retry']");
  if (retry && retryFn) retry.onclick = retryFn;
  app.querySelectorAll("[data-go-today]").forEach((b) => { b.onclick = () => showView("today"); });
  app.querySelectorAll("[data-go-login]").forEach((b) => { b.onclick = () => { location.href = "/api/login"; }; });
}
// Toast（016）：常駐の role=status 領域の中身だけ替える。一度に1つ、新しいものが古いものを置き換える。
// action 付きは「やった直後に取り消せる」用。残り時間を下のバーで見せ、
// ポインタ／フォーカスが中にある間はタイマーを止める。
let toastTimer = null, toastBarAnim = null, toastDeadline = 0, toastRemaining = 0;
function hideToast() {
  const el = document.getElementById("toast");
  if (el) el.classList.remove("on");
  clearTimeout(toastTimer); toastTimer = null;
  if (toastBarAnim) { toastBarAnim.cancel(); toastBarAnim = null; }
}
function armToastTimer(ms) {
  clearTimeout(toastTimer);
  toastRemaining = ms;
  toastDeadline = Date.now() + ms;
  toastTimer = setTimeout(hideToast, ms);
}
function showToast(text, opts = {}) {
  const el = document.getElementById("toast");
  const label = document.getElementById("toast-text");
  const btn = document.getElementById("toast-action");
  const bar = document.getElementById("toast-bar");
  if (!el || !label || !btn) return;
  const duration = opts.duration || (opts.actionLabel ? 5000 : 3200);
  label.textContent = text;
  if (opts.actionLabel && opts.onAction) {
    btn.textContent = opts.actionLabel;
    btn.hidden = false;
    btn.onclick = () => { hideToast(); opts.onAction(); };
  } else {
    btn.hidden = true;
    btn.onclick = null;
  }
  el.classList.add("on");
  if (toastBarAnim) toastBarAnim.cancel();
  toastBarAnim = null;
  if (bar && opts.actionLabel && !window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
    bar.style.display = "block";
    toastBarAnim = bar.animate(
      [{ transform: "scaleX(1)" }, { transform: "scaleX(0)" }],
      { duration, easing: "linear", fill: "forwards" });
  } else if (bar) {
    bar.style.display = "none";
  }
  armToastTimer(duration);
}
(function bindToastPause() {
  const el = document.getElementById("toast");
  if (!el) return;
  const pause = () => {
    if (!toastTimer) return;
    clearTimeout(toastTimer); toastTimer = null;
    toastRemaining = Math.max(0, toastDeadline - Date.now());
    if (toastBarAnim) toastBarAnim.pause();
  };
  const resume = () => {
    if (toastTimer || !el.classList.contains("on")) return;
    if (toastBarAnim) toastBarAnim.play();
    armToastTimer(toastRemaining);
  };
  el.addEventListener("pointerenter", pause);
  el.addEventListener("pointerleave", resume);
  el.addEventListener("focusin", pause);
  el.addEventListener("focusout", resume);
})();

// 言葉の削除（016 action toast）：先に画面から消し、5秒後に本当に消す。
// 「元に戻す」でタイマーを止めて元の場所へ戻す（解説済みの内容もそのまま残る）。
// 本削除に失敗したら項目を戻し、その場にエラーを出す。
const pendingWordDeletes = new Map(); // id -> { timer }
function deleteWordWithUndo(btn, id, onChange) {
  const entry = btn.closest(".word-entry, .memo-item");
  if (!entry || pendingWordDeletes.has(id)) return;
  const parent = entry.parentNode;
  const next = entry.nextSibling;
  entry.querySelector(".word-error")?.remove();
  entry.remove();
  const restore = () => {
    if (next && next.parentNode === parent) parent.insertBefore(entry, next);
    else if (parent && parent.isConnected) parent.appendChild(entry);
  };
  const timer = setTimeout(async () => {
    pendingWordDeletes.delete(id);
    try {
      await api(`/api/uncertain-words/${id}`, { method: "DELETE" });
      if (current) current.uncertainWords = current.uncertainWords.filter((w) => w.id !== id);
      if (onChange) onChange();
    } catch (err) {
      if (onChange) onChange(); else restore();
      if (entry.isConnected) {
        const note = document.createElement("p");
        note.className = "word-error";
        note.textContent = `消せませんでした：${err.message}`;
        entry.appendChild(note);
      } else {
        showToast(`消せませんでした：${err.message}`);
      }
    }
  }, 5000);
  pendingWordDeletes.set(id, { timer });
  if (onChange) onChange(); // もう一方の一覧（メモ窓／ステップ5）からも消す
  showToast("消しました", {
    actionLabel: "元に戻す",
    duration: 5000,
    onAction: () => {
      clearTimeout(timer);
      pendingWordDeletes.delete(id);
      if (onChange) onChange(); else restore();
      showToast("元に戻しました", { duration: 2000 });
    },
  });
}

function renderAuth() {
  authArea.innerHTML = loggedIn
    ? `<span class="who">${esc(userEmail)}</span><button type="button" class="jl-btn jl-btn--ghost" id="logout-btn">ログアウト</button>`
    : `<button type="button" class="jl-btn jl-btn--ghost" id="login-btn">ログイン</button>`;
  const loginBtn = document.getElementById("login-btn");
  if (loginBtn) loginBtn.onclick = () => { location.href = "/api/login"; };
  const logoutBtn = document.getElementById("logout-btn");
  if (logoutBtn) logoutBtn.onclick = () => { location.href = "/cdn-cgi/access/logout"; };
}

let currentView = "today";
document.querySelectorAll(".tab").forEach((tab) => {
  tab.onclick = () => showView(tab.dataset.view);
});

// 記録ページ：カレンダー／これまでの回／言葉は同じ記録の3つの見方。
// ナビは 今日・復習・記録 の3つだけ（2026-12-20 構造改動）。
let recordsSection = "calendar";
function recordsNavHtml(active) {
  const items = [["calendar", "カレンダー"], ["history", "これまでの回"],
    ["words", "聞き取れなかった言葉"]];
  return `<nav class="records-nav" aria-label="記録の切り替え">${items.map(([v, label]) =>
    `<button type="button" data-records="${v}" class="jl-chip ${v === active ? "on" : ""}"
      aria-pressed="${v === active}">${label}</button>`).join("")}</nav>`;
}
function recordsFooterHtml() {
  return `<div class="records-footer">
    <div id="records-curves"></div>
    <button type="button" class="jl-btn jl-btn--secondary" id="records-howto">使い方を見る</button>
  </div>`;
}
async function loadRecordsCurves() {
  const box = document.getElementById("records-curves");
  const howto = document.getElementById("records-howto");
  if (howto) howto.onclick = onboardOpen;
  if (!box || !loggedIn) return;
  try {
    const data = await api(`/api/stats?today=${todayStr()}`);
    if (!box.isConnected) return;
    box.innerHTML = `<h3 class="section-title">聞き取りとアウトプット</h3>` +
      twoSeriesChartHtml(data.listenScores, data.outputScores);
  } catch { box.innerHTML = ""; }
}
function bindRecordsNav() {
  app.querySelectorAll("[data-records]").forEach((b) => {
    b.onclick = () => renderRecords(b.dataset.records);
  });
}
function renderRecords(section, arg) {
  recordsSection = ["calendar", "history", "words"].includes(section)
    ? section : "calendar";
  if (recordsSection === "calendar") renderCalendar(arg, true);
  else if (recordsSection === "history") renderHistory(true);
  else renderWords(true);
}
function showView(view, arg) {
  // 旧ビュー名は記録ページの該当セクションへ寄せる
  if (["calendar", "history", "words"].includes(view)) {
    arg = view; view = "records";
  }
  currentView = view;
  if (view !== "free") {
    // 自由練習を出たら、progress を書かない状態も終わる。
    // 「声でもう一度」の一時的な声モードも終わり、覚えた出し方に戻る。
    if (outputModeTemp) { outputMode = outputModeSaved; outputModeTemp = false; }
    freeMode = false;
    if (freeState?.timer) clearInterval(freeState.timer);
    freeState = null;
  }
  document.body.classList.toggle("view-today", view === "today");
  if (view !== "today") {
    document.body.classList.remove("practicing");
    delete document.body.dataset.round;
  }
  document.querySelectorAll(".tab").forEach((t) => {
    const on = t.dataset.view === view ||
      (view === "free" && t.dataset.view === "practice");
    t.classList.toggle("on", on);
    if (on) t.setAttribute("aria-current", "page");
    else t.removeAttribute("aria-current");
  });
  if (view !== "today" && view !== "free") hideMemoFloat();
  if (view !== "today" && view !== "practice" && view !== "free") {
    // 操作できない画面では止めて隠す（iframe 自体は常驻したまま）
    try { ytPlayer?.pauseVideo?.(); } catch {}
    setPlayerbarVisible(false);
  }
  clearInterval(timerId);
  if (view === "today") renderEpisode(arg);
  else if (view === "practice") renderPractice();
  else if (view === "review") renderPractice();
  else if (view === "records") renderRecords(arg);
  else if (view === "free") renderFree(arg);
  if (view !== "free") applyQuietMode();
}

function defaultProgress() {
  return {
    answers: [], score: null, blindDone: 0, firstListenPct: null,
    retellScore: null, retellTranscript: "", retellDone: false, retellSkipped: false,
    chunkRetells: [], extraProgress: [], retellMode: "voice", dictations: [],
    shadowing: [false, false, false], missedWordsText: "",
    status: "not_started", notes: "",
  };
}

async function loadEpisode(date) {
  // 日付なし＝今日の回。latest 一発で済ませ、往復を1回減らす
  if (!date) {
    try { return await api("/api/episodes/latest"); }
    catch (err) { if (err.status === 404) return null; throw err; }
  }
  return api(`/api/episodes/${date}`);
}

function roundNameOf(r) {
  if (quietOn() && r.id === "speak") return "聞いて書く";
  if (quietOn() && r.id === "shadow") return "書き取る";
  return r.name;
}
function roundMinOf(r) {
  if (quietOn() && r.id === "speak") return "約4分";
  if (quietOn() && r.id === "shadow") return "加点";
  return r.min;
}
function roundLabel(round) {
  const r = ROUNDS.find((x) => x.id === round);
  return r ? `${r.no} ${roundNameOf(r)}` : round === "result" ? "結果" : "今日";
}
function renderRoundChrome() {
  if (!current) return;
  const st = roundState(current.progress, current.episode);
  const doneOf = (id) => id === "result"
    ? Boolean(st.minimumDone || st.done.check) : Boolean(st.done[id]);
  document.querySelectorAll(".round-step").forEach((el) => {
    const id = el.dataset.round;
    const block = unlockedRounds.has(id) ? null
      : roundEnterBlock(id, current.progress, current.episode);
    el.classList.toggle("done", doneOf(id));
    el.classList.toggle("current", id === curRound);
    if (id === curRound) el.setAttribute("aria-current", "step");
    else el.removeAttribute("aria-current");
    if (block) el.setAttribute("aria-disabled", "true");
    else el.removeAttribute("aria-disabled");
    const check = el.querySelector(".round-step-check");
    if (check) check.textContent = doneOf(id) ? " ✓" : "";
    el.setAttribute("aria-label",
      `${roundLabel(id)}${doneOf(id) ? "（済みました）" : ""}`);
  });
  document.querySelectorAll(".round-menu-item").forEach((el) => {
    const id = el.dataset.round;
    const block = unlockedRounds.has(id) ? null
      : roundEnterBlock(id, current.progress, current.episode);
    el.classList.toggle("done", Boolean(st.done[id]));
    el.removeAttribute("disabled");
    if (block) el.setAttribute("aria-disabled", "true");
    else el.removeAttribute("aria-disabled");
    const state = el.querySelector(".round-menu-state");
    if (state) state.textContent = st.done[id] ? "済みました"
      : id === "shadow" || id === "check" ? "加点です" : "";
  });
  const note = document.getElementById("round-note");
  if (note) {
    note.textContent = curRound === "speak"
      ? `${roundLabel("speak")} ${Math.min(st.chunkRecorded, st.checkpointTotal)} / ${st.checkpointTotal}`
      : curRound === "start" ? "①②で今日は完了です"
      : roundLabel(curRound);
  }
  const banner = document.getElementById("minimum-banner");
  if (banner) {
    banner.hidden = !(st.minimumDone && curRound !== "start");
    const streak = document.getElementById("streak-chip");
    const days = streak && !streak.hidden
      ? (streak.textContent.match(/(\d+)日/) || [])[1] : "";
    banner.textContent = days
      ? `✓ 今日の回は完了しました。連続 ${days} 日です。③と確かめるは加点です。`
      : "✓ 今日の回は完了しました。③と確かめるは加点です。";
  }
  const hint = document.getElementById("listen-hint");
  if (hint) hint.hidden = st.done.listen;
  const speakNext = document.getElementById("speak-next-btn");
  if (speakNext) speakNext.disabled = false; // issue #27：灰にせず理由を添える
  const speakNextHint = document.getElementById("speak-next-hint");
  if (speakNextHint) speakNextHint.textContent = st.gate
    ? "③へ進めます。"
    : (quietOn()
      ? "合図を1つ書くか、全体を書くか、「今日はスキップ」を押すと進めます。"
      : "合図で1つ言うか、全体を言うか、「今日はスキップ」を押すと進めます。");
  const replayNote = document.getElementById("speak-replay-note");
  if (replayNote) replayNote.hidden = !st.done.speak;
  const cpCount = document.getElementById("speak-cp-count");
  const cpNext = document.getElementById("speak-cp-next");
  if (cpCount && cpNext) {
    const cps = chunkCheckpoints();
    const nextIdx = cps.findIndex((_, i) => !chunkDone.has(i));
    cpCount.textContent = `合図 ${Math.min(st.chunkRecorded, st.checkpointTotal)} / ${st.checkpointTotal}`;
    cpNext.textContent = nextIdx === -1
      ? "全部の合図が終わりました。"
      : `次は ${fmtClock(Math.max(0, cps[nextIdx].t - segStart))} で止まります。`;
  }
  renderSaidList();
  renderCheckpointMarkers();
}
function goRound(round, dir) {
  if (!current || !ROUND_ORDER.includes(round)) return false;
  if (curExtra !== null) return false;
  const block = unlockedRounds.has(round) ? null
    : roundEnterBlock(round, current.progress, current.episode);
  if (block) {
    showToast(block);
    return false;
  }
  const from = ROUND_ORDER.indexOf(curRound), to = ROUND_ORDER.indexOf(round);
  curRound = round;
  document.body.dataset.round = round;
  document.body.classList.toggle("practicing",
    ["listen", "speak", "shadow", "check"].includes(round));
  document.querySelectorAll(".panel[data-round]").forEach((panel) => {
    const on = panel.dataset.round === round;
    panel.classList.toggle("on", on);
    panel.classList.toggle("from-next", on && (dir === "next" || to > from));
    panel.classList.toggle("from-prev", on && (dir === "prev" || to < from));
  });
  // 開始と結果ではプレーヤーを隠し、練習中だけ左欄／下のミニバーに出す。
  // #player 自体は index.html に常駐し、作り直さない（不変条件14）。
  setPlayerbarVisible(round !== "start" && round !== "result");
  // Memo は練習中だけ（デスクトップ停靠カード／抽屉）。開始・結果では出さない。
  if (round === "start" || round === "result") hideMemoFloat();
  else showMemoFloat();
  requestAnimationFrame(syncMemoDock);
  if (round === "result") {
    injectResultMaterial();
    loadResultExtras();
  }
  if (round === "speak") bindChunkCard();
  if (round === "shadow") renderShadowTargets();
  renderRoundChrome();
  renderExtraEntry();
  window.scrollTo({ top: 0, behavior:
    matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
  return true;
}
function completeListenPass() {
  listenPassActive = false;
  if (!current) return;
  current.progress.blindDone = Math.max(1, current.progress.blindDone || 0);
  const box = document.getElementById("blind-1");
  if (box) box.checked = true;
  const rate = document.getElementById("self-rate-card");
  if (rate) {
    rate.hidden = false;
    rate.querySelector("h3")?.focus?.({ preventScroll: false });
  }
  if (loggedIn) scheduleSave();
  renderRoundChrome();
}
function completeSpeakPass() {
  speakPassActive = false;
  if (!current) return;
  current.progress.blindDone = Math.max(2, current.progress.blindDone || 0);
  const box = document.getElementById("blind-2");
  if (box) box.checked = true;
  if (loggedIn) { scheduleSave(); setTimeout(loadStatsEntry, 900); }
  renderRoundChrome();
  document.body.classList.remove("celebrate");
  void document.body.offsetWidth;
  document.body.classList.add("celebrate");
  setTimeout(() => document.body.classList.remove("celebrate"), 1600);
  showToast("✓ ②が終わりました。今日の回は完了です。");
}
// ---- 静かモード（issue #25）----
function quietCardHtml() {
  return `<section class="quiet-card jl-card jl-card--outline" id="quiet-card" aria-label="出し方">
    <h3 class="section-title">今日は、どうやって言いますか。</h3>
    <span class="jl-seg quiet-seg" role="group" aria-label="出し方">
      <button type="button" data-output-mode="voice">声で言う</button>
      <button type="button" data-output-mode="type">書いて言う（静かモード）</button>
    </span>
    <div id="quiet-detail" hidden>
      <ul class="quiet-list">
        <li>② 合図で止まったら、一文を打ちます。Enter で続きを聞きます。</li>
        <li>③ 真似する代わりに、大切な文を書き取ります。</li>
        <li>確かめる 質問の答えを書きます。</li>
      </ul>
      <p class="quiet-note">書くと、発音と速さは練習できません。今日の記録に「書いて」と残ります。声を出せる日に「練習」で声でもう一度できます。</p>
      <p class="scaffold-zh" lang="zh">打字练的是"马上组织出一句话"，练不到发音和语速。分数照常算，记录里会标出这是打字的一天。</p>
    </div>
    <p class="hint">この端末では、次も同じ出し方で始まります。練習の途中でも、上の「静かモード」で変えられます。</p>
  </section>`;
}
function setOutputMode(mode, opts = {}) {
  outputMode = mode === "type" ? "type" : "voice";
  if (opts.temporary) {
    // この自由練習の間だけ。端末に覚えた出し方は変えない。
    outputModeTemp = true;
  } else {
    outputModeSaved = outputMode;
    outputModeTemp = false;
    try { localStorage.setItem("jld-output-mode", outputMode); } catch {}
  }
  // 提示音の設定を自分で決めていない間は、モードに合わせる。
  try {
    if (localStorage.getItem("jld-beep") === null) {
      beepOn = !quietOn();
      document.getElementById("beep-btn")
        ?.setAttribute("aria-checked", String(beepOn));
    }
  } catch {}
  applyQuietMode();
}
function applyQuietMode() {
  const q = quietOn();
  document.body.classList.toggle("quiet-mode", q);
  const chip = document.getElementById("quiet-chip");
  if (chip) {
    chip.textContent = q ? "静かモード オン" : "静かモード オフ";
    chip.setAttribute("aria-pressed", String(q));
  }
  const tag = document.getElementById("quiet-tag");
  if (tag) {
    tag.textContent = "静か";
    tag.setAttribute("aria-pressed", String(q));
    tag.classList.toggle("on", q);
  }
  document.querySelectorAll("[data-output-mode]").forEach((b) => {
    const on = b.dataset.outputMode === outputMode;
    b.classList.toggle("on", on);
    b.setAttribute("aria-pressed", String(on));
  });
  const detail = document.getElementById("quiet-detail");
  if (detail) detail.hidden = !q;
  document.querySelectorAll("[data-round-name]").forEach((el) => {
    const r = ROUNDS.find((x) => x.id === el.dataset.roundName);
    if (r) el.textContent = roundNameOf(r);
  });
  document.querySelectorAll("[data-round-min]").forEach((el) => {
    const r = ROUNDS.find((x) => x.id === el.dataset.roundMin);
    if (r) el.textContent = roundMinOf(r);
  });
  document.querySelectorAll("[data-kicker]").forEach((el) => {
    const r = ROUNDS.find((x) => x.id === el.dataset.kicker);
    if (r) el.textContent = r.id === "shadow"
      ? `${r.no} ${roundNameOf(r)}・加点です`
      : `${r.no} ${roundNameOf(r)}・${roundMinOf(r)}`;
  });
  const setText = (id, voice, type) => {
    const el = document.getElementById(id);
    if (el) el.textContent = q ? type : voice;
  };
  setText("start-h2", "聞いて、言って、真似します", "聞いて、書いて、書き取ります");
  setText("speak-h2", "合図ごとに、一文で言います", "合図ごとに、一文で書きます");
  setText("speak-lede",
    "もう一度聞きます。合図は下に全部並んでいます。聞きながら言っても大丈夫です。",
    "もう一度聞きます。合図は下に全部並んでいます。聞きながら書いても大丈夫です。時間はかまいません。");
  setText("shadow-h2", "大切な文だけ真似します", "大切な文だけ書き取ります");
  setText("shadow-lede",
    "止まったところの文を、原音のすぐ後ろで真似してください。全部は真似しません。",
    "止まったところの文を、聞こえたとおりに書き取ってください。全部は書き取りません。");
  setText("shadow-box-title", "真似する文", "書き取る文");
  setText("shadow-box-hint",
    "文は隠れています。まず聞いて、真似してください。見たいときだけ開いてください。",
    "文は隠れています。まず聞いて、書き取ってください。答え合わせの前に、元の文は出ません。");
  setText("said-title", "言ったこと", "書いたこと");
  setText("whole-retell-summary",
    "全体を自分の言葉で言う（できれば）", "全体を自分の言葉で書く（できれば）");
  setText("recorder-title", "録音します", "書いた全体");
  const saidBlock = document.getElementById("said-block");
  if (saidBlock) saidBlock.setAttribute("aria-label", q ? "書いたこと" : "言ったこと");
  const listenNext = document.getElementById("listen-next-btn");
  if (listenNext) listenNext.textContent = `次へ：${roundLabel("speak")}`;
  const speakNext = document.getElementById("speak-next-btn");
  if (speakNext) speakNext.textContent = q ? "書き取るへ" : "真似するへ";
  const typedRetell = document.getElementById("typed-retell");
  if (typedRetell && q) typedRetell.open = true;
  document.querySelectorAll(".voice-only").forEach((el) => {
    el.classList.toggle("quiet-hidden", q);
  });
  const dictNote = document.getElementById("dictation-note");
  if (dictNote) dictNote.hidden = !q;
  const dictBox = document.getElementById("dictation-box");
  if (dictBox) dictBox.hidden = !q;
  // 確かめる：静かモードでは録音鍵を出さず、書く欄が主操作。
  document.querySelectorAll(".frame-answer").forEach((box) => {
    const label = box.querySelector(".frame-answer-label");
    if (label) label.textContent = q ? "書いて答える" : "声で答える";
    const btn = box.querySelector(".frame-answer-btn");
    if (btn && q) btn.hidden = true;
    else if (btn && !q && (window.SpeechRecognition || window.webkitSpeechRecognition))
      btn.hidden = false;
    const field = box.querySelector(".frame-answer-field-label");
    if (field) field.textContent = q
      ? "答え（このフレームを使ってください）"
      : "答え（文字起こしです。直してもいいです）";
    const cap = box.querySelector(".frame-quiet-caption");
    if (cap) cap.hidden = !q;
    const aiCap = box.querySelector(".frame-ai-caption");
    if (aiCap) aiCap.hidden = !q;
  });
  document.querySelectorAll(".rev-sentence-label").forEach((el) => {
    el.textContent = q
      ? "自分の文（頭の中で言ってから書いてください）"
      : "自分の文（声に出してから書いてください）";
  });
  // 自由練習の名前と案内。
  // 「声でもう一度」のボタンは常に声の名前のまま。
  document.querySelectorAll("[data-free-mode]:not([data-voice-again])")
    .forEach((b) => {
      b.textContent = freeModeLabelFor(b.dataset.freeMode, outputMode);
    });
  const freeHint = document.getElementById("free-mode-hint");
  if (freeHint && freeState)
    freeHint.textContent = freeModeHintFor(freeState.mode);
  // ③の記録リスト：書き取りの前に元の文を DOM に残さない。
  document.querySelectorAll(".shadow-check-text").forEach((el) => {
    const i = Number(el.dataset.i);
    const line = shadowLines()[i];
    el.textContent = q
      ? `大切な文${i + 1}を書き取りました`
      : (line ? line.text : el.textContent);
  });
  if (current) {
    renderShadowTargets();
    renderDictationBox();
    renderSaidList();
    renderRoundChrome();
  }
  chunkRowModes = {};
  if (chunkActive) { chunkCardMode = outputMode; renderChunkRows(); }
}
function freeModeHintFor(mode) {
  if (quietOn()) {
    if (mode === "retell")
      return "区切りごとに、自分の言葉で一文を書きます。2回目のチェックの後で止まります。";
    if (mode === "shadow")
      return "大切な文を選んで、聞こえたとおりに書き取ります。下の箱で書けます。";
  }
  return FREE_MODE_HINTS[mode] || "";
}
// ---- ②合図ワークスペース（issue #27）----
// 合図は全部最初から並ぶ。入力欄は常駐し、聞き直しは再生だけを動かす。
// 下書きは draft 層に自動保存され、行の開閉・声/書く切替・更新で消えない。
function chunkKind() {
  return freeMode ? "chunk-free"
    : curExtra !== null ? `chunk-extra${curExtra}` : "chunk";
}
function chunkRowMode(i) { return chunkRowModes[i] || outputMode; }
function chunkRecord(i) {
  return currentChunkList().find((c) => c.i === i) || null;
}
function chunkRowText(i) {
  const draft = draftLoad(current.episode.date, chunkKind(), i);
  if (draft.text) return draft.text;
  const rec = chunkRecord(i);
  return rec && !rec.skipped ? (rec.transcript || "") : "";
}
let chunkVoiceDur = {}; // 合図ごとの録音秒数（保存前）
function selectChunk(i) {
  const cp = chunkCheckpoints()[i];
  if (!cp) return;
  if (!chunkActive || chunkActive.i !== i) chunkOpenedAt = Date.now();
  chunkActive = cp;
  chunkCardMode = chunkRowMode(i);
  renderChunkRows();
  renderCheckpointMarkers();
  if (curExtra === null && !freeMode) renderRoundChrome();
}
function arriveChunk(cp) {
  // 自動で止まった合図：行を光らせるだけ。弾出・滚动・焦点移動はしない。
  chunkPausedAt = cp.i;
  const live = document.getElementById("chunk-live");
  if (live) live.textContent = `合図${cp.i + 1}で止まりました`;
  selectChunk(cp.i);
}
function defaultChunkIndex() {
  const cps = chunkCheckpoints();
  const idx = cps.findIndex((_, i) => !chunkDone.has(i));
  return idx === -1 ? 0 : idx;
}
function setChunkAuto(on) {
  chunkModeOn = Boolean(on);
  try { localStorage.setItem("jld-chunk-mode", chunkModeOn ? "1" : "0"); } catch {}
  document.querySelectorAll("[data-chunk-auto]").forEach((b) =>
    b.setAttribute("aria-checked", String(chunkModeOn)));
  const startBtn = document.getElementById("chunk-mode-btn");
  if (startBtn) startBtn.setAttribute("aria-checked", String(chunkModeOn));
  if (!chunkModeOn && chunkPausedAt !== null) {
    chunkPassed.add(chunkPausedAt); chunkPausedAt = null;
    if (ytPlayer && ytReady) { try { ytPlayer.playVideo(); } catch {} }
    startPbTimer(); pbUpdate();
  }
  renderCheckpointMarkers();
  renderChunkRows();
}
function chunkRowsHtml() {
  const cps = chunkCheckpoints();
  const kind = chunkKind();
  return cps.map((cp, i) => {
    const rec = chunkRecord(i);
    const done = Boolean(rec && !rec.skipped);
    const open = chunkActive && chunkActive.i === i;
    const mode = chunkRowMode(i);
    const text = chunkRowText(i);
    const state = done ? "済みました"
      : rec?.skipped ? "今回はなし"
      : text ? "下書きがあります" : "まだです";
    let body = "";
    if (open) {
      const input = mode === "type"
        ? `<label class="field-label" for="chunk-typed-input">一文（ひらがなでもいいです）</label>
           <textarea class="jl-textarea jp quiet-input chunk-typed-input" id="chunk-typed-input" rows="2"
             lang="ja" autocomplete="off" autocapitalize="off" spellcheck="false" maxlength="400"
             placeholder="聞きながら書いても、止まってから書いても大丈夫です">${esc(text)}</textarea>
           <p class="jl-field-hint">Enterでは進みません。下のボタンで記録します。漢字にしなくていいです。<span id="chunk-typed-count">${[...text].length}字</span></p>`
        : `<div class="hold-talk" id="chunk-voice">
             <button type="button" class="jl-rec" id="chunk-rec-btn" aria-label="押している間、録音します" aria-pressed="false">
               <span class="jl-rec-dot" aria-hidden="true"></span>
               <span class="jl-rec-label">押して話す</span>
               <span class="jl-rec-time" id="chunk-rec-time"></span>
             </button>
             <p class="hint">ボタンを押している間、話してください。離すと止まります。</p>
           </div>
           <label class="field-label" for="chunk-voice-text">言ったこと（直してもいいです）</label>
           <textarea class="jl-textarea jp quiet-input" id="chunk-voice-text" rows="2"
             lang="ja" autocomplete="off" autocapitalize="off" spellcheck="false" maxlength="400"
             placeholder="声で言うと、ここに文字が出ます。書いてもいいです。">${esc(text)}</textarea>`;
      body = `<div class="chunk-row-body">
        ${input}
        <p class="jl-field-error" id="chunk-typed-error" aria-live="polite" hidden></p>
        <p class="rec-msg" id="chunk-rec-msg" aria-live="polite"></p>
        <div class="chunk-card-actions">
          <button type="button" class="jl-btn jl-btn--secondary jl-btn--lg" id="chunk-replay-btn">↺ この部分をもう一度聞く</button>
          <button type="button" class="jl-btn jl-btn--primary jl-btn--lg" id="chunk-next-btn">${mode === "type" ? "書けた・続きを聞く" : "言えた・続きを聞く"} ▶</button>
        </div>
        <div class="chunk-card-secondary">
          <button type="button" class="jl-btn jl-btn--ghost" id="chunk-skip-btn">${mode === "type" ? "今回は書かない" : "今回は言わない"}</button>
          ${freeMode ? "" : `<button type="button" class="jl-btn jl-btn--ghost" id="chunk-skip-today-btn">今日はスキップ</button>`}
          <button type="button" class="jl-btn jl-btn--ghost" id="chunk-mode-toggle-btn">${mode === "type" ? "この合図だけ声で言う" : "この合図は書く"}</button>
          ${text ? `<button type="button" class="jl-btn jl-btn--ghost" id="chunk-clear-btn">下書きを消す</button>` : ""}
          ${draftSavedHtml(current.episode.date, kind, i)}
        </div>
      </div>`;
    } else {
      body = `<div class="chunk-row-draft">${text ? esc(text) : "まだ書いていません"}</div>
        <div class="chunk-card-secondary">
          <button type="button" class="jl-btn jl-btn--ghost" data-chunk-open="${i}">開いて直す</button>
          ${draftSavedHtml(current.episode.date, kind, i)}
        </div>`;
    }
    return `<section class="chunk-row jl-card jl-card--outline${open ? " on" : ""}${done ? " done" : ""}" data-chunk-row="${i}">
      <button type="button" class="chunk-row-head" data-chunk-open="${i}" aria-expanded="${open}">
        <span class="chunk-row-no">${done ? "✓" : i + 1}</span>
        <span class="chunk-row-prompt"><span class="jp">${esc(cp.jp || "")}</span>
        ${cp.zh ? `<span class="hint" lang="zh">${esc(cp.zh)}</span>` : ""}</span>
        <span class="jl-tag${done ? " jl-tag--good" : ""}">${state}</span>
      </button>
      ${body}
    </section>`;
  }).join("");
}
function renderChunkRows() {
  const box = document.getElementById("chunk-rows");
  if (!box || !current) return;
  // 再描画で入力中の文字・焦点・カーソルを失わない
  const active = document.activeElement;
  const activeId = active && box.contains(active) ? active.id : null;
  const selStart = activeId ? active.selectionStart : null;
  const selEnd = activeId ? active.selectionEnd : null;
  if (chunkActive) {
    const ta = document.getElementById("chunk-typed-input") ||
      document.getElementById("chunk-voice-text");
    if (ta) draftSave(current.episode.date, chunkKind(), chunkActive.i, ta.value);
  }
  box.innerHTML = chunkRowsHtml();
  bindChunkRowEvents(box);
  if (activeId) {
    const el = document.getElementById(activeId);
    if (el) {
      el.focus({ preventScroll: true });
      try { el.setSelectionRange(selStart, selEnd); } catch {}
    }
  }
}
function bindChunkRowEvents(box) {
  box.querySelectorAll("[data-chunk-open]").forEach((b) => {
    b.onclick = () => selectChunk(Number(b.dataset.chunkOpen));
  });
  const ta = document.getElementById("chunk-typed-input") ||
    document.getElementById("chunk-voice-text");
  if (ta && chunkActive) {
    const i = chunkActive.i, kind = chunkKind();
    ta.addEventListener("input", () => {
      showDraftSaved(kind, i,
        draftSave(current.episode.date, kind, i, ta.value));
      const count = document.getElementById("chunk-typed-count");
      if (count) count.textContent = `${[...ta.value].length}字`;
      const err = document.getElementById("chunk-typed-error");
      if (err) err.hidden = true;
      ta.removeAttribute("aria-invalid");
    });
    ta.addEventListener("compositionstart", () => { chunkComposing = true; });
    ta.addEventListener("compositionend", () => { chunkComposing = false; });
    // Enterでは進まない（issue #27）。記録は明示ボタンだけ。
  }
  const replayBtn = document.getElementById("chunk-replay-btn");
  if (replayBtn) replayBtn.onclick = () => {
    if (!chunkActive || chunkCapture?.recording) return;
    // 聞き直しは再生だけ。入力欄も下書きもそのまま。
    chunkReplayTarget = chunkActive.i;
    chunkPausedAt = null;
    const t = chunkReplayStart(chunkCheckpoints(), chunkActive.i, segStart);
    pbSeek(t, true);
    startPbTimer(); pbUpdate();
  };
  const nextBtn = document.getElementById("chunk-next-btn");
  if (nextBtn) nextBtn.onclick = () => submitChunkRow();
  const skipBtn = document.getElementById("chunk-skip-btn");
  if (skipBtn) skipBtn.onclick = () => {
    if (!chunkActive || chunkCapture?.recording) return;
    markChunkSkipped(chunkActive);
    advanceChunk(true);
  };
  const skipTodayBtn = document.getElementById("chunk-skip-today-btn");
  if (skipTodayBtn) skipTodayBtn.onclick = () => {
    if (!chunkActive || chunkCapture?.recording || freeMode) return;
    markChunkSkipped(chunkActive);
    if (!current.progress.retellSkipped) {
      current.progress.retellSkipped = true;
      if (loggedIn) { scheduleSave(); setTimeout(loadStatsEntry, 900); }
    }
    showToast("今日はスキップとして記録しました。回数は記録に残ります。");
    advanceChunk(true);
    renderRoundChrome();
  };
  const toggleBtn = document.getElementById("chunk-mode-toggle-btn");
  if (toggleBtn) toggleBtn.onclick = () => {
    if (!chunkActive || chunkCapture?.recording) return;
    const i = chunkActive.i;
    chunkRowModes[i] = chunkRowMode(i) === "type" ? "voice" : "type";
    chunkCardMode = chunkRowModes[i];
    renderChunkRows();
  };
  const clearBtn = document.getElementById("chunk-clear-btn");
  if (clearBtn) clearBtn.onclick = () => {
    if (!chunkActive) return;
    const i = chunkActive.i, kind = chunkKind();
    const before = chunkRowText(i);
    draftClear(current.episode.date, kind, i);
    renderChunkRows();
    showToast("下書きを消しました", {
      actionLabel: "元に戻す",
      onAction: () => {
        draftSave(current.episode.date, kind, i, before);
        renderChunkRows();
      },
    });
  };
  bindChunkVoice(box);
}
function bindChunkVoice(box) {
  const recBtn = document.getElementById("chunk-rec-btn");
  if (!recBtn || !chunkActive) { chunkHold = null; return; }
  const msg = document.getElementById("chunk-rec-msg");
  const timeEl = document.getElementById("chunk-rec-time");
  const label = recBtn.querySelector(".jl-rec-label");
  const i = chunkActive.i;
  chunkHold = bindHoldToTalk(recBtn, {
    onStart: async () => {
      if (!chunkActive || chunkCapture?.recording) return;
      try {
        chunkCapture = await startVoiceCapture({ maxSec: 60,
          onTick: (sec) => { if (timeEl) timeEl.textContent = fmtClock(sec); } });
      } catch (err) { if (msg) msg.textContent = err.message; return; }
      if (label) label.textContent = "話してください";
      if (msg) msg.textContent = "録音しています。一文で言ってください。";
    },
    onStop: async (heldMs) => {
      if (!chunkCapture?.recording) {
        if (label) label.textContent = "押して話す";
        return;
      }
      const result = await chunkCapture.stop();
      chunkCapture = null;
      if (label) label.textContent = "もう一度押して話す";
      if (heldMs < 500) {
        if (timeEl) timeEl.textContent = "";
        if (msg) msg.textContent = "短すぎました。押したまま、一文で言ってください。";
        return;
      }
      chunkVoiceDur[i] = result.durationSec;
      if (timeEl) timeEl.textContent = fmtClock(result.durationSec);
      const ta = document.getElementById("chunk-voice-text");
      if (ta && result.transcript) {
        ta.value = result.transcript;
        showDraftSaved(chunkKind(), i,
          draftSave(current.episode.date, chunkKind(), i, ta.value));
      }
      const hasSR = Boolean(window.SpeechRecognition || window.webkitSpeechRecognition);
      if (msg) msg.textContent = result.transcript
        ? "言えました。文字を直してもいいです。「言えた・続きを聞く」で記録します。"
        : hasSR
          ? `${result.durationSec}秒言えました。文字にできませんでした。そのまま記録できます。`
          : `${result.durationSec}秒言えました。そのまま記録できます。`;
    },
  });
  chunkContinue = () => submitChunkRow();
}
function advanceChunk(resume) {
  const wasPaused = chunkPausedAt !== null;
  const cur = chunkActive ? chunkActive.i : 0;
  chunkPausedAt = null;
  chunkPassed.delete(cur);
  const cps = chunkCheckpoints();
  const next = cps.findIndex((_, i) => i > cur && !chunkDone.has(i));
  selectChunk(next === -1 ? Math.min(cur + 1, cps.length - 1) : next);
  renderChunkSummary();
  if (resume && wasPaused && ytPlayer && ytReady) {
    const cp = cps[cur];
    if (cp && cp.t >= segEnd - 0.3) {
      pbEnded = true;
      if (curExtra === null && !freeMode && curRound === "speak")
        completeSpeakPass();
      pbUpdate(); return;
    }
    try { ytPlayer.playVideo(); } catch {}
    startPbTimer(); pbUpdate();
  }
}
function submitChunkRow() {
  if (!chunkActive || chunkCapture?.recording) return;
  const i = chunkActive.i;
  const mode = chunkRowMode(i);
  const ta = document.getElementById(mode === "type"
    ? "chunk-typed-input" : "chunk-voice-text");
  const text = (ta?.value || "").trim();
  const err = document.getElementById("chunk-typed-error");
  if (mode === "type") {
    const verdict = typedChunkVerdict(text);
    if (verdict === "skip") { markChunkSkipped(chunkActive); advanceChunk(true); return; }
    if (verdict !== "ok") {
      if (err) {
        err.textContent = verdict === "short"
          ? "一文で書いてください。4字以上で記録になります。下書きは残っています。"
          : "ローマ字のままです。ひらがなでいいので、変換してください。下書きは残っています。";
        err.hidden = false;
      }
      ta?.setAttribute("aria-invalid", "true");
      ta?.focus({ preventScroll: true });
      return;
    }
  }
  const durationSec = mode === "voice" ? (chunkVoiceDur[i] || 0) : 0;
  if (mode === "voice" && !text && !durationSec) {
    markChunkSkipped(chunkActive); advanceChunk(true); return;
  }
  const typingSec = Math.max(0, Math.min(600,
    Math.round((Date.now() - chunkOpenedAt) / 1000)));
  const list = currentChunkList().filter((c) => c.i !== i);
  list.push(mode === "type"
    ? { i, transcript: text.slice(0, 400), durationSec: 0, mode: "type",
        typingSec, at: new Date().toISOString() }
    : { i, transcript: text.slice(0, 400), durationSec,
        at: new Date().toISOString() });
  setCurrentChunkList(list.sort((a, b) => a.i - b.i));
  chunkDone.add(i);
  draftSave(current.episode.date, chunkKind(), i, text);
  if (loggedIn) scheduleSave();
  advanceChunk(true);
  const nextTa = document.getElementById("chunk-typed-input") ||
    document.getElementById("chunk-voice-text");
  if (nextTa && chunkRowMode(chunkActive.i) === "type")
    nextTa.focus({ preventScroll: true });
}

// ③書き取り（issue #25）：答え合わせの前に元の文を DOM に出さない。
function dictationLineIndex(target) {
  return shadowLines().findIndex((l) => l.t === target.t && l.text === target.text);
}
function renderDictationBox() {
  const box = document.getElementById("dictation-box");
  if (!box || !current) return;
  if (!quietOn()) { box.innerHTML = ""; return; }
  const targets = shadowTargets();
  if (!targets.length) {
    box.innerHTML = `<p class="hint">この回には書き取る文がありません。</p>`;
    return;
  }
  const mobile = window.matchMedia("(max-width: 719px)").matches;
  box.innerHTML = targets.map((l, ti) => {
    const li = dictationLineIndex(l);
    const saved = (!freeMode && curExtra === null)
      ? (current.progress.dictations || []).find((d) => d.i === li) : null;
    const draft = draftLoad(current.episode.date, "dictation", li);
    const st = dictationState[li] || (dictationState[li] = saved
      ? { text: draft.text || saved.text || "", revealed: true, self: saved.self }
      : { text: draft.text || "", revealed: false, self: null });
    if (draft.text && !st.text) st.text = draft.text;
    const selfBtn = (v, label) => `<button type="button" data-dictation-self="${v}"
      data-line="${li}" class="${st.self === v ? "on" : ""}"
      aria-pressed="${st.self === v}">${label}</button>`;
    return `<div class="dictation-item" data-dictation="${li}">
      <label class="field-label" for="dictation-text-${li}">大切な文${ti + 1}を書き取る</label>
      <textarea class="jl-textarea jp quiet-input" id="dictation-text-${li}" rows="2"
        lang="ja" autocomplete="off" autocapitalize="off" spellcheck="false"
        placeholder="聞こえたとおりに（ひらがなでいいです。「えっと」なども書いていいです）">${esc(st.text)}</textarea>
      <div class="dictation-actions">
        <button type="button" class="jl-btn jl-btn--primary" data-dictation-check="${li}"
          ${st.text.trim() ? "" : "disabled"}>答え合わせ</button>
        <span class="hint">押すまで、元の文は出ません。</span>
        ${draftSavedHtml(current.episode.date, "dictation", li)}
      </div>
      <div class="dictation-result" id="dictation-result-${li}" aria-live="polite"></div>
      <span class="jl-seg dictation-self" role="group" aria-label="自分で決めてください"
        id="dictation-self-${li}" ${st.revealed ? "" : "hidden"}>
        ${selfBtn("ok", "合っていた")}${selfBtn("partly", "少し違った")}${selfBtn("miss", mobile ? "聞けなかった" : "聞き取れなかった")}
      </span>
    </div>`;
  }).join("");
  const reveal = (li) => {
    const target = targets.find((l) => dictationLineIndex(l) === li);
    const st = dictationState[li];
    const out = document.getElementById(`dictation-result-${li}`);
    if (!target || !st || !out) return;
    st.revealed = true;
    const diff = dictationDiff(target.text, st.text);
    out.innerHTML = `<p class="dictation-target jp">${diff.marks.map((m) =>
        m.hit ? esc(m.ch) : `<span class="dict-miss">${esc(m.ch)}</span>`).join("")}</p>
      <p class="hint">同じ字は ${diff.pct}%。ひらがなで書いた所は、漢字と違って見えます。自分で決めてください。</p>`;
    const seg = document.getElementById(`dictation-self-${li}`);
    if (seg) seg.hidden = false;
  };
  targets.forEach((l) => {
    const li = dictationLineIndex(l);
    if (dictationState[li]?.revealed) reveal(li);
  });
  box.querySelectorAll("textarea").forEach((ta) => {
    ta.oninput = () => {
      const li = Number(ta.id.replace("dictation-text-", ""));
      dictationState[li] = dictationState[li] || { revealed: false, self: null };
      dictationState[li].text = ta.value;
      showDraftSaved("dictation", li,
        draftSave(current.episode.date, "dictation", li, ta.value));
      const btn = box.querySelector(`[data-dictation-check="${li}"]`);
      if (btn) btn.disabled = !ta.value.trim();
    };
  });
  box.querySelectorAll("[data-dictation-check]").forEach((btn) => {
    btn.onclick = () => reveal(Number(btn.dataset.dictationCheck));
  });
  box.querySelectorAll("[data-dictation-self]").forEach((btn) => {
    btn.onclick = () => {
      const li = Number(btn.dataset.line);
      const self = btn.dataset.dictationSelf;
      const st = dictationState[li] || (dictationState[li] = { text: "" });
      st.self = self;
      box.querySelectorAll(`[data-line="${li}"]`).forEach((b) => {
        const on = b.dataset.dictationSelf === self;
        b.classList.toggle("on", on);
        b.setAttribute("aria-pressed", String(on));
      });
      // 自由練習・もう一段では progress を書かない。
      if (freeMode || curExtra !== null || !current) return;
      const rest = (current.progress.dictations || []).filter((d) => d.i !== li);
      current.progress.dictations = [...rest, {
        i: li, text: String(st.text || "").slice(0, 200), self,
        at: new Date().toISOString(),
      }].sort((a, b) => a.i - b.i).slice(0, 3);
      current.progress.shadowing = [0, 1, 2].map((i) =>
        i === li ? true : Boolean(current.progress.shadowing?.[i]));
      document.querySelectorAll(".shadow").forEach((el) => {
        if (Number(el.dataset.i) === li) el.checked = true;
      });
      if (loggedIn) scheduleSave();
      renderRoundChrome();
    };
  });
}
// 「声でもう一度」（issue #25）：書いた回を自由練習で言い直す。
function voiceAgainHtml(rows) {
  const list = [...(rows || [])]
    .filter((r) => r.mode === "type" || r.mode === "mixed")
    .sort((a, b) => b.date.localeCompare(a.date)).slice(0, 5);
  if (!list.length) return "";
  return `<section class="voice-again jl-card jl-card--outline" aria-label="声でもう一度">
    <h3 class="section-title">声でもう一度</h3>
    <p class="hint">書いた回を、声を出せるときに言い直せます。「練習」に残ります。今日の点数は変わりません。</p>
    ${list.map((r) => `<div class="history-item jl-card jl-card--sm">
      <p class="meta">第${r.issueNo}回・${fmtDate(r.date)} <span class="jl-tag jl-tag--kicker">書いて</span></p>
      <div class="practice-mode-row">
        <button type="button" class="jl-btn jl-btn--secondary" data-voice-again="${r.date}" data-free-mode="retell">聞いて言う</button>
        <button type="button" class="jl-btn jl-btn--secondary" data-voice-again="${r.date}" data-free-mode="shadow">真似する</button>
      </div></div>`).join("")}
  </section>`;
}
function bindVoiceAgain(root) {
  (root || document).querySelectorAll("[data-voice-again]").forEach((b) => {
    b.onclick = () => {
      setOutputMode("voice", { temporary: true });
      showView("free", { date: b.dataset.voiceAgain,
        mode: b.dataset.freeMode, from: "practice" });
    };
  });
}
async function loadVoiceAgain(slot) {
  if (!slot || !loggedIn) return;
  try {
    const data = await api(`/api/stats?today=${todayStr()}`);
    if (!slot.isConnected) return;
    slot.innerHTML = voiceAgainHtml(data.outputScores);
    bindVoiceAgain(slot);
  } catch { slot.innerHTML = ""; }
}
// 結果のアウトプットの中身（issue #25）。
function outputDetailHtml(row) {
  if (!current || !row || (row.mode !== "type" && row.mode !== "mixed"))
    return "";
  const p = current.progress;
  const chunks = (p.chunkRetells || []).filter((c) => !c.skipped);
  const typed = chunks.filter((c) => c.mode === "type");
  const total = roundCheckpointTotal(current.episode);
  const avg = typed.length
    ? Math.round(typed.reduce((a, c) => a + (Number(c.typingSec) || 0), 0) / typed.length)
    : null;
  const frames = current.episode.expressions || [];
  const typedScore = p.retellMode === "type"
    ? scoreRetellTyped({ text: p.retellTranscript, frames }) : null;
  const dicts = p.dictations || [];
  const partly = dicts.filter((d) => d.self === "partly").length;
  const shadowTotal = Math.min(2, shadowLines().length) || 2;
  const answerTotal = frames.length;
  const answered = frames.filter((_, i) =>
    freeDraftLoad(current.episode.date, "answer", i).trim()).length;
  return `<div class="output-detail">
    <p><span class="jl-tag jl-tag--kicker">書いて</span></p>
    <p class="hint">今日は書いて練習しました。発音と速さは入っていません。</p>
    <h3 class="section-title">アウトプットの中身</h3>
    <ul class="output-detail-list">
      <li>区切りで書いた ${typed.length}/${total}${avg !== null ? `（平均 ${avg}秒で書きました）` : ""}</li>
      <li>全体を書いた ${typedScore ? typedScore.chars : 0}字${frames.length ? `（フレーム ${typedScore ? typedScore.hits.filter(Boolean).length : 0}/${frames.length}）` : ""}</li>
      <li>書き取り ${dicts.length}/${shadowTotal}（「少し違った」${partly}）</li>
      <li>書いて答えた ${answered}/${answerTotal}（AIの間違い ${row.answerErrors || 0}件）</li>
    </ul>
  </div>`;
}

function renderSaidList() {
  const box = document.getElementById("said-list");
  if (!box || !current) return;
  const chunks = [...(current.progress.chunkRetells || [])]
    .sort((a, b) => a.i - b.i);
  const items = chunks.map((c) => c.skipped
    ? `<li><span class="jl-tag">合図 ${c.i + 1}</span> ${quietOn() ? "書きませんでした" : "言いませんでした"}</li>`
    : c.mode === "type"
      ? `<li><span class="jl-tag jl-tag--good">合図 ${c.i + 1} ✎</span> <span class="jp">${esc(c.transcript || "")}</span> <span class="hint">${Number(c.typingSec) || 0}秒で書きました</span></li>`
      : `<li><span class="jl-tag jl-tag--good">合図 ${c.i + 1}</span> <span class="jp">${esc(c.transcript || `${c.durationSec || 0}秒言いました`)}</span></li>`);
  if (current.progress.retellTranscript)
    items.push(`<li><span class="jl-tag jl-tag--good">全体</span> <span class="jp">${esc(current.progress.retellTranscript)}</span></li>`);
  box.innerHTML = items.length ? `<ul class="said-items">${items.join("")}</ul>`
    : `<p class="hint">${quietOn() ? "②で書いたことが、ここに残ります。" : "②で言ったことが、ここに残ります。"}</p>`;
  const wrap = document.getElementById("ai-check-chunks-wrap");
  if (wrap) wrap.hidden = !(quietOn() &&
    chunks.some((c) => c.mode === "type" && !c.skipped && c.transcript));
}


// Step-01 focus cards: per-episode listening targets generated from the
// segment's real structure (no spoilers). Falls back to the generic template.
const GENERIC_FOCUS = [
  { title: "誰が", hint: "誰が何をしましたか。する人と、される人は誰ですか。", zh: "谁对谁做了什么" },
  { title: "否定", hint: "どこで「ない」「ません」と言いましたか。気持ちが変わったのはどこですか。", zh: "否定出现在哪里，态度在哪里转弯" },
  { title: "理由と結果", hint: "なぜしましたか。結果はどうなりましたか。", zh: "原因和结果" },
];
function focusCardsHtml(ep) {
  return focusCardsListHtml(ep.focusCards);
}
function focusCardsListHtml(cards) {
  const list = pickFocusCards(cards, GENERIC_FOCUS);
  return list.map((c, i) => `<div class="jl-card jl-card--outline focus-card"><p class="focus-no">合図 ${i + 1}</p><p class="q jp">${esc(c.title)}</p><p class="jp">${esc(c.hint)}</p>${c.zh ? `<p class="focus-zh" lang="zh">${esc(c.zh)}</p>` : ""}</div>`).join("");
}

const GENERIC_RETELL = [
  { jp: "自分の言葉で話してください。誰が何をしましたか。なぜですか。結果はどうなりましたか。", zh: "" },
  { jp: "自分のことに変えてください。自分の生活のことで、同じようなことを言ってください。", zh: "" },
  { jp: "言えない言葉は、形や使い方を説明してください。そのまま先へ進んでください。", zh: "" },
];
function pickRetellPrompts(sp) {
  const list = sp && Array.isArray(sp.retell) ? sp.retell.filter((x) => x && x.jp) : [];
  return list.length ? list : GENERIC_RETELL;
}
function shadowLinesHtml(ep, p, dis) {
  const lines = ep.stepPrompts && Array.isArray(ep.stepPrompts.shadow)
    ? ep.stepPrompts.shadow.filter((l) => l && l.text) : [];
  if (!lines.length) {
    return ["大切な文1を言い終わりました", "大切な文2を言い終わりました（できれば）",
      "スクリプトを見ないでもう一度言いました（できれば）"].map((label, i) => `
          <li><label><input type="checkbox" class="shadow" data-i="${i}"
            ${p.shadowing[i] ? "checked" : ""} ${dis}> ${label}</label></li>`).join("");
  }
  const items = lines.map((l, i) => `
          <li><label><input type="checkbox" class="shadow" data-i="${i}"
            ${p.shadowing[i] ? "checked" : ""} ${dis}>
            <span class="jp shadow-check-text" data-i="${i}">${esc(l.text)}</span></label>
            ${typeof l.t === "number" ? `<button type="button" class="tstamp" data-t="${l.t}" data-next="${l.next || l.t + 15}" aria-label="${fmtClock(l.t)}から再生">${fmtClock(l.t)}</button>` : ""}
            ${l.note ? `<span class="hint" lang="zh">${esc(l.note)}</span>` : ""}</li>`);
  items.push(`
          <li><label><input type="checkbox" class="shadow" data-i="${lines.length}"
            ${p.shadowing[lines.length] ? "checked" : ""} ${dis}> スクリプトを見ないでもう一度言いました（できれば）</label></li>`);
  return items.join("");
}

// 声で答える（issue #4）：質問 → 録音 → 文字起こし（直せる）→ AIチェック。
// 書いて答える欄は常に出す。音声認識が無いブラウザでは書く形に切り替える
// （bindFrameAnswers がボタンと案内を切り替える）。
function frameAnswerHtml(ep, i) {
  const q = pickFrameQuestion(ep.stepPrompts, i, ep.expressions.length);
  return `<div class="frame-answer" id="frame-answer-${i}">
          <p class="frame-label frame-answer-label">声で答える</p>
          <p class="frame-question jp">${esc(q.jp)}${q.zh ? `<br><span class="hint" lang="zh">${esc(q.zh)}</span>` : ""}</p>
          <div class="rec-row">
            <button type="button" class="jl-btn jl-btn--secondary frame-answer-btn" id="frame-answer-btn-${i}">● 声で答える</button>
            <span class="rec-time" id="frame-answer-time-${i}" aria-live="polite"></span>
          </div>
          <p class="rec-msg" id="frame-answer-msg-${i}" aria-live="polite"></p>
          <label class="field-label frame-answer-field-label" for="frame-answer-text-${i}">答え（文字起こしです。直してもいいです）</label>
          <textarea class="jl-textarea free-sentence jp quiet-input" id="frame-answer-text-${i}" rows="2"
            placeholder="声で答えると、ここに文字が出ます。書いて答えてもいいです。">${esc(freeDraftLoad(ep.date, "answer", i))}</textarea>
          ${draftSavedHtml(ep.date, "answer", i)}
          <p class="hint frame-quiet-caption" hidden>静かモードなので「● 声で答える」は出ていません。上の「静かモード」をオフにすると戻ります。</p>
          ${aiCheckHtml(`ai-check-answer-${i}`)}
          <p class="hint frame-ai-caption" hidden>打った文として見ます。ひらがなだけでも間違いにしません。</p>
        </div>`;
}

// 区切り復述カードとシャドーイング箱は、今日の練習と自由練習で共用する。
function chunkCardHtml() {
  return `
  <section class="chunk-workspace" id="chunk-card" aria-label="合図ごとに一文">
    <div class="chunk-ws-head">
      <p class="chunk-ws-title">合図ごとに、一文で言います</p>
      <button type="button" class="jl-switch" data-chunk-auto role="switch" aria-checked="${chunkModeOn}"><span class="jl-switch-track" aria-hidden="true"></span>合図で自動で止まる</button>
    </div>
    <p class="hint">入力欄はずっとここにあります。聞きながら書いても、止まってから書いても大丈夫です。下書きは自動で保存されます。</p>
    <p class="sr-live" id="chunk-live" aria-live="polite"></p>
    <div class="chunk-rows" id="chunk-rows"></div>
  </section>
  `;
}
function shadowBoxHtml(ep) {
  return `
  <div class="shadow-box jl-card jl-card--outline" id="shadow-box">
    <h3 class="section-title" id="shadow-box-title">真似する文</h3>
    <p class="hint" id="shadow-box-hint">文は隠れています。まず聞いて、真似してください。見たいときだけ開いてください。</p>
    <div id="shadow-targets"></div>
    <div class="quiet-note jl-card jl-card--sm" id="dictation-note" hidden>
      <p>真似する代わりに、聞こえた音を文字にします。聞こえなかった所が分かります。発音と速さの練習にはなりません。</p>
    </div>
    <div id="dictation-box" hidden></div>
    <div class="shadow-wave voice-only" id="shadow-wave" hidden>
      <p class="wave-label">原音</p><div class="wave-bars wave-orig" id="wave-orig" aria-hidden="true"></div>
      <p class="wave-label">自分</p><div class="wave-bars wave-self" id="wave-self" aria-hidden="true"></div>
    </div>
    <div class="hold-talk voice-only" id="shadow-voice">
      <button type="button" class="jl-rec jl-rec--shadow" id="shadow-rec-btn" disabled
        aria-label="押している間、真似して録音します" aria-pressed="false">
        <span class="jl-rec-dot" aria-hidden="true"></span>
        <span class="jl-rec-label">重ねて録音</span>
        <span class="jl-rec-time" id="shadow-rec-time"></span>
      </button>
      <p class="hint">押している間、真似してください。パソコンでは R キーを長く押しても録音できます。</p>
    </div>
    <p class="hint"><span id="shadow-hint" aria-live="polite"></span>
      <span id="shadow-loop-count"></span></p>
    <div class="shadow-tools">
      <button type="button" class="jl-btn jl-btn--secondary" id="shadow-rate-btn">速さ 1×</button>
      <button type="button" class="jl-btn jl-btn--secondary" id="shadow-next-btn">次の文へ</button>
    </div>
    <p class="rec-msg" id="shadow-msg" aria-live="polite"></p>
    <div class="shadow-after voice-only" id="shadow-after" hidden>
      <button type="button" class="jl-btn jl-btn--primary" id="shadow-compare-btn">原音→自分</button>
      <button type="button" class="jl-btn jl-btn--secondary" id="shadow-again-btn">もう一度録る</button>
      <audio id="shadow-audio" controls preload="none" hidden></audio>
    </div>
    <ul class="shadow-list voice-only" id="shadow-list"></ul>
  </div>
  `;
}
function renderShadowLoopCount() {
  const el = document.getElementById("shadow-loop-count");
  if (el) el.textContent = shadowLoopCount
    ? `ABを${shadowLoopCount}回繰り返しました。` : "";
}
function shadowTargets() {
  if (!current) return [];
  return pickShadowTargets({
    shadowLines: shadowLines(),
    checkpoints: chunkCheckpoints(),
    chunkRetells: current.progress.chunkRetells || [],
    uncertainWords: current.uncertainWords || [],
  });
}
function renderShadowTargets() {
  const box = document.getElementById("shadow-targets");
  if (!box || !current) return;
  const targets = shadowTargets();
  if (!targets.length) {
    box.innerHTML = `<p class="hint">この回には真似する文がありません。プレーヤーのABで区間を決めて真似してください。</p>`;
    return;
  }
  shadowTargetIdx = Math.min(shadowTargetIdx, targets.length - 1);
  box.innerHTML = targets.map((l, i) => `
    <div class="shadow-target${i === shadowTargetIdx ? " on" : ""}">
      <button type="button" class="jl-btn jl-btn--secondary shadow-target-btn"
        data-shadow-target="${i}" aria-pressed="${i === shadowTargetIdx}">
        ${quietOn() ? `大切な文 ${i + 1}を聞く` : `文 ${i + 1}`}・${fmtClock(Math.max(0, l.t - segStart))}</button>
      ${quietOn() ? "" : `<details class="shadow-text-fold"><summary>文を見る</summary>
        <p class="jp">${esc(l.text)}</p>
        ${l.note ? `<p class="hint" lang="zh">${esc(l.note)}</p>` : ""}
      </details>`}
    </div>`).join("");
  box.querySelectorAll("[data-shadow-target]").forEach((b) => {
    b.onclick = () => selectShadowTarget(Number(b.dataset.shadowTarget), true);
  });
}
function selectShadowTarget(i, play) {
  const targets = shadowTargets();
  const l = targets[i];
  if (!l) return;
  shadowTargetIdx = i;
  const next = Math.min(segEnd, Number(l.next) || l.t + 15);
  if (next > l.t + 0.3) { abA = l.t; abB = next; renderAB(); }
  renderShadowTargets();
  if (play) pbSeek(abA ?? l.t, true);
  const msg = document.getElementById("shadow-msg");
  if (msg) msg.textContent = quietOn()
    ? "この文の区間です。聞いて、書き取ってください。"
    : "この文の区間です。聞いて、真似してください。";
}
function moveShadowTarget(delta) {
  const targets = shadowTargets();
  if (!targets.length) return;
  selectShadowTarget(
    (shadowTargetIdx + delta + targets.length) % targets.length, true);
}
async function renderShadowWave(blob) {
  const box = document.getElementById("shadow-wave");
  const orig = document.getElementById("wave-orig");
  const self = document.getElementById("wave-self");
  if (!box || !orig || !self) return;
  // 原音はYouTubeから取れないので、固定の目安の棒で並べる。
  orig.innerHTML = Array.from({ length: 28 }, (_, i) =>
    `<i style="height:${18 + ((i * 37) % 62)}%"></i>`).join("");
  let peaks = Array.from({ length: 28 }, () => 12);
  try {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    const ctx = new Ctx();
    const buf = await ctx.decodeAudioData(await blob.arrayBuffer());
    const data = buf.getChannelData(0);
    peaks = peaks.map((_, i) => {
      const from = Math.floor(data.length * i / 28);
      const to = Math.floor(data.length * (i + 1) / 28);
      let max = 0;
      for (let j = from; j < to; j += Math.max(1, Math.floor((to - from) / 200)))
        max = Math.max(max, Math.abs(data[j]));
      return Math.max(8, Math.round(max * 100));
    });
    ctx.close();
  } catch { /* 波形が作れなくても録音は聞ける */ }
  self.innerHTML = peaks.map((h) => `<i style="height:${h}%"></i>`).join("");
  box.hidden = false;
}

function transcriptBlockHtml(ep) {
  return `
    <details>
      <summary>スクリプト（聞き終わってから）</summary>
      ${!ep.transcriptText ? `<p>${loggedIn
        ? "このアカウントではスクリプトは表示されません。スクリプトは站長のメールアドレスでログインしたときだけ見えます。"
        : "ログインするとスクリプトが見えます（站長のメールアドレスだけです）。"}</p>` : ""}
      ${Array.isArray(ep.transcriptLines) && ep.transcriptLines.length ? `<p class="tlegend">黄色が今日の区間。時間を押すと再生、もう一度で止まります。<label class="tfollow"><input type="checkbox" id="t-follow" ${localStorage.getItem("jld-t-follow")==="0"?"":"checked"}> 今の文についていく</label></p><div class="transcript jp">${ep.transcriptLines.map((l, i, arr) => { const inSeg = l.t >= ep.segmentStartSec - 1 && l.t < ep.segmentEndSec; const next = arr[i + 1] ? arr[i + 1].t : l.t + 15; return `<p class="tline${inSeg ? " in-seg" : " out-seg"}" data-t="${l.t}"><button type="button" class="tstamp" data-t="${l.t}" data-next="${next}" aria-label="${fmtClock(l.t)}から再生">${fmtClock(l.t)}</button><span>${esc(l.text)}</span></p>`; }).join("")}</div>`
        : ep.transcriptText ? `<p class="transcript jp">${esc(ep.transcriptText)}</p>` : ""}
      ${ep.transcriptLocator ? `<p>${esc(ep.transcriptLocator)}</p>` : ""}
      ${ep.transcriptUrl ? `<p><a href="${esc(ep.transcriptUrl)}" target="_blank" rel="noopener">公式のスクリプト</a>。止まったところだけ見てください。</p>` : ""}
    </details>`;
}
function injectResultMaterial() {
  if (!current || resultInjectedFor === current.episode.date) return;
  resultInjectedFor = current.episode.date;
  const t = document.getElementById("result-transcript");
  if (t) t.innerHTML = `<h3 class="section-title">文字起こしと詳しい解説</h3>` + transcriptBlockHtml(current.episode);
  const st = document.getElementById("result-study");
  if (st) st.innerHTML = studyHtml(current.episode);
}
async function loadResultExtras() {
  const box = document.getElementById("result-old");
  if (!box || box.dataset.loaded || !current) return;
  box.dataset.loaded = "1";
  try {
    const { episodes } = await api("/api/episodes");
    const old = (episodes || []).filter((e) => e.date < current.episode.date).slice(0, 2);
    box.innerHTML = old.length ? `<h3 class="section-title">前の回をもう一度</h3>` + old.map((e) => `
      <div class="history-item jl-card jl-card--sm">
        <p class="meta">第${e.issueNo}回・${fmtDate(e.date)}</p>
        <p class="jp"><b>${esc(e.title)}</b></p>
        <div class="practice-mode-row">
          <button type="button" class="jl-btn jl-btn--secondary" data-result-free="${e.date}" data-free-mode="retell">${freeModeLabelFor("retell", outputMode)}</button>
          <button type="button" class="jl-btn jl-btn--secondary" data-result-free="${e.date}" data-free-mode="shadow">${freeModeLabelFor("shadow", outputMode)}</button>
        </div></div>`).join("") : "";
    box.querySelectorAll("[data-result-free]").forEach((b) => {
      b.onclick = () => showView("free", { date: b.dataset.resultFree, mode: b.dataset.freeMode, from: "today" });
    });
  } catch { box.innerHTML = ""; }
}

async function renderEpisode(date) {
  app.innerHTML = skeletonToday();
  setPlayerbarVisible(false);
  let data;
  try {
    data = await loadEpisode(date);
  } catch (err) {
    hideMemoFloat();
    app.innerHTML = errorState(err, "ep-retry");
    bindEmptyActions(() => renderEpisode(date));
    return;
  }
  if (!data) {
    hideMemoFloat();
    app.innerHTML = emptyState("◎", "まだ練習がありません", "毎朝6時に新しい回が届きます。明日また来てください。",
      `<button type="button" class="jl-btn jl-btn--secondary" data-go-today>更新する</button>`);
    bindEmptyActions(null);
    return;
  }
  loggedIn = data.loggedIn;
  if (data.email) userEmail = data.email;
  renderAuth();
  current = {
    isOwner: Boolean(data.isOwner),
    episode: data.episode,
    progress: data.progress || defaultProgress(),
    uncertainWords: data.uncertainWords || [],
    recording: data.recording || null,
    checked: data.progress?.score !== null && data.progress?.score !== undefined,
  };
  curExtra = null;
  chunkActive = null; chunkPausedAt = null; chunkPassed = new Set();
  chunkReplayTarget = null; chunkRowModes = {}; chunkVoiceDur = {};
  dictationState = {};
  chunkDone = new Set((current.progress.chunkRetells || []).map((c) => c.i));
  unlockedRounds = new Set(["start", "listen"]);
  listenPassActive = false; speakPassActive = false; listenStarted = false;
  beepedCheckpoints = new Set(); shadowLoopCount = 0; shadowTargetIdx = 0;
  resultInjectedFor = "";
  const ep = current.episode;
  const p = current.progress;
  const watch = `https://www.youtube.com/watch?v=${encodeURIComponent(ep.videoId)}&t=${ep.segmentStartSec}s`;
  const dis = loggedIn ? "" : "disabled";

  const st0 = roundState(p, ep);
  const startLabel = st0.done.check ? "結果を見る"
    : st0.minimumDone ? "続きから始める"
    : st0.round === "start" ? "始める" : "続きから始める";
  app.innerHTML = `
  <div class="wrap view-in round-wrap">
    <div class="round-head">
      <button type="button" class="jl-btn jl-btn--ghost round-back" id="round-back" aria-label="今日の最初へ戻る">←</button>
      <nav class="round-progress" aria-label="今日の進み具合">
        ${PROGRESS_ROUNDS.map((r) => `<button type="button" class="round-step" data-round="${r.id}">
          <span class="round-step-bar" aria-hidden="true"></span>
          <span class="round-step-label"><span class="round-step-no">${r.no}</span> <span class="round-step-name" data-round-name="${r.id}">${r.name}</span>${r.bonus ? ` <span class="round-step-bonus">加点</span>` : ""}<span class="round-step-check" aria-hidden="true"></span></span>
        </button>`).join("")}
      </nav>
      <p class="round-note" id="round-note">①②で今日は完了です</p>
      <button type="button" class="jl-tag jl-tag--accent quiet-tag" id="quiet-tag" aria-pressed="false" aria-label="静かモードを切り替える">静か</button>
      <span class="save-state" id="save-state" aria-live="polite"></span>
    </div>
    <p class="minimum-banner" id="minimum-banner" hidden></p>
    <header class="ep-hero">
      <p class="issue-no">第${ep.issueNo}回・${fmtDate(ep.date)}</p>
      <h1 class="ep-title jp">${esc(ep.title)}</h1>
      <p class="ep-meta">${esc(ep.channel)}・区間 ${esc(ep.segmentLabel)}・20分まで・<a href="${watch}" target="_blank" rel="noopener">YouTubeで開く</a></p>
      ${ep.whyText ? `<details class="how why-fold"><summary lang="zh">为什么选这段</summary><p class="why" lang="zh">${esc(ep.whyText)}</p></details>` : ""}
      ${loggedIn ? "" : `<p class="why">ログインすると記録が保存されます。</p>`}
    </header>
    <div class="ep-grid">
    <main>
      <section class="panel" data-round="start">
        <p class="panel-kicker">今日の練習</p>
        <h2 id="start-h2">聞いて、言って、真似します</h2>
        <p class="lede lede-sm" id="start-lede">①と②が終われば、今日は完了です。③と確かめるは加点です。</p>
        <div class="round-menu">
          ${ROUNDS.map((r) => `
          <button type="button" class="round-menu-item jl-card jl-card--outline" data-round="${r.id}">
            <span class="round-menu-no">${r.no}</span>
            <span class="round-menu-name" data-round-name="${r.id}">${r.name}</span>
            <span class="round-menu-min" data-round-min="${r.id}">${r.min}</span>
            <span class="round-menu-state"></span>
          </button>`).join("")}
        </div>
        <div class="round-settings">
          <button type="button" class="jl-switch" id="chunk-mode-btn" role="switch"
            aria-checked="${chunkModeOn}"><span class="jl-switch-track" aria-hidden="true"></span>②で区切りごとに止まる</button>
          <button type="button" class="jl-switch" id="beep-btn" role="switch"
            aria-checked="${beepOn}"><span class="jl-switch-track" aria-hidden="true"></span>止まる前に提示音を出す</button>
        </div>
        ${quietCardHtml()}
        <button type="button" class="jl-btn jl-btn--primary jl-btn--lg jl-btn--block" id="start-btn">${startLabel}</button>
      </section>

      <section class="panel" data-round="listen">
        <p class="panel-kicker">① 聞く・約2分</p>
        <h2>字幕なしで聞きます</h2>
        <p class="lede lede-sm">止めないで、全体の話と文の形だけ聞いてください。分からない言葉は過ぎてください。</p>
        <div class="play-card jl-card jl-card--outline">
          <button type="button" class="jl-btn jl-btn--primary jl-btn--lg play-card-btn" id="listen-play-btn">▶ 最初から聞く</button>
          <div class="play-card-text">
            <p class="play-card-head">下の3つの合図を聞いてください</p>
            <p class="hint">内容の答えではありません。書き取りはしません。聞こえなかった言葉は<span class="memo-where-wide">左のメモ</span><span class="memo-where-narrow">下の「メモ」</span>へ。</p>
          </div>
        </div>
        <p class="listen-hint" id="listen-hint" ${p.blindDone >= 1 ? "hidden" : ""}>最後まで聞くと、下に「どのくらい分かりましたか」が出て、②へ進めます。</p>
        <div class="listen-for">${focusCardsHtml(ep)}</div>
        <div class="self-rate jl-card jl-card--outline" id="self-rate-card" ${p.blindDone >= 1 ? "" : "hidden"}>
          <h3 class="section-title" tabindex="-1">1回目で、どのくらい分かりましたか。</h3>
          <div class="jl-seg self-rate-seg" role="group" aria-label="1回目の理解">
            ${[[10, "ほとんど分からない"], [30, "少し"], [50, "半分くらい"], [70, "だいたい"], [90, "ほぼ全部"]]
              .map(([v, label]) => `<button type="button" data-rate="${v}"
                class="${p.firstListenPct === v ? "on" : ""}" aria-pressed="${p.firstListenPct === v}" ${dis}>${label}</button>`).join("")}
          </div>
          <div class="round-actions">
            <button type="button" class="jl-btn jl-btn--primary jl-btn--lg" id="listen-next-btn"
              ${p.firstListenPct === null || p.firstListenPct === undefined ? "disabled" : ""}>次へ：② 聞いて言う</button>
          </div>
        </div>
        <details class="how"><summary>聞いた記録を直す</summary>
          <ul class="checks">
            <li><label><input type="checkbox" id="blind-1" ${p.blindDone >= 1 ? "checked" : ""} ${dis}> 1回目を聞き終わりました</label></li>
          </ul>
        </details>
      </section>

      <section class="panel" data-round="speak">
        <p class="panel-kicker" data-kicker="speak">② 聞いて言う・約3分</p>
        <h2 id="speak-h2">合図ごとに、一文で言います</h2>
        <p class="lede lede-sm" id="speak-lede">もう一度聞きます。合図は下に全部並んでいます。聞きながら言っても大丈夫です。</p>
        <p class="hint" id="chunk-summary"></p>
        <div class="play-card jl-card jl-card--outline" id="speak-play-card">
          <button type="button" class="jl-btn jl-btn--primary jl-btn--lg play-card-btn" id="speak-play-btn">▶ もう一度聞く</button>
          <div class="play-card-text">
            <p class="play-card-head" id="speak-cp-count"></p>
            <p class="hint" id="speak-cp-next"></p>
            <p class="hint" id="speak-replay-note" hidden>もう一度聞いても、書いた文と記録は消えません。書き直すと、その合図だけ新しい文に変わります。</p>
          </div>
        </div>
        ${chunkCardHtml()}
        <section class="said-block" id="said-block" aria-label="言ったこと">
          <h3 class="section-title" id="said-title">言ったこと</h3>
          <div id="said-list"></div>
          <div id="ai-check-chunks-wrap" hidden>
            ${aiCheckHtml("ai-check-chunks")}
            <p class="hint">打った文として見ます。漢字の変換違いは数えません。</p>
          </div>
        </section>
        <details class="how"><summary>聞いた記録を直す</summary>
          <ul class="checks">
            <li><label><input type="checkbox" id="blind-2" ${p.blindDone >= 2 ? "checked" : ""} ${dis}> 2回目を聞き終わりました</label></li>
          </ul>
        </details>
        <details class="typed-retell jl-card jl-card--outline" id="typed-retell">
          <summary>全体を自分の言葉で書く（できれば）</summary>
          <label class="field-label" for="typed-retell-text">全体を書く</label>
          <textarea class="jl-textarea jp quiet-input" id="typed-retell-text" rows="5"
            lang="ja" autocomplete="off" autocapitalize="off" spellcheck="false"
            placeholder="聞いたことを、自分の言葉で書いてください。ひらがなでもいいです。">${esc(draftLoad(ep.date, "retell", 0).text || (p.retellMode === "type" ? (p.retellTranscript || "") : ""))}</textarea>
          <p class="jl-field-hint"><span id="typed-retell-hint" aria-live="polite"></span> ${draftSavedHtml(ep.date, "retell", 0)}</p>
        </details>
        <details class="whole-retell jl-card jl-card--outline" id="whole-retell">
          <summary id="whole-retell-summary">全体を自分の言葉で言う（できれば）</summary>
          <ul class="prompt-list">
            ${pickRetellPrompts(ep.stepPrompts).map((x, i) => `<li><span class="no">${i + 1}</span><span><span class="jp">${esc(x.jp)}</span>${x.zh ? `<br><span class="hint" lang="zh">${esc(x.zh)}</span>` : ""}</span></li>`).join("")}
            ${ep.stepPrompts && ep.stepPrompts.apply && ep.stepPrompts.apply.jp ? `<li><span class="no">＋</span><span><span class="jp">${esc(ep.stepPrompts.apply.jp)}</span>${ep.stepPrompts.apply.zh ? `<br><span class="hint" lang="zh">${esc(ep.stepPrompts.apply.zh)}</span>` : ""}</span></li>` : ""}
          </ul>
          <div class="timer-row voice-only">
            <span class="timer" id="timer">1:00</span>
            <button type="button" class="jl-btn jl-btn--secondary" id="timer-btn">60秒で話し始める</button>
            <button type="button" class="jl-btn jl-btn--ghost" id="replay-btn-2">↺ もう一度この区間を聞く</button>
          </div>
          <div class="recorder" id="recorder">
            <h3 class="section-title" id="recorder-title">録音します</h3>
            <p class="hint voice-only">15秒以上でこの回を完了にできます。${loggedIn ? "" : "ログインすると保存されます。"}</p>
            ${howHtml("録音はこの回に1つだけ残り、新しい録音で上書きされます。文字起こしをAIにチェックしてもらえます。間違いは記録に残ります。")}
            <p class="rec-gate" id="rec-gate" aria-live="polite"></p>
            <div class="rec-row voice-only">
              <button type="button" class="jl-btn jl-btn--primary" id="rec-btn">● 録音を始める</button>
              <span class="rec-time" id="rec-time" aria-live="polite"></span>
              <button type="button" class="jl-btn jl-btn--secondary" id="rec-orig-btn" hidden>原音で確かめる</button>
            </div>
            <p class="rec-msg" id="rec-msg" aria-live="polite"></p>
            <div class="rec-play voice-only" id="rec-play" hidden>
              <audio id="rec-audio" controls preload="none"></audio>
              <span class="meta" id="rec-meta"></span>
            </div>
            <div class="rec-score voice-only" id="rec-score" hidden>
              <p class="rec-score-head"><b id="rec-score-num"></b><span lang="zh" id="rec-score-feedback"></span></p>
              <p class="rec-transcript jp" id="rec-transcript"></p>
            </div>
            <div class="rec-self voice-only" id="rec-self" hidden>
              <p class="hint" lang="zh">这个浏览器没有语音转写，按时长和自评打分。刚才说得怎么样？</p>
              <div class="jl-seg" role="group" aria-label="自分の評価">
                ${[[30, "少しだけ言えました"], [60, "半分くらい言えました"], [90, "だいたい言えました"]]
                  .map(([v, label]) => `<button type="button" data-self-rate="${v}" aria-pressed="false">${label}</button>`).join("")}
              </div>
            </div>
            ${aiCheckHtml("ai-check-retell")}
            <p class="rec-skip-row">
              <button type="button" class="jl-btn jl-btn--ghost" id="rec-skip">今日はスキップ</button>
              <span class="hint">回数は記録に残ります</span>
            </p>
          </div>
          ${ep.expressions.length ? `<details class="frame-quick">
            <summary>フレームを見る（言い終わってから開いてください）</summary>
            ${ep.expressions.map((e, i) => `
            <div class="frame-quick-item">
              <span class="frame-no">FRAME ${i + 1}</span>
              <p class="frame-quick-text jp">${frameHtml(e.text)}</p>
              <p class="frame-mean" lang="zh">${esc(e.meaning)}</p>
              ${e.original ? `<details class="frame-quick-orig"><summary>音声の文を見る</summary><p class="frame-orig jp">${esc(e.original)}</p></details>` : ""}
            </div>`).join("")}
          </details>` : ""}
          <details>
            <summary>参考（自分で言い終わってから開いてください）</summary>
            <p class="jp">${esc(ep.retellText)}</p>
            <p lang="zh">${esc(ep.applyText)}</p>
          </details>
        </details>
        <div class="round-actions">
          <button type="button" class="jl-btn jl-btn--primary jl-btn--lg" id="speak-next-btn">真似するへ</button>
          <button type="button" class="jl-btn jl-btn--ghost" data-finish-today>今日はここまで</button>
          <span class="hint" id="speak-next-hint" aria-live="polite"></span>
        </div>
      </section>

      <section class="panel" data-round="shadow">
        <p class="panel-kicker" data-kicker="shadow">③ 真似する・加点です</p>
        <h2 id="shadow-h2">大切な文だけ真似します</h2>
        <p class="lede lede-sm" id="shadow-lede">止まったところの文を、原音のすぐ後ろで真似してください。全部は真似しません。</p>
        ${shadowBoxHtml(ep)}
        <details class="how"><summary>真似した記録</summary>
          <ul class="checks">${shadowLinesHtml(ep, p, dis)}
          </ul>
          <ul class="checks">
            <li><label><input type="checkbox" id="blind-3" ${p.blindDone >= 3 ? "checked" : ""} ${dis}> 3回目を聞き終わりました</label></li>
          </ul>
        </details>
        <div class="round-actions">
          <button type="button" class="jl-btn jl-btn--primary jl-btn--lg" id="shadow-to-check-btn">確かめるへ</button>
          <button type="button" class="jl-btn jl-btn--ghost" data-finish-today>今日はここまで</button>
        </div>
      </section>

      <section class="panel" data-round="check">
        <p class="panel-kicker">確かめる・加点です</p>
        <h2>構造の問題で確かめます</h2>
        <p class="lede">自分で言ったことと合っているか、確かめます。</p>
        ${howHtml("誰が誰に何をしたか、肯定か否定か、理由と結果、話す人の気持ちを聞きます。細かい言葉は聞きません。解説は中国語です。")}
        <div id="questions"></div>
        <div class="score-line">
          <button type="button" class="jl-btn jl-btn--primary jl-btn--lg" id="check-answers">答えを見る</button>
          <span class="score" id="score"></span>
        </div>
        <h3 class="section-title">文のフレームで答えます</h3>
        ${ep.expressions.map((e, i) => `
        <div class="frame jl-card jl-card--outline">
          <span class="frame-no">FRAME ${i + 1}</span>
          <p class="frame-text jp">${frameHtml(e.text)}</p>
          ${e.reading ? `<p class="frame-mean jp">${esc(e.reading)}</p>` : ""}
          <p class="frame-mean" lang="zh">${esc(e.meaning)}</p>
          ${e.original ? `<details class="frame-quick-orig"><summary>音声の文を見る</summary><p class="frame-orig jp">${esc(e.original)}</p></details>` : ""}
          ${Array.isArray(e.examples) && e.examples.length ? `<details class="frame-quick-orig"><summary>新しい文を見る</summary><ul class="frame-examples">${e.examples.map((x) => `<li class="jp">${esc(x)}</li>`).join("")}</ul></details>` : ""}
          <p class="hint">${esc((ep.stepPrompts && Array.isArray(ep.stepPrompts.frameTasks) && ep.stepPrompts.frameTasks[i]) || "声に出して言ってください。○○を自分のことに変えてください。簡単な言葉で大丈夫です。")}</p>
          <label class="field-label" for="frame-sentence-${i}">自分の文</label>
          <input type="text" class="jl-input free-sentence jp" id="frame-sentence-${i}" data-i="${i}"
            value="${esc(freeDraftLoad(ep.date, "frame", i))}"
            placeholder="このフレームで自分のことを言ってください">
          ${draftSavedHtml(ep.date, "frame", i)}
          ${aiCheckHtml(`ai-check-frame-${i}`)}
          ${frameAnswerHtml(ep, i)}
        </div>`).join("") || `<p class="hint">この回にはフレームがありません。</p>`}
        <div class="round-actions">
          <button type="button" class="jl-btn jl-btn--primary jl-btn--lg" id="check-next-btn" ${current.checked ? "" : "hidden"}>結果を見る</button>
          <button type="button" class="jl-btn jl-btn--ghost" data-finish-today>今日はここまで</button>
        </div>
      </section>

      <section class="panel" data-round="result">
        <p class="panel-kicker">結果</p>
        <h2>今日はここまでです</h2>
        <div id="result-scores"></div>
        <div id="result-curves"></div>
        <div id="stats-entry" ${deriveStatus(p) === "done" ? "" : "hidden"}>${loggedIn && deriveStatus(p) === "done" ? `<div class="jl-skel slot-skel" aria-hidden="true"></div>` : ""}</div>
        <h3 class="section-title">メモした言葉を1つずつ</h3>
        <p class="hint">聞いて、分からなければテキストを見て、AIに聞いて、次へ。追加はメモからできます。</p>
        <div id="uncertain-list"></div>
        <div class="save-feedback" id="save-feedback" aria-live="polite"></div>
        <p id="day-score"></p>
        <div id="result-transcript"></div>
        <div id="result-study"></div>
        <p class="hint">次の回は明日の朝6時です。</p>
      </section>

      <section class="extra-view" id="extra-view" hidden>
        <button type="button" class="jl-btn jl-btn--secondary" id="extra-back-btn">今日の区間に戻る</button>
        <p class="panel-kicker">もう一段</p>
        <h2 id="extra-title">もう一段を聞きます</h2>
        <p class="lede lede-sm">同じ動画の続きです。字幕なしで2回聞いて、区切りごとに言って、大切な文を真似します。問題はありません。</p>
        <div class="listen-for" id="extra-focus"></div>
        <p class="memo-pointer"><span aria-hidden="true">✎</span> 聞こえなかった言葉はメモへ。書く間、音声は止まります。</p>
        <p class="hint" id="extra-chunk-summary"></p>
        <div id="extra-chunk-slot"></div>
        <ul class="checks">
          <li><label><input type="checkbox" id="extra-blind-1" ${dis}> 1回目を聞き終わりました。止めませんでした</label></li>
          <li><label><input type="checkbox" id="extra-blind-2" ${dis}> 2回目を聞き終わりました。区切りごとに言いました</label></li>
        </ul>
        <div id="extra-shadow-slot"></div>
        <div class="extra-finish">
          <button type="button" class="jl-btn jl-btn--primary" id="extra-finish-btn" disabled>もう一段を終わる</button>
          <p class="hint" id="extra-finish-msg" aria-live="polite"></p>
        </div>
      </section>
    </main>
    <aside class="rail">
      <div class="rail-start">
        <div id="review-entry"><div class="jl-skel slot-skel slot-skel-sm" aria-hidden="true"></div></div>
        <section class="side-card jl-card jl-card--outline" aria-label="今週">
          <h3 class="section-title">今週</h3>
          <div id="start-stats"><p class="hint">${loggedIn ? "読み込んでいます。" : "ログインすると、今週の記録が見えます。"}</p></div>
        </section>
        <section class="side-card jl-card jl-card--outline" aria-label="使い方">
          <h3 class="section-title">使い方</h3>
          <p class="hint">①聞く、②聞いて言うで今日は完了です。③と確かめるは加点です。</p>
          <button type="button" class="jl-btn jl-btn--secondary" id="start-howto">使い方を見る</button>
        </section>
      </div>
      <div class="rail-result">
        <div class="extra-entry-slot" data-extra-slot="side"></div>
        <div id="voice-again-slot"></div>
        <div id="result-old"></div>
        <section class="side-card jl-card jl-card--outline" aria-label="今日のメモ">
          <h3 class="section-title">今日のメモ</h3>
          <label class="field-label" for="notes">かかった時間、止まったところ</label>
          <input type="text" class="jl-input" id="notes" value="${esc(p.notes)}"
            placeholder="例：かかった時間、止まったところ" ${dis}>
        </section>
      </div>
    </aside>
    </div>
  </div>`;

  renderQuestions();
  renderUncertain();
  renderQuickChips();
  showMemoFloat();
  bindEpisodeEvents();
  setupPlayer(ep);
  bindChunkCard(); // 区間が決まってから合図行を描き直す
  renderShadowTargets();
  goRound("start");
  renderExtraEntry();
  if (pendingExtraIndex !== null) {
    const i = pendingExtraIndex; pendingExtraIndex = null;
    if (pickExtraSegments(ep)[i]) enterExtra(i);
  }
  if (current.checked) markAnswers(false);
  applyQuietMode();
  loadReviewEntry();
  loadStatsEntry();
}

// ---- 記録：連続日数・1回目の自己評価の線・録音の一覧 ----
function ratingChartHtml(ratings, label = "1回目の理解", emptyText, kind = "listen") {
  if (!ratings.length)
    return `<p class="stats-sub">${emptyText || "1回目の自己評価を付けると、ここに線が出ます。"}</p>`;
  const W = 248, H = 84, pad = 8;
  const x = (i) => ratings.length === 1 ? W / 2
    : pad + (i * (W - pad * 2)) / (ratings.length - 1);
  const y = (pct) => H - pad - (Math.max(0, Math.min(100, pct)) / 100) * (H - pad * 2);
  const pts = ratings.map((r, i) => `${x(i).toFixed(1)},${y(r.pct).toFixed(1)}`).join(" ");
  const last = ratings[ratings.length - 1];
  return `<svg class="stats-chart jl-chart" viewBox="0 0 ${W} ${H}" role="img"
      aria-label="${label}。最新は第${last.issueNo}回で${last.pct}%です">
    <line x1="${pad}" y1="${y(50)}" x2="${W - pad}" y2="${y(50)}" class="jl-chart-grid"/>
    ${ratings.length > 1 ? `<polyline points="${pts}" class="jl-chart-${kind}"/>` : ""}
    ${ratings.map((r, i) => `<circle cx="${x(i).toFixed(1)}" cy="${y(r.pct).toFixed(1)}" r="3.5" class="jl-chart-dot-${kind}${kind === "output" && r.mode === "type" ? " jl-chart-dot--type" : kind === "output" && r.mode === "mixed" ? " jl-chart-dot--mixed" : ""}"><title>第${r.issueNo}回 ${r.pct}%${kind === "output" && (r.mode === "type" || r.mode === "mixed") ? "・書いて" : ""}</title></circle>`).join("")}
  </svg>
  <p class="stats-sub">${label}・最新 第${last.issueNo}回 ${last.pct}%</p>
  ${kind === "output" && ratings.some((r) => r.mode === "type" || r.mode === "mixed")
    ? `<p class="stats-sub">白い点は書いた日です。</p>` : ""}`;
}

// 最近5回の聞き取り（実線）とアウトプット（破線）を同じ図に重ねる。
function twoSeriesChartHtml(listenRows, outputRows) {
  const dates = [...new Set([...(listenRows || []), ...(outputRows || [])]
    .map((r) => r.date))].sort().slice(-5);
  if (!dates.length)
    return `<p class="stats-sub">練習すると、ここに聞き取りとアウトプットの線が出ます。</p>`;
  const W = 560, H = 180, pad = 28;
  const x = (i) => dates.length === 1 ? W / 2
    : pad + (i * (W - pad * 2)) / (dates.length - 1);
  const y = (v) => H - pad - (Math.max(0, Math.min(100, v)) / 100) * (H - pad * 2);
  const series = (rows, kind) => {
    const byDate = new Map((rows || []).map((r) => [r.date, r]));
    const pts = dates.map((d, i) => byDate.has(d)
      ? { x: x(i), y: y(byDate.get(d).score), row: byDate.get(d) } : null)
      .filter(Boolean);
    if (!pts.length) return "";
    return `${pts.length > 1 ? `<polyline points="${pts.map((q) => `${q.x.toFixed(1)},${q.y.toFixed(1)}`).join(" ")}" class="jl-chart-${kind}"/>` : ""}
      ${pts.map((q) => `<circle cx="${q.x.toFixed(1)}" cy="${q.y.toFixed(1)}" r="4" class="jl-chart-dot-${kind}${kind === "output" && q.row.mode === "type" ? " jl-chart-dot--type" : kind === "output" && q.row.mode === "mixed" ? " jl-chart-dot--mixed" : ""}"><title>第${q.row.issueNo}回 ${q.row.score}点${kind === "output" && (q.row.mode === "type" || q.row.mode === "mixed") ? "・書いて" : ""}</title></circle>`).join("")}`;
  };
  return `<svg class="stats-chart jl-chart two-series" viewBox="0 0 ${W} ${H}" role="img"
      aria-label="最近${dates.length}回の聞き取りとアウトプット">
    <line x1="${pad}" y1="${y(50)}" x2="${W - pad}" y2="${y(50)}" class="jl-chart-grid"/>
    ${series(listenRows, "listen")}${series(outputRows, "output")}
  </svg>
  <p class="chart-legend"><span class="legend-listen">— 聞き取り</span>
    <span class="legend-output">- - アウトプット</span></p>
  ${(outputRows || []).some((r) => r.mode === "type" || r.mode === "mixed")
    ? `<p class="stats-sub">白い点は書いた日です。</p>` : ""}`;
}
function scoreCardsHtml(data, date) {
  const pick = (rows) => {
    const list = [...(rows || [])].sort((a, b) => a.date.localeCompare(b.date));
    const i = list.findIndex((r) => r.date === date);
    return { now: i >= 0 ? list[i] : list[list.length - 1],
      prev: i > 0 ? list[i - 1] : null };
  };
  const card = (label, rows, kind) => {
    const { now, prev } = pick(rows);
    return `<section class="score-card jl-card jl-card--outline" aria-label="${label}">
      <p class="jl-score"><span class="jl-score-num">${now ? now.score : "—"}</span>
      <span class="jl-score-label">${label}</span></p>
      <p class="hint">${now ? `第${now.issueNo}回` : "まだありません"}${prev ? `・前回は${prev.score}点でした` : ""}</p>
    </section>`;
  };
  const outputRow = pick(data.outputScores).now;
  return `<div class="score-cards">
    ${card("聞き取り", data.listenScores, "listen")}
    ${card("アウトプット", data.outputScores, "output")}
  </div>${outputDetailHtml(outputRow)}`;
}

// AIチェックの間違い：種類ごとの数と最近のもの（記録カード用）
function correctionCountsHtml(byType) {
  const entries = Object.entries(byType || {})
    .sort((a, b) => b[1] - a[1]);
  if (!entries.length) return "";
  return `<p class="corr-counts">${entries.map(([type, n]) => {
    const [jp, zh] = AI_ERROR_LABELS[type] || AI_ERROR_LABELS.other;
    return `<span class="corr-chip jl-tag">${jp}・<span lang="zh">${zh}</span> ${n}回</span>`;
  }).join("")}</p>`;
}
function correctionsStatsHtml(c) {
  if (!c || !c.total) return "";
  const recent = (c.corrections || []).slice(0, 3).map((x) => `
    <div class="corr-recent">
      <p class="jp corr-orig">${esc(x.errorOriginal || x.originalText)}</p>
      ${x.correctedText ? `<p class="jp corr-fix">→ ${esc(x.correctedText)}</p>` : ""}
    </div>`).join("");
  return `<h3 class="stats-rec-title">AIチェックの間違い（合計${c.total}件）</h3>
    ${correctionCountsHtml(c.byType)}${recent}
    <p class="stats-sub">全部は「記録」の言葉で見られます。</p>`;
}

async function loadStatsEntry() {
  const slot = document.getElementById("stats-entry");
  if (!loggedIn) return;
  if (!slot && !document.getElementById("result-scores")) return;
  let data;
  try { data = await api(`/api/stats?today=${todayStr()}`); }
  catch { if (slot) slot.innerHTML = ""; return; }
  if (slot && !slot.isConnected) return;
  const st = data.streak || {};
  const chip = document.getElementById("streak-chip");
  if (chip) {
    chip.hidden = false;
    chip.innerHTML = `<b>${st.current || 0}日</b><span>${st.todayDone ? "今日も済み" : "続いています"}</span>`;
    chip.classList.toggle("today-done", Boolean(st.todayDone));
  }
  const startStats = document.getElementById("start-stats");
  if (startStats) startStats.innerHTML = `<ul class="start-stats-list">
    <li><span>続いている日</span><b>${st.current || 0}日</b></li>
    <li><span>完了した日</span><b>${st.totalDays || 0}日</b></li>
    <li><span>今週の自由練習</span><b>${data.freeThisWeek || 0}回</b></li></ul>`;
  const done = current && deriveStatus(current.progress) === "done";
  if (slot) slot.hidden = !done;
  const resultScores = document.getElementById("result-scores");
  if (resultScores && current)
    resultScores.innerHTML = scoreCardsHtml(data, current.episode.date);
  const voiceSlot = document.getElementById("voice-again-slot");
  if (voiceSlot) {
    voiceSlot.innerHTML = voiceAgainHtml(data.outputScores);
    bindVoiceAgain(voiceSlot);
  }
  const resultCurves = document.getElementById("result-curves");
  if (resultCurves)
    resultCurves.innerHTML = `<h3 class="section-title">最近5回</h3>` +
      twoSeriesChartHtml(data.listenScores, data.outputScores);
  renderRoundChrome();
  const findScore = (rows) =>
    (rows || []).find((r) => r.date === current?.episode?.date);
  const todayListen = findScore(data.listenScores);
  const todayOutput = findScore(data.outputScores);
  const dayEl = document.getElementById("day-score");
  if (dayEl && done && (todayListen || todayOutput))
    dayEl.textContent = [
      todayListen ? `聞き取りは${todayListen.score}点です。` : "",
      todayOutput ? `アウトプットは${todayOutput.score}点です。` : "",
    ].join("");
  if (!done || !slot) { if (slot) slot.innerHTML = ""; return; }
  slot.innerHTML = `<section class="stats-card jl-card jl-card--outline" aria-label="記録">
    <p class="stats-head"><b>${st.current || 0}日</b><span>続いています${st.todayDone ? "（今日も済みました）" : ""}</span></p>
    <p class="stats-sub">一番長くて${st.longest || 0}日・合計${st.totalDays || 0}日</p>
    <p class="stats-sub">今週の自由練習 ${data.freeThisWeek || 0}回</p>
    ${ratingChartHtml((data.listenScores || []).map((r) => ({ ...r, pct: r.score })),
      "聞き取り", "1回目の自己評価か問題を確かめると、ここに聞き取りの線が出ます。")}
    ${ratingChartHtml((data.outputScores || []).map((r) => ({ ...r, pct: r.score })),
      "アウトプット", "声に出すと、ここにアウトプットの線が出ます。", "output")}
    <p class="stats-sub" lang="zh">聞き取り = 第1遍自评 50% + 结构题 50%；アウトプット = 整段复述 30% + 分段复述 20% + 跟读 15% + 句型口头回答 15% + AI 批改 20%（回答与 AI 每错一处扣 20 分；缺的部分不计、按剩余权重折算）。</p>
    ${data.skipCount ? `<p class="stats-sub">声に出すのをスキップした回：${data.skipCount}回</p>` : ""}
    ${correctionsStatsHtml(data.corrections)}
    ${(data.recordings || []).length ? `<details class="stats-rec-fold"><summary>録音を聞き比べる（${data.recordings.length}件）</summary>
      ${[...data.recordings].reverse().map((r) => `<div class="stats-rec">
        <p class="stats-rec-meta">${r.issueNo ? `第${r.issueNo}回・` : ""}${fmtDate(r.date)}${r.durationSec ? `・${fmtClock(r.durationSec)}` : ""}</p>
        <audio controls preload="none" src="/api/recordings/${r.date}"></audio>
      </div>`).join("")}
      <p class="stats-sub">古い録音と新しい録音を続けて聞くと、違いが分かります。</p></details>` : ""}
  </section>`;
}

// ---- AIチェック：自由に言った/書いた文を添削してもらい、間違いを記録する ----
function aiCheckHtml(id) {
  return `<div class="ai-check" id="${id}">
    <button type="button" class="jl-btn jl-btn--secondary ai-check-btn">AIにチェックしてもらう</button>
    <div class="ai-check-result" aria-live="polite" hidden></div>
  </div>`;
}
function aiCheckResultHtml(r, kind) {
  const used = kind === "answer"
    ? `<p class="ai-check-used ${r.usedFrame ? "ok" : "ng"}">${frameUsedLabel(r.usedFrame)}</p>`
    : "";
  const head = r.verdict === "ok"
    ? `<p class="ai-check-verdict ok">✓ 問題ありません</p>`
    : r.verdict === "minor"
      ? `<p class="ai-check-verdict minor">△ 小さい間違いがあります</p>`
      : `<p class="ai-check-verdict wrong">✗ 直すところがあります</p>`;
  const errors = (r.errors || []).map((e) => {
    const [jp, zh] = AI_ERROR_LABELS[e.type] || AI_ERROR_LABELS.other;
    return `<li><span class="ai-err-type jl-tag">${jp}・<span lang="zh">${zh}</span></span>
      ${e.original ? `<span class="jp ai-err-orig">${esc(e.original)}</span>` : ""}
      ${e.corrected ? `<span class="ai-err-arrow">→</span><span class="jp ai-err-fix">${esc(e.corrected)}</span>` : ""}
      ${e.explanation ? `<p class="ai-err-why" lang="zh">${esc(e.explanation)}</p>` : ""}</li>`;
  }).join("");
  return `${head}
    ${used}
    ${errors ? `<ul class="ai-err-list">${errors}</ul>` : ""}
    ${r.corrected ? `<p class="frame-label">直した文</p><p class="frame-orig jp">${esc(r.corrected)}</p>` : ""}
    ${r.comment ? `<p class="ai-check-comment" lang="zh">${esc(r.comment)}</p>` : ""}
    ${r.saved ? `<p class="hint">間違い${r.saved}件を記録しました。記録カードと「記録」の言葉で見られます。</p>` : ""}`;
}
// getPayload: () => ({date,kind,text,task,frameText}) か {hint:"先に…"} を返す
function bindAiCheck(id, getPayload) {
  const box = document.getElementById(id);
  if (!box) return;
  const btn = box.querySelector(".ai-check-btn");
  const out = box.querySelector(".ai-check-result");
  btn.onclick = async () => {
    if (!loggedIn) {
      out.hidden = false;
      out.innerHTML = `<p class="hint">ログインするとAIにチェックしてもらえます。<button type="button" class="jl-btn jl-btn--ghost" data-go-login>ログイン</button></p>`;
      bindEmptyActions(null);
      return;
    }
    const payload = getPayload();
    if (!payload || payload.hint) {
      out.hidden = false;
      out.innerHTML = `<p class="hint">${esc(payload?.hint || "先に文を書いてください。")}</p>`;
      return;
    }
    btn.disabled = true;
    const label = btn.textContent;
    btn.textContent = "AIがチェックしています…";
    out.hidden = false;
    out.innerHTML = `<p class="hint">AIがチェックしています。少し待ってください。</p>`;
    try {
      if (!aiCurrentModel()) await aiLoadModels();
      const req = buildCheckRequest({ ...payload, model: aiCurrentModel() });
      if (!req) throw new Error("先に文を書いてください。");
      const result = await api("/api/ai/check", {
        method: "POST", body: JSON.stringify(req) });
      out.innerHTML = aiCheckResultHtml(result, payload.kind);
      loadStatsEntry(); // 記録カードの間違い統計を更新する
    } catch (err) {
      out.innerHTML = `<p class="hint">チェックできませんでした：${esc(err.message)}</p>`;
    } finally {
      btn.disabled = false;
      btn.textContent = label;
    }
  };
}
// 下書き層（issue #27）：全ての入力は打つたびにこの端末へ自動保存する。
// 旧 freeDraftSave（jld-free-*）を拡張したもので、旧形式も読める。
// 聞き直し・段の切替・声/書く切替・更新・画面切替では消えない。
function freeDraftKey(date, kind, i) { return `jld-free-${date}-${kind}-${i}`; }
function draftLoad(date, kind, i) {
  try {
    const raw = localStorage.getItem(draftKeyOf(date, kind, i));
    if (raw !== null) return parseDraft(raw);
    return parseDraft(localStorage.getItem(freeDraftKey(date, kind, i)));
  } catch { return { text: "", at: null }; }
}
function draftSave(date, kind, i, value) {
  const at = Date.now();
  try {
    localStorage.setItem(draftKeyOf(date, kind, i),
      JSON.stringify({ text: String(value ?? ""), at }));
  } catch {}
  return at;
}
function draftClear(date, kind, i) {
  try {
    localStorage.removeItem(draftKeyOf(date, kind, i));
    localStorage.removeItem(freeDraftKey(date, kind, i));
  } catch {}
}
function freeDraftLoad(date, kind, i) { return draftLoad(date, kind, i).text; }
function freeDraftSave(date, kind, i, value) { return draftSave(date, kind, i, value); }
function draftSavedHtml(date, kind, i) {
  const d = draftLoad(date, kind, i);
  return `<span class="draft-saved" data-draft-saved="${kind}-${i}" aria-live="polite">${d.text ? esc(draftSavedText(d.at) || "下書きがあります") : ""}</span>`;
}
function showDraftSaved(kind, i, at) {
  document.querySelectorAll(`[data-draft-saved="${kind}-${i}"]`)
    .forEach((el) => { el.textContent = draftSavedText(at); });
}
// 入力欄に下書き保存を付ける。既存の oninput は呼び出し側で合成する。
function bindDraft(el, date, kind, i) {
  if (!el) return;
  el.addEventListener("input", () => {
    const at = draftSave(date, kind, i, el.value);
    showDraftSaved(kind, i, at);
  });
}

function renderQuestions() {
  const ep = current.episode;
  const p = current.progress;
  document.getElementById("questions").innerHTML = ep.questions.map((q, qi) => `
    <div class="q" data-qi="${qi}">
      <div class="q-head"><span class="q-no">Q${qi + 1}</span>
        <p class="q-text jp">${esc(q.question)}</p></div>
      <div class="opts">
      ${q.options.map((opt, oi) => `
        <label class="opt" data-oi="${oi}">
          <input type="radio" name="q${qi}" value="${oi}" ${p.answers[qi] === oi ? "checked" : ""}>
          <span class="key">${"ABCDE"[oi] || oi + 1}</span>
          <span class="jp">${esc(opt)}</span>
        </label>`).join("")}
      </div>
      <p class="explain" lang="zh" hidden>${esc(q.explanation || "")}</p>
    </div>`).join("");
}

function markAnswers(save = true) {
  const ep = current.episode;
  let score = 0;
  ep.questions.forEach((q, qi) => {
    const picked = current.progress.answers[qi];
    if (picked === q.answer) score += 1;
    const box = document.querySelector(`.q[data-qi="${qi}"]`);
    if (!box) return;
    box.querySelectorAll(".opt").forEach((el) => {
      const oi = Number(el.dataset.oi);
      el.classList.toggle("right", oi === q.answer);
      el.classList.toggle("wrong", oi === picked && picked !== q.answer);
    });
    const ex = box.querySelector(".explain");
    if (ex) { ex.hidden = false; ex.classList.add("show"); }
  });
  current.progress.score = score;
  current.checked = true;
  const scoreEl = document.getElementById("score");
  if (scoreEl) scoreEl.textContent = `${score} / ${ep.questions.length}`;
  if (save) scheduleSave();
}

// 边听边记的时间戳按钮：押すとその場所から再生（スクリプトの tstamp と同じ仕組み）。
// 表示は区間の中なら区間のはじめからの時間、外なら動画全体の時間。
function wordStampHtml(w) {
  if (typeof w.atSec !== "number") return "";
  const inSeg = w.atSec >= segStart && w.atSec <= segEnd;
  const label = fmtClock(inSeg ? w.atSec - segStart : w.atSec);
  const next = inSeg ? Math.min(segEnd, w.atSec + 8) : w.atSec + 8;
  return `<button type="button" class="tstamp word-stamp" data-t="${w.atSec}"
    data-next="${next}" aria-label="${label}のところから聞く" title="この場所から聞く">▶ ${label}</button>`;
}

// 言葉の編集保存（ステップ5とメモ窓で共用）。言葉自体が変わったら解説は待讲解に戻す。
async function saveWordEdit(id, heardText, context) {
  const saved = await api(`/api/uncertain-words/${id}`, {
    method: "PATCH", body: JSON.stringify({ heardText, context }),
  });
  const w = current?.uncertainWords.find((x) => x.id === id);
  if (w) {
    const changed = w.heardText !== saved.heardText;
    Object.assign(w, { heardText: saved.heardText, context: saved.context,
      atSec: saved.atSec });
    if (changed) Object.assign(w, { status: "待讲解", reading: "",
      meaning: "", difference: "", example: "" });
  }
  renderUncertain();
  renderQuickChips();
}

// 第5步カードキュー：メモした言葉を1つずつ処理する（聞く→テキスト→AI→次へ）。
let queueIdx = 0;
let queueShowText = false;
const queueCtxCache = new Map(); // wordId -> {lines, ownerOnly}
function renderUncertain() {
  const list = document.getElementById("uncertain-list");
  if (!list || !current) return;
  const words = current.uncertainWords.filter((w) => !pendingWordDeletes.has(w.id));
  if (!words.length) {
    list.innerHTML = `<div class="empty-inline jl-card jl-card--sm"><span>メモした言葉はまだありません。聞きながらメモ窓に書くと、ここで1つずつ確かめられます。</span></div>`;
    return;
  }
  if (queueIdx > words.length) queueIdx = words.length;
  if (queueIdx >= words.length) {
    list.innerHTML = `
    <div class="queue-card queue-done">
      <p class="queue-progress">${words.length} / ${words.length}</p>
      <div class="queue-bar"><i style="width:100%"></i></div>
      <p class="queue-done-text">全部終わりました。</p>
      <button type="button" class="jl-btn jl-btn--secondary" id="queue-restart">最初からもう一度</button>
    </div>`;
    list.querySelector("#queue-restart").onclick = () => {
      queueIdx = 0; queueShowText = false; renderUncertain();
    };
    return;
  }
  const w = words[queueIdx];
  const ctx = queueCtxCache.get(w.id);
  list.innerHTML = `
  <div class="queue-card jl-card jl-card--outline" data-word-id="${w.id}">
    <div class="queue-top">
      <span class="queue-progress">${queueIdx + 1} / ${words.length}</span>
      <span class="state">${esc(WORD_STATUS_LABEL[w.status] || w.status)}</span>
    </div>
    <div class="queue-bar"><i style="width:${Math.round(queueIdx / words.length * 100)}%"></i></div>
    <div class="queue-word jp">${esc(w.heardText)}</div>
    ${w.context ? `<div class="ctx">${esc(w.context)}</div>` : ""}
    <div class="queue-listen">
      ${typeof w.atSec === "number"
        ? `<span class="queue-listen-label">まず聞いてください</span>${wordStampHtml(w)}`
        : `<span class="queue-listen-label">位置のメモがありません</span>`}
    </div>
    ${queueShowText ? `<div class="queue-text" aria-live="polite">
      ${ctx === undefined ? `<p class="hint">読み込んでいます…</p>`
        : ctx.ownerOnly ? `<p class="hint">テキストは站長のメールアドレスでログインしたときだけ見えます。</p>`
        : ctx.lines.length ? ctx.lines.map((l) =>
            `<p class="queue-line jp${l.current ? " current" : ""}">${esc(l.text)}</p>`).join("")
        : `<p class="hint">この場所のテキストが見つかりませんでした。</p>`}
    </div>` : ""}
    ${w.status === "已讲解" && (w.reading || w.meaning) ? `
    <dl>
      ${w.reading ? `<dt>読み方</dt><dd class="jp">${esc(w.reading)}</dd>` : ""}
      ${w.meaning ? `<dt>意味</dt><dd lang="zh">${esc(w.meaning)}</dd>` : ""}
      ${w.difference ? `<dt>違い</dt><dd lang="zh">${esc(w.difference)}</dd>` : ""}
      ${w.example ? `<dt>自分の文</dt><dd class="jp">${esc(w.example)}</dd>` : ""}
    </dl>` : ""}
    ${loggedIn ? `
    <div class="queue-actions">
      <button type="button" class="jl-btn jl-btn--secondary" id="queue-text-btn">${queueShowText ? "テキストを隠す" : "テキストを見る"}</button>
      <button type="button" class="jl-btn jl-btn--secondary" id="queue-ai">AIに聞く</button>
      <button type="button" class="word-act" id="queue-edit">直す</button>
      <button type="button" class="delete-word" id="queue-del">消す</button>
    </div>
    <form class="word-edit-form" id="queue-edit-form" hidden>
      <input type="text" class="jl-input jp" name="heard" value="${esc(w.heardText)}" aria-label="言葉" required>
      <input type="text" class="jl-input" name="context" value="${esc(w.context || "")}" placeholder="前後の文（書かなくても大丈夫です）" aria-label="前後の文">
      <div class="word-actions">
        <button type="submit" class="jl-btn jl-btn--secondary">保存する</button>
        <button type="button" class="word-act" id="queue-edit-cancel">やめる</button>
      </div>
      <p class="word-error" hidden></p>
    </form>
    <div class="queue-nav">
      <button type="button" class="jl-btn jl-btn--secondary" id="queue-prev" ${queueIdx === 0 ? "disabled" : ""}>前へ</button>
      <button type="button" class="jl-btn jl-btn--secondary" id="queue-skip">あとで</button>
      <button type="button" class="jl-btn jl-btn--primary" id="queue-done">分かりました・次へ</button>
    </div>` : `<p class="hint">ログインすると処理できます。</p>`}
  </div>`;
  const next = () => { queueIdx += 1; queueShowText = false; renderUncertain(); };
  const prevBtn = list.querySelector("#queue-prev");
  if (prevBtn) prevBtn.onclick = () => {
    queueIdx = Math.max(0, queueIdx - 1); queueShowText = false; renderUncertain();
  };
  const skipBtn = list.querySelector("#queue-skip");
  if (skipBtn) skipBtn.onclick = next;
  const doneBtn = list.querySelector("#queue-done");
  if (doneBtn) doneBtn.onclick = async () => {
    try {
      await api(`/api/uncertain-words/${w.id}`, {
        method: "PATCH", body: JSON.stringify({ status: "已讲解" }),
      });
      w.status = "已讲解";
      renderQuickChips();
    } catch (err) {
      showToast(`保存できませんでした：${err.message}`);
      return;
    }
    next();
  };
  const textBtn = list.querySelector("#queue-text-btn");
  if (textBtn) textBtn.onclick = async () => {
    queueShowText = !queueShowText;
    if (queueShowText && !queueCtxCache.has(w.id)) {
      renderUncertain();
      try {
        queueCtxCache.set(w.id, await api(`/api/uncertain-words/${w.id}/context`));
      } catch {
        queueCtxCache.set(w.id, { lines: [], ownerOnly: false });
      }
    }
    renderUncertain();
  };
  const aiBtn = list.querySelector("#queue-ai");
  if (aiBtn) aiBtn.onclick = () => askAiAboutWord(w);
  const delBtn = list.querySelector("#queue-del");
  if (delBtn) delBtn.onclick = () => deleteWordWithUndo(delBtn, w.id,
    () => { renderUncertain(); renderQuickChips(); });
  const editBtn = list.querySelector("#queue-edit");
  const form = list.querySelector("#queue-edit-form");
  if (editBtn && form) {
    editBtn.onclick = () => {
      form.hidden = !form.hidden;
      if (!form.hidden) form.heard.focus();
    };
    form.querySelector("#queue-edit-cancel").onclick = () => { form.hidden = true; };
    form.onsubmit = async (event) => {
      event.preventDefault();
      const errEl = form.querySelector(".word-error");
      try {
        queueCtxCache.delete(w.id);
        await saveWordEdit(w.id, form.heard.value.trim(), form.context.value.trim());
        showToast("直しました");
      } catch (err) {
        errEl.textContent = `直せませんでした：${err.message}`;
        errEl.hidden = false;
      }
    };
  }
}

// ---- 边听边记：浮动メモ窓（macOS便签式、練習ページ常駐） ----
// 入力を始めた瞬間の再生位置を凍結し、再生を止める（打字が間に合わないため）。
// Enterで保存できたら再開、Escで取消しても再開。止める前に再生していなければ再開しない。
// 記した言葉はステップ5の同じ一覧に出る。
async function addQuickWord(heardText, atSec) {
  const text = String(heardText || "").trim().slice(0, 500);
  if (!text || !current?.episode) return false;
  if (!loggedIn) {
    showToast("ログインすると保存できます", {
      actionLabel: "ログイン", onAction: () => { location.href = "/api/login"; },
    });
    return false;
  }
  try {
    const res = await api("/api/uncertain-words", {
      method: "POST",
      body: JSON.stringify({ date: current.episode.date, heardText: text,
        context: "", atSec }),
    });
    const existing = current.uncertainWords.find((w) => w.id === res.id);
    if (existing) {
      if (existing.atSec === null || existing.atSec === undefined)
        existing.atSec = res.atSec ?? atSec;
      showToast("すでにメモにあります");
    } else {
      current.uncertainWords.push({
        id: res.id, date: current.episode.date, heardText: text, context: "",
        atSec: res.atSec ?? atSec, status: "待讲解",
        reading: "", meaning: "", difference: "", example: "",
      });
      showToast(atSec !== null && atSec !== undefined
        ? `メモしました（${fmtClock(Math.max(0, atSec - segStart))}のところ）`
        : "メモしました");
    }
    renderUncertain();
    renderQuickChips();
    return true;
  } catch (err) {
    showToast(`メモできませんでした：${err.message}`);
    return false;
  }
}

function renderQuickChips() {
  const box = document.getElementById("quick-chips");
  const words = current
    ? current.uncertainWords.filter((w) => !pendingWordDeletes.has(w.id))
    : [];
  // 薬丸と窓の見出しに件数（0件は隠す。レイアウトは固定幅でずれない）
  for (const id of ["memo-head-count", "pb-memo-count"]) {
    const el = document.getElementById(id);
    if (el) { el.textContent = String(words.length); el.hidden = !words.length; }
  }
  const input = document.getElementById("memo-input");
  const loginNote = document.getElementById("memo-login");
  if (input) input.disabled = !loggedIn;
  if (loginNote) loginNote.hidden = loggedIn;
  if (!box) return;
  // 便签内CRUD：点播・AIに聞く・内联編集・撤销付き削除。第5步と同一データ。
  box.innerHTML = words.length
    ? words.map((w) => `
      <div class="memo-item" data-word-id="${w.id}">
        <div class="memo-item-main">
          <span class="memo-item-word jp">${esc(w.heardText)}</span>
          ${wordStampHtml(w)}
          ${loggedIn ? `<span class="memo-item-actions">
            <button type="button" class="memo-act memo-ai" data-id="${w.id}" aria-label="AIに聞く" title="AIに聞く">AI</button>
            <button type="button" class="memo-act memo-edit" data-id="${w.id}" aria-label="直す" title="直す">直す</button>
            <button type="button" class="memo-act memo-del" data-id="${w.id}" aria-label="消す" title="消す">消す</button>
          </span>` : ""}
        </div>
        ${loggedIn ? `<form class="memo-edit-form" hidden>
          <input type="text" class="jl-input jp" name="heard" value="${esc(w.heardText)}" aria-label="言葉" required>
          <button type="submit" class="memo-act memo-edit-save">保存</button>
          <button type="button" class="memo-act memo-edit-cancel">やめる</button>
          <p class="word-error" hidden></p>
        </form>` : ""}
      </div>`).join("")
    : `<p class="memo-empty">まだありません</p>`;
  box.querySelectorAll(".memo-del").forEach((btn) => {
    btn.onclick = () => deleteWordWithUndo(btn, Number(btn.dataset.id),
      () => { renderUncertain(); renderQuickChips(); });
  });
  box.querySelectorAll(".memo-ai").forEach((btn) => {
    btn.onclick = () => {
      const w = current.uncertainWords.find((x) => x.id === Number(btn.dataset.id));
      if (w) askAiAboutWord(w);
    };
  });
  box.querySelectorAll(".memo-edit").forEach((btn) => {
    btn.onclick = () => {
      const form = btn.closest(".memo-item")?.querySelector(".memo-edit-form");
      if (form) {
        const open = form.hidden;
        box.querySelectorAll(".memo-edit-form").forEach((f) => { f.hidden = true; });
        form.hidden = !open;
        if (open) form.heard.focus();
      }
    };
  });
  box.querySelectorAll(".memo-edit-form").forEach((form) => {
    const id = Number(form.closest(".memo-item").dataset.wordId);
    form.querySelector(".memo-edit-cancel").onclick = () => { form.hidden = true; };
    form.onsubmit = async (event) => {
      event.preventDefault();
      const heardText = form.heard.value.trim();
      if (!heardText) return;
      const w = current.uncertainWords.find((x) => x.id === id);
      const errEl = form.querySelector(".word-error");
      try {
        await saveWordEdit(id, heardText, w?.context || "");
        showToast("直しました");
      } catch (err) {
        errEl.textContent = `直せませんでした：${err.message}`;
        errEl.hidden = false;
      }
    };
  });
}

// ---- Memo（issue #23）：デスクトップはプレーヤーの下に停靠するカード、
// 平板・スマホは底部抽屉（遮罩つき）。ドラッグと位置記憶は廃止。
// AIパネル(z60)・右键メニュー(z80)より下(z40)。自動暂停は不変条件19。
let memoCollapsed = memoDefaultCollapsed(
  (() => { try { return localStorage.getItem("jld-memo-collapsed"); } catch { return null; } })(),
  window.matchMedia("(max-width: 1099px)").matches);
let memoFrozenAt = null; // 書き始めた瞬間の再生位置（閉じても下書きと一緒に残す）
let memoEpisodeDate = null; // 回が変わったら下書きと凍結時刻は捨てる

function memoFloatEl() { return document.getElementById("memo-float"); }
function memoIsDrawer() {
  return window.matchMedia("(max-width: 1099px)").matches;
}
// デスクトップ停靠：左欄のプレーヤーカードの真下に置く（高さは動画表示で変わる）。
function syncMemoDock() {
  const el = memoFloatEl();
  if (!el) return;
  if (memoIsDrawer()) { el.style.top = ""; return; }
  const bar = document.getElementById("playerbar");
  if (!bar || bar.hidden) return;
  el.style.top = `${Math.round(bar.getBoundingClientRect().bottom + 16)}px`;
}

function setMemoCollapsed(collapsed, { focus = false, save = true } = {}) {
  const el = memoFloatEl();
  if (!el) return;
  const was = memoCollapsed;
  memoCollapsed = collapsed;
  el.classList.toggle("collapsed", collapsed);
  const scrim = document.getElementById("memo-scrim");
  if (scrim) scrim.hidden = collapsed || el.hidden || !memoIsDrawer();
  document.getElementById("pb-memo-btn")
    ?.setAttribute("aria-expanded", String(!collapsed));
  if (save) {
    try { localStorage.setItem("jld-memo-collapsed", collapsed ? "1" : "0"); } catch {}
  }
  if (collapsed && !was) {
    // 閉じる＝書きかけを取消して再生を戻す（下書きと凍結時刻は残す）
    memoFinishTyping("cancel");
    if (focus) document.getElementById("pb-memo-btn")
      ?.focus({ preventScroll: true });
  }
  syncMemoDock();
  if (!collapsed && focus)
    document.getElementById("memo-input")?.focus({ preventScroll: true });
}

function showMemoFloat() {
  const el = memoFloatEl();
  if (!el) return;
  if (memoEpisodeDate !== current?.episode?.date) {
    memoEpisodeDate = current?.episode?.date || null;
    memoFrozenAt = null;
    queueIdx = 0; queueShowText = false; queueCtxCache.clear();
    const input = document.getElementById("memo-input");
    // issue #27：回が変わっても、その回の下書きは戻す（消さない）
    if (input) input.value = memoEpisodeDate
      ? draftLoad(memoEpisodeDate, "memo", 0).text : "";
    const atEl = document.getElementById("memo-at");
    if (atEl) atEl.textContent = "";
    const saved = document.getElementById("memo-draft-saved");
    if (saved) saved.textContent = memoEpisodeDate && input?.value
      ? (draftSavedText(draftLoad(memoEpisodeDate, "memo", 0).at) ||
         "下書きがあります") : "";
  }
  el.hidden = false;
  setMemoCollapsed(memoCollapsed, { save: false });
  renderQuickChips();
  syncMemoDock();
}

function hideMemoFloat() {
  const el = memoFloatEl();
  if (!el || el.hidden) return;
  memoFinishTyping("cancel"); // 止めたまま画面を離れない
  el.hidden = true;
  const scrim = document.getElementById("memo-scrim");
  if (scrim) scrim.hidden = true;
}

function initMemoFloat() {
  const el = memoFloatEl();
  if (!el || el.dataset.bound) return;
  el.dataset.bound = "1";
  document.getElementById("memo-min").onclick =
    () => setMemoCollapsed(true, { focus: true });
  const scrim = document.getElementById("memo-scrim");
  if (scrim) scrim.onclick = () => setMemoCollapsed(true, { focus: true });
  const pbMemo = document.getElementById("pb-memo-btn");
  if (pbMemo) pbMemo.onclick = () => {
    showMemoFloat();
    const open = memoCollapsed;
    setMemoCollapsed(!open, { focus: open });
    pbMemo.setAttribute("aria-expanded", String(open));
  };
  document.getElementById("memo-login-btn").onclick =
    () => { location.href = "/api/login"; };
  // Esc：入力欄で文字があれば取消（下のフォーム側）、なければ抽屉を閉じる
  el.addEventListener("keydown", (e) => {
    if (e.key !== "Escape" || e.isComposing || e.keyCode === 229) return;
    const input = document.getElementById("memo-input");
    if (document.activeElement === input && input.value) return; // フォーム側で取消
    e.preventDefault();
    setMemoCollapsed(true, { focus: true });
  });
  window.addEventListener("resize", syncMemoDock);
  bindMemoForm();
}

function bindMemoForm() {
  const form = document.getElementById("memo-form");
  const input = document.getElementById("memo-input");
  const atEl = document.getElementById("memo-at");
  const clearFrozen = () => {
    memoFrozenAt = null;
    if (atEl) atEl.textContent = "";
  };
  const showFrozen = () => {
    if (atEl) atEl.textContent = memoFrozenAt === null ? ""
      : fmtClock(Math.max(0, memoFrozenAt - segStart));
  };
  // 書き始めたら時刻を凍結して止める（開いただけ・フォーカスだけでは止めない）。
  input.addEventListener("input", () => {
    if (current?.episode) {
      const at = draftSave(current.episode.date, "memo", 0, input.value);
      const saved = document.getElementById("memo-draft-saved");
      if (saved) saved.textContent = input.value ? draftSavedText(at) : "";
    }
    if (!input.value) return;
    if (memoFrozenAt === null && current?.episode)
      memoFrozenAt = captureAtSec(pbNow(), segStart, segEnd);
    showFrozen();
    memoPauseForTyping();
  });
  input.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || event.isComposing || event.keyCode === 229) return;
    if (!input.value) return; // 空なら窓側で閉じる
    event.preventDefault();
    // issue #27：Escで閉じても下書きは残る。消すのは「消す」ボタンだけ。
    clearFrozen();
    memoFinishTyping("cancel");
    setMemoCollapsed(true, { focus: true });
  });
  input.addEventListener("blur", (event) => {
    // 窓の中・再生ボタン等へ移るときは先に再開しない（クリックで二重に止まる）。
    if (event.relatedTarget?.closest?.(
      "#memo-float, #pb-play, .tstamp")) return;
    // 空のまま離れたら取消扱い（止めたままにしない）。文字があれば止めたまま。
    if (!input.value.trim()) { clearFrozen(); memoFinishTyping("cancel"); }
  });
  form.onsubmit = async (event) => {
    event.preventDefault();
    if (!input.value.trim()) { // 空Enterは取消：再開して終わる
      clearFrozen();
      memoFinishTyping("cancel");
      return;
    }
    const atSec = memoFrozenAt ?? (current?.episode
      ? captureAtSec(pbNow(), segStart, segEnd) : null);
    if (await addQuickWord(input.value, atSec)) {
      input.value = "";
      if (current?.episode) draftClear(current.episode.date, "memo", 0);
      const saved = document.getElementById("memo-draft-saved");
      if (saved) saved.textContent = "";
      clearFrozen();
      memoFinishTyping("done"); // 止める前に再生していたら再開
      // 抽屉は保存したら閉じて画面を空ける。デスクトップは停靠カードのまま。
      if (memoIsDrawer())
        setMemoCollapsed(true, { focus: true });
      else input.focus({ preventScroll: true }); // 続けて次の言葉をメモできる
    } else {
      memoFinishTyping("fail"); // 保存失敗：止めたまま再試行できる
    }
  };
}
initMemoFloat();
document.getElementById("memo-clear-btn")?.addEventListener("click", () => {
  const input = document.getElementById("memo-input");
  if (!input || !input.value) return;
  const before = input.value;
  input.value = "";
  if (current?.episode) draftClear(current.episode.date, "memo", 0);
  const saved = document.getElementById("memo-draft-saved");
  if (saved) saved.textContent = "";
  showToast("メモの下書きを消しました", {
    actionLabel: "元に戻す",
    onAction: () => {
      input.value = before;
      if (current?.episode)
        draftSave(current.episode.date, "memo", 0, before);
      input.focus({ preventScroll: true });
    },
  });
});

async function askAiAboutWord(w) {
  const where = typeof w.atSec === "number"
    ? `（区間の${fmtClock(Math.max(0, w.atSec - segStart))}のところで聞きました）` : "";
  const question = `引用：「${w.heardText}」${where}\n` +
    (w.context ? `前後の文：「${w.context}」\n` : "") +
    "この言葉の意味を説明してください。元の文の中でどういう意味か、似た表現との違いも教えてください。私の生活の例文も1つください。";
  await aiOpen();
  if (!loggedIn) return;
  if (aiState.busy) {
    const input = document.getElementById("ai-input");
    input.value = question;
    aiSyncComposer();
    showToast("AIが答えています。終わったら送ってください");
    return;
  }
  aiSend(question);
}

function collectProgress() {
  // 自由練習ではその回の progress を一切変えない。
  if (freeMode) return current.progress;
  const p = current.progress;
  const blinds = ["blind-1", "blind-2", "blind-3"].map((id) => document.getElementById(id));
  if (blinds.every(Boolean)) {
    p.blindDone = blinds.filter((el) => el.checked).length;
  }
  const shadows = [...document.querySelectorAll(".shadow")];
  if (shadows.length) p.shadowing = shadows.map((el) => el.checked);
  // 止まった言葉槽位は廃止（メモ窓に一本化）。既存の missedWordsText はそのまま残す。
  p.status = deriveStatus(p); // 完了は自動判定（手動ボタン廃止）
  const notesEl = document.getElementById("notes");
  if (notesEl) p.notes = notesEl.value;
  return p;
}

function setSaveFeedback(html) {
  const dock = document.getElementById("save-state");
  const inline = document.getElementById("save-feedback");
  if (inline) inline.innerHTML = html;
  if (dock) dock.textContent = inline ? "" : dock.textContent;
}
function scheduleSave() {
  // 自由練習（issue #6）：progress は絶対に書かない。
  if (freeMode) return;
  if (!loggedIn || !current) return;
  collectProgress();
  renderExtraEntry(); // 完了した瞬間に「もう一段」の入口を出す
  const dock = document.getElementById("save-state");
  if (dock) dock.textContent = "保存しています…";
  setSaveFeedback("<span>保存しています…</span>");
  clearTimeout(saveTimer);
  saveTimer = setTimeout(async () => {
    try {
      await api(`/api/progress/${current.episode.date}`, {
        method: "PUT",
        body: JSON.stringify(collectProgress()),
      });
      if (dock) dock.textContent = "保存しました";
      setSaveFeedback("<span>✓ 記録を保存しました</span>");
    } catch (err) {
      if (dock) dock.textContent = "保存できませんでした";
      setSaveFeedback(`<span class="err">保存できませんでした：${esc(err.message)}</span>
        <button type="button" id="save-retry">もう一度試す</button>`);
      const retry = document.getElementById("save-retry");
      if (retry) retry.onclick = scheduleSave;
    }
  }, 600);
}

function replaySegment() {
  clearAB(); // 区間全体を聞き直すときは AB を解除する
  pbSeek(segStart, true);
}

// ---- もう一段（issue #5）----
// 入口は今日の区間が完了したときだけ。加練が無い回には出ない。
function renderExtraEntry() {
  const slots = document.querySelectorAll(".extra-entry-slot");
  if (!slots.length || !current) return;
  if (curExtra !== null) {
    slots.forEach((s) => { s.innerHTML = ""; });
    return;
  }
  if (!extraEntryVisible(current.progress, current.episode)) {
    const has = pickExtraSegments(current.episode).length > 0;
    slots.forEach((slot) => {
      slot.innerHTML = has && slot.dataset.extraSlot === "side"
        ? `<section class="extra-entry extra-locked jl-card jl-card--outline" aria-label="もう一段">
            <p class="extra-entry-head">もう一段</p>
            <p class="hint">①と②が終わると開きます。</p></section>`
        : "";
    });
    return;
  }
  const extras = pickExtraSegments(current.episode);
  const html = `<section class="extra-entry jl-card jl-card--outline" aria-label="もう一段">
      <p class="extra-entry-head">もう少し聞きますか。</p>
      <p class="hint">同じ動画の続きを、短い流れで練習できます。聞き取りとアウトプットの点数には入りません。</p>
      ${extras.map((s, i) => {
        const entry = extraProgressEntry(current.progress.extraProgress, i);
        const dur = fmtClock(Number(s.endSec) - Number(s.startSec));
        return `<button type="button" class="jl-btn jl-btn--primary jl-btn--lg extra-entry-btn" data-extra-i="${i}">
          もう一段 聞く${extras.length > 1 ? ` ${i + 1}` : ""}${s.label ? `：${esc(s.label)}` : ""}（${dur}）${entry.doneAt ? " ✓" : ""}
        </button>`;
      }).join("")}
    </section>`;
  slots.forEach((s) => {
    s.innerHTML = html;
    s.querySelectorAll("[data-extra-i]").forEach((b) => {
      b.onclick = () => enterExtra(Number(b.dataset.extraI));
    });
  });
}
// 区間の切り替えは segStart/segEnd と再生位置だけ。iframe は作り直さない。
// AB・終了判定・メモの時刻は新しい区間を基準にする（at_sec は原動画の秒）。
function switchSegment(extraIndex, { play = false } = {}) {
  const bounds = segmentBounds(current.episode, extraIndex);
  curExtra = bounds.extraIndex;
  segStart = bounds.start; segEnd = bounds.end;
  abA = null; abB = null; freeUntil = null; pbEnded = false;
  chunkActive = null; chunkPausedAt = null; chunkPassed = new Set();
  chunkReplayTarget = null; chunkRowModes = {};
  chunkDone = new Set(currentChunkList().map((c) => c.i));
  const range = document.getElementById("pb-range");
  if (range) { range.max = Math.max(1, segEnd - segStart); range.value = 0; }
  const time = document.getElementById("pb-time");
  if (time) time.textContent = `0:00 / ${fmtClock(segEnd - segStart)}`;
  renderAB();
  bindChunkCard();
  renderChunkSummary();
  renderShadowList();
  renderCheckpointMarkers();
  if (ytPlayer && ytReady) {
    try { ytPlayer.pauseVideo(); ytPlayer.seekTo(segStart, true); } catch {}
    if (play) { try { ytPlayer.playVideo(); } catch {} startPbTimer(); }
  }
  pbUpdate();
}
function enterExtra(i) {
  if (!current || !pickExtraSegments(current.episode)[i]) return;
  collectProgress();
  const seg = pickExtraSegments(current.episode)[i];
  // 区切り復述カードとシャドーイング箱は移して共用する（作り直さない）。
  const chunkCard = document.getElementById("chunk-card");
  const shadowBox = document.getElementById("shadow-box");
  document.getElementById("extra-chunk-slot")?.append(chunkCard);
  document.getElementById("extra-shadow-slot")?.append(shadowBox);
  shadowBox?.classList.add("extra-mode");
  document.querySelectorAll(".panel").forEach((p) => { p.hidden = true; });
  document.body.classList.add("practicing","extra-open");
  setPlayerbarVisible(true);
  const view = document.getElementById("extra-view");
  view.hidden = false;
  document.getElementById("extra-title").textContent =
    seg.label ? `もう一段：${seg.label}` : "もう一段を聞きます";
  document.getElementById("extra-focus").innerHTML =
    focusCardsListHtml(seg.focusCards);
  const entry = extraProgressEntry(current.progress.extraProgress, i);
  document.getElementById("extra-blind-1").checked = entry.blindDone >= 1;
  document.getElementById("extra-blind-2").checked = entry.blindDone >= 2;
  renderExtraFinish();
  switchSegment(i, { play: true });
  showMemoFloat();
  renderExtraEntry();
  // 手机では記録カードの下に来るので、加練の先頭まで運ぶ。
  window.scrollTo({ top: Math.max(0, view.offsetTop - 70), behavior: "smooth" });
}
function exitExtra() {
  if (curExtra === null) return;
  // カードと箱を今日の区間の場所へ戻す。
  const chunkCard = document.getElementById("chunk-card");
  const shadowBox = document.getElementById("shadow-box");
  const speakPanel = document.querySelector('[data-round="speak"]');
  speakPanel?.querySelector("#said-block")?.before(chunkCard);
  const shadowPanel = document.querySelector('[data-round="shadow"]');
  shadowPanel?.querySelector(".round-actions")?.before(shadowBox);
  shadowBox?.classList.remove("extra-mode");
  document.body.classList.remove("extra-open");
  document.getElementById("extra-view").hidden = true;
  document.querySelectorAll(".panel").forEach((p) => { p.hidden = false; });
  switchSegment(null);
  goRound(curRound);
  renderExtraEntry();
}
function renderExtraFinish() {
  const btn = document.getElementById("extra-finish-btn");
  const msg = document.getElementById("extra-finish-msg");
  if (!btn || curExtra === null) return;
  const entry = extraProgressEntry(current.progress.extraProgress, curExtra);
  btn.disabled = entry.blindDone < 2;
  if (msg) msg.textContent = entry.doneAt
    ? "もう一段が終わりました。もう一度聞いてもいいです。"
    : entry.blindDone < 2
      ? "2回聞き終わったら、終わるボタンを押してください。"
      : "真似したら、終わるボタンを押してください。";
}
function bindExtraView() {
  const back = document.getElementById("extra-back-btn");
  if (back) back.onclick = exitExtra;
  ["extra-blind-1", "extra-blind-2"].forEach((id) => {
    const el = document.getElementById(id);
    if (!el) return;
    el.onchange = () => {
      if (curExtra === null) return;
      const blindDone = ["extra-blind-1", "extra-blind-2"]
        .filter((x) => document.getElementById(x).checked).length;
      const entry = { ...extraProgressEntry(current.progress.extraProgress, curExtra),
        blindDone };
      const rest = (current.progress.extraProgress || [])
        .filter((e) => e.i !== curExtra);
      current.progress.extraProgress =
        [...rest, entry].sort((a, b) => a.i - b.i);
      renderExtraFinish();
      renderChunkSummary();
      renderCheckpointMarkers();
      scheduleSave();
    };
  });
  const finish = document.getElementById("extra-finish-btn");
  if (finish) finish.onclick = () => {
    if (curExtra === null) return;
    const entry = { ...extraProgressEntry(current.progress.extraProgress, curExtra),
      doneAt: new Date().toISOString() };
    const rest = (current.progress.extraProgress || [])
      .filter((e) => e.i !== curExtra);
    current.progress.extraProgress = [...rest, entry].sort((a, b) => a.i - b.i);
    renderExtraFinish();
    scheduleSave();
    showToast("✓ もう一段が終わりました");
  };
}



// ---- 自由練習（issue #6）：前の回をいつでももう一度 ----
// 今日の練習のプレーヤーとステップ1の部品（焦点カード・区切り復述・
// シャドーイング箱）を共用する。問題は出さない。その回の progress と
// 点数は変わらない。終わったら回数だけを別に記録する。
async function renderFree(arg) {
  const date = typeof arg === "string" ? arg : arg?.date;
  const initialMode = (typeof arg === "object" && arg?.mode) || "listen";
  const fromPractice = typeof arg === "object" && arg?.from === "practice";
  app.innerHTML = skeletonToday();
  setPlayerbarVisible(false);
  document.body.classList.add("practicing");
  hideMemoFloat();
  let data;
  try {
    data = await loadEpisode(date);
  } catch (err) {
    app.innerHTML = errorState(err, "free-retry");
    bindEmptyActions(() => renderFree(date));
    const back = document.createElement("button");
    back.type = "button";
    back.className = "jl-btn jl-btn--secondary";
    back.textContent = fromPractice ? "練習に戻る" : "これまでの回に戻る";
    back.onclick = () => fromPractice ? showView("practice") : showView("records", "history");
    app.querySelector(".actions")?.append(back);
    return;
  }
  if (!data) {
    app.innerHTML = emptyState("◎", "この回はまだありません",
      "これまでの回から、前の回を選んでください。",
      `<button type="button" class="jl-btn jl-btn--primary" id="free-back-empty">${fromPractice ? "練習に戻る" : "これまでの回に戻る"}</button>`);
    document.getElementById("free-back-empty").onclick =
      () => fromPractice ? showView("practice") : showView("records", "history");
    return;
  }
  loggedIn = data.loggedIn;
  if (data.email) userEmail = data.email;
  renderAuth();
  current = {
    isOwner: Boolean(data.isOwner),
    episode: data.episode,
    progress: data.progress || defaultProgress(),
    uncertainWords: data.uncertainWords || [],
    recording: data.recording || null,
    checked: false,
    shadowRecordings: [],
  };
  // ここから自由練習。progress を書く道は全部閉じる（scheduleSave 等）。
  freeMode = true;
  freeBlind = initialMode === "retell" ? 1 : 0;
  freeChunkList = [];
  curExtra = null;
  curRound = initialMode === "shadow" ? "shadow" : "speak";
  chunkActive = null; chunkPausedAt = null; chunkPassed = new Set();
  chunkReplayTarget = null; chunkRowModes = {}; chunkVoiceDur = {};
  dictationState = {};
  chunkDone = new Set();
  if (freeState?.timer) clearInterval(freeState.timer);
  freeState = { date: data.episode.date, mode: initialMode,
    from: fromPractice ? "practice" : "records",
    startedAt: Date.now(), timer: null };
  const ep = current.episode;
  const watch = `https://www.youtube.com/watch?v=${encodeURIComponent(ep.videoId)}&t=${ep.segmentStartSec}s`;
  app.innerHTML = `
  <div class="wrap view-in free-view">
    <button type="button" class="jl-btn jl-btn--secondary" id="free-back-btn">${fromPractice ? "練習に戻る" : "これまでの回に戻る"}</button>
    <header class="ep-hero free-hero">
      <p class="issue-no">自由練習・第${ep.issueNo}回・${fmtDate(ep.date)}</p>
      <h1 class="ep-title jp">${esc(ep.title)}</h1>
      <p class="ep-meta">${esc(ep.channel)}・区間 ${esc(ep.segmentLabel)}・<a href="${watch}" target="_blank" rel="noopener">YouTubeで開く</a></p>
      <p class="lede lede-sm">前の回をもう一度練習します。問題はありません。この回の記録と点数は変わりません。</p>
      ${loggedIn ? "" : `<p class="why">ログインすると、自由練習の回数が記録されます。</p>`}
    </header>
    <section class="free-controls jl-card jl-card--outline" aria-label="自由練習の記録">
      <div class="free-mode-row">
        <span class="field-label">今日のやり方</span>
        <span class="jl-seg free-mode-seg" role="group" aria-label="自由練習のやり方">
          ${Object.keys(FREE_MODE_LABELS).map((mode) => `
          <button type="button" data-free-mode="${mode}"
            class="${mode === initialMode ? "on" : ""}"
            aria-pressed="${mode === initialMode}">${freeModeLabelFor(mode, outputMode)}</button>`).join("")}
        </span>
      </div>
      <p class="hint" id="free-mode-hint"></p>
      <div class="free-finish-row">
        <span class="free-elapsed">始めてから <b id="free-elapsed">0:00</b></span>
        <button type="button" class="jl-btn jl-btn--primary free-finish-btn">終わって記録する</button>
      </div>
      <p class="hint" id="free-msg" aria-live="polite"></p>
    </section>
    <section class="free-main" aria-label="自由練習">
      <h2 class="section-title">字幕なしで聞きます</h2>
      <p class="lede lede-sm" id="free-lede">下のプレーヤーで聞きます。分からない言葉は過ぎてください。2回目は、区切りごとに一文で言います。</p>
      <p class="hint" id="chunk-summary"></p>
      ${chunkCardHtml()}
      <div class="listen-for">${focusCardsHtml(ep)}</div>
      <ul class="checks">
        <li><label><input type="checkbox" id="free-blind-1" ${initialMode === "retell" ? "checked" : ""}> 1回目を聞き終わりました。止めませんでした</label></li>
        <li><label><input type="checkbox" id="free-blind-2"> 2回目を聞き終わりました。区切りごとに言いました</label></li>
        <li><label><input type="checkbox" id="free-blind-3"> 3回目を聞き終わりました。止まったところだけ聞き直しました</label></li>
      </ul>
      ${shadowBoxHtml(ep)}
      <div class="free-finish-row free-finish-bottom">
        <button type="button" class="jl-btn jl-btn--secondary" id="free-back-btn-2">${fromPractice ? "練習に戻る" : "これまでの回に戻る"}</button>
        <button type="button" class="jl-btn jl-btn--primary free-finish-btn">終わって記録する</button>
      </div>
    </section>
  </div>`;

  setupPlayer(ep);
  bindChunkCard(); // 区間が決まってから合図行を描き直す
  setPlayerbarVisible(true);
  showMemoFloat();
  bindChunkCard();
  bindShadowBox();
  bindFreeView();
  applyQuietMode();
  const freeLede = document.getElementById("free-lede");
  if (freeLede && quietOn())
    freeLede.textContent = "下のプレーヤーで聞きます。分からない言葉は過ぎてください。2回目は、区切りごとに一文を書きます。";
  if (initialMode === "shadow") selectShadowTarget(0, false);
  window.scrollTo({ top: 0 });
}

const FREE_MODE_HINTS = {
  listen: "字幕なしで聞きます。下のカードの合図を聞いてください。",
  retell: "区切りごとに、自分の言葉で一文で言います。2回目のチェックの後で止まります。",
  shadow: "大切な文を選んで、原音のすぐ後ろで真似します。下の箱で録音できます。",
};
function bindFreeView() {
  const back = () => freeState?.from === "practice"
    ? showView("practice") : showView("records", "history");
  const hint0 = document.getElementById("free-mode-hint");
  if (hint0 && freeState) hint0.textContent = freeModeHintFor(freeState.mode);
  document.getElementById("free-back-btn").onclick = back;
  document.getElementById("free-back-btn-2").onclick = back;
  const elapsedEl = document.getElementById("free-elapsed");
  const renderElapsed = () => {
    if (elapsedEl && freeState)
      elapsedEl.textContent =
        fmtClock((Date.now() - freeState.startedAt) / 1000);
  };
  renderElapsed();
  freeState.timer = setInterval(renderElapsed, 1000);
  app.querySelectorAll("[data-free-mode]").forEach((b) => {
    b.onclick = () => {
      if (!freeState) return;
      freeState.mode = b.dataset.freeMode;
      if (freeState.mode === "retell" && freeBlind === 0) {
        freeBlind = 1;
        const box = document.getElementById("free-blind-1");
        if (box) box.checked = true;
      }
      curRound = freeState.mode === "shadow" ? "shadow" : "speak";
      app.querySelectorAll("[data-free-mode]").forEach((x) => {
        x.classList.toggle("on", x === b);
        x.setAttribute("aria-pressed", String(x === b));
      });
      const hint = document.getElementById("free-mode-hint");
      if (hint) hint.textContent = freeModeHintFor(freeState.mode);
      renderCheckpointMarkers();
    };
  });
  ["free-blind-1", "free-blind-2", "free-blind-3"].forEach((id) => {
    const el = document.getElementById(id);
    if (!el) return;
    el.onchange = () => {
      // チェックはこの画面の中だけ。その回の盲听の記録は変えない。
      freeBlind = ["free-blind-1", "free-blind-2", "free-blind-3"]
        .filter((x) => document.getElementById(x).checked).length;
      renderChunkSummary();
      renderCheckpointMarkers();
    };
  });
  app.querySelectorAll(".free-finish-btn").forEach((btn) => {
    btn.onclick = async () => {
      if (!freeState) return;
      const msg = document.getElementById("free-msg");
      if (!loggedIn) {
        if (msg) msg.textContent =
          "ログインすると、自由練習の回数が記録されます。";
        showToast("ログインすると記録できます");
        return;
      }
      const durationSec = Math.max(0, Math.min(3600,
        Math.round((Date.now() - freeState.startedAt) / 1000)));
      app.querySelectorAll(".free-finish-btn").forEach((b) => {
        b.disabled = true;
      });
      try {
        const data = await api(`/api/free-sessions/${freeState.date}`, {
          method: "POST",
          body: JSON.stringify({ mode: freeState.mode, durationSec,
            inputMode: outputMode }),
        });
        const n = data.freeThisWeek ?? 0;
        showToast(`✓ 記録しました。今週の自由練習は${n}回です`);
        if (msg) msg.textContent =
          `記録しました（${freeModeLabelFor(freeState.mode, outputMode)}・${fmtClock(durationSec)}）。今週の自由練習は${n}回です。続けても、戻ってもいいです。`;
        // 次の1回のために時間を数え直す。
        freeState.startedAt = Date.now();
        renderElapsed();
      } catch (err) {
        if (msg) msg.textContent = `記録できませんでした：${err.message}`;
        showToast(`記録できませんでした：${err.message}`);
      } finally {
        app.querySelectorAll(".free-finish-btn").forEach((b) => {
          b.disabled = false;
        });
      }
    };
  });
}

// ---- 録音の共通部品：MediaRecorder＋ブラウザ文字起こし ----
// ステップ2の整段復述と、2回目の小復述カードで共用する。
// 文字起こしが無いブラウザ（Firefox等）では transcript は空で、
// 長さだけ返る。エラーは日本語メッセージで投げる。
async function startVoiceCapture({ maxSec = 180, onTick } = {}) {
  if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined")
    throw new Error("このブラウザでは録音できません。ChromeかSafariで開いてください。");
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  } catch {
    throw new Error("マイクを使えませんでした。ブラウザの設定でマイクを許可して、もう一度試してください。");
  }
  const mime = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg"]
    .find((m) => MediaRecorder.isTypeSupported(m)) || "";
  const rec = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
  const chunks = [];
  rec.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  let recognition = null, heardFinal = "", heardInterim = "";
  if (SR) {
    try {
      recognition = new SR();
      recognition.lang = "ja-JP";
      recognition.continuous = true;
      recognition.interimResults = true;
      recognition.onresult = (e) => {
        heardInterim = "";
        for (let i = e.resultIndex; i < e.results.length; i++) {
          const text = e.results[i][0]?.transcript || "";
          if (e.results[i].isFinal) heardFinal += text;
          else heardInterim += text;
        }
      };
      recognition.onerror = () => {}; // 使えなければ長さだけ
      recognition.start();
    } catch { recognition = null; }
  }
  const startedAt = Date.now();
  let tick = null;
  const stopped = new Promise((resolve) => {
    rec.onstop = async () => {
      clearInterval(tick);
      stream.getTracks().forEach((tr) => tr.stop());
      // 上限で止めても停止処理で少し過ぎるので、上報は上限までに丸める
      const durationSec = Math.min(maxSec,
        Math.max(1, Math.round((Date.now() - startedAt) / 1000)));
      const type = (rec.mimeType || mime || "audio/webm").split(";")[0];
      const blob = new Blob(chunks, { type });
      // 文字起こしの最後の結果が届くまで少し待つ
      try { recognition?.stop(); } catch {}
      await new Promise((r) => setTimeout(r, 600));
      resolve({ durationSec, transcript: (heardFinal + heardInterim).trim(),
        blob, type });
    };
  });
  rec.start();
  const renderTick = () => {
    const sec = Math.floor((Date.now() - startedAt) / 1000);
    if (onTick) onTick(sec);
    if (sec >= maxSec && rec.state === "recording") rec.stop();
  };
  renderTick();
  tick = setInterval(renderTick, 500);
  return {
    get recording() { return rec.state === "recording"; },
    stop() { if (rec.state === "recording") rec.stop(); return stopped; },
  };
}

// ---- 2回目の区切り復述カード ----
let chunkCapture = null;
let chunkHold = null, chunkContinue = null, chunkKeysBound = false;
function bindChunkKeysOnce() {
  if (chunkKeysBound) return;
  chunkKeysBound = true;
  let spaceTimer = null, spaceDownAt = 0;
  document.addEventListener("keydown", (e) => {
    if (!chunkActive || chunkCardMode === "type" || e.code !== "Space" || e.repeat) return;
    const el = e.target;
    if (el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" ||
        el.isContentEditable)) return;
    e.preventDefault();
    spaceDownAt = Date.now();
    spaceTimer = setTimeout(() => { spaceTimer = null; chunkHold?.start(e); }, 250);
  });
  document.addEventListener("keyup", (e) => {
    if (!chunkActive || chunkCardMode === "type" || e.code !== "Space") return;
    e.preventDefault();
    if (spaceTimer) {
      clearTimeout(spaceTimer); spaceTimer = null;
      if (Date.now() - spaceDownAt < 250) chunkContinue?.();
    } else chunkHold?.stop();
  });
}
function renderChunkSummary() {
  if (!current) return;
  const total = chunkCheckpoints().length;
  const saved = currentChunkList().filter((c) => !c.skipped).length;
  const text = saved
    ? `小さい復述 ${saved} / ${total} 済みました`
    : quietOn()
      ? "合図は全部で" + total + "つです。聞きながら書いても大丈夫です。"
      : "合図は全部で" + total + "つです。聞きながら言っても大丈夫です。";
  const el = document.getElementById("chunk-summary");
  if (el) el.textContent = text;
  const extraEl = document.getElementById("extra-chunk-summary");
  if (extraEl) extraEl.textContent = text;
  renderCheckpointMarkers();
  if (curExtra === null && !freeMode) renderRoundChrome();
}
function markChunkSkipped(cp) {
  if (!cp || !current) return;
  chunkDone.add(cp.i);
  // 録音済みの記録はスキップで上書きしない
  if (currentChunkList().some((c) => c.i === cp.i && !c.skipped)) return;
  const list = currentChunkList().filter((c) => c.i !== cp.i);
  list.push({ i: cp.i, durationSec: 0, transcript: "", skipped: true,
    at: new Date().toISOString() });
  setCurrentChunkList(list.sort((a, b) => a.i - b.i));
  if (loggedIn) scheduleSave();
}
// 按住说话（HoldToTalk）：指针按下开始、松开停止；不足0.5秒不保存。
// 桌面空格长按（≥250ms）录音、短按继续播放，见 bindChunkCard 的键盘处理。
function bindHoldToTalk(btn, { onStart, onStop }) {
  if (!btn) return;
  let heldSince = 0, active = false;
  const start = async (e) => {
    if (active || btn.disabled) return;
    e?.preventDefault?.();
    active = true; heldSince = Date.now();
    btn.setAttribute("aria-pressed", "true");
    btn.classList.add("is-recording");
    await onStart();
    if (!active) await stop(); // 松开得比麦克风启动还快
  };
  const stop = async () => {
    if (!active) return;
    active = false;
    const heldMs = Date.now() - heldSince;
    btn.setAttribute("aria-pressed", "false");
    btn.classList.remove("is-recording");
    await onStop(heldMs);
  };
  btn.addEventListener("pointerdown", start);
  btn.addEventListener("pointerup", stop);
  btn.addEventListener("pointercancel", stop);
  btn.addEventListener("pointerleave", (e) => { if (e.buttons) stop(); });
  btn.addEventListener("contextmenu", (e) => e.preventDefault());
  return { start, stop, get active() { return active; } };
}
function bindChunkCard() {
  renderChunkSummary();
  document.querySelectorAll("[data-chunk-auto]").forEach((b) => {
    b.setAttribute("aria-checked", String(chunkModeOn));
    b.onclick = () => setChunkAuto(!chunkModeOn);
  });
  if (!chunkActive || !chunkCheckpoints()[chunkActive.i])
    chunkActive = chunkCheckpoints()[defaultChunkIndex()] || null;
  if (chunkActive) {
    chunkCardMode = chunkRowMode(chunkActive.i);
    renderChunkRows();
  }
  bindChunkKeysOnce();
}


// ---- 3回目のシャドーイング（issue #3）----
function shadowLines() {
  const lines = current?.episode?.stepPrompts?.shadow;
  return Array.isArray(lines) ? lines.filter((l) => l && l.text) : [];
}
function renderShadowBox() {
  const btn = document.getElementById("shadow-rec-btn");
  if (!btn) return;
  const hint = document.getElementById("shadow-hint");
  if (shadowCapture?.recording) { btn.disabled = false; return; }
  const st = shadowRangeState(abA, abB);
  btn.disabled = !st.ok;
  if (hint) hint.textContent = st.ok
    ? `区間 ${fmtClock(abA - segStart)}–${fmtClock(abB - segStart)}（${Math.round(abB - abA)}秒）`
    : st.reason === "too-long"
      ? "区間が30秒を超えています。短くしてください。"
      : shadowLast
        ? "比べ終わりました。もう一度録るときは「もう一度録る」を押してください。"
        : "先にプレーヤーのABで区間を決めてください。大切な文を押しても決まります。";
}
function applyShadowAutoChecks() {
  // 加練と自由練習のシャドーイングは、その回のチェックを変えない。
  if (!current || curExtra !== null || freeMode) return;
  const before = JSON.stringify(current.progress.shadowing || []);
  current.progress.shadowing = mergeShadowChecks(
    current.progress.shadowing, shadowLines(), current.shadowRecordings || []);
  document.querySelectorAll(".shadow").forEach((el) => {
    const i = Number(el.dataset.i);
    if (current.progress.shadowing[i]) el.checked = true;
  });
  if (loggedIn && JSON.stringify(current.progress.shadowing) !== before)
    scheduleSave();
}
function renderShadowList() {
  const list = document.getElementById("shadow-list");
  if (!list || !current) return;
  // 自由練習では保存済み録音の一覧を出さない（消したり置き換えたりしない）。
  if (freeMode) { list.innerHTML = ""; return; }
  const recs = current.shadowRecordings || [];
  list.innerHTML = recs.map((r) => `
    <li><span>${r.a >= segStart && r.a <= segEnd
      ? `${fmtClock(r.a - segStart)}${r.b ? `–${fmtClock(Math.max(0, r.b - segStart))}` : ""}`
      : `動画の${fmtClock(r.a)}`}・${r.durationSec || "?"}秒</span>
      <button type="button" class="jl-btn jl-btn--secondary shadow-play-btn" data-a="${r.a}">自分の録音を聞く</button>
      <button type="button" class="jl-btn jl-btn--secondary shadow-del-btn" data-a="${r.a}">消す</button></li>`).join("");
  list.querySelectorAll(".shadow-play-btn").forEach((b) => {
    b.onclick = () => {
      const au = document.getElementById("shadow-audio");
      au.src = `/api/recordings/${current.episode.date}/shadow/${b.dataset.a}`;
      au.hidden = false; au.play().catch(() => {});
    };
  });
  list.querySelectorAll(".shadow-del-btn").forEach((b) => {
    b.onclick = async () => {
      try {
        await api(`/api/recordings/${current.episode.date}/shadow/${b.dataset.a}`,
          { method: "DELETE" });
        current.shadowRecordings = (current.shadowRecordings || [])
          .filter((r) => r.a !== Number(b.dataset.a));
        renderShadowList();
      } catch (err) { showToast(`消せませんでした：${err.message}`); }
    };
  });
}
function bindShadowBox() {
  const btn = document.getElementById("shadow-rec-btn");
  if (!btn || !current) return;
  current.shadowRecordings = current.shadowRecordings || [];
  shadowCapture = null; shadowPending = null; shadowLast = null; shadowCompare = null;
  const msg = document.getElementById("shadow-msg");
  const timeEl = document.getElementById("shadow-rec-time");
  const after = document.getElementById("shadow-after");
  const audio = document.getElementById("shadow-audio");
  renderShadowBox(); renderShadowList();
  // 自由練習では保存済み録音を取りに行かない（前の録音に触らない）。
  if (loggedIn && !freeMode) {
    api(`/api/recordings/${current.episode.date}/shadow`)
      .then((data) => {
        current.shadowRecordings = data.recordings || [];
        renderShadowList(); applyShadowAutoChecks();
      }).catch(() => {});
  }
  renderShadowTargets();
  const rateBtn = document.getElementById("shadow-rate-btn");
  if (rateBtn) rateBtn.onclick = () => {
    document.getElementById("pb-rate")?.click();
    rateBtn.textContent = `速さ ${pbRate}×`;
  };
  const nextBtn = document.getElementById("shadow-next-btn");
  if (nextBtn) nextBtn.onclick = () => moveShadowTarget(1);
  const startRec = async () => {
    const st = shadowRangeState(abA, abB);
    if (!st.ok) { renderShadowBox(); return; }
    try { ytPlayer?.pauseVideo?.(); } catch {}
    shadowCompare = null; freeUntil = null;
    try {
      shadowCapture = await startVoiceCapture({ maxSec: 30,
        onTick: (sec) => { timeEl.textContent = fmtClock(sec); } });
    } catch (err) { msg.textContent = err.message; return; }
    shadowPending = { a: st.a, b: st.b };
    btn.disabled = false;
    const label = btn.querySelector(".jl-rec-label");
    if (label) label.textContent = "真似してください";
    msg.textContent = "録音しています。原音のすぐ後ろで真似してください。";
  };
  const stopRec = async (heldMs) => {
    if (!shadowCapture?.recording) return;
    const result = await shadowCapture.stop();
    shadowCapture = null;
    btn.disabled = false;
    const label = btn.querySelector(".jl-rec-label");
    if (label) label.textContent = "重ねて録音";
    if (heldMs !== undefined && heldMs < 500) {
      msg.textContent = "短すぎました。押したまま、真似してください。";
      renderShadowBox();
      return;
    }
    renderShadowWave(result.blob);
    timeEl.textContent = fmtClock(result.durationSec);
    const range = shadowPending || { a: Math.round(abA || segStart), b: abB };
    shadowPending = null;
    shadowLast = { ...range, durationSec: result.durationSec };
    audio.src = URL.createObjectURL(result.blob);
    audio.hidden = false;
    after.hidden = false;
    if (freeMode) {
      // 自由練習の録音は保存しない。この画面で原音と比べるだけ。
      msg.textContent = "自由練習です。録音は保存されません。「原音→自分」で比べられます。";
      renderShadowBox();
      return;
    }
    if (!loggedIn) {
      msg.textContent = "ログインすると、この録音が保存されます。今はこの画面で比べられます。";
      current.shadowRecordings = [...(current.shadowRecordings || [])
        .filter((r) => r.a !== range.a),
        { a: range.a, b: range.b, durationSec: result.durationSec }]
        .slice(-5);
      applyShadowAutoChecks();
      renderShadowBox();
      return;
    }
    msg.textContent = "保存しています…";
    try {
      const res = await fetch(
        `/api/recordings/${current.episode.date}/shadow/${range.a}` +
        `?duration=${result.durationSec}&b=${range.b}`,
        { method: "PUT", headers: { "content-type": result.type }, body: result.blob });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `保存できませんでした（${res.status}）`);
      current.shadowRecordings = data.recordings || current.shadowRecordings;
      msg.textContent = "✓ 保存しました。「原音→自分」で比べてください。";
      renderShadowList(); applyShadowAutoChecks();
    } catch (err) {
      msg.textContent = `保存できませんでした：${err.message}。録音はこの画面で聞けます。`;
    }
    renderShadowBox();
    if (curExtra === null && !freeMode) renderRoundChrome();
  };
  shadowHold = bindHoldToTalk(btn, { onStart: startRec, onStop: stopRec });
  bindShadowKeysOnce();
  document.getElementById("shadow-compare-btn").onclick = () => {
    if (!shadowLast || !ytPlayer || !ytReady) return;
    try { audio.pause(); } catch {}
    // 原音はA–Bを1回だけ。Bで止めて、自分の録音へ移る（AB繰り返しは解除）。
    const { a, b } = shadowLast;
    clearAB();
    shadowCompare = { a, b };
    freeUntil = b;
    msg.textContent = "原音を聞いています。";
    try { ytPlayer.seekTo(a, true); ytPlayer.playVideo(); } catch {}
    startPbTimer();
  };
  document.getElementById("shadow-again-btn").onclick = () => {
    if (!shadowLast || shadowCapture?.recording) return;
    abA = shadowLast.a; abB = shadowLast.b; renderAB();
    after.hidden = true;
    msg.textContent = "録音ボタンを押したまま、もう一度真似してください。";
    btn.focus({ preventScroll: true });
  };
}

// ---- 録音（ステップ2）：MediaRecorder、最新1つをアカウントに保存 ----
function bindRecorder() {
  const btn = document.getElementById("rec-btn");
  if (!btn) return;
  const msg = document.getElementById("rec-msg");
  const timeEl = document.getElementById("rec-time");
  const playBox = document.getElementById("rec-play");
  const audio = document.getElementById("rec-audio");
  const meta = document.getElementById("rec-meta");
  const gateEl = document.getElementById("rec-gate");
  const scoreBox = document.getElementById("rec-score");
  const selfBox = document.getElementById("rec-self");
  let capture = null, pendingFallback = null;

  const gateText = () => {
    const p = current.progress;
    if (quietOn()) {
      if (p.retellDone && p.retellMode === "type")
        return "✓ 全体を書きました。この回を完了にできます。";
      if (chunkGateDone(p.chunkRetells))
        return "✓ 区切りで書きました。この回を完了にできます。";
      if (p.retellSkipped) return "今日はスキップとして記録しました。この回を完了にできます。";
      return "まだ書いていません。全体を40字以上書くか、区切りで1つ書くか、下の「今日はスキップ」を押してください。";
    }
    if (p.retellDone || (current.recording?.durationSec || 0) >= 15)
      return "✓ 声に出しました。この回を完了にできます。";
    if (chunkGateDone(p.chunkRetells))
      return "✓ 区切り復述で声に出しました。この回を完了にできます。";
    if (p.retellSkipped) return "今日はスキップとして記録しました。この回を完了にできます。";
    return "まだ声に出していません。15秒以上録音するか、区切り復述を1つするか、下の「今日はスキップ」を押してください。";
  };
  const renderGate = () => { if (gateEl) gateEl.textContent = gateText(); };
  const feedbackZh = (result) => {
    const frames = current.episode.expressions || [];
    if (result.mode === "fallback")
      return "没有语音转写，按时长和自评打分。";
    if (!frames.length) return `说了 ${result.chars} 字。`;
    if (!result.missing.length)
      return `本期 ${frames.length} 个框架都用上了，说了 ${result.chars} 字。`;
    const names = result.missing.map((i) =>
      `框架${i + 1}「${frames[i].text}」`).join("、");
    return `还差 ${names}，下次试着用上。说了 ${result.chars} 字。`;
  };
  const showScore = (result, transcript) => {
    if (result.score === null) { scoreBox.hidden = true; return; }
    document.getElementById("rec-score-num").textContent = `${result.score}点`;
    document.getElementById("rec-score-feedback").textContent = feedbackZh(result);
    const tEl = document.getElementById("rec-transcript");
    tEl.textContent = transcript ? `聞き取り：${transcript}` : "";
    scoreBox.hidden = false;
  };
  const applyResult = (result, transcript) => {
    current.progress.retellMode = "voice";
    current.progress.retellTranscript = transcript || "";
    if (result.score !== null) current.progress.retellScore = result.score;
    if (result.durationSec >= 15) current.progress.retellDone = true;
    showScore(result, transcript);
    renderGate();
    if (loggedIn) { scheduleSave(); setTimeout(loadStatsEntry, 900); }
  };
  // 既存の点数・文字起こし（本人の progress だけに入っている）を表示する
  if (current.progress.retellScore !== null &&
      current.progress.retellScore !== undefined) {
    const frames = current.episode.expressions || [];
    const again = scoreRetell({ transcript: current.progress.retellTranscript,
      durationSec: current.recording?.durationSec || 0, frames });
    showScore({ ...again, score: current.progress.retellScore },
      current.progress.retellTranscript);
  }
  renderGate();
  window.__jldRenderGate = renderGate;
  document.getElementById("rec-skip").onclick = () => {
    if (!current.progress.retellSkipped) {
      current.progress.retellSkipped = true;
      if (loggedIn) { scheduleSave(); setTimeout(loadStatsEntry, 900); }
    }
    renderGate();
    showToast("今日はスキップとして記録しました");
  };
  selfBox.querySelectorAll("[data-self-rate]").forEach((b) => {
    b.onclick = () => {
      if (!pendingFallback) return;
      const result = scoreRetell({ ...pendingFallback,
        selfRate: Number(b.dataset.selfRate) });
      selfBox.hidden = true;
      applyResult(result, pendingFallback.transcript);
      pendingFallback = null;
    };
  });

  const origBtn = document.getElementById("rec-orig-btn");
  const showOrig = () => { if (origBtn) origBtn.hidden = false; };
  if (current.recording || current.progress.retellDone) showOrig();
  const showSaved = () => {
    const r = current?.recording;
    if (!r) return;
    audio.src = `/api/recordings/${current.episode.date}`;
    meta.textContent = `${r.durationSec ? fmtClock(r.durationSec) + "・" : ""}保存済み`;
    playBox.hidden = false;
  };
  showSaved();
  // 言い終わったら原音を1回だけ聞いて比べる（繰り返しは解除）
  if (origBtn) origBtn.onclick = () => {
    loopAll = false;
    document.getElementById("pb-loop")?.classList.remove("on");
    replaySegment();
  };
  btn.onclick = async () => {
    if (capture?.recording) {
      btn.disabled = true;
      const { durationSec: duration, transcript, blob, type } =
        await capture.stop();
      capture = null;
      btn.disabled = false;
      btn.textContent = "● もう一度録音する";
      btn.classList.remove("recording");
      timeEl.textContent = "";
      audio.src = URL.createObjectURL(blob);
      meta.textContent = `${fmtClock(duration)}・今の録音`;
      playBox.hidden = false;
      showOrig();
      const frames = current.episode.expressions || [];
      const result = scoreRetell({ transcript, durationSec: duration, frames });
      if (result.mode === "fallback" && result.score === null) {
        pendingFallback = { transcript, durationSec: duration, frames };
        selfBox.hidden = false;
        if (duration >= 15) {
          current.progress.retellDone = true;
          renderGate();
          if (loggedIn) scheduleSave();
        }
      } else {
        selfBox.hidden = true;
        applyResult(result, transcript);
      }
      if (duration < 15)
        msg.textContent = `あと${15 - duration}秒です。15秒以上話すと、この回を完了にできます。`;
      if (!loggedIn) {
        msg.textContent = "ログインすると、この録音が保存されて復習のときも聞けます。";
        return;
      }
      if (duration >= 15) msg.textContent = "保存しています…";
      try {
        const res = await fetch(
          `/api/recordings/${current.episode.date}?duration=${duration}`,
          { method: "PUT", headers: { "content-type": type }, body: blob });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || `保存できませんでした（${res.status}）`);
        current.recording = data.recording;
        meta.textContent = `${fmtClock(duration)}・保存済み`;
        if (duration >= 15) msg.textContent = "✓ 保存しました。復習のときも聞けます。";
        renderGate();
      } catch (err) {
        msg.textContent = `保存できませんでした：${err.message}。録音はこの画面で聞けます。`;
      }
      return;
    }
    try {
      capture = await startVoiceCapture({ maxSec: 180,
        onTick: (sec) => { timeEl.textContent = fmtClock(sec); } });
    } catch (err) { msg.textContent = err.message; return; }
    btn.textContent = "■ 止める";
    btn.classList.add("recording");
    msg.textContent = "録音しています。自分の言葉で話してください。15秒以上話してください。";
  };
}


// ---- 声で答える（issue #4）：フレームごとの質問に声で答える ----
// 録音は #2 の startVoiceCapture を共用（音声は保存しない、文字起こしだけ）。
// 音声認識が無いブラウザではボタンを隠して、書いて答える形に切り替える。
let frameAnswerCapture = null; // { i, capture } | null
function bindFrameAnswers() {
  const ep = current.episode;
  frameAnswerCapture = null;
  const mode = frameAnswerMode(
    Boolean(window.SpeechRecognition || window.webkitSpeechRecognition));
  (ep.expressions || []).forEach((e, i) => {
    const btn = document.getElementById(`frame-answer-btn-${i}`);
    const msg = document.getElementById(`frame-answer-msg-${i}`);
    const timeEl = document.getElementById(`frame-answer-time-${i}`);
    const textEl = document.getElementById(`frame-answer-text-${i}`);
    if (!btn || !textEl) return;
    textEl.oninput = () => showDraftSaved("answer", i,
        freeDraftSave(ep.date, "answer", i, textEl.value));
    bindAiCheck(`ai-check-answer-${i}`, () => {
      const text = textEl.value.trim();
      // 空の答えは送らない（buildCheckRequest でも止まる）。
      if (!text) return { hint: quietOn()
        ? "まだ答えがありません。答えを書いてください。"
        : "まだ答えがありません。声で答えるか、書いてください。" };
      const q = pickFrameQuestion(ep.stepPrompts, i, ep.expressions.length);
      return { date: ep.date, kind: "answer", text,
        frameText: e.text, task: q.jp,
        inputMode: quietOn() || mode === "type" ? "type" : "voice" };
    });
    if (mode === "type") {
      btn.hidden = true;
      if (msg && !quietOn()) msg.textContent =
        "このブラウザでは音声認識が使えません。答えを書いてください。";
      return;
    }
    btn.onclick = async () => {
      if (frameAnswerCapture?.i === i) {
        // 上限（60秒）で自動停止した後も、ここで文字起こしを受け取る。
        btn.disabled = true;
        const result = await frameAnswerCapture.capture.stop();
        frameAnswerCapture = null;
        btn.disabled = false;
        btn.textContent = "● もう一度声で答える";
        btn.classList.remove("recording");
        if (timeEl) timeEl.textContent = fmtClock(result.durationSec);
        if (result.transcript) {
          textEl.value = result.transcript;
          showDraftSaved("answer", i,
            freeDraftSave(ep.date, "answer", i, textEl.value));
          if (msg) msg.textContent =
            "聞き取りました。文字を直してから、AIにチェックしてもらってください。";
        } else if (msg) {
          msg.textContent =
            "文字起こしができませんでした。答えを書いてください。";
        }
        return;
      }
      if (frameAnswerCapture?.capture.recording) {
        if (msg) msg.textContent =
          "ほかのフレームで録音しています。先に止めてください。";
        return;
      }
      try { ytPlayer?.pauseVideo?.(); } catch {}
      let capture;
      try {
        capture = await startVoiceCapture({ maxSec: 60,
          onTick: (sec) => { if (timeEl) timeEl.textContent = fmtClock(sec); } });
      } catch (err) {
        if (msg) msg.textContent = `${err.message} 答えを書いてもいいです。`;
        return;
      }
      frameAnswerCapture = { i, capture };
      btn.textContent = "■ 止める";
      btn.classList.add("recording");
      if (msg) msg.textContent = "録音しています。質問に声で答えてください。";
    };
  });
}

function bindEpisodeEvents() {
  document.querySelectorAll("[data-output-mode]").forEach((b) => {
    b.onclick = () => setOutputMode(b.dataset.outputMode);
  });
  const quietTag = document.getElementById("quiet-tag");
  if (quietTag) quietTag.onclick = () =>
    setOutputMode(quietOn() ? "voice" : "type");
  const typedRetellText = document.getElementById("typed-retell-text");
  const typedRetellHint = document.getElementById("typed-retell-hint");
  const renderTypedHint = () => {
    if (!typedRetellText || !typedRetellHint) return;
    const chars = normJa(typedRetellText.value).length;
    typedRetellHint.textContent = chars >= 40
      ? `✓ ${chars}字です。この回を完了にできます。`
      : `${chars} / 40字。40字を超えると、この回を完了にできます。`;
    typedRetellHint.classList.toggle("typed-ok", chars >= 40);
  };
  if (typedRetellText) {
    renderTypedHint();
    typedRetellText.oninput = () => {
      showDraftSaved("retell", 0, draftSave(current.episode.date,
        "retell", 0, typedRetellText.value));
      renderTypedHint();
      const text = typedRetellText.value.trim();
      if (normJa(text).length < 40) {
        // 一度40字を超えた後の削除：関門は開いたまま、保存する文字だけ合わせる。
        if (current.progress.retellMode === "type" &&
            current.progress.retellDone) {
          current.progress.retellTranscript = text.slice(0, 4000);
          current.progress.retellScore = scoreRetellTyped({
            text, frames: current.episode.expressions || [] }).score;
          renderSaidList();
          renderRoundChrome();
          if (loggedIn) scheduleSave();
        }
        return;
      }
      const result = scoreRetellTyped({
        text, frames: current.episode.expressions || [] });
      current.progress.retellTranscript = text.slice(0, 4000);
      current.progress.retellMode = "type";
      current.progress.retellScore = result.score;
      current.progress.retellDone = true;
      window.__jldRenderGate?.();
      renderSaidList();
      renderRoundChrome();
      if (loggedIn) { scheduleSave(); setTimeout(loadStatsEntry, 900); }
    };
  }
  const chunksAiBtn = document.querySelector("#ai-check-chunks .ai-check-btn");
  if (chunksAiBtn) chunksAiBtn.textContent = "書いたことをAIにチェックしてもらう";
  bindAiCheck("ai-check-chunks", () => {
    const text = [...(current.progress.chunkRetells || [])]
      .filter((c) => c.mode === "type" && !c.skipped && c.transcript)
      .sort((a, b) => a.i - b.i).map((c) => c.transcript).join("");
    if (!text) return { hint: "まだ書いた合図がありません。先に一文を書いてください。" };
    return { date: current.episode.date, kind: "retell", text,
      inputMode: "type",
      task: pickRetellPrompts(current.episode.stepPrompts)
        .map((x) => x.jp).join(" ") };
  });
  document.querySelectorAll(".round-step, .round-menu-item").forEach((el) => {
    el.onclick = () => {
      const block = unlockedRounds.has(el.dataset.round) ? null
        : roundEnterBlock(el.dataset.round, current.progress, current.episode);
      if (block) { showToast(block); return; }
      goRound(el.dataset.round);
    };
  });
  const startHowto = document.getElementById("start-howto");
  if (startHowto) startHowto.onclick = onboardOpen;
  document.getElementById("round-back").onclick = () => goRound("start", "prev");
  document.getElementById("start-btn").onclick = () => {
    const st = roundState(current.progress, current.episode);
    const target = st.round === "start" ? "listen" : st.round;
    unlockedRounds.add(target);
    if (goRound(target, "next") && target === "listen" && !st.done.listen)
      replaySegment();
    if (target === "speak") speakPassActive = true;
  };
  const chunkModeBtn = document.getElementById("chunk-mode-btn");
  if (chunkModeBtn) chunkModeBtn.onclick = () => setChunkAuto(!chunkModeOn);
  const beepBtn = document.getElementById("beep-btn");
  if (beepBtn) beepBtn.onclick = () => {
    beepOn = !beepOn;
    try { localStorage.setItem("jld-beep", beepOn ? "1" : "0"); } catch {}
    beepBtn.setAttribute("aria-checked", String(beepOn));
    if (beepOn) playCheckpointBeep();
  };
  document.getElementById("listen-play-btn").onclick = () => {
    let state = -1; try { state = ytPlayer?.getPlayerState?.(); } catch {}
    if (state === 1) { try { ytPlayer.pauseVideo(); } catch {} pbUpdate(); return; }
    const t = pbNow();
    listenPassActive = true;
    clearAB();
    if (t > segStart + 1 && t < segEnd - 1 && listenStarted) pbSeek(t, true);
    else { listenStarted = true; pbSeek(segStart, true); }
  };
  document.getElementById("listen-next-btn").onclick = () => {
    unlockedRounds.add("speak");
    if (goRound("speak", "next")) {
      speakPassActive = true;
      chunkDone = new Set((current.progress.chunkRetells || []).map((c) => c.i));
      chunkPassed = new Set(); chunkPausedAt = null;
      selectChunk(defaultChunkIndex());
      clearAB(); pbSeek(segStart, true);
    }
  };
  document.getElementById("speak-play-btn").onclick = () => {
    speakPassActive = true;
    // issue #27：もう一度聞いても記録は消えない。済んだ合図では止まらない。
    chunkPassed = new Set(); chunkPausedAt = null; chunkReplayTarget = null;
    clearAB(); pbSeek(segStart, true);
  };
  document.getElementById("speak-next-btn").onclick = () => {
    const st = roundState(current.progress, current.episode);
    if (!st.gate) {
      showToast(quietOn()
        ? "先に書いてください。合図で一文を書くか、全体を書くか、今日はスキップしてください。"
        : "先に声に出してください。合図で一文言うか、全体を言うか、今日はスキップしてください。");
      return;
    }
    unlockedRounds.add("shadow");
    goRound("shadow", "next");
  };
  document.getElementById("shadow-to-check-btn").onclick = () => {
    unlockedRounds.add("check");
    goRound("check", "next");
  };
  document.getElementById("check-next-btn").onclick = () => {
    unlockedRounds.add("result");
    goRound("result", "next");
  };
  document.querySelectorAll("[data-finish-today]").forEach((b) => {
    b.onclick = () => {
      const st = roundState(current.progress, current.episode);
      if (!st.minimumDone) {
        showToast("①と②が終われば、今日は完了です。先に声に出してください。");
        return;
      }
      collectProgress();
      current.progress.status = deriveStatus(current.progress);
      scheduleSave();
      setTimeout(loadStatsEntry, 900);
      unlockedRounds.add("result");
      goRound("result", "next");
    };
  });
  document.querySelectorAll("#questions input[type=radio]").forEach((radio) => {
    radio.onchange = () => {
      const qi = Number(radio.name.slice(1));
      current.progress.answers[qi] = Number(radio.value);
      if (current.checked) markAnswers();
      else scheduleSave();
    };
  });
  document.getElementById("check-answers").onclick = () => {
    markAnswers();
    const next = document.getElementById("check-next-btn");
    if (next) next.hidden = false;
    renderRoundChrome();
  };
  ["blind-1", "blind-2", "blind-3"].forEach((id) => {
    const el = document.getElementById(id);
    if (el) el.onchange = () => {
      collectProgress(); scheduleSave(); renderRoundChrome();
      if (id === "blind-1" && el.checked) {
        const rate = document.getElementById("self-rate-card");
        if (rate) rate.hidden = false;
      }
    };
  });
  bindChunkCard();
  bindShadowBox();
  bindExtraView();
  document.querySelectorAll(".shadow").forEach((el) => { el.onchange = scheduleSave; });
  document.querySelectorAll("[data-rate]").forEach((b) => {
    b.onclick = () => {
      current.progress.firstListenPct = Number(b.dataset.rate);
      document.querySelectorAll("[data-rate]").forEach((x) => {
        x.classList.toggle("on", x === b);
        x.setAttribute("aria-pressed", String(x === b));
      });
      const next = document.getElementById("listen-next-btn");
      if (next) next.disabled = false;
      scheduleSave();
      setTimeout(loadStatsEntry, 900); // 保存が終わってから線を引き直す
    };
  });
  document.querySelectorAll("[data-video-toggle]").forEach((b) => {
    b.onclick = () => setVideoShown(!videoShown);
  });
  setVideoShown(videoShown); // 新しく描いたトグルの文言を現在の状態に合わせる
  const notesEl = document.getElementById("notes");
  if (notesEl) notesEl.oninput = scheduleSave;
  const replayBtn2 = document.getElementById("replay-btn-2");
  if (replayBtn2) replayBtn2.onclick = replaySegment;
  const timerBtn = document.getElementById("timer-btn");
  if (timerBtn) {
    timerBtn.onclick = () => {
      clearInterval(timerId);
      let left = 60;
      const el = document.getElementById("timer");
      const render = () => {
        el.textContent = `${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")}`;
      };
      render();
      timerId = setInterval(() => {
        left -= 1;
        render();
        if (left <= 0) { clearInterval(timerId); el.textContent = "0:00"; }
      }, 1000);
    };
  }
  bindRecorder();
  // AIチェック：復述の文字起こし・自分のことの文・フレームの文
  bindAiCheck("ai-check-retell", () => {
    const text = (current.progress.retellTranscript || "").trim();
    if (!text) return { hint: quietOn()
      ? "まだ書いた全体がありません。先に全体を書いてください。"
      : "まだ文字起こしがありません。先に録音してください。このブラウザで文字起こしができないときは、チェックもできません。" };
    const prompts = pickRetellPrompts(current.episode.stepPrompts)
      .map((x) => x.jp).join(" ");
    return { date: current.episode.date, kind: "retell", text, task: prompts,
      inputMode: current.progress.retellMode === "type" ? "type" : "voice" };
  });
  document.querySelectorAll(".free-sentence[data-i]").forEach((el) => {
    el.oninput = () => showDraftSaved("frame", Number(el.dataset.i),
      freeDraftSave(current.episode.date, "frame",
        Number(el.dataset.i), el.value));
  });
  (current.episode.expressions || []).forEach((e, i) => {
    bindAiCheck(`ai-check-frame-${i}`, () => ({
      date: current.episode.date, kind: "frame",
      text: document.getElementById(`frame-sentence-${i}`)?.value || "",
      frameText: e.text,
      task: (current.episode.stepPrompts?.frameTasks || [])[i] || "",
      inputMode: quietOn() ? "type" : "voice",
    }));
  });
  bindFrameAnswers();
}

// ---- 復習キュー：3日後と7日後にフレームと原音が戻ってくる ----
let revState = null; // { data, activeKey, drafts: Map }
function reviewKey(d) { return `${d.date}:${d.offsetDays}`; }

async function loadReviewEntry() {
  const slot = document.getElementById("review-entry");
  if (!slot) return;
  let data;
  try { data = await api(`/api/reviews?today=${todayStr()}`); } catch { slot.innerHTML = ""; return; }
  if (!slot.isConnected) return;
  if (data.due.length) {
    const late = data.due.filter((d) => d.overdueDays > 0).length;
    slot.innerHTML = `<button type="button" class="review-entry jl-card jl-card--outline due" id="review-entry-btn">
      <span class="review-entry-title">復習が${data.due.length}回分あります</span>
      <span class="review-entry-sub">約2分です。フレームと原音だけです。${late ? `遅れているものが${late}回分あります。` : ""}</span>
      <span class="review-entry-go">復習する →</span></button>`;
  } else if (data.nextDueDate) {
    slot.innerHTML = `<button type="button" class="review-entry jl-card jl-card--outline" id="review-entry-btn">
      <span class="review-entry-title">復習</span>
      <span class="review-entry-sub">次は${fmtDate(data.nextDueDate)}です。今日はありません。</span></button>`;
  } else {
    slot.innerHTML = "";
    return;
  }
  document.getElementById("review-entry-btn").onclick = () => showView("practice");
}

function collectRevDrafts() {
  if (!revState) return;
  app.querySelectorAll(".rev-sentence").forEach((el) => {
    const key = el.dataset.key;
    const arr = revState.drafts.get(key) || [];
    arr[Number(el.dataset.i)] = el.value;
    revState.drafts.set(key, arr);
  });
}

// 練習ページ（issue #10）：今日の復習・もう一段・前の回の自由練習を1か所に。
async function renderPractice() {
  app.innerHTML = skeletonSheet(3);
  let data, episodes = [], latest = null;
  try {
    [data, { episodes }, latest] = await Promise.all([
      api(`/api/reviews?today=${todayStr()}`),
      api("/api/episodes").catch(() => ({ episodes: [] })),
      api("/api/episodes/latest").catch(() => null),
    ]);
  } catch (err) {
    app.innerHTML = errorState(err, "rev-retry");
    bindEmptyActions(renderPractice);
    return;
  }
  loggedIn = data.loggedIn;
  revState = { data, episodes, latest,
    activeKey: data.due.length ? reviewKey(data.due[0]) : null,
    drafts: new Map(data.due.map((d) => [reviewKey(d), [...(d.sentences || [])]])) };
  drawReviews();
}
function practiceHeadHtml() {
  return `<h2>練習</h2>
    <p class="lede rev-lede">もっと練習したいときは、ここから選んでください。今日の記録は変わりません。</p>
    <h3 class="section-title">今日の復習</h3>`;
}
function practiceTailHtml() {
  const episodes = revState?.episodes || [];
  const old = episodes.filter((e) => freeEntryVisible(e.date, todayStr()));
  const latest = revState?.latest;
  const extras = latest ? pickExtraSegments(latest.episode) : [];
  const extraReady = latest && deriveStatus(latest.progress) === "done" && extras.length;
  return `
    <div id="voice-again-slot"></div>
    <h3 class="section-title">もう一段</h3>
    ${extraReady ? extras.map((seg, i) => `
      <button type="button" class="jl-btn jl-btn--primary jl-btn--lg extra-entry-btn"
        data-practice-extra="${i}">もう一段 聞く${seg.label ? `：${esc(seg.label)}` : ""}</button>`).join("")
      : `<p class="hint">${extras.length
          ? "今日の①と②が終わると開きます。"
          : "今日の回には、もう一段がありません。"}</p>`}
    <h3 class="section-title">前の回をもう一度</h3>
    ${old.length ? old.map((e) => `
      <div class="history-item jl-card jl-card--sm">
        <p class="meta">第${e.issueNo}回・${fmtDate(e.date)}・${esc(e.channel)} · ${STATUS_LABEL[e.status] || ""}</p>
        <p class="jp"><b>${esc(e.title)}</b></p>
        <div class="practice-mode-row">
          <button type="button" class="jl-btn jl-btn--secondary" data-practice-free="${e.date}" data-free-mode="retell">${freeModeLabelFor("retell", outputMode)}</button>
          <button type="button" class="jl-btn jl-btn--secondary" data-practice-free="${e.date}" data-free-mode="shadow">${freeModeLabelFor("shadow", outputMode)}</button>
        </div>
      </div>`).join("")
      : `<p class="hint">前の回はまだありません。</p>`}`;
}
function bindPracticeTail() {
  app.querySelectorAll("[data-practice-free]").forEach((b) => {
    b.onclick = () => showView("free",
      { date: b.dataset.practiceFree, mode: b.dataset.freeMode, from: "practice" });
  });
  app.querySelectorAll("[data-practice-extra]").forEach((b) => {
    b.onclick = () => {
      pendingExtraIndex = Number(b.dataset.practiceExtra);
      showView("today");
    };
  });
}

function drawReviews() {
  const { data } = revState;
  if (!data.due.length) {
    try { ytPlayer?.pauseVideo?.(); } catch {}
    setPlayerbarVisible(false);
    app.innerHTML = `<div class="sheet view-in">${practiceHeadHtml()}
      ${emptyState("復", "今日の復習はありません",
        data.nextDueDate ? `次は${fmtDate(data.nextDueDate)}です。その日に、フレームと原音が戻ってきます。`
          : "練習が終わると、3日後と7日後にここへ戻ってきます。",
        `<button type="button" class="jl-btn jl-btn--primary" data-go-today>今日の練習へ</button>`)}
      ${data.upcoming.length ? `<h3 class="section-title">これからの復習</h3>
        ${data.upcoming.map((u) => `<div class="history-item jl-card jl-card--sm">
          <p class="meta">${fmtDate(u.dueDate)}・第${u.issueNo}回・${u.round}回目</p>
          <p class="jp"><b>${esc(u.title)}</b></p></div>`).join("")}` : ""}
      ${practiceTailHtml()}
    </div>`;
    bindEmptyActions(null);
    bindPracticeTail();
    applyQuietMode();
    loadVoiceAgain(document.getElementById("voice-again-slot"));
    return;
  }
  const active = data.due.find((d) => reviewKey(d) === revState.activeKey) || data.due[0];
  revState.activeKey = reviewKey(active);
  app.innerHTML = `
  <div class="sheet view-in">
    ${practiceHeadHtml()}
    <p class="lede rev-lede">フレームを見て、自分の文を1つ言ってください。</p>
    ${loggedIn ? "" : `<p class="caption-note">今は見るだけです。ログインすると、終わった記録と自分の文が保存されます。<button type="button" class="jl-btn jl-btn--ghost" data-go-login>ログイン</button></p>`}
    <p class="meta rev-now">今の音声：第${active.issueNo}回 ${esc(active.title)}・区間 ${esc(active.segmentLabel)}。下のプレーヤーで聞いてください。</p>
    ${data.due.map((d) => {
      const key = reviewKey(d);
      const drafts = revState.drafts.get(key) || [];
      const words = [...dedupeMissedWords((d.missedWords || []).join("\n"),
          d.uncertainWords || []),
        ...(d.uncertainWords || []).map((w) => w.heardText)];
      return `<section class="review-card${key === revState.activeKey ? " active" : ""}" data-key="${key}">
      <p class="meta">第${d.issueNo}回・${fmtDate(d.date)}・${esc(d.channel)}・復習${d.round}回目
        ${d.overdueDays > 0 ? `<span class="due-badge jl-tag jl-tag--kicker">遅れ ${d.overdueDays}日</span>`
          : `<span class="due-badge jl-tag jl-tag--accent">今日</span>`}</p>
      <h3 class="jp rev-title">${esc(d.title)}</h3>
      ${d.expressions.map((e, i) => `
      <div class="frame rev-frame jl-card jl-card--outline">
        <span class="frame-no">FRAME ${i + 1}</span>
        <p class="frame-text jp">${frameHtml(e.text)}</p>
        <p class="frame-mean" lang="zh">${esc(e.meaning)}</p>
        <div class="rev-actions">
          ${typeof e.originalT === "number" ? `<button type="button" class="jl-btn jl-btn--ghost rev-tstamp"
            data-key="${key}" data-t="${e.originalT}" data-next="${e.originalNext || e.originalT + 15}"
            aria-label="原音を聞く ${fmtClock(e.originalT)}">▶ 原音 ${fmtClock(e.originalT)}</button>` : ""}
        </div>
        <details class="rev-details">
          <summary>元の文と新しい文を見る</summary>
          ${e.original ? `<p class="frame-label">音声の文</p><p class="frame-orig jp">${esc(e.original)}</p>` : ""}
          ${Array.isArray(e.examples) && e.examples.length ? `<p class="frame-label">新しい文</p>
            <ul class="frame-examples">${e.examples.map((x) => `<li class="jp">${esc(x)}</li>`).join("")}</ul>` : ""}
        </details>
        <label class="field-label rev-sentence-label" for="rev-s-${key}-${i}">自分の文（声に出してから書いてください）</label>
        <input type="text" class="jl-input rev-sentence jp" id="rev-s-${key}-${i}" data-key="${key}" data-i="${i}"
          value="${esc(drafts[i] || "")}" placeholder="このフレームで自分のことを言ってください">
        <span class="draft-saved" data-rev-saved="${key}-${i}" aria-live="polite">${drafts[i] ? "下書き保存済み" : ""}</span>
        ${aiCheckHtml(`ai-check-rev-${key}-${i}`)}
      </div>`).join("")}
      ${d.recording ? `<h4 class="section-title">そのときの自分の録音</h4>
        <div class="rec-play"><audio controls preload="none" src="/api/recordings/${d.date}"></audio>
        <span class="meta">${d.recording.durationSec ? `${fmtClock(d.recording.durationSec)}・` : ""}${d.recording.updatedAt ? fmtDate(d.recording.updatedAt.slice(0, 10)) : ""}</span></div>` : ""}
      ${words.length ? `<h4 class="section-title">止まった言葉</h4>
        <p class="rev-words">${words.map((w) => `<span class="jp">${esc(w)}</span>`).join("")}</p>` : ""}
      <div class="rev-complete-row">
        <button type="button" class="jl-btn jl-btn--primary rev-complete" data-key="${key}" ${loggedIn ? "" : "disabled"}>
          この復習が終わりました</button>
        <span class="save-state rev-msg" aria-live="polite"></span>
      </div>
    </section>`;
    }).join("")}
    ${data.nextDueDate ? `<p class="hint">次の復習は${fmtDate(data.nextDueDate)}です。</p>` : ""}
    ${practiceTailHtml()}
  </div>`;
  bindEmptyActions(null);
  bindPracticeTail();
  applyQuietMode();
  loadVoiceAgain(document.getElementById("voice-again-slot"));
  setupPlayer(active);
  app.querySelectorAll(".rev-tstamp").forEach((btn) => {
    btn.onclick = () => {
      const t = Number(btn.dataset.t), next = Number(btn.dataset.next) || t + 15;
      if (btn.dataset.key !== revState.activeKey) {
        collectRevDrafts();
        revState.activeKey = btn.dataset.key;
        pendingLine = { t, next };
        drawReviews();
        return;
      }
      if (!ytPlayer || !ytReady) { pendingLine = { t, next }; return; }
      const state = ytPlayer.getPlayerState(); const now = pbNow();
      if (state === 1 && now >= t && now < next) { ytPlayer.pauseVideo(); freeUntil = null; return; }
      clearAB(); freeUntil = next;
      try { ytPlayer.seekTo(t, true); ytPlayer.playVideo(); } catch {}
    };
  });
  let draftTimer = null;
  app.querySelectorAll(".rev-sentence").forEach((el) => {
    el.oninput = () => {
      collectRevDrafts();
      if (!loggedIn) return;
      clearTimeout(draftTimer);
      draftTimer = setTimeout(async () => {
        const d = revState.data.due.find((x) => reviewKey(x) === el.dataset.key);
        if (!d) return;
        try {
          await api(`/api/reviews/${d.date}/${d.offsetDays}`, { method: "PUT",
            body: JSON.stringify({ today: todayStr(),
              sentences: revState.drafts.get(el.dataset.key) || [] }) });
          const ind = app.querySelector(
            `[data-rev-saved="${el.dataset.key}-${el.dataset.i}"]`);
          if (ind) ind.textContent = draftSavedText(Date.now());
        } catch { /* 下書き保存の失敗は完了時に再送される */ }
      }, 800);
    };
  });
  data.due.forEach((d) => {
    const key = reviewKey(d);
    (d.expressions || []).forEach((e, i) => {
      bindAiCheck(`ai-check-rev-${key}-${i}`, () => ({
        date: d.date, kind: "review",
        text: document.getElementById(`rev-s-${key}-${i}`)?.value || "",
        frameText: e.text,
        task: "復習です。このフレームで自分のことを言ってください。",
        inputMode: quietOn() ? "type" : "voice",
      }));
    });
  });
  app.querySelectorAll(".rev-complete").forEach((btn) => {
    btn.onclick = async () => {
      collectRevDrafts();
      const d = revState.data.due.find((x) => reviewKey(x) === btn.dataset.key);
      if (!d) return;
      btn.disabled = true;
      try {
        await api(`/api/reviews/${d.date}/${d.offsetDays}/complete`, { method: "POST",
          body: JSON.stringify({ today: todayStr(),
            sentences: revState.drafts.get(btn.dataset.key) || [] }) });
        const card = btn.closest(".review-card");
        const finish = () => {
          revState.data.due = revState.data.due.filter((x) => reviewKey(x) !== btn.dataset.key);
          if (revState.activeKey === btn.dataset.key)
            revState.activeKey = revState.data.due.length ? reviewKey(revState.data.due[0]) : null;
          showToast("✓ 復習が終わりました");
          drawReviews();
          // 014/015：消えたカードの代わりに、次のカード（なければ見出し）へ焦点を渡す
          const next = app.querySelector(".review-card .rev-complete:not(:disabled)")
            || app.querySelector(".sheet h2");
          if (next) { if (!next.hasAttribute("tabindex") && next.tagName === "H2") next.tabIndex = -1;
            next.focus({ preventScroll: false }); }
        };
        // 014：高さを測ってから収めて消す。急に消えると下が跳ね上がる
        if (card && !matchMedia("(prefers-reduced-motion: reduce)").matches) {
          card.style.height = `${card.offsetHeight}px`;
          card.classList.add("leaving");
          requestAnimationFrame(() => requestAnimationFrame(() => {
            card.style.height = "0px"; card.classList.add("gone");
          }));
          setTimeout(finish, 340);
        } else finish();
      } catch (err) {
        btn.disabled = false;
        const msg = btn.closest(".review-card")?.querySelector(".rev-msg");
        if (msg) msg.textContent = `保存できませんでした：${err.message}`;
      }
    };
  });
}


async function renderCalendar(monthArg, inRecords = false) {
  const now = new Date();
  const month = monthArg ||
    `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
  app.innerHTML = skeletonSheet(5);
  let data;
  try {
    data = await api(`/api/calendar?month=${month}`);
  } catch (err) {
    app.innerHTML = errorState(err, "cal-retry");
    bindEmptyActions(() => renderCalendar(month, inRecords));
    return;
  }
  const [y, m] = month.split("-").map(Number);
  const first = new Date(y, m - 1, 1);
  const daysInMonth = new Date(y, m, 0).getDate();
  const byDate = new Map(data.tasks.map((t) => [t.date, t]));
  const today = todayStr();
  const prev = new Date(y, m - 2, 1);
  const next = new Date(y, m, 1);
  const fmt = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;

  let cells = "";
  for (let i = 0; i < first.getDay(); i++) cells += `<td class="empty"></td>`;
  for (let day = 1; day <= daysInMonth; day++) {
    const date = `${month}-${String(day).padStart(2, "0")}`;
    const task = byDate.get(date);
    const future = date > today;
    cells += `<td class="${date === today ? "today" : ""}">
      <button type="button" class="cell" data-date="${date}">
        <span class="day-no">${day}</span>
        ${task ? `<span class="day-task">第${task.issueNo}回 ${esc(task.channel)}</span>
                  <span class="day-status">${STATUS_LABEL[task.status] || ""}</span>`
               : future ? `<span class="day-task">まだありません</span>` : ""}
      </button></td>`;
    if ((first.getDay() + day) % 7 === 0 && day < daysInMonth) cells += `</tr><tr>`;
  }

  app.innerHTML = `
  <div class="sheet view-in">
    ${inRecords ? recordsNavHtml("calendar") : ""}
    <div class="calendar-head">
      <button type="button" class="jl-btn jl-btn--secondary" id="cal-prev">前の月</button>
      <h2>${y} 年 ${m} 月</h2>
      <button type="button" class="jl-btn jl-btn--secondary" id="cal-next">次の月</button>
    </div>
    <table class="calendar">
      <tr>${["日", "月", "火", "水", "木", "金", "土"].map((d) => `<th>${d}</th>`).join("")}</tr>
      <tr>${cells}</tr>
    </table>
    <div id="cal-detail"><p class="hint">日を押すと詳しく見られます。未来の日は、毎朝6時に新しい回が届きます。</p></div>
    ${inRecords ? recordsFooterHtml() : ""}
  </div>`;
  loadRecordsCurves();

  document.getElementById("cal-prev").onclick = () => renderCalendar(fmt(prev), inRecords);
  bindRecordsNav();
  document.getElementById("cal-next").onclick = () => renderCalendar(fmt(next), inRecords);
  app.querySelectorAll(".cell").forEach((btn) => {
    btn.onclick = () => {
      const task = byDate.get(btn.dataset.date);
      const detail = document.getElementById("cal-detail");
      if (!task) {
        detail.innerHTML = `<div class="empty-inline jl-card jl-card--sm"><span>${fmtDate(btn.dataset.date)}は、まだ練習がありません。</span><button type="button" data-go-today>今日の練習へ</button></div>`; bindEmptyActions(null);
        return;
      }
      detail.innerHTML = `
        <div class="history-item jl-card jl-card--sm">
          <p class="meta">第${task.issueNo}回・${fmtDate(task.date)}・${esc(task.channel)} · ${STATUS_LABEL[task.status] || ""}</p>
          <p class="jp"><b>${esc(task.title)}</b></p>
          <p class="meta">区間 ${esc(task.segmentLabel)}</p>
          <button type="button" class="jl-btn jl-btn--primary" id="cal-open">この回を開く</button>
        </div>`;
      document.getElementById("cal-open").onclick = () => showView("today", task.date);
    };
  });
}

async function renderHistory(inRecords = false) {
  app.innerHTML = skeletonSheet(5);
  let episodes;
  try {
    ({ episodes } = await api("/api/episodes"));
  } catch (err) {
    app.innerHTML = errorState(err, "hist-retry");
    bindEmptyActions(() => renderHistory(inRecords));
    return;
  }
  if (!episodes.length) {
    app.innerHTML = (inRecords ? `<div class="sheet">${recordsNavHtml("history")}</div>` : "") +
      emptyState("≡", "まだ前の回がありません", "今日の回が終わると、ここに記録が残ります。",
      `<button type="button" class="jl-btn jl-btn--primary" data-go-today>今日の練習へ</button>`);
    bindRecordsNav();
    bindEmptyActions(null);
    return;
  }
  const done = episodes.filter((e) => e.status === "done").length;
  let streak = 0;
  const dates = new Set(episodes.filter((e) => e.status === "done").map((e) => e.date));
  const cursor = new Date();
  if (!dates.has(todayStr())) cursor.setDate(cursor.getDate() - 1);
  for (;;) {
    const s = `${cursor.getFullYear()}-${String(cursor.getMonth() + 1).padStart(2, "0")}-${String(cursor.getDate()).padStart(2, "0")}`;
    if (!dates.has(s)) break;
    streak += 1;
    cursor.setDate(cursor.getDate() - 1);
  }
  app.innerHTML = `
  <div class="sheet view-in">
    ${inRecords ? recordsNavHtml("history") : ""}
    <h2>これまでの回</h2>
    <div class="stats">
      <div><b>${episodes.length}</b><span>回の数</span></div>
      <div><b>${done}</b><span>終わった日</span></div>
      <div><b>${streak}</b><span>続いている日</span></div>
    </div>
    ${episodes.map((e) => `
      <div class="history-item jl-card jl-card--sm">
        <p class="meta">第${e.issueNo}回・${fmtDate(e.date)}・${esc(e.channel)} · ${STATUS_LABEL[e.status] || ""}</p>
        <button type="button" class="open-episode jp" data-date="${e.date}">${esc(e.title)}</button>
        <p class="meta">区間 ${esc(e.segmentLabel)}</p>
        ${freeEntryVisible(e.date, todayStr()) ? `
        <button type="button" class="jl-btn jl-btn--secondary free-entry-btn" data-free-date="${e.date}">もう一度練習</button>
        <span class="hint">自由練習です。その回の記録は変わりません。</span>` : ""}
      </div>`).join("")}
    ${inRecords ? recordsFooterHtml() : ""}
  </div>`;
  bindRecordsNav();
  loadRecordsCurves();
  app.querySelectorAll(".open-episode").forEach((btn) => {
    btn.onclick = () => showView("today", btn.dataset.date);
  });
  app.querySelectorAll("[data-free-date]").forEach((btn) => {
    btn.onclick = () => showView("free", btn.dataset.freeDate);
  });
}

async function renderWords(inRecords = false) {
  if (!loggedIn) {
    app.innerHTML = (inRecords ? `<div class="sheet">${recordsNavHtml("words")}</div>` : "") +
      emptyState("あ", "ログインすると自分の記録が見られます", "聞き取れなかった言葉はメールアドレスごとに保存されます。ほかの人には見えません。",
      `<button type="button" class="jl-btn jl-btn--primary" data-go-login>ログイン</button>
       <button type="button" class="jl-btn jl-btn--secondary" data-go-today>先に今日の練習を見る</button>`);
    bindRecordsNav();
    bindEmptyActions(null);
    return;
  }
  app.innerHTML = skeletonSheet(4);
  let data, corr = { corrections: [], byType: {}, total: 0 };
  try {
    [data, corr] = await Promise.all([
      api("/api/uncertain-words"),
      api("/api/corrections").catch(() => corr),
    ]);
  } catch (err) {
    app.innerHTML = errorState(err, "words-retry");
    bindEmptyActions(() => renderWords(inRecords));
    return;
  }
  // 边听边记的词已在下のリストにある。止まった言葉と重なる行は出さない
  const missedLines = data.missed.flatMap((m) =>
    dedupeMissedWords(m.text,
      data.uncertainWords.filter((w) => w.date === m.date))
      .map((text) => ({ date: m.date, text })));
  app.innerHTML = `
  <div class="sheet view-in">
    ${inRecords ? recordsNavHtml("words") : ""}
    <h2>聞き取れなかった言葉</h2>
    <h3 class="section-title">止まった言葉</h3>
    ${missedLines.length ? missedLines.map((w) => `
      <div class="word-entry jl-card jl-card--sm"><div class="heard jp">${esc(w.text)}</div>
      <div class="ctx">${fmtDate(w.date)}</div></div>`).join("")
      : `<div class="empty-inline jl-card jl-card--sm"><span>まだ記録がありません。練習で止まった言葉がここに残ります。</span><button type="button" data-go-today>今日の練習へ</button></div>`}
    <h3 class="section-title">聞こえたけれど、意味が分からない言葉</h3>
    ${data.uncertainWords.filter((w) => !pendingWordDeletes.has(w.id)).length ? data.uncertainWords.filter((w) => !pendingWordDeletes.has(w.id)).map((w) => `
      <div class="word-entry jl-card jl-card--sm">
        <span class="state">${esc(WORD_STATUS_LABEL[w.status] || w.status)}・${fmtDate(w.date)}${typeof w.atSec === "number" ? `・動画の${fmtClock(w.atSec)}のところ` : ""}</span>
        <div class="heard jp">${esc(w.heardText)}</div>
        ${w.context ? `<div class="ctx">${esc(w.context)}</div>` : ""}
        ${w.status === "已讲解" ? `
        <dl>
          <dt>読み方</dt><dd class="jp">${esc(w.reading)}</dd>
          <dt>意味</dt><dd lang="zh">${esc(w.meaning)}</dd>
          <dt>違い</dt><dd lang="zh">${esc(w.difference)}</dd>
          <dt>自分の文</dt><dd class="jp">${esc(w.example)}</dd>
        </dl>` : ""}
        <button type="button" class="delete-word" data-id="${w.id}">消す</button>
      </div>`).join("") : `<div class="empty-inline jl-card jl-card--sm"><span>まだ記録がありません。練習で止まった言葉がここに残ります。</span><button type="button" data-go-today>今日の練習へ</button></div>`}
    <h3 class="section-title">AIチェックの間違い${corr.total ? `（合計${corr.total}件）` : ""}</h3>
    ${corr.total ? `${correctionCountsHtml(corr.byType)}
      ${corr.corrections.map((x) => {
        const [jp, zh] = AI_ERROR_LABELS[x.type] || AI_ERROR_LABELS.other;
        return `<div class="word-entry jl-card jl-card--sm">
          <span class="state">${x.issueNo ? `第${x.issueNo}回・` : ""}${fmtDate(x.date)}・${AI_CHECK_KIND_LABELS[x.kind] || x.kind}・${jp}（<span lang="zh">${zh}</span>）</span>
          <div class="heard jp">${esc(x.originalText)}</div>
          ${x.correctedText ? `<div class="corr-fix jp">→ ${esc(x.correctedText)}</div>` : ""}
          ${x.explanation ? `<div class="ctx" lang="zh">${esc(x.explanation)}</div>` : ""}
        </div>`;
      }).join("")}`
      : `<div class="empty-inline jl-card jl-card--sm"><span>まだ記録がありません。自分の文をAIにチェックしてもらうと、間違いがここに残ります。</span><button type="button" data-go-today>今日の練習へ</button></div>`}
    ${inRecords ? recordsFooterHtml() : ""}
  </div>`;
  bindRecordsNav();
  loadRecordsCurves();
  app.querySelectorAll(".delete-word").forEach((btn) => {
    btn.onclick = () => deleteWordWithUndo(btn, Number(btn.dataset.id), null);
  });
  bindEmptyActions(null);
}

// 手机端滚动时底部栏收缩（023 3d）：向下滚 Tab 收成小胶囊、步骤 dock 让位，
// 播放条常驻并下移补位；向上滚／停下／回到顶部／栏内聚焦时恢复。
// 判定：同方向累计 8px；切换后 320ms 内不反转；整屏跳跃与回弹不计数。
(function bindBarFold() {
  const mq = window.matchMedia("(max-width: 880px)");
  let lastY = window.scrollY, acc = 0, holdUntil = 0, stopTimer = null;
  const setFolded = (folded) => {
    if (document.body.classList.contains("bars-folded") === folded) return;
    document.body.classList.toggle("bars-folded", folded);
    holdUntil = Date.now() + 320;
    acc = 0;
  };
  window.addEventListener("scroll", () => {
    const y = window.scrollY;
    const dy = y - lastY;
    lastY = y;
    if (!mq.matches) { setFolded(false); return; }
    clearTimeout(stopTimer);
    stopTimer = setTimeout(() => setFolded(false), 700); // 停下恢复
    const maxY = document.documentElement.scrollHeight - window.innerHeight;
    if (y < 0 || y > maxY) return; // 回弹不计数
    if (y <= 48) { setFolded(false); return; } // 近顶常开
    if (Math.abs(dy) > window.innerHeight) { acc = 0; return; } // 整屏跳跃不计数
    if (Date.now() < holdUntil) return;
    acc = (dy > 0) === (acc > 0) || acc === 0 ? acc + dy : dy;
    if (acc >= 8) setFolded(true);
    else if (acc <= -8) setFolded(false);
  }, { passive: true });
  // 栏内有键盘焦点时不收缩；点收缩中的 Tab 也恢复
  [document.querySelector(".jl-tabbar")].forEach((bar) => {
    if (!bar) return;
    bar.addEventListener("focusin", () => setFolded(false));
    bar.addEventListener("pointerdown", () => setFolded(false));
  });
})();

// /api/me と今日の回を並行に取る（直列だと往復が1回増える）。
// ログイン状態は回データ側でも返るので、表示は待たせない。
api("/api/me").then((me) => {
  loggedIn = me.loggedIn;
  if (me.email) userEmail = me.email;
  renderAuth();
}).catch(() => {});
showView("today");

// ---- AIに聞く：GitHub Secretsで設定したAIサービスに質問する ----
// base_urlとキーはWorkerの中だけ。画面はモデルを選ぶだけ。
// 默认提示词版本号：存的是旧默认时自动升级，用户改过的不动。
const AI_DEFAULT_PROMPT_VERSION = 2;
const AI_OLD_DEFAULT_PROMPTS = [`あなたは日本語の先生です。学生はJLPT N2に合格しましたが、聞くことと話すことがまだ苦手です。
答えるときの約束：
・日本語は簡単で完全な文にしてください。短い文をたくさん使ってください。省略した文は使わないでください。
・難しい言葉や文型は、中国語でも説明してください。
・例文を出すときは、学生の生活（コンビニのアルバイト、仕事探し、面接、日本での生活）の例を1つ入れてください。
・練習の問題の答えは直接言わないでください。ヒントだけください。
・長くしすぎないでください。大切なことだけ言ってください。`];
const AI_DEFAULT_PROMPT = `你是一位精通中文的日语母语老师，正在帮一位中国学习者理解今天的日语精听片段。他已经通过 JLPT N2，但听力和口语还比较弱，现在在东京一边在便利店打工、一边找 Android 工程师的工作。
回答的约定：
・默认用简体中文解释。只有他明确要求用日语回答时，才改用日语。
・日语例句用简单、完整的句子，不要用省略的碎句；每个例句后面带中文意思。
・解释词句时讲清三件事：它在原句里是什么意思、和相近表达有什么区别、一个能套到他生活（便利店打工、求职面试、在日生活）的例句。
・不堆语法术语，先讲人话，必要时再补术语名。
・日语例句里不要混入中文 IT 词汇（比如「接口」「后台」「线程」），要用日语实际的说法。
・练习题不要直接给答案，只给提示。
・不要太长，只讲关键的。`;
function aiResolvePrompt() {
  const set = aiLoad("jld-ai-settings", {});
  const saved = typeof set.prompt === "string" ? set.prompt : "";
  const note = document.getElementById("ai-prompt-note");
  if (!saved || AI_OLD_DEFAULT_PROMPTS.includes(saved.trim())) {
    // 没存过，或存的正是旧默认：自动换成新默认。
    if (saved) { delete set.prompt; set.promptVersion = AI_DEFAULT_PROMPT_VERSION; aiSave("jld-ai-settings", set); }
    if (note) note.hidden = true;
    return AI_DEFAULT_PROMPT;
  }
  // 用户真正改过的：保留，只提示默认已更新。
  if (note) note.hidden = (set.promptVersion || 1) >= AI_DEFAULT_PROMPT_VERSION;
  return saved;
}
const aiState = { histories: new Map(), abort: null, busy: false, config: null,
  models: [], selectedModel: "", comboHi: -1, comboItems: [],
  modelsPromise: null, promptDirty: false };
function aiLoad(key, fallback) {
  try { const v = JSON.parse(localStorage.getItem(key)); return v ?? fallback; }
  catch { return fallback; }
}
function aiSave(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* private mode */ }
}
async function aiLoadModels() {
  if (!loggedIn) return;
  if (!aiState.config) {
    document.getElementById("ai-config-state").textContent = "モデルを読み込んでいます…";
    document.getElementById("ai-model-now").textContent = "読み込んでいます…";
  }
  try { aiState.config = await api("/api/ai/models"); }
  catch { aiState.config = { configured: false, models: [], defaultModel: "" }; }
  const cfg = aiState.config;
  const saved = aiLoad("jld-ai-settings", {}).model;
  // Keep the configured default selectable even if /models omits it.
  aiState.models = cfg.defaultModel && !cfg.models.includes(cfg.defaultModel)
    ? [cfg.defaultModel, ...cfg.models] : cfg.models;
  aiState.selectedModel = aiState.models.includes(saved) ? saved
    : (aiState.models.includes(cfg.defaultModel) ? cfg.defaultModel : (aiState.models[0] || ""));
  aiComboSync();
  // Manual entry always available; a saved model outside the list goes there.
  const custom = document.getElementById("ai-model-custom");
  if (saved && !aiState.models.includes(saved)) custom.value = saved;
  document.getElementById("ai-config-state").textContent = !cfg.configured
    ? "AIがまだ設定されていません。GitHubのSecretsに AI_BASE_URL と AI_API_KEY を追加してください。"
    : (cfg.error || "✓ AIサービスは設定済みです。");
  if (!aiState.promptDirty) {
    document.getElementById("ai-prompt").value = aiResolvePrompt();
    document.getElementById("ai-prompt-save").disabled = true;
  }
}
function aiCurrentModel() {
  // A manually typed model name wins over the picked one.
  return document.getElementById("ai-model-custom").value.trim() ||
    aiState.selectedModel || "";
}
// 020：モデルは数百あるので、探せるコンボボックスにする（選んだ値に✓、今の選択が見える）
function aiComboSync() {
  const input = document.getElementById("ai-model-search");
  const now = document.getElementById("ai-model-now");
  if (input) input.value = aiState.selectedModel || "";
  if (now) now.textContent = aiState.selectedModel
    ? `今のモデル：${aiState.selectedModel}` : "モデルがまだありません。下に名前を書いてください。";
}
function aiComboRender(filter) {
  const list = document.getElementById("ai-model-list");
  const q = String(filter || "").trim().toLowerCase();
  const hits = q ? aiState.models.filter((m) => m.toLowerCase().includes(q)) : aiState.models;
  aiState.comboItems = hits.slice(0, 100); // 数百件でも描くのは100件まで
  aiState.comboHi = aiState.comboItems.indexOf(aiState.selectedModel);
  list.innerHTML = (aiState.comboItems.length
    ? aiState.comboItems.map((m, i) => `<button type="button" role="option" class="ai-model-opt${m === aiState.selectedModel ? " sel" : ""}${i === aiState.comboHi ? " hi" : ""}" data-m="${esc(m)}" aria-selected="${m === aiState.selectedModel}"><span class="ai-model-tick">${m === aiState.selectedModel ? "✓" : ""}</span>${esc(m)}</button>`).join("")
      + (hits.length > 100 ? `<p class="ai-model-more">ほか${hits.length - 100}件あります。もっと絞ってください。</p>` : "")
    : `<p class="ai-model-more">見つかりません。下にモデル名を書いても大丈夫です。</p>`);
  list.querySelectorAll(".ai-model-opt").forEach((b) => {
    b.onmousedown = (e) => { e.preventDefault(); aiComboPick(b.dataset.m); };
  });
}
function aiComboOpen() {
  const list = document.getElementById("ai-model-list");
  const input = document.getElementById("ai-model-search");
  aiComboRender(input.value === aiState.selectedModel ? "" : input.value);
  list.hidden = false;
  input.setAttribute("aria-expanded", "true");
  list.querySelector(".ai-model-opt.sel")?.scrollIntoView({ block: "nearest" });
}
function aiComboClose(revert = true) {
  const list = document.getElementById("ai-model-list");
  const input = document.getElementById("ai-model-search");
  list.hidden = true;
  input.setAttribute("aria-expanded", "false");
  if (revert) input.value = aiState.selectedModel || "";
}
function aiComboPick(m) {
  aiState.selectedModel = m;
  const set = aiLoad("jld-ai-settings", {}); set.model = m; aiSave("jld-ai-settings", set);
  aiComboSync(); aiComboClose(false);
  document.getElementById("ai-model-search").value = m;
}
function aiComboHiMove(d) {
  const list = document.getElementById("ai-model-list");
  if (list.hidden) { aiComboOpen(); return; }
  const n = aiState.comboItems.length; if (!n) return;
  aiState.comboHi = (aiState.comboHi + d + n) % n;
  list.querySelectorAll(".ai-model-opt").forEach((el, i) =>
    el.classList.toggle("hi", i === aiState.comboHi));
  list.querySelectorAll(".ai-model-opt")[aiState.comboHi]
    ?.scrollIntoView({ block: "nearest" });
}
function aiEpisodeContext() {
  const ep = current?.episode;
  if (!ep) return { text: "", hasTranscript: false };
  const frames = (ep.expressions || []).map((e) =>
    `・${e.text}${e.original ? `（音声の文：${e.original}）` : ""}`).join("\n");
  let text = `今日の練習：第${ep.issueNo}回「${ep.title}」（${ep.channel}）、区間 ${ep.segmentLabel}。\n文のフレーム：\n${frames}`;
  const hasTranscript = Boolean(ep.transcriptText);
  if (hasTranscript) text += `\nスクリプト：\n${ep.transcriptText.slice(0, 6000)}`;
  return { text, hasTranscript };
}
function aiHistory() {
  const key = current?.episode?.date || "general";
  if (!aiState.histories.has(key)) aiState.histories.set(key, []);
  return aiState.histories.get(key);
}
function aiNearBottom() {
  const box = document.getElementById("ai-messages");
  return box.scrollHeight - box.scrollTop - box.clientHeight < 90;
}
// 030：流れている途中の半端な ** や ` を見せない。閉じた記号だけ効かせる
function aiMd(text, streaming) {
  let s = String(text);
  if (streaming) {
    if ((s.match(/\*\*/g) || []).length % 2) s = s.replace(/\*\*[^*]*$/, (m) => m.slice(2));
    if ((s.match(/`/g) || []).length % 2) s = s.replace(/`([^`]*)$/, "$1");
    s = s.replace(/\*$/, "");
  }
  return esc(s)
    .replace(/\*\*([^*]+)\*\*/g, "<b>$1</b>")
    .replace(/`([^`]+)`/g, "<code>$1</code>");
}
function aiRenderMessages() {
  const box = document.getElementById("ai-messages");
  const hist = aiHistory();
  box.innerHTML = hist.length ? hist.map((m, i) =>
    `<div class="ai-msg ${m.role}${i === hist.length - 1 ? " ai-msg-in" : ""}"><span class="ai-msg-who">${m.role === "user" ? "あなた" : "AI"}</span><div class="ai-msg-body">${m.content === "…" ? '<span class="ai-thinking" aria-label="考えています"><i></i><i></i><i></i></span>' : aiMd(m.content, false)}</div></div>`).join("")
    : `<p class="ai-empty">分からない文や言葉を聞いてください。上のボタンからでも大丈夫です。</p>`;
  box.scrollTop = box.scrollHeight;
}
let aiStreamQueued = false;
function aiStreamUpdate(reply) {
  // delta毎にinnerHTML+強制レイアウトすると長文で固まる。rAFで間引く
  if (aiStreamQueued) return;
  aiStreamQueued = true;
  requestAnimationFrame(() => { aiStreamQueued = false; aiStreamPaint(reply); });
}
function aiStreamPaint(reply) {
  const bodies = document.querySelectorAll("#ai-messages .ai-msg.assistant .ai-msg-body");
  const el = bodies[bodies.length - 1];
  if (!el) { aiRenderMessages(); return; }
  const stick = aiNearBottom();
  el.innerHTML = aiMd(reply.content, true);
  if (stick) {
    const box = document.getElementById("ai-messages");
    box.scrollTop = box.scrollHeight;
  }
}
// 設定は歯車の二级入口：既定は会話だけ。開閉で会話の状態はそのまま残る
function aiSetSettings(open, focusGear = false) {
  const panel = document.getElementById("ai-panel");
  panel.classList.toggle("settings-open", open);
  document.getElementById("ai-settings").hidden = !open;
  document.getElementById("ai-gear").setAttribute("aria-expanded", String(open));
  if (!open) aiComboClose(true);
  if (focusGear) document.getElementById("ai-gear").focus();
}
function aiSyncPanelChrome() {
  document.getElementById("ai-login-note").hidden = loggedIn;
  document.getElementById("ai-form").hidden = !loggedIn;
  document.getElementById("ai-quick").hidden = !loggedIn;
  document.getElementById("ai-gear").hidden = !loggedIn;
  if (!loggedIn) aiSetSettings(false);
  const ep = current?.episode;
  document.getElementById("ai-sub").textContent = ep
    ? `第${ep.issueNo}回「${ep.title}」について質問できます。`
    : "日本語の質問ができます。";
  const { hasTranscript } = aiEpisodeContext();
  document.getElementById("ai-context-note").textContent = hasTranscript
    ? "今日のタイトル、フレーム、スクリプトを、設定したAIサービスにだけ送ります。"
    : "今日のタイトルとフレームを、設定したAIサービスにだけ送ります。";
}
async function aiOpen() {
  const panel = document.getElementById("ai-panel");
  panel.classList.remove("closing");
  aiSetSettings(false); // 開くたび会話から
  aiSyncPanelChrome(); // 028：既知の状態で先に描く。awaitの後で跳ねさせない
  aiRenderMessages();
  panel.hidden = false;
  const scrim = document.getElementById("ai-scrim");
  scrim.hidden = false;
  requestAnimationFrame(() => scrim.classList.add("on"));
  document.body.classList.add("ai-open");
  try {
    const me = await api("/api/me");
    loggedIn = me.loggedIn;
    if (me.email) userEmail = me.email;
  } catch { /* keep known state */ }
  aiSyncPanelChrome();
  // 017：モデル取得で会話表示を待たせない。送信時に必要なら待つ
  aiState.modelsPromise = aiLoadModels();
  if (window.matchMedia("(hover: hover) and (pointer: fine)").matches
      && !panel.classList.contains("settings-open")) {
    document.getElementById("ai-input").focus();
  }
}
function aiClose() {
  const panel = document.getElementById("ai-panel");
  if (panel.hidden || panel.classList.contains("closing")) return;
  const scrim = document.getElementById("ai-scrim");
  const done = () => {
    panel.hidden = true; panel.classList.remove("closing");
    aiSetSettings(false);
    scrim.hidden = true; scrim.classList.remove("on");
    document.body.classList.remove("ai-open");
    document.getElementById("ai-open-btn")?.focus(); // 閉じたら開いたボタンへ焦点を戻す（009）
  };
  // 009/027：入ってきた向きへ滑って出る。遮罩も一緒に消える
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) { done(); return; }
  panel.classList.add("closing");
  scrim.classList.remove("on");
  setTimeout(done, 250);
}
async function aiSend(text) {
  const question = String(text || "").trim();
  if (!question || aiState.busy) return;
  const hist = aiHistory();
  hist.push({ role: "user", content: question });
  aiRenderMessages();
  if (!aiCurrentModel() && aiState.modelsPromise) await aiState.modelsPromise;
  const model = aiCurrentModel();
  if (!model) {
    hist.push({ role: "assistant", content: "モデルを選んでください。右上の歯車から設定を開いてください。" });
    aiRenderMessages();
    aiSetSettings(true);
    document.getElementById("ai-model-search").focus();
    return;
  }
  const set = aiLoad("jld-ai-settings", {});
  set.model = model;
  aiSave("jld-ai-settings", set);
  const prompt = document.getElementById("ai-prompt").value.trim() || AI_DEFAULT_PROMPT;
  const { text: ctx } = aiEpisodeContext();
  const messages = [
    { role: "system", content: ctx ? `${prompt}\n\n${ctx}` : prompt },
    ...hist.slice(-12),
  ];
  aiState.busy = true;
  aiState.abort = new AbortController();
  document.querySelectorAll("#ai-quick button").forEach((b) => { b.disabled = true; });
  document.getElementById("ai-send").hidden = true;
  document.getElementById("ai-stop").hidden = false;
  const reply = { role: "assistant", content: "…" };
  hist.push(reply);
  aiRenderMessages();
  try {
    const res = await fetch("/api/ai/chat", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model, messages, stream: true }),
      signal: aiState.abort.signal,
    });
    const type = res.headers.get("content-type") || "";
    if (!res.ok || !type.includes("text/event-stream")) {
      const data = await res.json().catch(() => ({}));
      const detail = data.error?.message || data.error || `うまくいきませんでした（${res.status}）`;
      reply.content = `エラー：${detail}`;
    } else {
      reply.content = "";
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buf = "";
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        const lines = buf.split("\n");
        buf = lines.pop();
        for (const line of lines) {
          const t = line.trim();
          if (!t.startsWith("data:")) continue;
          const payload = t.slice(5).trim();
          if (payload === "[DONE]") continue;
          try {
            const delta = JSON.parse(payload).choices?.[0]?.delta?.content;
            if (delta) { reply.content += delta; aiStreamUpdate(reply); }
          } catch { /* keep-alive line */ }
        }
      }
      if (!reply.content) reply.content = "返事が空でした。もう一度試してください。";
    }
  } catch (err) {
    reply.content = err.name === "AbortError"
      ? (reply.content === "…" ? "止めました。" : reply.content)
      : "ネットにつながりませんでした。もう一度試してください。";
  } finally {
    aiState.busy = false;
    aiState.abort = null;
    document.querySelectorAll("#ai-quick button").forEach((b) => { b.disabled = false; });
    document.getElementById("ai-send").hidden = false;
    document.getElementById("ai-stop").hidden = true;
    aiRenderMessages();
  }
}
document.getElementById("ai-open-btn").onclick = aiOpen;
document.getElementById("ai-gear").onclick = () => {
  const open = !document.getElementById("ai-panel").classList.contains("settings-open");
  aiSetSettings(open);
  if (open && window.matchMedia("(hover: hover) and (pointer: fine)").matches) {
    document.getElementById("ai-model-search").focus();
  }
};
document.getElementById("ai-prompt").addEventListener("input", () => {
  aiState.promptDirty = true;
  document.getElementById("ai-prompt-save").disabled = false;
});
document.getElementById("ai-close").onclick = aiClose;
document.getElementById("ai-scrim").onclick = aiClose; // 009：外を押したら閉じる
// モデル・コンボボックスの操作
(() => {
  const input = document.getElementById("ai-model-search");
  const list = document.getElementById("ai-model-list");
  input.addEventListener("focus", aiComboOpen);
  input.addEventListener("input", () => { aiComboRender(input.value); list.hidden = false;
    input.setAttribute("aria-expanded", "true"); });
  input.addEventListener("blur", () => setTimeout(() => aiComboClose(true), 120));
  input.addEventListener("keydown", (e) => {
    if (e.key === "ArrowDown") { e.preventDefault(); aiComboHiMove(1); }
    else if (e.key === "ArrowUp") { e.preventDefault(); aiComboHiMove(-1); }
    else if (e.key === "Enter" && !list.hidden && aiState.comboItems[aiState.comboHi]) {
      e.preventDefault(); aiComboPick(aiState.comboItems[aiState.comboHi]);
    } else if (e.key === "Escape" && !list.hidden) { e.stopPropagation(); aiComboClose(true); }
  });
  document.getElementById("ai-combo-btn").onclick = () => {
    if (list.hidden) { input.focus(); aiComboOpen(); } else aiComboClose(true);
  };
})();
document.getElementById("ai-login-btn").onclick = () => { location.href = "/api/login"; };
document.getElementById("ai-prompt-save").onclick = () => {
  const set = aiLoad("jld-ai-settings", {});
  set.prompt = document.getElementById("ai-prompt").value;
  set.promptVersion = AI_DEFAULT_PROMPT_VERSION;
  aiSave("jld-ai-settings", set);
  aiState.promptDirty = false;
  document.getElementById("ai-prompt-save").disabled = true;
  document.getElementById("ai-prompt-note").hidden = true;
  showToast("プロンプトを保存しました");
};
document.getElementById("ai-prompt-reset").onclick = () => {
  const set = aiLoad("jld-ai-settings", {});
  delete set.prompt;
  set.promptVersion = AI_DEFAULT_PROMPT_VERSION;
  aiSave("jld-ai-settings", set);
  document.getElementById("ai-prompt-note").hidden = true;
  document.getElementById("ai-prompt").value = AI_DEFAULT_PROMPT;
  aiState.promptDirty = false;
  document.getElementById("ai-prompt-save").disabled = true;
  showToast("最初のプロンプトに戻しました");
};
document.querySelectorAll("#ai-quick button").forEach((b) => {
  b.onclick = () => aiSend(b.dataset.q);
});
function aiSyncComposer() {
  const input = document.getElementById("ai-input");
  document.getElementById("ai-send").disabled = !input.value.trim();
  input.style.height = "auto";
  input.style.height = `${Math.min(input.scrollHeight, 132)}px`;
}
document.getElementById("ai-input").addEventListener("input", aiSyncComposer);
document.getElementById("ai-input").addEventListener("keydown", (e) => {
  // Shift+Enter / Cmd+Enter / Ctrl+Enter で送信。Enterだけは改行のまま
  if (e.key === "Enter" && !e.isComposing &&
      (e.shiftKey || e.metaKey || e.ctrlKey)) {
    e.preventDefault();
    document.getElementById("ai-form").requestSubmit();
  }
});
document.getElementById("ai-form").onsubmit = (e) => {
  e.preventDefault();
  const input = document.getElementById("ai-input");
  const text = input.value;
  input.value = "";
  aiSyncComposer();
  aiSend(text);
};
document.getElementById("ai-stop").onclick = () => aiState.abort?.abort();
document.addEventListener("keydown", (e) => {
  const panel = document.getElementById("ai-panel");
  if (panel.hidden) return;
  if (e.key === "Escape") {
    // 009：一段ずつ戻る。一覧 → 設定 → パネル
    if (!document.getElementById("ai-model-list").hidden) aiComboClose(true);
    else if (panel.classList.contains("settings-open")) aiSetSettings(false, true);
    else aiClose();
  } else if (e.key === "Tab") {
    // aria-modal：焦点をパネルの中だけ回す
    const items = [...panel.querySelectorAll(
      "button:not([disabled]), input, textarea, [tabindex]")]
      .filter((el) => el.offsetParent !== null);
    if (!items.length) return;
    const first = items[0], last = items[items.length - 1];
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  }
});

// ---- 右クリックメニュー：練習の内容で言葉を選んで、AIに聞く ----
// 内容区（#app：スクリプト・問題・フレーム・詳しい解説など）で選択があるときだけ
// ネイティブメニューを置き換える。入力欄の中と、タッチの長押しはそのまま。
const ctxMenu = document.createElement("div");
ctxMenu.className = "ctx-menu";
ctxMenu.id = "ctx-menu";
ctxMenu.setAttribute("role", "menu");
ctxMenu.setAttribute("aria-label", "選んだ言葉のメニュー");
ctxMenu.hidden = true;
ctxMenu.innerHTML = `
  <p class="ctx-quote jp" id="ctx-quote"></p>
  <button type="button" role="menuitem" tabindex="-1" data-ctx="explain"></button>
  <button type="button" role="menuitem" tabindex="-1" data-ctx="examples"></button>
  <button type="button" role="menuitem" tabindex="-1" data-ctx="diff"></button>
  <div class="ctx-sep" role="separator"></div>
  <button type="button" role="menuitem" tabindex="-1" data-ctx="copy">コピー</button>
  <button type="button" role="menuitem" tabindex="-1" data-ctx="add"></button>`;
document.body.appendChild(ctxMenu);
let ctxSel = "";
let ctxLastPointer = "";
document.addEventListener("pointerdown", (e) => { ctxLastPointer = e.pointerType || ""; }, true);

function ctxClose() { ctxMenu.hidden = true; }
function ctxItems() { return [...ctxMenu.querySelectorAll("[data-ctx]")]; }
function ctxSyncLabels() {
  const need = loggedIn ? "" : '<span class="ctx-need">ログインが必要</span>';
  const label = {
    explain: `AIに聞く：意味を説明${need}`,
    examples: `AIに聞く：例文を作る${need}`,
    diff: `AIに聞く：似た表現との違い${need}`,
    add: `「分からない言葉」へ追加${need}`,
  };
  ctxItems().forEach((b) => { if (label[b.dataset.ctx]) b.innerHTML = label[b.dataset.ctx]; });
  document.getElementById("ctx-quote").textContent = `「${ctxSel}」`;
}
function ctxOpen(x, y) {
  ctxSyncLabels();
  ctxMenu.hidden = false;
  const w = ctxMenu.offsetWidth, h = ctxMenu.offsetHeight, pad = 8;
  // 画面の端では内側へ寄せる。下に入らなければカーソルの上に出す。
  const left = Math.max(pad, Math.min(x, window.innerWidth - w - pad));
  const top = y + h + pad > window.innerHeight
    ? Math.max(pad, y - h) : Math.max(pad, y);
  ctxMenu.style.left = `${left}px`;
  ctxMenu.style.top = `${top}px`;
  ctxMenu.style.setProperty("--ctx-origin",
    `${top < y ? "bottom" : "top"} ${left < x ? "right" : "left"}`);
  ctxItems()[0]?.focus();
}
document.addEventListener("contextmenu", (e) => {
  if (ctxMenu.contains(e.target)) { e.preventDefault(); return; }
  const t = e.target;
  const sel = window.getSelection();
  const text = sel && !sel.isCollapsed ? sel.toString().trim() : "";
  // タッチ長押し・入力欄・内容区外・選択なしはネイティブメニューのまま
  if (!ctxShouldOpen({
    inMenu: false, pointerType: e.pointerType, lastPointer: ctxLastPointer,
    inInput: Boolean(t.closest?.("input, textarea, select, [contenteditable]")),
    inApp: Boolean(t.closest?.("#app")),
    selectionText: text,
    anchorInApp: Boolean(sel && document.getElementById("app").contains(sel.anchorNode)),
  })) return;
  e.preventDefault();
  ctxSel = text.slice(0, 1000);
  let { clientX: x, clientY: y } = e;
  if (!x && !y) { // キーボードのメニューキー：選択範囲の場所に出す
    const r = sel.getRangeAt(0).getBoundingClientRect();
    x = r.left; y = r.bottom + 4;
  }
  ctxOpen(x, y);
});
document.addEventListener("pointerdown", (e) => {
  if (!ctxMenu.hidden && !ctxMenu.contains(e.target)) ctxClose();
}, true);
window.addEventListener("scroll", () => { if (!ctxMenu.hidden) ctxClose(); }, true);
window.addEventListener("resize", ctxClose);
window.addEventListener("blur", ctxClose);
ctxMenu.addEventListener("mousedown", (e) => e.preventDefault()); // 選択を消さない
ctxMenu.addEventListener("keydown", (e) => {
  const items = ctxItems();
  const i = items.indexOf(document.activeElement);
  if (e.key === "Escape") { e.preventDefault(); ctxClose(); }
  else if (e.key === "ArrowDown") { e.preventDefault(); items[(i + 1) % items.length].focus(); }
  else if (e.key === "ArrowUp") { e.preventDefault(); items[(i - 1 + items.length) % items.length].focus(); }
  else if (e.key === "Home") { e.preventDefault(); items[0].focus(); }
  else if (e.key === "End") { e.preventDefault(); items[items.length - 1].focus(); }
  else if (e.key === "Tab") ctxClose();
});
ctxItems().forEach((b) => {
  b.addEventListener("pointerenter", () => b.focus());
  b.onclick = () => ctxAction(b.dataset.ctx);
});
const CTX_QUESTIONS = {
  explain: (s) => `引用：「${s}」\nこの引用の意味を説明してください。元の文の中でどういう意味かも教えてください。`,
  examples: (s) => `引用：「${s}」\nこの表現を使って、簡単で完全な例文を3つ作ってください。私の生活の例も1つ入れてください。`,
  diff: (s) => `引用：「${s}」\nこの表現と似た表現の違いを説明してください。`,
};
async function ctxAsk(kind) {
  const question = CTX_QUESTIONS[kind](ctxSel);
  await aiOpen(); // 文脈（回・フレーム・スクリプトの権限）は通常のAIと同じ
  if (!loggedIn) return; // ログイン案内が出ている
  if (aiState.busy) { // 答えている途中は質問を入力欄に残す
    const input = document.getElementById("ai-input");
    input.value = question;
    aiSyncComposer();
    showToast("AIが答えています。終わったら送ってください");
    return;
  }
  aiSend(question);
}
async function ctxAddWord() {
  if (!loggedIn) {
    showToast("ログインすると保存できます", {
      actionLabel: "ログイン", onAction: () => { location.href = "/api/login"; },
    });
    return;
  }
  if (currentView !== "today" || !current?.episode) {
    showToast("練習の回を開いてから追加してください");
    return;
  }
  // 边听边记と同じ通道：今の再生位置も一緒に残し、重複はサーバーで合并
  await addQuickWord(ctxSel.slice(0, 500),
    captureAtSec(pbNow(), segStart, segEnd));
}
async function ctxCopy() {
  try {
    await navigator.clipboard.writeText(ctxSel);
  } catch { // clipboard APIが使えない環境の控え
    const ta = document.createElement("textarea");
    ta.value = ctxSel;
    ta.style.position = "fixed"; ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    document.execCommand("copy");
    ta.remove();
  }
  showToast("コピーしました");
}
function ctxAction(kind) {
  ctxClose();
  if (kind === "copy") ctxCopy();
  else if (kind === "add") ctxAddWord();
  else ctxAsk(kind);
}

// ---- Onboarding：初めての人へ、4枚だけ。スキップ可、AIパネルと記録から再表示 ----
const ONBOARD_STEPS = [
  { title: "毎日1回、①②で完了です", body: "毎朝6時に新しい回が届きます。①聞く、②聞いて言う、③真似する、確かめる、の順です。①と②が終われば今日は完了です。", zh: "每天一期：听、边听边说、跟读、检验。做完①②就算今天完成。" },
  { title: "① 聞く、② 聞いて言う", body: "1回目は止めないで聞きます。2回目は合図で自動で止まります。ボタンを押している間、一文で言ってください。", zh: "第一遍不停；第二遍在信号处自动暂停，按住按钮用一句话复述。" },
  { title: "③ 真似する、確かめる", body: "止まった文だけ真似します。問題とフレームの口頭回答で確かめます。文字起こしは結果で見られます。", zh: "只跟读卡住的句子；题目和句型口头回答在检验段，逐字稿在结果页。" },
  { title: "もっと練習したいとき", body: "「練習」に復習、もう一段、前の回の練習があります。メモは書く間、音声が止まります。AIにも聞けます。", zh: "想多练去「練習」：复习、加练段、旧期重练。边听边记打字自动暂停。" },
];
let onboardIdx = 0;
function onboardRender() {
  const st = ONBOARD_STEPS[onboardIdx];
  document.getElementById("onboard-kicker").textContent = `使い方 ${onboardIdx + 1} / ${ONBOARD_STEPS.length}`;
  document.getElementById("onboard-title").textContent = st.title;
  document.getElementById("onboard-body").textContent = st.body;
  document.getElementById("onboard-zh").textContent = st.zh;
  document.getElementById("onboard-dots").innerHTML =
    ONBOARD_STEPS.map((_, i) => `<i class="${i === onboardIdx ? "on" : ""}"></i>`).join("");
  document.getElementById("onboard-back").style.visibility = onboardIdx === 0 ? "hidden" : "visible";
  document.getElementById("onboard-next").textContent =
    onboardIdx === ONBOARD_STEPS.length - 1 ? "始める" : "次へ";
}
let onboardReturnFocus = null;
function onboardOpen() {
  onboardReturnFocus = document.activeElement;
  onboardIdx = 0;
  document.getElementById("onboard-scrim").hidden = false;
  document.getElementById("onboard").hidden = false;
  document.body.classList.add("onboard-lock");
  onboardRender();
  document.getElementById("onboard-next").focus();
}
function onboardClose() {
  document.getElementById("onboard-scrim").hidden = true;
  document.getElementById("onboard").hidden = true;
  document.body.classList.remove("onboard-lock");
  try { localStorage.setItem("jld-onboarded-v1", "1"); } catch {}
  onboardReturnFocus?.focus?.();
}
document.getElementById("onboard-next").onclick = () => {
  if (onboardIdx >= ONBOARD_STEPS.length - 1) onboardClose();
  else { onboardIdx++; onboardRender(); }
};
document.getElementById("onboard-back").onclick = () => {
  if (onboardIdx > 0) { onboardIdx--; onboardRender(); }
};
document.getElementById("onboard-skip").onclick = onboardClose;
document.getElementById("onboard-scrim").onclick = onboardClose;
document.getElementById("howto-btn").onclick = onboardOpen;
document.addEventListener("keydown", (e) => {
  if (document.getElementById("onboard").hidden) return;
  if (e.key === "Escape") onboardClose();
  if (e.key === "Tab") {
    const items = [...document.getElementById("onboard").querySelectorAll("button")]
      .filter((el) => el.offsetParent !== null && el.style.visibility !== "hidden");
    if (items.length) {
      const first = items[0], last = items[items.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    }
  }
  if (e.key === "ArrowRight") document.getElementById("onboard-next").click();
  if (e.key === "ArrowLeft") document.getElementById("onboard-back").click();
});
try {
  if (onboardShouldShow(localStorage.getItem("jld-onboarded-v1"))) onboardOpen();
} catch {}
