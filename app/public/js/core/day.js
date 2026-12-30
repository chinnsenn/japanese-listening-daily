// 1日分の記録。どの欄も「名前・中身・触った時刻」を別々に持つ（欄どうしは決して混ざらない）。
// 画面は dayFrom で読み、サーバーは toProgress で今までの progress 表にも写す。
import { writtenState, jaLen } from "./text.js";
import { splitParts } from "./play.js";
import { deriveStatus, chunkRetellScore, shadowScore, listenScore, outputScore, wholeScore } from "./score.js";

export const STAGES = ["listen", "write", "check", "use"];
export const FIELD_RE = /^(listened|rating|skipped|whole|answers|opened|check|note|carry|warm|row-[0-3]|use-[lf][0-3]|(mark|peek)-[a-z0-9]{1,24}|ex-[01](-[0-3])?|rev-[37]-[0-5]|free-(listen|retell|shadow)-[a-z0-9]{1,16})$/;
// 文が入る欄。2台で食い違ったら、古い方も捨てずに残す。
export const isTextField = (name) => /^(row-|whole$|note$|use-|ex-\d-|rev-|free-retell)/.test(name);
export const textOf = (v) => typeof v === "string" ? v : String(v?.text || "");
// 復習と自由練習は、その日の完了・点数・連続日数を動かさない。
export const isDayField = (name) => !/^(rev-|free-|warm$)/.test(name);

const cell = (v) => ({ text: "", mode: "type", sec: 0, ...(v && typeof v === "object" ? v : {}) });
export const partsOf = (ep) => splitParts(ep.segmentStartSec, ep.segmentEndSec, ep.retellCheckpoints);
export const shadowLines = (ep) => (ep.stepPrompts?.shadow || []).filter((l) => l && typeof l.t === "number" && l.text).slice(0, 2);

// 原文を見られない人には、公開している短い文だけで比べる。
export function linesFor(ep, transcriptLines) {
  if (Array.isArray(transcriptLines) && transcriptLines.length) return transcriptLines.filter((l) => l.t >= ep.segmentStartSec - 1 && l.t < ep.segmentEndSec);
  const all = [...shadowLines(ep).map((l) => ({ t: l.t, text: l.text })), ...(ep.expressions || []).filter((e) => typeof e.originalT === "number" && e.original).map((e) => ({ t: e.originalT, text: e.original }))];
  return all.sort((a, b) => a.t - b.t).filter((l, i) => !all.slice(0, i).some((x) => x.t === l.t));
}

