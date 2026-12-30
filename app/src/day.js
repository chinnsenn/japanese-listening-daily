// 1日の記録の保存。欄ごとに新しい方を残し、今までの progress・言葉・直しの表にも写す。
import { FIELD_RE, isDayField, mergeField, toProgress, fromProgress, textOf, dayFrom } from "../public/js/core/day.js";
import { CARRY_MAX, afterCarry } from "../public/js/core/carry.js";

const parse = (x, d) => { try { return JSON.parse(x) ?? d; } catch { return d; } };
const str = (x, n) => String(x ?? "").slice(0, n);
const sec = (x) => typeof x === "number" && Number.isFinite(x) ? Math.max(0, Math.min(86400, Math.round(x))) : null;
export const FIX_KINDS = ["mishear", "typo", "grammar"];
const MAX_FIELDS = 300, MAX_VALUE = 8000;

export async function loadFields(env, episodeId, email) {
  const { results } = await env.DB.prepare("SELECT name, value_json, at_ms, dev, other_json FROM day_fields WHERE episode_id = ? AND user_email = ?").bind(episodeId, email).all();
  const out = {};
  for (const r of results) out[r.name] = { v: parse(r.value_json, null), at: r.at_ms, dev: r.dev, other: r.other_json ? parse(r.other_json, null) : null };
  return out;
}
// 画面に渡す形。欄がまだ無い項目は、前の記録から作って足す。
export const viewFields = (stored, progress, ep) => ({ ...fromProgress(progress, ep), ...stored });

// 前からある「聞き取れなかった言葉」も、印として見えるようにする。
export function withWords(fields, words) {
  const known = new Set(Object.entries(fields).filter(([n]) => n.startsWith("mark-")).map(([, f]) => String(f.v?.word || "").trim())), out = { ...fields };
  for (const w of words) { const word = String(w.heard_text).trim(), name = `mark-u${w.id}`; if (!known.has(word) && !out[name]) out[name] = { v: { t: w.at_sec ?? null, word }, at: 0, old: true }; }
  return out;
}

const saveField = (env, episodeId, email, name, f) => env.DB.prepare(
  `INSERT INTO day_fields (episode_id, user_email, name, value_json, at_ms, dev, other_json) VALUES (?, ?, ?, ?, ?, ?, ?)
   ON CONFLICT(episode_id, user_email, name) DO UPDATE SET value_json=excluded.value_json, at_ms=excluded.at_ms, dev=excluded.dev, other_json=excluded.other_json
   WHERE excluded.at_ms >= day_fields.at_ms`,
).bind(episodeId, email, name, JSON.stringify(f.v), f.at, f.dev || "", f.other ? JSON.stringify(f.other) : "");