export function dayFrom(fields, ep) {
  const v = (n, d) => fields[n] ? fields[n].v : d, meta = (n) => ({ at: fields[n]?.at || 0, other: fields[n]?.other || null });
  const items = (prefix) => Object.keys(fields).filter((n) => n.startsWith(prefix)).map((n) => ({ t: null, word: "", ...fields[n].v, id: n.slice(prefix.length) })).filter((m) => !m.gone).sort((a, b) => (a.t ?? 1e9) - (b.t ?? 1e9));
  const rows = partsOf(ep).map((_, i) => ({ ...cell(v(`row-${i}`)), ...meta(`row-${i}`) })), whole = { ...cell(v("whole")), ...meta("whole") };
  // 見てもらった後に文を直したら、もう無い所の指摘は出さない。
  const check = v("check", null), live = (f) => f.kind === "missing" || (f.row === "w" ? whole.text : rows[f.row]?.text || "").includes(f.wrong);
  return {
    listened: Number(v("listened", 0)) || 0, rating: v("rating", null), skipped: Boolean(v("skipped", false)),
    rows, whole,
    answers: (ep.questions || []).map((_, i) => { const a = v("answers", [])?.[i]; return Number.isInteger(a) ? a : null; }),
    opened: Boolean(v("opened", false)), check: check && { ...check, fixes: (check.fixes || []).filter(live) }, note: textOf(v("note", "")),
    marks: items("mark-"), peek: items("peek-"), carry: v("carry", null), warm: Boolean(v("warm", false)),
    use: [...shadowLines(ep).map((l, i) => ({ kind: "line", key: `l${i}`, i, ...cell(v(`use-l${i}`)), ...meta(`use-l${i}`) })),
      ...(ep.expressions || []).slice(0, 4).map((e, i) => ({ kind: "frame", key: `f${i}`, i, ...cell(v(`use-f${i}`)), ...meta(`use-f${i}`) }))],
  };
}
export const rowDone = (r) => writtenState(r.text) === "ok" || (r.mode === "voice" && r.sec > 0);
export const wholeDone = (w) => w.mode === "voice" && w.sec > 0 ? w.sec >= 15 : jaLen(w.text) >= 40;
export function dayState(d) {
  const rows = d.rows.map(rowDone), whole = wholeDone(d.whole), gate = rows.some(Boolean) || whole || d.skipped;
  const answered = d.answers.filter((a) => a !== null).length, use = d.use.filter((u) => u.done).length;
  return { rows, whole, gate, answered, use, finished: d.listened > 0 && gate,
    done: { listen: d.listened > 0 && d.rating !== null, write: (rows.length > 0 && rows.every(Boolean)) || whole || d.skipped, check: d.opened, use: d.use.length > 0 && use >= d.use.length } };
}
export function nextStep(d, pos = 0) {
  const s = dayState(d);
  if (!d.listened && !s.gate) return { stage: "listen", label: pos > 0 ? "続きから聞く" : "始める" };
  if (d.rating === null && d.listened) return { stage: "listen", label: "続きから始める" };
  if (!s.done.write && !d.opened) return { stage: "write", label: d.rows.some((r) => r.text) ? "続きから始める" : "②から始める" };
  if (!d.listened) return { stage: "listen", label: "① 聞くへ" };
  if (!d.opened) return { stage: "check", label: "答え合わせへ" };
  if (!s.done.use) return { stage: "use", label: s.use ? "④の続きへ" : "④ 使うへ" };
  return { stage: "end", label: "今日のページを見る" };
}
// 点数。聞き違いは聞き取りから、打ち間違いと文法はアウトプットから引く。
export function dayScores(d, ep) {
  const s = dayState(d), fixes = d.check?.fixes || null, count = (f) => fixes.filter(f).length;
  const answered = d.answers.length > 0 && d.answers.every((a) => a !== null), right = d.answers.filter((a, i) => a === ep.questions[i]?.answer).length;
  const frames = d.use.filter((u) => u.kind === "frame" && u.res), lines = d.use.filter((u) => u.kind === "line"), errs = (list) => list.length ? list.reduce((a, u) => a + Math.max(u.res.ok ? 0 : 1, u.res.errs?.length || 0), 0) : null;
  const asked = errs(frames.filter((u) => !u.own)), free = errs(frames.filter((u) => u.own)), slips = fixes ? count((f) => f.kind === "typo" || f.kind === "grammar") : null;
  const whole = s.whole || (d.whole.text && jaLen(d.whole.text) >= 10) ? wholeScore({ ...d.whole, frames: (ep.expressions || []).map((e) => e.text) }).score : null;
  return { whole, right: answered ? right : null,
    listen: listenScore({ firstListenPct: d.rating, questionScore: answered ? right : null, questionTotal: d.answers.length, mishearCount: fixes ? count((f) => f.kind === "mishear") : 0 }),
    output: outputScore({ retellScore: whole, chunkScore: s.rows.some(Boolean) ? Math.round(s.rows.filter(Boolean).length / s.rows.length * 100) : null,
      shadowScore: shadowScore(lines.map((u) => u.done)), answerErrorCount: asked, aiErrorCount: slips === null && free === null ? null : (slips || 0) + (free || 0) }) };
}
const SELF = { ok: "ok", mid: "partly", ng: "miss" }, KLES = { ok: "ok", partly: "mid", miss: "ng" };
const iso = (ms) => ms ? new Date(ms).toISOString() : "";

// 欄 → 今までの progress の形。欄が無い項目は、前からある値をそのまま使う。
export function toProgress(fields, ep, old = {}) {
  // 点数は、前からある記録も合わせて計算する。
  const d = dayFrom({ ...fromProgress(old, ep), ...fields }, ep), s = dayState(d), sc = dayScores(d, ep), has = (n) => Boolean(fields[n]), any = (re) => Object.keys(fields).some((n) => re.test(n));
  const keep = (old.chunkRetells || []).filter((c) => !has(`row-${c.i}`));
  const chunks = [...keep, ...d.rows.map((r, i) => has(`row-${i}`) && s.rows[i] ? { i, durationSec: r.mode === "voice" ? r.sec : 0, transcript: r.text, ...(r.mode === "voice" ? {} : { mode: "type", typingSec: Math.round(r.typingSec || 0) }), at: iso(r.at) } : null).filter(Boolean)].sort((a, b) => a.i - b.i);
  const lines = d.use.filter((u) => u.kind === "line"), allLines = lines.length > 0 && lines.every((u) => u.done);
  const p = {
    blindDone: has("listened") ? Math.min(3, d.listened) : old.blindDone || 0, firstListenPct: has("rating") ? d.rating : old.firstListenPct ?? null,
    answers: has("answers") ? d.answers : old.answers || [], score: has("answers") ? sc.right : old.score ?? null,
    // 3つ目は「もう一度」の印だった。2文とも終わったら、3つとも付ける。
    shadowing: any(/^use-l/) ? [0, 1, 2].map((i) => i < 2 ? Boolean(lines[i]?.done) : allLines || Boolean(old.shadowing?.[2])) : old.shadowing || [false, false, false],
    dictations: any(/^use-l/) ? lines.filter((u) => u.mode !== "voice" && u.self).map((u) => ({ i: u.i, text: u.text, self: SELF[u.self] || "partly", at: iso(u.at) })) : old.dictations || [],
    retellTranscript: has("whole") ? d.whole.text : old.retellTranscript || "", retellMode: has("whole") ? (d.whole.mode === "voice" ? "voice" : "type") : old.retellMode || "voice",
    retellDone: has("whole") ? s.whole : Boolean(old.retellDone), retellScore: has("whole") ? (s.whole ? sc.whole : null) : old.retellScore ?? null,
    retellSkipped: has("skipped") ? d.skipped && !s.whole && !s.rows.some(Boolean) : Boolean(old.retellSkipped), notes: has("note") ? d.note : old.notes || "", chunkRetells: chunks,
    extraProgress: any(/^ex-/) ? extraOf(fields, ep, old.extraProgress) : old.extraProgress || [], listenScore: sc.listen, outputScore: sc.output,
  };
  p.status = deriveStatus({ ...p, status: old.status });
  return p;
}
function extraOf(fields, ep, old = []) {
  return (ep.extraSegments || []).slice(0, 2).map((seg, i) => {
    const base = old.find((x) => x.i === i) || { i, blindDone: 0, chunkRetells: [], doneAt: null }, head = fields[`ex-${i}`]?.v || {};
    const rows = [0, 1, 2, 3].map((k) => { const f = fields[`ex-${i}-${k}`]; if (!f) return base.chunkRetells.find((c) => c.i === k); const r = cell(f.v); return rowDone(r) ? { i: k, durationSec: r.mode === "voice" ? r.sec : 0, transcript: r.text, ...(r.mode === "voice" ? {} : { mode: "type", typingSec: 0 }), at: iso(f.at) } : null; }).filter(Boolean);
    return { i, blindDone: Math.max(base.blindDone, Math.min(2, Number(head.heard) || 0)), chunkRetells: rows, doneAt: head.done ? iso(fields[`ex-${i}`].at) : base.doneAt };
  }).filter((x) => x.blindDone || x.chunkRetells.length || x.doneAt);
}
// 前からある progress → 欄。欄がまだ無い項目だけ、表示のために作る。
export function fromProgress(p, ep) {
  if (!p) return {};
  const out = {}, put = (n, v, at = 0) => { out[n] = { v, at, old: true }; }, when = (x) => { const t = Date.parse(x || ""); return Number.isFinite(t) ? t : 0; };
  if (p.blindDone) put("listened", p.blindDone);
  if (p.firstListenPct !== null && p.firstListenPct !== undefined) put("rating", p.firstListenPct);
  if ((p.answers || []).some((a) => Number.isInteger(a))) { put("answers", p.answers); if (p.answers.length >= (ep.questions || []).length) put("opened", true); }
  for (const c of p.chunkRetells || []) if (!c.skipped) put(`row-${c.i}`, { text: c.transcript, mode: c.mode === "type" ? "type" : "voice", sec: c.mode === "type" ? 0 : c.durationSec || 1, typingSec: c.typingSec || 0 }, when(c.at));
  if (p.retellTranscript || p.retellDone) put("whole", { text: p.retellTranscript, mode: p.retellMode || "voice", sec: p.retellMode === "type" ? 0 : p.recordingSec || (p.retellDone ? 15 : 0) });
  if (p.retellSkipped) put("skipped", true);
  if (p.notes) put("note", p.notes);
  shadowLines(ep).forEach((l, i) => { const x = (p.dictations || []).find((y) => y.i === i); if (x) put(`use-l${i}`, { text: x.text, mode: "type", shown: true, self: KLES[x.self], done: true }, when(x.at)); else if (p.shadowing?.[i]) put(`use-l${i}`, { text: "", mode: "voice", rec: 1, self: "ok", done: true }); });
  for (const x of p.extraProgress || []) { put(`ex-${x.i}`, { heard: x.blindDone, done: Boolean(x.doneAt) }); for (const c of x.chunkRetells) if (!c.skipped) put(`ex-${x.i}-${c.i}`, { text: c.transcript, mode: c.mode === "type" ? "type" : "voice", sec: c.durationSec || 0 }, when(c.at)); }
  return out;
}
// サーバーで1つの欄を合わせる。base は、その端末が最後に見た版の時刻。
// 見ていない版があれば食い違い。新しい方を使い、古い文は other に残す。
export function mergeField(name, stored, incoming) {
  const { v, at, base = 0, dev = "", drop } = incoming;
  if (!stored) return { v, at, dev, other: null, changed: true };
  const other = drop ? null : stored.other || null;
  if (stored.at === base || JSON.stringify(stored.v) === JSON.stringify(v)) return { v, at: Math.max(at, stored.at), dev, other, changed: true };
  const win = at >= stored.at ? { v, at, dev } : { v: stored.v, at: stored.at, dev: stored.dev }, lose = at >= stored.at ? stored : { v, at, dev };
  const keep = isTextField(name) && textOf(lose.v).trim() && textOf(lose.v) !== textOf(win.v);
  return { ...win, other: keep ? { v: lose.v, at: lose.at, dev: lose.dev || "" } : other, changed: at >= stored.at };
}