// body: { now, dev, fields: [{ name, v, at, base, drop }] }
export async function saveDay(env, { ep, episodeId, email, body, progressRow, progress, today }) {
  const list = (Array.isArray(body.fields) ? body.fields : []).filter((f) => f && FIELD_RE.test(f.name) && f.v !== undefined && JSON.stringify(f.v).length <= MAX_VALUE).slice(0, 100);
  if (!list.length) return { fields: {}, status: progress?.status || "not_started" };
  const stored = await loadFields(env, episodeId, email), serverNow = Date.now(), skew = Number.isFinite(body.now) ? serverNow - body.now : 0;
  const out = {}, before = {}, stmts = [];
  let count = Object.keys(stored).length;
  for (const f of list) {
    if (!stored[f.name] && ++count > MAX_FIELDS) break;
    // 端末の時計がずれていても順番が狂わないように、サーバーの時計に直す。
    const at = Math.min(serverNow, Math.max(1, Math.round((Number(f.at) || serverNow) + (Math.abs(skew) > 3000 ? skew : 0))));
    before[f.name] = stored[f.name] || null;
    const merged = mergeField(f.name, stored[f.name], { v: f.v, at, base: Number(f.base) || 0, dev: str(body.dev, 40), drop: Boolean(f.drop) });
    stored[f.name] = out[f.name] = { v: merged.v, at: merged.at, dev: merged.dev, other: merged.other };
    stmts.push(saveField(env, episodeId, email, f.name, merged));
  }
  let status = progress?.status || "not_started";
  if (Object.keys(out).some(isDayField)) {
    const p = toProgress(stored, ep, { ...progress, status: progressRow?.status });
    status = p.status;
    stmts.push(progressStmt(env, episodeId, email, p, progress?.missedWordsText || ""));
    stmts.push(env.DB.prepare("INSERT OR IGNORE INTO active_days (user_email, day) VALUES (?, ?)").bind(email, today));
    if (stored.check && Object.keys(out).some((n) => /^(check|row-\d|whole)$/.test(n))) stmts.push(...checkStmts(env, episodeId, email, dayFrom(stored, ep).check, stored));
    if (out.carry) stmts.push(...await carryStmts(env, episodeId, email, out.carry.v, today));
  }
  await env.DB.batch(stmts);
  for (const name of Object.keys(out)) if (name.startsWith("mark-")) await syncWord(env, episodeId, email, name.slice(5), out[name].v, before[name]?.v);
  return { fields: out, status };
}
function progressStmt(env, episodeId, email, p, missed) {
  return env.DB.prepare(
    `INSERT INTO progress (episode_id, user_email, answers_json, score, blind_done, shadowing_json, missed_words_text, status, notes,
       first_listen_pct, retell_score, retell_transcript, retell_done, retell_skipped, chunk_retells_json, extra_progress_json,
       retell_mode, dictations_json, listen_score, output_score, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
     ON CONFLICT(episode_id, user_email) DO UPDATE SET answers_json=excluded.answers_json, score=excluded.score, blind_done=excluded.blind_done,
       shadowing_json=excluded.shadowing_json, status=excluded.status, notes=excluded.notes, first_listen_pct=excluded.first_listen_pct,
       retell_score=excluded.retell_score, retell_transcript=excluded.retell_transcript, retell_done=excluded.retell_done,
       retell_skipped=excluded.retell_skipped, chunk_retells_json=excluded.chunk_retells_json, extra_progress_json=excluded.extra_progress_json,
       retell_mode=excluded.retell_mode, dictations_json=excluded.dictations_json, listen_score=excluded.listen_score,
       output_score=excluded.output_score, updated_at=datetime('now')`,
  ).bind(episodeId, email, JSON.stringify(p.answers), p.score, p.blindDone, JSON.stringify(p.shadowing), missed, p.status, str(p.notes, 2000), p.firstListenPct,
    p.retellScore, str(p.retellTranscript, 4000), p.retellDone ? 1 : 0, p.retellSkipped ? 1 : 0, JSON.stringify(p.chunkRetells.map((c) => ({ ...c, transcript: str(c.transcript, 400) }))),
    JSON.stringify(p.extraProgress), p.retellMode, JSON.stringify(p.dictations.map((d) => ({ ...d, text: str(d.text, 200) }))), p.listenScore, p.outputScore);
}
// 直しを ai_corrections にも写す（記録の一覧と、毎日の教材選びが読む）。
function checkStmts(env, episodeId, email, check, fields) {
  const del = env.DB.prepare("DELETE FROM ai_corrections WHERE user_email = ? AND episode_id = ? AND kind = 'retell'").bind(email, episodeId);
  const rows = (Array.isArray(check?.fixes) ? check.fixes : []).filter((f) => f && FIX_KINDS.includes(f.kind)).slice(0, 30);
  return [del, ...rows.map((f) => { const src = fields[f.row === "w" ? "whole" : `row-${f.row}`]?.v; return env.DB.prepare(
    `INSERT INTO ai_corrections (episode_id, user_email, kind, original_text, error_type, error_original, corrected_text, explanation, input_mode) VALUES (?, ?, 'retell', ?, ?, ?, ?, ?, ?)`,
  ).bind(episodeId, email, str(textOf(src), 2000), f.kind, str(f.wrong, 200), str(f.right, 200), str(f.zh, 500), src?.mode === "voice" ? "voice" : "type"); })];
}
// 選ばれた3枚をカードにする。もう始めたカードの回数は変えない。
async function carryStmts(env, episodeId, email, carry, today) {
  const cards = (Array.isArray(carry?.cards) ? carry.cards : []).filter((c) => c && c.id && c.answer).slice(0, CARRY_MAX), ids = cards.map((c) => str(c.id, 60));
  const { results } = await env.DB.prepare("SELECT id, source, last_on FROM cards WHERE episode_id = ? AND user_email = ?").bind(episodeId, email).all();
  const gone = results.filter((r) => !ids.includes(r.source) && !r.last_on).map((r) => env.DB.prepare("DELETE FROM cards WHERE id = ? AND user_email = ?").bind(r.id, email));
  return [...gone, ...cards.map((c) => env.DB.prepare(
    `INSERT INTO cards (episode_id, user_email, source, card_json, due_date) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(episode_id, user_email, source) DO UPDATE SET card_json=excluded.card_json`,
  ).bind(episodeId, email, str(c.id, 60), JSON.stringify({ kind: str(c.kind, 10), front: str(c.front, 600), answer: str(c.answer, 600), reading: str(c.reading, 100), mine: str(c.mine, 300), full: str(c.full, 600), zh: str(c.zh, 500), t: sec(c.t), end: sec(c.end) }), addDay(today, 1)))];
}
const addDay = (d, n) => { const x = new Date(`${d}T00:00:00Z`); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };

// 印に言葉があれば「聞き取れなかった言葉」にも入れる。u12 のような名前は、前からある言葉。
async function syncWord(env, episodeId, email, id, v, was) {
  const word = str(v?.word, 500).trim(), old = str(was?.word, 500).trim(), at = sec(v?.t);
  const legacy = id.match(/^u(\d+)$/);
  const row = legacy ? await env.DB.prepare("SELECT * FROM uncertain_words WHERE id = ? AND user_email = ?").bind(Number(legacy[1]), email).first()
    : old ? await env.DB.prepare("SELECT * FROM uncertain_words WHERE episode_id = ? AND user_email = ? AND heard_text = ?").bind(episodeId, email, old).first() : null;
  if (v?.gone || !word) { if (row) await env.DB.prepare("DELETE FROM uncertain_words WHERE id = ? AND user_email = ?").bind(row.id, email).run(); return; }
  if (row) {
    if (row.heard_text !== word) await env.DB.prepare(`UPDATE uncertain_words SET heard_text = ?, at_sec = ?, status = '待讲解', reading = '', meaning = '', difference = '', example = '', updated_at = datetime('now') WHERE id = ? AND user_email = ?`).bind(word, at, row.id, email).run();
    return;
  }
  const same = await env.DB.prepare("SELECT * FROM uncertain_words WHERE episode_id = ? AND user_email = ? AND heard_text = ?").bind(episodeId, email, word).first();
  if (!same) await env.DB.prepare("INSERT INTO uncertain_words (episode_id, user_email, heard_text, context, at_sec) VALUES (?, ?, ?, ?, ?)").bind(episodeId, email, word, str(v?.context, 500), at).run();
}

// 前の画面が開いたままの端末は PUT /api/progress に書く。その文も欄に入れて、消えないようにする。
export async function absorbProgress(env, { ep, episodeId, email, progress }) {
  const stored = await loadFields(env, episodeId, email); if (!Object.keys(stored).length) return;
  const now = Date.now(), next = fromProgress(progress, ep);
  for (const [name, f] of Object.entries(next)) {
    const cur = stored[name]; if (name === "opened" || (cur && textOf(cur.v) === textOf(f.v) && (typeof f.v === "object" || cur.v === f.v))) continue;
    const m = mergeField(name, cur, { v: f.v, at: f.at || now, base: 0, dev: "前の画面" });
    if (m.changed || m.other !== cur?.other) await saveField(env, episodeId, email, name, m).run();
  }
}

// ---- 昨日の続き ----
export async function dueCards(env, email, today) {
  const { results } = await env.DB.prepare(
    `SELECT c.*, e.date AS date, e.issue_no AS issue_no, e.video_id AS video_id FROM cards c JOIN episodes e ON e.id = c.episode_id
     WHERE c.user_email = ? AND c.done_at IS NULL AND c.due_date <= ? ORDER BY c.due_date ASC, c.id ASC LIMIT ?`).bind(email, today, CARRY_MAX).all();
  return results.map(cardView);
}
export const cardView = (r) => ({ id: r.id, date: r.date, issueNo: r.issue_no, videoId: r.video_id, streak: r.streak, due: r.due_date, done: Boolean(r.done_at), ...parse(r.card_json, {}) });
export async function answerCard(env, email, id, ok, today) {
  const row = await env.DB.prepare("SELECT * FROM cards WHERE id = ? AND user_email = ?").bind(id, email).first();
  if (!row) return null;
  if (row.last_on === today) return { id, streak: row.streak, done: Boolean(row.done_at) }; // 送り直しを2回数えない
  const next = afterCarry({ streak: row.streak }, ok);
  await env.DB.prepare(`UPDATE cards SET streak = ?, last_on = ?, due_date = ?, done_at = ${next.done ? "datetime('now')" : "NULL"} WHERE id = ? AND user_email = ?`).bind(next.streak, today, addDay(today, 1), id, email).run();
  await env.DB.prepare("INSERT OR IGNORE INTO active_days (user_email, day) VALUES (?, ?)").bind(email, today).run();
  return { id, streak: next.streak, done: next.done };
}
export async function allCards(env, email) {
  const { results } = await env.DB.prepare(`SELECT c.*, e.date AS date, e.issue_no AS issue_no, e.video_id AS video_id FROM cards c JOIN episodes e ON e.id = c.episode_id WHERE c.user_email = ? ORDER BY c.id DESC LIMIT 200`).bind(email).all();
  return results.map(cardView);
}
