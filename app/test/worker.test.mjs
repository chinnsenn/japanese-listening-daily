import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import worker from "../src/index.js";

// Minimal in-memory D1 mock: pattern-matches the SQL shapes src/index.js uses.
function makeDb() {
  const episodes = [];
  const progress = new Map();
  const uncertain = [];
  const reviews = new Map();
  const corrections = [];
  const freeSessions = [];
  let nextEpisodeId = 1;
  let nextFreeId = 1;
  let nextUncertainId = 1;
  let nextCorrectionId = 1;

  // created_at is UTC text; JST date is +9h (mirrors the SQL).
  function jstDate(ts) {
    const d = new Date(String(ts).replace(" ", "T") + "Z");
    return Number.isNaN(d) ? null
      : new Date(d.getTime() + 9 * 3600000).toISOString().slice(0, 10);
  }
  function freeView(row) {
    const ep = episodes.find((e) => e.id === row.episode_id);
    return { ...row, date: ep?.date, issue_no: ep?.issue_no };
  }

  function withStatus(row, email = "") {
    const p = progress.get(`${row.id}:${email}`);
    return { ...row, status: p?.status || null,
      p_blind_done: p?.blind_done ?? null, p_score: p?.score ?? null,
      p_first_listen_pct: p?.first_listen_pct ?? null,
      p_retell_score: p?.retell_score ?? null,
      p_retell_done: p?.retell_done ?? null,
      p_retell_skipped: p?.retell_skipped ?? null,
      p_shadowing_json: p?.shadowing_json ?? null,
      p_chunk_retells_json: p?.chunk_retells_json ?? null };
  }

  function prepare(sql) {
    const s = sql.replace(/\s+/g, " ").trim();
    let args = [];
    const stmt = {
      bind(...a) { args = a; return stmt; },
      async first() {
        if (s.includes("ORDER BY (e.date > ?)")) {
          const today = args[1];
          const sorted = [...episodes].sort((x, y) =>
            ((x.date > today) - (y.date > today)) ||
            Math.abs(Date.parse(x.date) - Date.parse(today)) -
            Math.abs(Date.parse(y.date) - Date.parse(today)));
          return sorted[0] ? withStatus(sorted[0], args[0]) : null;
        }
        if (s.includes("FROM episodes e") && s.includes("WHERE e.date = ?")) {
          const row = episodes.find((e) => e.date === args[1]);
          return row ? withStatus(row, args[0]) : null;
        }
        if (s.includes("FROM progress WHERE episode_id = ?")) {
          return progress.get(`${args[0]}:${args[1]}`) || null;
        }
        if (s.includes("FROM uncertain_words") && s.includes("heard_text = ?")) {
          return uncertain.find((u) => u.episode_id === args[0] &&
            u.user_email === args[1] && u.heard_text === args[2]) || null;
        }
        if (s.includes("e.transcript_text AS transcript_text")) {
          const u = uncertain.find((x) => x.id === args[0] && x.user_email === args[1]);
          if (!u) return null;
          const ep = episodes.find((e) => e.id === u.episode_id);
          return { at_sec: u.at_sec, transcript_text: ep?.transcript_text || "" };
        }
        if (s.includes("FROM free_sessions")) {
          const row = freeSessions.find((f) => f.id === args[0] &&
            f.user_email === args[1]);
          return row ? freeView(row) : null;
        }
        if (s.includes("FROM uncertain_words WHERE id = ?")) {
          return uncertain.find((u) => u.id === args[0] &&
            u.user_email === args[1]) || null;
        }
        throw new Error(`mock first() unhandled: ${s}`);
      },
      async all() {
        if (s.includes("segment_start_sec AS segment_start_sec")) {
          // Learner summary (issue #8): episodes in [from, to] with the
          // bound user's progress joined (nulls when none).
          const [email, from, to] = args;
          return { results: episodes
            .filter((e) => e.date >= from && e.date <= to)
            .sort((a, b) => a.date.localeCompare(b.date))
            .map((e) => {
              const p = progress.get(`${e.id}:${email}`);
              return { date: e.date, issue_no: e.issue_no, channel: e.channel,
                segment_start_sec: e.segment_start_sec,
                segment_end_sec: e.segment_end_sec,
                questions_json: e.questions_json,
                retell_checkpoints_json: e.retell_checkpoints_json,
                status: p?.status ?? null, blind_done: p?.blind_done ?? null,
                score: p?.score ?? null,
                first_listen_pct: p?.first_listen_pct ?? null,
                retell_score: p?.retell_score ?? null,
                retell_done: p?.retell_done ?? null,
                retell_skipped: p?.retell_skipped ?? null,
                shadowing_json: p?.shadowing_json ?? null,
                chunk_retells_json: p?.chunk_retells_json ?? null,
                answers_json: p?.answers_json ?? null,
                retell_mode: p?.retell_mode ?? null,
                has_retell_text: p?.retell_transcript ? 1 : 0,
                typed_avg_sec: (() => {
                  const typed = JSON.parse(p?.chunk_retells_json || "[]")
                    .filter((c) => c.mode === "type" && !c.skipped);
                  return typed.length
                    ? typed.reduce((a, c) => a + (Number(c.typingSec) || 0), 0) / typed.length
                    : null;
                })(),
                dict_ok: JSON.parse(p?.dictations_json || "[]")
                  .filter((d) => d.self === "ok").length,
                dict_partly: JSON.parse(p?.dictations_json || "[]")
                  .filter((d) => d.self === "partly").length,
                dict_miss: JSON.parse(p?.dictations_json || "[]")
                  .filter((d) => d.self === "miss").length };
            }) };
        }
        if (s.includes("GROUP BY u.heard_text")) {
          const [email, from, to] = args;
          const byWord = new Map();
          for (const u of uncertain.filter((u) => u.user_email === email)) {
            const ep = episodes.find((e) => e.id === u.episode_id);
            if (!ep || ep.date < from || ep.date > to) continue;
            const row = byWord.get(u.heard_text) ||
              { word: u.heard_text, n: 0, last_date: ep.date };
            row.n += 1;
            if (ep.date > row.last_date) row.last_date = ep.date;
            byWord.set(u.heard_text, row);
          }
          return { results: [...byWord.values()].sort((a, b) =>
            b.n - a.n || b.last_date.localeCompare(a.last_date) ||
            a.word.localeCompare(b.word)) };
        }
        if (s.includes("error_type AS error_type") &&
            s.includes("GROUP BY error_type")) {
          const [email, from, to] = args;
          const byType = new Map();
          for (const c of corrections.filter((c) => c.user_email === email)) {
            const ep = episodes.find((e) => e.id === c.episode_id);
            if (!ep || ep.date < from || ep.date > to) continue;
            byType.set(c.error_type, (byType.get(c.error_type) || 0) + 1);
          }
          return { results: [...byType].map(([error_type, n]) =>
            ({ error_type, n })) };
        }
        if (s.includes("original_text AS original_text")) {
          const [email, from, to] = args;
          return { results: corrections
            .filter((c) => c.user_email === email)
            .map((c) => ({ c, ep: episodes.find((e) => e.id === c.episode_id) }))
            .filter(({ ep }) => ep && ep.date >= from && ep.date <= to)
            .sort((a, b) => b.c.id - a.c.id).slice(0, 5)
            .map(({ c, ep }) => ({ date: ep.date, issue_no: ep.issue_no,
              kind: c.kind, error_type: c.error_type,
              original_text: c.original_text,
              corrected_text: c.corrected_text })) };
        }
        if (s.includes("FROM free_sessions")) {
          const mine = freeSessions.filter((f) => f.user_email === args[0]);
          if (s.includes("AS d FROM free_sessions")) { // weekly buckets: JST dates from a bound
            return { results: mine
              .map((f) => ({ d: jstDate(f.created_at) }))
              .filter((r) => r.d && r.d >= args[1]) };
          }
          let i = 1;
          const from = s.includes(">= ?") ? args[i++] : null;
          const to = s.includes("<= ?") ? args[i++] : null;
          return { results: mine
            .filter((f) => (!from || jstDate(f.created_at) >= from) &&
              (!to || jstDate(f.created_at) <= to))
            .sort((a, b) => b.id - a.id).slice(0, 200).map(freeView) };
        }
        if (s.includes("FROM reviews WHERE user_email")) {
          return { results: [...reviews.values()].filter((r) => r.user_email === args[0]) };
        }
        if (s.includes("missed_words_text AS missed_words_text")) {
          return { results: [...episodes].sort((a, b) => a.date.localeCompare(b.date)).map((r) => ({
            ...withStatus(r, args[0]),
            missed_words_text: progress.get(`${r.id}:${args[0]}`)?.missed_words_text || "",
          })) };
        }
        if (s.includes("FROM episodes e") && s.includes("ORDER BY e.date DESC")) {
          return { results: [...episodes].sort((a, b) => b.date.localeCompare(a.date)).map((r) => withStatus(r, args[0])) };
        }
        if (s.includes("substr(e.date, 1, 7) = ?")) {
          return { results: episodes.filter((e) => e.date.startsWith(args[1]))
            .map((r) => withStatus(r, args[0])) };
        }
        if (s.includes("FROM uncertain_words u") && s.includes("WHERE u.episode_id = ?")) {
          return { results: uncertain.filter((u) => u.episode_id === args[0] && u.user_email === args[1])
            .map((u) => ({ ...u, date: episodes.find((e) => e.id === u.episode_id).date })) };
        }
        if (s.includes("FROM uncertain_words u") && s.includes("待讲解")) {
          return { results: uncertain.filter((u) => u.status === "待讲解")
            .map((u) => ({ ...u, date: episodes.find((e) => e.id === u.episode_id).date })) };
        }
        if (s.includes("FROM uncertain_words u")) {
          return { results: uncertain.filter((u) => u.user_email === args[0]).map((u) => ({
            ...u, date: episodes.find((e) => e.id === u.episode_id).date })) };
        }
        if (s.includes("date(datetime(p.updated_at")) {
          const jst = (ts) => {
            const d = new Date(String(ts).replace(" ", "T") + "Z");
            return Number.isNaN(d.getTime()) ? null
              : new Date(d.getTime() + 9 * 3600000).toISOString().slice(0, 10);
          };
          const days = new Set([...progress.values()]
            .filter((p) => p.user_email === args[0] &&
              (p.status !== "not_started" || p.blind_done > 0 ||
               p.score !== null && p.score !== undefined ||
               p.first_listen_pct !== null && p.first_listen_pct !== undefined ||
               (p.extra_progress_json && p.extra_progress_json !== "[]")))
            .map((p) => jst(p.updated_at)).filter(Boolean));
          return { results: [...days].map((d) => ({ d })) };
        }
        if (s.includes("questions_json AS questions_json")) {
          return { results: [...progress.values()]
            .filter((p) => p.user_email === args[0])
            .map((p) => { const ep = episodes.find((e) => e.id === p.episode_id);
              return { date: ep.date, issue_no: ep.issue_no,
                questions_json: ep.questions_json,
                retell_checkpoints_json: ep.retell_checkpoints_json,
                score: p.score ?? null,
                first_listen_pct: p.first_listen_pct ?? null,
                retell_score: p.retell_score ?? null,
                chunk_retells_json: p.chunk_retells_json || "[]",
                shadowing_json: p.shadowing_json || "[]",
                retell_done: p.retell_done || 0,
                has_retell_text: p.retell_transcript ? 1 : 0,
                retell_mode: p.retell_mode || "voice",
                dictations_json: p.dictations_json || "[]" }; })
            .sort((a, b) => a.date.localeCompare(b.date)) };
        }
        if (s.includes("p.retell_score IS NOT NULL")) {
          return { results: [...progress.values()]
            .filter((p) => p.user_email === args[0] &&
              (p.retell_score !== null && p.retell_score !== undefined || p.retell_skipped))
            .map((p) => { const ep = episodes.find((e) => e.id === p.episode_id);
              return { date: ep.date, issue_no: ep.issue_no,
                retell_score: p.retell_score ?? null,
                retell_skipped: p.retell_skipped || 0 }; })
            .sort((a, b) => a.date.localeCompare(b.date)) };
        }
        if (s.includes("p.first_listen_pct IS NOT NULL")) {
          return { results: [...progress.values()]
            .filter((p) => p.user_email === args[0] &&
              p.first_listen_pct !== null && p.first_listen_pct !== undefined)
            .map((p) => { const ep = episodes.find((e) => e.id === p.episode_id);
              return { date: ep.date, issue_no: ep.issue_no,
                first_listen_pct: p.first_listen_pct }; })
            .sort((a, b) => a.date.localeCompare(b.date)) };
        }
        if (s.startsWith("SELECT date, issue_no, title FROM episodes")) {
          return { results: [...episodes].sort((a, b) => a.date.localeCompare(b.date))
            .map((e) => ({ date: e.date, issue_no: e.issue_no, title: e.title })) };
        }
        if (s.includes("GROUP BY c.episode_id")) {
          const byEpKind = new Map();
          for (const c of corrections.filter((c) => c.user_email === args[0])) {
            const ep = episodes.find((e) => e.id === c.episode_id);
            // Learner summary binds [email, from, to]; stats binds [email].
            if (args.length > 1 && (ep.date < args[1] || ep.date > args[2]))
              continue;
            const key = `${ep.date}:${c.kind}`;
            const row = byEpKind.get(key) || { date: ep.date,
              issue_no: ep.issue_no, kind: c.kind, n: 0 };
            row.n += 1;
            byEpKind.set(key, row);
          }
          return { results: [...byEpKind.values()] };
        }
        if (s.includes("FROM ai_corrections c")) {
          return { results: corrections.filter((c) => c.user_email === args[0])
            .sort((a, b) => b.id - a.id).slice(0, args[1])
            .map((c) => { const ep = episodes.find((e) => e.id === c.episode_id);
              return { ...c, date: ep.date, issue_no: ep.issue_no }; }) };
        }
        if (s.includes("GROUP BY error_type")) {
          const byType = new Map();
          for (const c of corrections.filter((c) => c.user_email === args[0])) {
            // Learner summary binds [email, from, to]; summary binds [email].
            if (args.length > 1) {
              const ep = episodes.find((e) => e.id === c.episode_id);
              if (!ep || ep.date < args[1] || ep.date > args[2]) continue;
            }
            byType.set(c.error_type, (byType.get(c.error_type) || 0) + 1);
          }
          return { results: [...byType].map(([error_type, n]) => ({ error_type, n })) };
        }
        if (s.includes("missed_words_text <> ''")) {
          return { results: [...progress.values()].filter((p) => p.user_email === args[0] && p.missed_words_text)
            .map((p) => ({
              date: episodes.find((e) => e.id === p.episode_id).date,
              missed_words_text: p.missed_words_text,
            })) };
        }
        throw new Error(`mock all() unhandled: ${s}`);
      },
      async run() {
        if (s.startsWith("INSERT INTO episodes")) {
          const [date, issue_no, channel, title, youtube_url, video_id,
            segment_start_sec, segment_end_sec, segment_label, transcript_url,
            transcript_locator, transcript_text, questions_json, expressions_json,
            retell_text, apply_text, why_text, study_notes_json, focus_cards_json,
            step_prompts_json, retell_checkpoints_json, extra_segments_json,
            has_transcript, has_study, has_focus, has_step_prompts,
            has_checkpoints, has_extra_segments] = args;
          const existing = episodes.find((e) => e.date === date);
          const row = { date, issue_no, channel, title, youtube_url, video_id,
            segment_start_sec, segment_end_sec, segment_label, transcript_url,
            transcript_locator, transcript_text, questions_json, expressions_json,
            retell_text, apply_text, why_text, study_notes_json, focus_cards_json,
            step_prompts_json, retell_checkpoints_json, extra_segments_json };
          if (existing) {
            const keep = existing.transcript_text;
            const keepStudy = existing.study_notes_json;
            const keepFocus = existing.focus_cards_json;
            const keepStepPrompts = existing.step_prompts_json;
            const keepCheckpoints = existing.retell_checkpoints_json;
            const keepExtraSegments = existing.extra_segments_json;
            Object.assign(existing, row);
            if (!has_transcript) existing.transcript_text = keep;
            if (!has_study) existing.study_notes_json = keepStudy;
            if (!has_focus) existing.focus_cards_json = keepFocus;
            if (!has_step_prompts) existing.step_prompts_json = keepStepPrompts;
            if (!has_checkpoints) existing.retell_checkpoints_json = keepCheckpoints;
            if (!has_extra_segments) existing.extra_segments_json = keepExtraSegments;
          }
          else episodes.push({ id: nextEpisodeId++, ...row });
          return { meta: {} };
        }
        if (s.startsWith("INSERT INTO progress")) {
          const [episode_id, user_email, answers_json, score, blind_done, shadowing_json,
            missed_words_text, status, notes, first_listen_pct,
            retell_score, retell_transcript, retell_done, retell_skipped,
            chunk_retells_json, extra_progress_json,
            retell_mode, dictations_json] = args;
          progress.set(`${episode_id}:${user_email}`, { episode_id, user_email,
            answers_json, score, blind_done, shadowing_json, missed_words_text,
            status, notes, first_listen_pct: first_listen_pct ?? null,
            retell_score: retell_score ?? null,
            retell_transcript: retell_transcript || "",
            retell_done: retell_done || 0, retell_skipped: retell_skipped || 0,
            chunk_retells_json: chunk_retells_json || "[]",
            extra_progress_json: extra_progress_json || "[]",
            retell_mode: retell_mode || "voice",
            dictations_json: dictations_json || "[]",
            updated_at: "now" });
          return { meta: {} };
        }
        if (s.startsWith("INSERT INTO reviews")) {
          const [episode_id, user_email, offset_days, due_date, sentences_json] = args;
          const key = `${episode_id}:${user_email}:${offset_days}`;
          const prev = reviews.get(key);
          const complete = s.includes("COALESCE(reviews.done_at");
          reviews.set(key, { episode_id, user_email, offset_days, due_date, sentences_json,
            done_at: complete ? (prev?.done_at || "now") : (prev?.done_at || null) });
          return { meta: {} };
        }
        if (s.startsWith("INSERT INTO uncertain_words")) {
          const [episode_id, user_email, heard_text, context, at_sec] = args;
          const row = { id: nextUncertainId++, episode_id, user_email, heard_text, context,
            at_sec: at_sec ?? null,
            status: "待讲解", reading: "", meaning: "", difference: "", example: "",
            created_at: "now" };
          uncertain.push(row);
          return { meta: { last_row_id: row.id } };
        }
        if (s.startsWith("DELETE FROM uncertain_words")) {
          const i = uncertain.findIndex((u) => u.id === args[0] && u.user_email === args[1]);
          if (i >= 0) uncertain.splice(i, 1);
          return { meta: {} };
        }
        if (s.startsWith("UPDATE uncertain_words") && s.includes("COALESCE(at_sec")) {
          const [at_sec, context, id, user_email] = args;
          const row = uncertain.find((u) => u.id === id && u.user_email === user_email);
          if (row) {
            if (row.at_sec === null || row.at_sec === undefined) row.at_sec = at_sec;
            if (!row.context) row.context = context;
          }
          return { meta: {} };
        }
        if (s.startsWith("UPDATE uncertain_words") && s.includes("heard_text = ?")) {
          const [heard_text, context, at_sec, id, user_email] = args;
          const row = uncertain.find((u) => u.id === id && u.user_email === user_email);
          if (row) {
            Object.assign(row, { heard_text, context, at_sec });
            if (s.includes("status = '待讲解'"))
              Object.assign(row, { status: "待讲解", reading: "", meaning: "",
                difference: "", example: "" });
          }
          return { meta: {} };
        }
        if (s.startsWith("UPDATE uncertain_words SET status = ?")) {
          const [status, id, user_email] = args;
          const row = uncertain.find((u) => u.id === id && u.user_email === user_email);
          if (row) row.status = status;
          return { meta: {} };
        }
        if (s.startsWith("UPDATE uncertain_words")) {
          const [reading, meaning, difference, example, id] = args;
          const row = uncertain.find((u) => u.id === id);
          if (row) Object.assign(row, { reading, meaning, difference, example, status: "已讲解" });
          return { meta: {} };
        }
        if (s.startsWith("DELETE FROM ai_corrections")) {
          for (let i = corrections.length - 1; i >= 0; i--) {
            const c = corrections[i];
            if (c.user_email === args[0] && c.episode_id === args[1] &&
                c.kind === args[2] && c.original_text === args[3])
              corrections.splice(i, 1);
          }
          return { meta: {} };
        }
        if (s.startsWith("INSERT INTO ai_corrections")) {
          const [episode_id, user_email, kind, original_text, error_type,
            error_original, corrected_text, explanation, input_mode] = args;
          corrections.push({ id: nextCorrectionId++, episode_id, user_email, kind,
            original_text, error_type, error_original, corrected_text,
            explanation, input_mode: input_mode || "voice", created_at: "now" });
          return { meta: {} };
        }
        if (s.startsWith("INSERT INTO free_sessions")) {
          const [episode_id, user_email, mode, duration_sec, input_mode] = args;
          const row = { id: nextFreeId++, episode_id, user_email, mode,
            duration_sec, input_mode: input_mode || "voice",
            created_at: new Date().toISOString().slice(0, 19).replace("T", " ") };
          freeSessions.push(row);
          return { meta: { last_row_id: row.id } };
        }
        throw new Error(`mock run() unhandled: ${s}`);
      },
    };
    return stmt;
  }

  return { prepare, _state: { episodes, progress, uncertain, reviews, corrections, freeSessions } };
}

function makeR2() {
  const store = new Map();
  return {
    async put(key, buf, opts = {}) {
      store.set(key, { body: buf, size: buf.byteLength ?? buf.length,
        httpMetadata: opts.httpMetadata || {}, customMetadata: opts.customMetadata || {} });
    },
    async get(key) { return store.get(key) || null; },
    async head(key) { return store.get(key) || null; },
    async delete(key) { store.delete(key); },
    async list({ prefix = "" } = {}) {
      return { objects: [...store.entries()]
        .filter(([k]) => k.startsWith(prefix))
        .map(([key, v]) => ({ key, size: v.size, customMetadata: v.customMetadata })),
        truncated: false };
    },
    _store: store,
  };
}

const env = () => ({
  DB: makeDb(),
  RECORDINGS: makeR2(),
  APP_PASSWORD: "test-password",
  SESSION_SECRET: "test-secret",
  ADMIN_TOKEN: "test-admin",
  ASSETS: { fetch: async () => new Response("<html>app</html>") },
});

const req = (path, options = {}) =>
  new Request(`https://listening.example${path}`, options);
const jsonReq = (path, method, body, headers = {}) => req(path, {
  method,
  headers: { "content-type": "application/json", ...headers },
  body: JSON.stringify(body),
});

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

  // Review queue carries the recording meta for A.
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

// ---- 2026-12-20 回归/不变量测试：修过的 bug 钉住，别再犯 ----

// 前端纯逻辑从 app.js 标记区抽出验证（无 DOM）。
function pureLogic() {
  const src = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
  const block = src.split("/* pure-logic:start")[1]
    .split("/* pure-logic:end */")[0].split("*/").slice(1).join("*/");
  return new Function(`${block}; return { onboardShouldShow, pickFocusCards, abSetA, abSetB, ctxShouldOpen, pbAutoAction, scoreRetell, frameKeywords, retellGateOk, roundEnterBlock, checkpointMarkersVisible };`)();
}

test("regression: AB loop rejects B before A, moving A past B clears B", () => {
  const { abSetA, abSetB } = pureLogic();
  assert.deepEqual(abSetB(null, 100, 0, 200), { ok: false, reason: "no-a" });
  assert.equal(abSetB(100, 100, 0, 200).ok, false);       // B == A
  assert.equal(abSetB(100, 90, 0, 200).ok, false);        // B < A
  assert.equal(abSetB(100, 100.3, 0, 200).ok, false);     // too close
  assert.deepEqual(abSetB(100, 110, 0, 200), { ok: true, b: 110 });
  assert.equal(abSetB(100, 999, 0, 200).b, 200);          // clamped to segment
  // Invariant sweep: accepted B always > A + 0.3.
  for (let a = 0; a <= 200; a += 7) for (let t = 0; t <= 220; t += 11) {
    const r = abSetB(a, t, 0, 200);
    if (r.ok) assert.ok(r.b > a + 0.3, `a=${a} t=${t}`);
  }
  assert.deepEqual(abSetA(50, 80, 90, 0, 200), { a: 90, b: null }); // A past B clears B
  assert.deepEqual(abSetA(50, 80, 60, 0, 200), { a: 60, b: 80 });
  assert.equal(abSetA(50, 80, -5, 10, 200).a, 10);        // clamped to segment start
});

test("regression: focusCards fall back to generic unless exactly 3 complete", () => {
  const { pickFocusCards } = pureLogic();
  const generic = [{ title: "g", hint: "g" }];
  const card = (n) => ({ title: `t${n}`, hint: `h${n}` });
  assert.equal(pickFocusCards([card(1), card(2), card(3)], generic).length, 3);
  assert.equal(pickFocusCards([card(1), card(2)], generic), generic);
  assert.equal(pickFocusCards([], generic), generic);
  assert.equal(pickFocusCards(undefined, generic), generic);
  assert.equal(pickFocusCards("nope", generic), generic);
  assert.equal(pickFocusCards([card(1), card(2), { title: "x" }], generic), generic);
  assert.equal(pickFocusCards([card(1), card(2), card(3), card(4)], generic).length, 3);
});

test("regression: context menu only on selection inside content, never touch/input", () => {
  const { ctxShouldOpen } = pureLogic();
  const base = { inMenu: false, pointerType: "mouse", lastPointer: "mouse",
    inInput: false, inApp: true, selectionText: "言葉", anchorInApp: true };
  assert.equal(ctxShouldOpen(base), true);
  assert.equal(ctxShouldOpen({ ...base, pointerType: "touch" }), false);
  assert.equal(ctxShouldOpen({ ...base, lastPointer: "touch" }), false);
  assert.equal(ctxShouldOpen({ ...base, inInput: true }), false);
  assert.equal(ctxShouldOpen({ ...base, inApp: false }), false);
  assert.equal(ctxShouldOpen({ ...base, selectionText: "" }), false);
  assert.equal(ctxShouldOpen({ ...base, anchorInApp: false }), false);
  assert.equal(ctxShouldOpen({ ...base, inMenu: true }), false);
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

test("static: versioned assets immutable, icons embedded fallback, no AI key in public", async () => {
  const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
  assert.match(html, /\/app\.js\?v=\d+/);
  assert.match(html, /\/styles\.css\?v=\d+/);
  const headers = readFileSync(new URL("../public/_headers", import.meta.url), "utf8");
  assert.match(headers, /\/app\.js\n\s+Cache-Control: public, max-age=31536000, immutable/);
  assert.match(headers, /\/styles\.css\n\s+Cache-Control: public, max-age=31536000, immutable/);
  for (const f of ["app.js", "index.html", "styles.css"]) {
    const src = readFileSync(new URL(`../public/${f}`, import.meta.url), "utf8");
    assert.ok(!/AI_API_KEY\s*[:=]\s*["']/.test(src), f);
    assert.ok(!/sk-[A-Za-z0-9]{16,}/.test(src), f);
  }
  // PNG icons fall back to the embedded copy when Static Assets 404s
  // (CI snapshot has no PNG files), with a day-long cache.
  const e = env();
  e.ASSETS = { fetch: async () => new Response("no", { status: 404 }) };
  const res = await worker.fetch(req("/icon-192.png"), e);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("content-type"), "image/png");
  assert.match(res.headers.get("cache-control"), /max-age=86400/);
  assert.ok((await res.arrayBuffer()).byteLength > 1000);
});

test("design tokens + jl- components (issue #11): colors only from tokens.css", () => {
  const read = (f) => readFileSync(new URL(`../public/${f}`, import.meta.url), "utf8");
  const tokens = read("tokens.css");
  const components = read("components.css");
  const styles = read("styles.css");
  const html = read("index.html");
  const ui = read("ui.html");
  const js = read("app.js");
  const headers = read("_headers");
  // Both themes define every color token from the issue table.
  const colorTokens = ["--bg", "--bg-2", "--surface", "--surface-inverse", "--ink",
    "--ink-muted", "--ink-inverse", "--line", "--line-strong", "--accent",
    "--accent-ink", "--accent-soft", "--on-accent", "--listen", "--output",
    "--kicker", "--good", "--good-soft", "--good-ink", "--record",
    "--record-soft", "--nav-glass", "--scrim", "--shadow-float", "--shadow-knob"];
  const light = tokens.match(/:root, \[data-theme="light"\] \{([\s\S]*?)\n\}/)[1];
  const dark = tokens.match(/\[data-theme="dark"\] \{([\s\S]*?)\n\}/)[1];
  for (const t of colorTokens) {
    assert.ok(light.includes(`${t}:`), `light missing ${t}`);
    assert.ok(dark.includes(`${t}:`), `dark missing ${t}`);
  }
  // Contrast fixes: --good light is #007a29; #8e8e93 text is gone everywhere.
  assert.match(light, /--good: #007a29;/);
  for (const src of [tokens, components, styles, html, ui, js])
    assert.ok(!src.includes("#8e8e93"), "no #8e8e93 text");
  // Load order tokens -> components -> styles, all versioned the same (?v=).
  const order = ["/tokens.css?v=", "/components.css?v=", "/styles.css?v="]
    .map((x) => html.indexOf(x));
  assert.ok(order[0] >= 0 && order[0] < order[1] && order[1] < order[2],
    "tokens.css before components.css before styles.css");
  const versions = [...html.matchAll(/\/(?:tokens|components|styles)\.css\?v=(\d+)/g)]
    .map((m) => m[1]);
  assert.equal(new Set(versions).size, 1, "one ?v= for all stylesheets");
  assert.ok(html.includes(`/app.js?v=${versions[0]}`), "app.js same ?v=");
  for (const f of ["tokens.css", "components.css"])
    assert.match(headers,
      new RegExp(`/${f.replace(".", "\\.")}\\n\\s+Cache-Control: public, max-age=31536000, immutable`));
  // No bare colors outside tokens.css (whitelist: #fff switch/slider knobs).
  for (const [name, css] of [["components.css", components], ["styles.css", styles]]) {
    const bare = css.match(/#[0-9a-fA-F]{3,8}\b|rgba?\(/g) || [];
    assert.deepEqual([...new Set(bare)], name === "components.css" ? ["#fff"] : [],
      `${name} bare colors`);
    assert.ok(!/var\(--(bg2|card|muted|blue|btn|bad|nav|dock|shadow|r-(sm|md|lg))[,)]/.test(css),
      `${name} old variable aliases deleted`);
  }
  // Input borders use --line-strong (contrast fix 2).
  assert.match(components, /\.jl-input,\.jl-textarea\{[^}]*border:1px solid var\(--line-strong\)/);
  // All 16 controls exist in components.css and on the control page.
  const controls = ["jl-btn", "jl-icon-btn", "jl-rec", "jl-field", "jl-switch",
    "jl-seg", "jl-chip", "jl-tag", "jl-card", "jl-rounds", "jl-bars",
    "jl-score", "jl-chart", "jl-player", "jl-track", "jl-lines", "jl-topnav",
    "jl-tabbar", "jl-toast", "jl-dialog", "jl-sheet", "jl-state", "jl-skel"];
  for (const c of controls) {
    assert.ok(components.includes(`.${c}`), `components.css .${c}`);
    assert.ok(ui.includes(c), `ui.html ${c}`);
  }
  assert.match(ui, /name="robots" content="noindex/);
  assert.ok(ui.includes("data-theme-choice"), "ui.html theme toggle");
  for (const state of ["is-hover", "is-active", "is-focus", "aria-busy", "aria-invalid"])
    assert.ok(ui.includes(state), `ui.html state ${state}`);
  // Existing pages use jl- classes; old button/segmented classes are gone.
  assert.ok(!/class="btn[ "]/.test(js) && !js.includes("segmented"),
    "app.js templates use jl-btn/jl-seg");
  for (const c of ["jl-topnav", "jl-tabbar", "jl-player", "jl-track", "jl-toast", "jl-seg"])
    assert.ok(html.includes(c), `index.html ${c}`);
  // RecordButton touch rules.
  assert.match(components, /\.jl-rec\{[^}]*touch-action:none/);
  assert.match(components, /\.jl-rec\{[^}]*-webkit-touch-callout:none/);
  assert.match(components, /prefers-reduced-motion:reduce/);
});

test("regression: segment end cannot seek-loop (qoe flood freeze, 2026-12-20)", () => {
  const { pbAutoAction } = pureLogic();
  const base = { state: 0, t: 200, segStart: 100, segEnd: 200, abA: null, abB: null,
    loopAll: false, freeUntil: null, ended: false, fromTimer: true, cooldownOk: true };
  // First timer tick at end: handle once.
  assert.equal(pbAutoAction(base), "end");
  // Latch set: never again, however many ticks/state changes follow.
  assert.equal(pbAutoAction({ ...base, ended: true }), null);
  // onStateChange path (fromTimer=false) must never auto-seek: that was the
  // feedback loop seek -> statechange -> seek flooding youtube qoe stats.
  assert.equal(pbAutoAction({ ...base, fromTimer: false }), null);
  assert.equal(pbAutoAction({ ...base, state: 1, fromTimer: false }), null);
  // Cooldown blocks repeat seeks while currentTime has not moved yet.
  assert.equal(pbAutoAction({ ...base, cooldownOk: false }), null);
  // Buffering/paused: hands off.
  assert.equal(pbAutoAction({ ...base, state: 3 }), null);
  assert.equal(pbAutoAction({ ...base, state: 2 }), null);
  // AB loop and whole-segment loop still work from the timer, once per cooldown.
  const ab = { ...base, state: 1, t: 150, abA: 110, abB: 150 };
  assert.equal(pbAutoAction(ab), "ab");
  assert.equal(pbAutoAction({ ...ab, cooldownOk: false }), null);
  assert.equal(pbAutoAction({ ...ab, fromTimer: false }), null);
  assert.equal(pbAutoAction({ ...base, state: 1, loopAll: true }), "loop");
  // Shadow compare switch tick (B = segEnd, loopAll on): no replay from start.
  assert.equal(pbAutoAction({ ...base, state: 1, loopAll: true,
    suppressAuto: true }), null);
  // Mid-segment: nothing.
  assert.equal(pbAutoAction({ ...base, state: 1, t: 150 }), null);
  // Transcript sentence playback (freeUntil) suppresses end handling.
  assert.equal(pbAutoAction({ ...base, state: 1, freeUntil: 210 }), null);
});

test("player: iframe lives in the bar, hidden by clipping, expand is CSS-only", () => {
  const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
  const js = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
  const css = readFileSync(new URL("../public/styles.css", import.meta.url), "utf8");
  // The one and only #player holder is static, inside the player bar, so
  // re-rendering a view can never destroy/rebuild the iframe mid-playback.
  assert.equal((html.match(/id="player"/g) || []).length, 1);
  assert.match(html, /class="yt-stage" id="yt-stage"><div id="player">/);
  assert.ok(!js.includes('id="player"'), "app.js templates must not recreate #player");
  assert.match(html, /id="pb-video-toggle"[^>]*aria-expanded="false"/);
  // No audio-mode veil anymore; video is hidden by default instead.
  assert.ok(!js.includes("音声モード") && !css.includes("audio-veil"));
  // Hidden state must not use display:none / visibility:hidden (some
  // browsers pause the video); it keeps a real 200x113 box, clipped away.
  const stage = css.match(/\.yt-stage\{([^}]*)\}/)[1];
  assert.ok(!/display\s*:\s*none/.test(stage));
  assert.ok(!/visibility\s*:\s*hidden/.test(stage));
  assert.match(stage, /width:200px;height:113px/);
  assert.match(stage, /clip-path:inset\(50%\)/);
  assert.match(css, /\.yt-stage\.on\{[^}]*aspect-ratio:16\/9/);
  // Expanding only toggles a class; it never touches the player object.
  const toggle = js.match(/function setVideoShown\(on\) \{([\s\S]*?)\n\}/)[1];
  assert.ok(!/ytPlayer|seekTo|playVideo|pauseVideo/.test(toggle));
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
  const rows = [...e.DB._state.progress.values()];
  const setDay = (email, epDate, utc) => {
    const ep = e.DB._state.episodes.find((x) => x.date === epDate);
    rows.find((r) => r.user_email === email && r.episode_id === ep.id).updated_at = utc;
  };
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

test("retell scoring: coverage, duration, length, fallback, clamping", () => {
  const { scoreRetell, frameKeywords, retellGateOk } = pureLogic();
  const frames = [
    { text: "○○のためだけじゃなく、○○も欲しいです。" },
    { text: "せっかく○○するんだから、○○したいです。" },
    { text: "自分にとって○○がよく分かりませんでした。" },
  ];
  assert.ok(frameKeywords(frames[0].text).includes("ためだけじゃなく"));
  // Both first frames used, 45s, long transcript: near full marks.
  const good = scoreRetell({ frames, durationSec: 45,
    transcript: "仕事はお金のためだけじゃなく、自分の成長も欲しいです。" +
      "せっかく日本に住んでいるんだから、日本語で話したいです。" +
      "毎日少しずつ練習して、面接でも自分の言葉で話せるようになりたいです。" +
      "コンビニのアルバイトでも、お客さんと話すことが増えました。" });
  assert.equal(good.mode, "asr");
  assert.deepEqual(good.missing, [2]);
  assert.ok(good.score >= 75 && good.score <= 100, String(good.score));
  // Nothing recognisable, short: low but not negative.
  const bad = scoreRetell({ frames, durationSec: 3, transcript: "あのう、えっと" });
  assert.deepEqual(bad.missing, [0, 1, 2]);
  assert.ok(bad.score >= 0 && bad.score < 20, String(bad.score));
  // Duration clamps at 45s for points and 180s overall; score clamps 0-100.
  const long = scoreRetell({ frames, durationSec: 9999,
    transcript: "ためだけじゃなく欲しいせっかくするんだからしたい自分にとってよく分かりません" .repeat(4) });
  assert.equal(long.durationSec, 180);
  assert.ok(long.score <= 100);
  assert.equal(scoreRetell({ frames, durationSec: -5, transcript: "" }).durationSec, 0);
  // Fallback: no transcript -> duration + self-rating; no self-rating -> null.
  const fb = scoreRetell({ frames, durationSec: 45, transcript: "", selfRate: 60 });
  assert.equal(fb.mode, "fallback");
  assert.equal(fb.score, 60 + 24);
  assert.equal(scoreRetell({ frames, durationSec: 45, transcript: "" }).score, null);
  assert.equal(scoreRetell({ frames, durationSec: 45, transcript: "",
    selfRate: 500 }).score, 100); // self-rate clamped
  // Gate: spoken or skipped or legacy >=15s recording only.
  assert.equal(retellGateOk({}, 0), false);
  assert.equal(retellGateOk({ retellDone: true }, 0), true);
  assert.equal(retellGateOk({ retellSkipped: true }, 0), true);
  assert.equal(retellGateOk({}, 15), true);
  assert.equal(retellGateOk({}, 14), false);
  assert.equal(retellGateOk(null, 99), false);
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
  for (const r of e.DB._state.progress.values()) r.updated_at = "2026-12-19 01:00:00";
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

// ---- AIチェック（自由産出の添削）と間違い記録（2026-12-20）----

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
    assert.equal(e.DB._state.corrections.length, 0);
    // Retell prompt tells the model ASR homophones are not errors.
    assert.match(sentBody.messages.map((m) => m.content).join("\n"),
      /音声認識の文字起こし/);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("pure: buildCheckRequest trims, caps, rejects empty/bad kind", () => {
  const src = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
  const block = src.split("/* pure-logic:start")[1]
    .split("/* pure-logic:end */")[0].split("*/").slice(1).join("*/");
  const { buildCheckRequest, AI_ERROR_LABELS, pickFrameQuestion,
    frameAnswerMode, frameUsedLabel } = new Function(
    `${block}; return { buildCheckRequest, AI_ERROR_LABELS,
      pickFrameQuestion, frameAnswerMode, frameUsedLabel };`)();
  assert.equal(buildCheckRequest({ date: "2026-12-17", kind: "frame", text: " " }), null);
  assert.equal(buildCheckRequest({ date: "2026-12-17", kind: "nope", text: "文" }), null);
  assert.equal(buildCheckRequest({ kind: "frame", text: "文" }), null);
  const req = buildCheckRequest({ date: "2026-12-17", kind: "review",
    text: "  文です  ", task: "t", frameText: "f", model: "m" });
  assert.deepEqual(req, { date: "2026-12-17", kind: "review", text: "文です",
    task: "t", frameText: "f", model: "m", inputMode: "voice" });
  assert.equal(buildCheckRequest({ date: "2026-12-17", kind: "retell",
    text: "書きました。", inputMode: "type" }).inputMode, "type");
  assert.equal(buildCheckRequest({ date: "2026-12-17", kind: "retell",
    text: "書きました。", inputMode: "bogus" }).inputMode, "voice");
  assert.equal(buildCheckRequest({ date: "2026-12-17", kind: "apply",
    text: "あ".repeat(3000) }).text.length, 2000);
  for (const t of ["particle", "tense", "conjugation", "collocation",
                   "word_order", "meaning", "other"])
    assert.ok(AI_ERROR_LABELS[t], t);
  // Issue #4: spoken answers go through the same empty-text gate.
  assert.equal(buildCheckRequest({ date: "2026-12-17", kind: "answer",
    text: " " }), null);
  assert.equal(buildCheckRequest({ date: "2026-12-17", kind: "answer",
    text: "仕事のために勉強しました。", task: "なぜ勉強していますか。",
    frameText: "○○のために" }).kind, "answer");
  // Frame question: matching length wins; mismatch falls back to the
  // frameTasks text; no task either -> generic spoken prompt.
  const sp = { frameQuestions: [{ jp: "質問1です。", zh: "问题1" },
                                 { jp: "質問2です。", zh: "问题2" }],
               frameTasks: ["課題1です。", "課題2です。"] };
  assert.deepEqual(pickFrameQuestion(sp, 1, 2), { jp: "質問2です。", zh: "问题2" });
  assert.deepEqual(pickFrameQuestion(sp, 1, 3), { jp: "課題2です。", zh: "" });
  assert.deepEqual(pickFrameQuestion({ frameQuestions: sp.frameQuestions }, 0, 1),
    { jp: "このフレームを使って、自分のことを言ってください。", zh: "" });
  assert.equal(pickFrameQuestion(null, 0, 0).jp,
    "このフレームを使って、自分のことを言ってください。");
  // No speech recognition -> type the answer instead.
  assert.equal(frameAnswerMode(true), "voice");
  assert.equal(frameAnswerMode(false), "type");
  assert.equal(frameUsedLabel(true), "フレームを使いました。");
  assert.equal(frameUsedLabel(false), "フレームを使っていません。");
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
    assert.equal(e.DB._state.corrections.length, 1);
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

test("pure: captureAtSec clamps, dedupeMissedWords merges, memoPauseTransition", () => {
  const src = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
  const block = src.split("/* pure-logic:start")[1]
    .split("/* pure-logic:end */")[0].split("*/").slice(1).join("*/");
  const { captureAtSec, dedupeMissedWords, memoPauseTransition,
    memoDefaultCollapsed } = new Function(
    `${block}; return { captureAtSec, dedupeMissedWords, memoPauseTransition,
      memoDefaultCollapsed };`)();
  // 冻结时回退 6 秒（反应+打字延迟），钳制不早于片段起点
  assert.equal(captureAtSec(321.6, 295, 410), 316);
  assert.equal(captureAtSec(298, 295, 410), 295);  // 回退撞到起点
  assert.equal(captureAtSec(100, 295, 410), 295);  // before segment
  assert.equal(captureAtSec(999, 295, 410), 404);  // after segment, clamped then rewound
  assert.equal(captureAtSec(NaN, 295, 410), null); // player not ready
  assert.equal(captureAtSec(320, 410, 295), null);
  assert.deepEqual(
    dedupeMissedWords("割り切って\n推薦\n割り切って\n\n 別の言葉 ",
      [{ heardText: "推薦" }]),
    ["割り切って", "別の言葉"]);
  assert.deepEqual(dedupeMissedWords("", [{ heardText: "x" }]), []);
  assert.deepEqual(dedupeMissedWords("a\nb", []), ["a", "b"]);
  // 记词自动暂停：播放中开始打字→暂停并预约恢复；保存/Esc→恢复
  assert.deepEqual(memoPauseTransition(false, { type: "start", playing: true }),
    { pendingResume: true, pause: true, resume: false });
  assert.deepEqual(memoPauseTransition(true, { type: "done" }),
    { pendingResume: false, pause: false, resume: true });
  assert.deepEqual(memoPauseTransition(true, { type: "cancel" }),
    { pendingResume: false, pause: false, resume: true });
  // 暂停前没在播→不暂停、保存后也不恢复
  assert.deepEqual(memoPauseTransition(false, { type: "start", playing: false }),
    { pendingResume: false, pause: false, resume: false });
  assert.deepEqual(memoPauseTransition(false, { type: "done" }),
    { pendingResume: false, pause: false, resume: false });
  // 保存失败保持暂停与预约；手动播放取消预约；重复 start 不丢预约
  assert.deepEqual(memoPauseTransition(true, { type: "fail" }),
    { pendingResume: true, pause: false, resume: false });
  assert.deepEqual(memoPauseTransition(true, { type: "manual" }),
    { pendingResume: false, pause: false, resume: false });
  assert.deepEqual(memoPauseTransition(true, { type: "start", playing: false }),
    { pendingResume: true, pause: false, resume: false });
  // issue #23: 拖动/位置记忆已废止
  // 默认开闭：保存选择优先；无保存时手机收起、桌面展开
  assert.equal(memoDefaultCollapsed(null, true), true);
  assert.equal(memoDefaultCollapsed(null, false), false);
  assert.equal(memoDefaultCollapsed("0", true), false);
  assert.equal(memoDefaultCollapsed("1", false), true);
});

test("memo dock/drawer: single entry, below AI panel and context menu (issue #23)", () => {
  const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
  const js = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
  const css = readFileSync(new URL("../public/styles.css", import.meta.url), "utf8");
  // 旧两入口已撤，只剩悬浮窗一个输入
  assert.ok(!html.includes("pb-quick") && !js.includes("quick-word-form"));
  assert.equal((html.match(/id="memo-input"/g) || []).length, 1);
  assert.ok(html.includes('id="memo-float"') && html.includes('id="memo-scrim"'));
  assert.ok(!html.includes('id="memo-pill"'));
  // 层级：memo z40 < AI scrim/panel z59/60 < 右键菜单 z80
  assert.match(css, /\.memo-float\{[^}]*z-index:40/);
  assert.match(css, /\.ai-panel\{[^}]*z-index:60/);
  assert.match(css, /\.ctx-menu\{[^}]*z-index:80/);
  // 停靠/抽屉：无拖动与位置记忆；抽屉开闭记忆、遮罩/Esc 关闭都在
  assert.ok(!js.includes("jld-memo-pos") && js.includes("jld-memo-collapsed"));
  assert.ok(!js.includes("bindMemoDrag") && js.includes("syncMemoDock"));
  assert.ok(js.includes("memo-scrim") && js.includes("setMemoCollapsed(true"));
  // 便签内CRUD：AI/直す/消す＋内联编辑，与第5步共用 saveWordEdit/deleteWordWithUndo
  assert.ok(js.includes("memo-item") && js.includes("memo-ai") &&
    js.includes("memo-edit-form") && js.includes("memo-del"));
  assert.ok(js.includes("async function saveWordEdit"));
  assert.ok((js.match(/deleteWordWithUndo\(btn/g) || []).length >= 3);
  assert.match(css, /\.memo-item-main\{/);
  assert.match(css, /\.memo-empty\{/);
  // 第5步カードキュー：槽位廃止・1つずつ・テキスト/AI/次へ
  assert.ok(!js.includes("missed-slot") && !js.includes("uncertain-form"));
  assert.ok(js.includes("queue-card") && js.includes("queue-done") &&
    js.includes("テキストを見る") && js.includes("/context"));
  assert.match(css, /\.queue-card\{/);
  // 编辑表单默认收起：[hidden] 不被 display 覆盖；便签无黄底
  assert.match(css, /\.memo-edit-form\[hidden\]/);
  assert.ok(!css.includes("#fff3a6") && !css.includes("#d8b93a"));
});

test("pure: onboardShouldShow only before seen; onboarding + progressive disclosure present", () => {
  const { onboardShouldShow } = pureLogic();
  assert.equal(onboardShouldShow(null), true);
  assert.equal(onboardShouldShow(""), true);
  assert.equal(onboardShouldShow("1"), false);
  const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
  assert.match(html, /id="onboard"/);
  assert.match(html, /id="howto-btn"/);
  assert.match(html, /id="streak-chip"/);
  assert.doesNotMatch(html, /memo-submit/); // 回车即存、无大按钮
  assert.match(html, /app.js\?v=66/);
  const js = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
  assert.match(js, /jld-onboarded-v1/);
  assert.match(js, /function howHtml/);
  assert.ok((js.match(/howHtml\(/g) || []).length >= 3, "instructions fold away");
  // issue #10: onboarding is 4 cards for the new 4-round flow
  const onboard = js.split("const ONBOARD_STEPS = [")[1].split("];")[0];
  assert.equal((onboard.match(/title:/g) || []).length, 4);
  assert.match(js, /streak-chip/);
  assert.match(js, /round-progress/); assert.doesNotMatch(js, /hero-play|step-dots/);
  assert.match(js, /celebrate/);
  const css = readFileSync(new URL("../public/styles.css", import.meta.url), "utf8");
  assert.match(css, /\.streak-chip\{/);
  assert.match(css, /\.round-menu-item\.done/);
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

test("structure: nav today/practice/records, transcript only on result (issue #10)", () => {
  const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
  const js = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
  const css = readFileSync(new URL("../public/styles.css", import.meta.url), "utf8");
  // Nav is today/practice/records in both bars; no bottom step dock.
  assert.equal((html.match(/data-view=/g) || []).length, 6);
  assert.match(html, /data-view="practice"/);
  assert.doesNotMatch(html, /data-view="(review|calendar|history|words)"/);
  assert.doesNotMatch(html, /id="bottombar"|id="prev-btn"|id="next-btn"/);
  assert.match(js, /recordsNavHtml/);
  assert.match(js, /async function renderPractice\(\)/);
  // Transcript/study material is injected only when entering result:
  // the episode template itself carries empty slots, never the text.
  const template = js.split('data-round="result"')[1].split('data-round="start"')[0];
  assert.doesNotMatch(template, /transcriptBlockHtml|studyHtml\(ep\)/);
  assert.match(template, /id="result-transcript"/);
  const inject = js.split("function injectResultMaterial()")[1].split("\nasync function loadResultExtras")[0];
  assert.match(inject, /transcriptBlockHtml\(current\.episode\)/);
  assert.match(inject, /studyHtml\(current\.episode\)/);
  const checkPanel = js.split('data-round="check"')[1].split('data-round="result"')[0];
  assert.doesNotMatch(checkPanel, /transcript|詳しい解説/);
  // Stats card hidden until done; no manual status buttons.
  assert.match(js, /slot\.hidden = !done/);
  assert.doesNotMatch(js, /data-status/);
  // Mobile: practice hides the tab bar; memo opens as a bottom sheet.
  assert.match(css, /body\.practicing \.jl-tabbar\{display:none\}/);
  assert.match(css, /@media \(max-width:719px\)/);
  assert.match(html, /id="pb-memo-btn"/);
  assert.match(html, /id="pb-checkpoints"/);
  // No duplicate literal ids in the episode page markup (renderEpisode +
  // shadowBoxHtml): getElementById would bind only the first one, leaving
  // the later button dead (③「確かめるへ」regression, PR #22 review).
  const episodeMarkup =
    js.split("function shadowBoxHtml(ep)")[1]
      .split("\nfunction renderShadowLoopCount")[0] +
    js.split("async function renderEpisode(date)")[1]
      .split("\nfunction ratingChartHtml")[0];
  const ids = [...episodeMarkup.matchAll(/id="([^"$]+)"/g)].map((m) => m[1]);
  const dupes = ids.filter((id, i) => ids.indexOf(id) !== i);
  assert.deepEqual([...new Set(dupes)], [], `duplicate ids: ${dupes}`);
  assert.match(episodeMarkup, /id="shadow-to-check-btn">確かめるへ/);
  assert.match(js, /getElementById\("shadow-to-check-btn"\)\.onclick/);
});

test("deriveStatus + computeDayScore pure logic", () => {
  const src = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
  const block = src.split("/* pure-logic:start")[1]
    .split("/* pure-logic:end */")[0].split("*/").slice(1).join("*/");
  const { deriveStatus, computeDayScore } = new Function(
    `${block}; return { deriveStatus, computeDayScore };`)();
  assert.equal(deriveStatus(null), "not_started");
  assert.equal(deriveStatus({}), "not_started");
  assert.equal(deriveStatus({ blindDone: 1 }), "in_progress");
  const full = { blindDone: 3, retellDone: true, score: 3,
    shadowing: [true, false, false] };
  assert.equal(deriveStatus(full), "done");
  assert.equal(deriveStatus({ ...full, retellDone: false,
    retellSkipped: true }), "done");
  // Issue #7 minimum completion: questions/shadowing are bonus only.
  assert.equal(deriveStatus({ ...full, shadowing: [false] }), "done");
  assert.equal(deriveStatus({ ...full, score: null }), "done");
  assert.equal(deriveStatus({ blindDone: 1,
    chunkRetells: [{ i: 0, durationSec: 8, transcript: "言いました" }] }),
    "done");
  assert.equal(deriveStatus({ blindDone: 1, retellSkipped: true }), "done");
  assert.equal(deriveStatus({ blindDone: 1,
    chunkRetells: [{ i: 0, durationSec: 0, transcript: "", skipped: true }] }),
    "in_progress");
  assert.equal(deriveStatus({ retellDone: true }), "in_progress");
  // Legacy done with gate passed stays done even if criteria incomplete.
  assert.equal(deriveStatus({ status: "done", retellSkipped: true }), "done");
  assert.equal(deriveStatus({ status: "done" }), "not_started");
  // Day score: 50/30/20, AI error -20 each, missing parts renormalized.
  assert.equal(computeDayScore({}), null);
  assert.equal(computeDayScore({ retellScore: 80 }), 80);
  assert.equal(computeDayScore({ retellScore: 80, questionScore: 3,
    questionTotal: 4 }), Math.round((50 * 80 + 30 * 75) / 80));
  assert.equal(computeDayScore({ retellScore: 80, questionScore: 4,
    questionTotal: 4, aiErrorCount: 2 }),
    Math.round((50 * 80 + 30 * 100 + 20 * 60) / 100));
  assert.equal(computeDayScore({ aiErrorCount: 9 }), 0);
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
  for (const r of e.DB._state.progress.values())
    r.updated_at = "2026-12-19 01:00:00";
  // Two AI errors for A via direct correction rows in mock state.
  e.DB._state.corrections.push(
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

// ---- issue #2: 第2遍听时分段复述 ----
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

test("pure: defaultCheckpoints and nextCheckpoint rules", () => {
  const src = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
  const block = src.split("/* pure-logic:start")[1]
    .split("/* pure-logic:end */")[0].split("*/").slice(1).join("*/");
  const { defaultCheckpoints, nextCheckpoint } =
    new Function(`${block}; return { defaultCheckpoints, nextCheckpoint };`)();
  const cps = defaultCheckpoints(305, 414); // 109s segment
  assert.equal(cps.length, 3);
  assert.ok(cps[0].t < cps[1].t && cps[1].t < cps[2].t);
  assert.equal(cps[2].t, 413); // segEnd-1, never segEnd itself
  assert.ok(cps.every((c) => c.jp));
  const base = { checkpoints: cps, done: [], abActive: false, memoTyping: false };
  assert.equal(nextCheckpoint({ ...base, t: cps[0].t - 1 }), null);
  assert.equal(nextCheckpoint({ ...base, t: cps[0].t }).i, 0);
  // AB loop active or memo typing: never pause
  assert.equal(nextCheckpoint({ ...base, t: cps[0].t, abActive: true }), null);
  assert.equal(nextCheckpoint({ ...base, t: cps[0].t, memoTyping: true }), null);
  // done point never re-triggers, even after seeking back before it
  assert.equal(nextCheckpoint({ ...base, t: cps[0].t + 5, done: [0] }), null);
  assert.equal(nextCheckpoint({ ...base, t: cps[1].t, done: [0] }).i, 1);
  assert.equal(nextCheckpoint({ ...base, t: 414, done: [0, 1, 2] }), null);
  // tick landing in the end zone [segEnd-0.08, segEnd) still opens last card
  assert.equal(nextCheckpoint({ ...base, t: 414 - 0.05, done: [0, 1] }).i, 2);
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

test("pure: shadowRangeState, shadowAutoChecks ±1s, merge = manual deriveStatus", () => {
  const src = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
  const block = src.split("/* pure-logic:start")[1]
    .split("/* pure-logic:end */")[0].split("*/").slice(1).join("*/");
  const { shadowRangeState, shadowAutoChecks, mergeShadowChecks, deriveStatus,
    shadowScore } = new Function(
    `${block}; return { shadowRangeState, shadowAutoChecks, mergeShadowChecks, deriveStatus, shadowScore };`)();
  assert.equal(shadowRangeState(null, null).ok, false);
  assert.equal(shadowRangeState(300, null).reason, "no-ab");
  assert.equal(shadowRangeState(300, 331).reason, "too-long");
  assert.deepEqual(shadowRangeState(300.4, 312), { ok: true, a: 300, b: 312 });
  const lines = [{ text: "文1", t: 305 }, { text: "文2", t: 340 }, { text: "文3" }];
  assert.deepEqual(shadowAutoChecks(lines, [{ a: 304 }]), [true, false, false]);
  assert.deepEqual(shadowAutoChecks(lines, [{ a: 306 }]), [true, false, false]);
  assert.deepEqual(shadowAutoChecks(lines, [{ a: 303 }]), [false, false, false]);
  assert.deepEqual(shadowAutoChecks(lines, [{ a: 341 }]), [false, true, false]);
  // auto check feeds deriveStatus exactly like a manual check
  const base = { blindDone: 1, retellDone: true, score: 3 };
  const auto = mergeShadowChecks([false, false, false], lines, [{ a: 305 }]);
  assert.equal(deriveStatus({ ...base, shadowing: auto }), "done");
  assert.equal(deriveStatus({ ...base, shadowing: [true, false, false] }), "done");
  const none = mergeShadowChecks([false, false, false], lines, [{ a: 320 }]);
  // Shadowing is bonus since issue #7: blind + gate already completes.
  assert.equal(deriveStatus({ ...base, shadowing: none }), "done");
  assert.equal(shadowScore(none), null);
  // manual checks survive merging
  assert.deepEqual(mergeShadowChecks([false, true, false], lines, []),
    [false, true, false]);
});

test("frame answer UI: voice entry per frame, typing fallback, migration 012", () => {
  const js = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
  const css = readFileSync(new URL("../public/styles.css", import.meta.url), "utf8");
  const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
  // Every frame card carries the spoken-answer block; recording reuses
  // the shared capture from issue #2, transcript stays editable.
  assert.ok(js.includes("frameAnswerHtml(ep, i)"));
  assert.ok(js.includes("声で答える") && js.includes("frame-answer-text-"));
  assert.ok(js.includes("bindFrameAnswers()"));
  assert.match(js, /frameAnswerCapture[\s\S]*?startVoiceCapture\(\{ maxSec: 60/);
  // No speech recognition -> button hidden, type-the-answer message.
  assert.ok(js.includes("このブラウザでは音声認識が使えません。答えを書いてください。"));
  assert.ok(js.includes('kind: "answer"'));
  assert.match(css, /\.frame-answer\{/);
  assert.match(html, /app\.js\?v=66/);
  assert.match(html, /styles\.css\?v=66/);
  // Migration rebuilds the table with the answer kind and copies rows.
  const migration = readFileSync(
    new URL("../migrations/012-ai-answer-kind.sql", import.meta.url), "utf8");
  assert.match(migration, /CREATE TABLE ai_corrections_new/);
  assert.match(migration, /'answer'/);
  assert.match(migration, /INSERT INTO ai_corrections_new[\s\S]*SELECT[\s\S]*FROM ai_corrections;/);
  assert.match(migration, /DROP TABLE ai_corrections;/);
  assert.match(migration, /ALTER TABLE ai_corrections_new RENAME TO ai_corrections;/);
  assert.match(migration, /CREATE INDEX idx_corrections_user/);
  const schema = readFileSync(new URL("../schema.sql", import.meta.url), "utf8");
  assert.match(schema, /kind IN \('retell', 'frame', 'apply', 'review', 'answer'\)/);
});

// ---- issue #5: もう一段（同一视频加练片段）----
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
  [...e.DB._state.progress.values()]
    .find((r) => r.user_email === "a@example.com").updated_at =
    "2026-12-21 01:00:00";
  const statsBefore = await (await worker.fetch(
    req("/api/stats?today=2026-12-21", { headers: authA }), e)).json();
  res = await worker.fetch(jsonReq("/api/progress/2026-12-17", "PUT",
    { ...mainDone, extraProgress: extraDone }, authA), e);
  assert.equal(res.status, 200);
  [...e.DB._state.progress.values()]
    .find((r) => r.user_email === "a@example.com").updated_at =
    "2026-12-21 01:00:00";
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
  const row = [...e.DB._state.progress.values()]
    .find((r) => r.user_email === "a@example.com");
  row.updated_at = "2026-12-20 01:00:00"; // JST 2026-12-20 10:00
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

test("pure: extra segment bounds drive captureAtSec, pbAutoAction, AB clamp", () => {
  const src = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
  const block = src.split("/* pure-logic:start")[1]
    .split("/* pure-logic:end */")[0].split("*/").slice(1).join("*/");
  const { pickExtraSegments, segmentBounds, extraEntryVisible,
    extraProgressEntry, captureAtSec, pbAutoAction, abSetA, abSetB,
    deriveStatus } = new Function(`${block}; return { pickExtraSegments,
      segmentBounds, extraEntryVisible, extraProgressEntry, captureAtSec,
      pbAutoAction, abSetA, abSetB, deriveStatus };`)();
  const ep = { segmentStartSec: 295, segmentEndSec: 410,
    extraSegments: [{ startSec: 410, endSec: 520, label: "続き" },
      { startSec: 520, endSec: 640, label: "" },
      { startSec: 640, endSec: 760, label: "3つ目" }] };
  assert.equal(pickExtraSegments(ep).length, 2);
  assert.deepEqual(segmentBounds(ep, null),
    { start: 295, end: 410, label: "", extraIndex: null });
  assert.deepEqual(segmentBounds(ep, 0),
    { start: 410, end: 520, label: "続き", extraIndex: 0 });
  assert.equal(segmentBounds(ep, 9).extraIndex, null); // out of range -> main
  assert.deepEqual(pickExtraSegments({}), []);
  // entry only after main done and only when extra segments exist
  const done = { blindDone: 1, retellDone: true, score: 2,
    shadowing: [true, false, false] };
  assert.equal(deriveStatus(done), "done");
  assert.equal(extraEntryVisible(done, ep), true);
  // Minimum completion (issue #7) already opens the extra entry.
  assert.equal(extraEntryVisible({ ...done, score: null }, ep), true);
  assert.equal(extraEntryVisible({ ...done, blindDone: 0 }, ep), false);
  assert.equal(extraEntryVisible(done, { ...ep, extraSegments: [] }), false);
  assert.deepEqual(extraProgressEntry([], 1),
    { i: 1, blindDone: 0, chunkRetells: [], doneAt: null });
  // memo capture clamps at the extra segment start (original video seconds)
  const b = segmentBounds(ep, 0);
  assert.equal(captureAtSec(413, b.start, b.end), 410);
  assert.equal(captureAtSec(460, b.start, b.end), 454);
  assert.equal(captureAtSec(999, b.start, b.end), 514);
  // end-of-segment is judged at the extra end, not the main end
  const auto = { suppressAuto: false, fromTimer: true, cooldownOk: true,
    state: 1, segStart: b.start, segEnd: b.end, abA: null, abB: null,
    loopAll: false, freeUntil: null, ended: false };
  assert.equal(pbAutoAction({ ...auto, t: 410 }), null);
  assert.equal(pbAutoAction({ ...auto, t: 519 }), null);
  assert.equal(pbAutoAction({ ...auto, t: 520 }), "end");
  // AB points clamp inside the extra segment
  assert.equal(abSetA(null, null, 300, b.start, b.end).a, 410);
  assert.equal(abSetB(500, 999, b.start, b.end).b, 520);
});

test("extra segment UI: entry after done, back button, migration 013", () => {
  const js = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
  const css = readFileSync(new URL("../public/styles.css", import.meta.url), "utf8");
  const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
  assert.ok(js.includes("もう一段") && js.includes("今日の区間に戻る"));
  assert.ok(js.includes("extra-entry-slot") && js.includes("renderExtraEntry()"));
  assert.ok(js.includes("enterExtra(") && js.includes("exitExtra()"));
  assert.ok(js.includes("extra-blind-1") && js.includes("extra-blind-2"));
  // switching segments never rebuilds the iframe (INVARIANTS 14)
  const switchBody = js.split("function switchSegment")[1]
    .split("\nfunction ")[0];
  assert.ok(!switchBody.includes("YT.Player"));
  assert.ok(!switchBody.includes("cueVideoById"));
  assert.ok(switchBody.includes("segStart = bounds.start"));
  // chunk card and shadow box are moved, not recreated
  assert.ok(js.includes('getElementById("extra-chunk-slot")'));
  assert.ok(js.includes('getElementById("extra-shadow-slot")'));
  assert.match(css, /\.extra-entry\{/);
  assert.match(css, /\.extra-view\[hidden\]/);
  assert.match(html, /app\.js\?v=66/);
  assert.match(html, /styles\.css\?v=66/);
  const migration = readFileSync(
    new URL("../migrations/013-extra-segments.sql", import.meta.url), "utf8");
  assert.match(migration,
    /ALTER TABLE episodes ADD COLUMN extra_segments_json TEXT NOT NULL DEFAULT '\[\]';/);
  assert.match(migration,
    /ALTER TABLE progress ADD COLUMN extra_progress_json TEXT NOT NULL DEFAULT '\[\]';/);
  const schema = readFileSync(new URL("../schema.sql", import.meta.url), "utf8");
  assert.match(schema, /extra_segments_json TEXT NOT NULL DEFAULT '\[\]'/);
  assert.match(schema, /extra_progress_json TEXT NOT NULL DEFAULT '\[\]'/);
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
  [...e.DB._state.progress.values()]
    .find((r) => r.user_email === "a@example.com").updated_at =
    "2026-12-20 01:00:00"; // JST 2026-12-20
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
  const rows = e.DB._state.freeSessions;
  rows[0].created_at = "2026-12-20 16:30:00"; // JST 2026-12-21 01:30
  rows[1].created_at = "2026-12-13 15:00:00"; // JST 2026-12-14 00:00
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

test("pure: free mode labels, weekly buckets, entry only for past episodes", () => {
  const src = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
  const block = src.split("/* pure-logic:start")[1]
    .split("/* pure-logic:end */")[0].split("*/").slice(1).join("*/");
  const { freeModeLabel, freeEntryVisible, freeWeeklyCounts } =
    new Function(`${block}; return { freeModeLabel, freeEntryVisible,
      freeWeeklyCounts };`)();
  assert.equal(freeModeLabel("listen"), "聞く");
  assert.equal(freeModeLabel("retell"), "言う");
  assert.equal(freeModeLabel("shadow"), "真似する");
  assert.equal(freeModeLabel("nope"), "聞く");
  assert.equal(freeEntryVisible("2026-12-20", "2026-12-21"), true);
  assert.equal(freeEntryVisible("2026-12-21", "2026-12-21"), false);
  assert.equal(freeEntryVisible("2026-12-22", "2026-12-21"), false);
  assert.deepEqual(
    freeWeeklyCounts(["2026-12-21", "2026-12-15", "2026-12-14",
      "2026-11-24", "2026-11-23", "2026-12-22"], "2026-12-21"),
    [
      { from: "2026-11-24", to: "2026-11-30", count: 1 },
      { from: "2026-12-01", to: "2026-12-07", count: 0 },
      { from: "2026-12-08", to: "2026-12-14", count: 1 },
      { from: "2026-12-15", to: "2026-12-21", count: 2 },
    ]);
  assert.deepEqual(freeWeeklyCounts([], "2026-12-21").map((b) => b.count),
    [0, 0, 0, 0]);
});

test("free practice UI: entry, guards, no progress writes, migration 014", () => {
  const js = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
  const css = readFileSync(new URL("../public/styles.css", import.meta.url), "utf8");
  const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
  assert.ok(js.includes("もう一度練習") && js.includes("これまでの回に戻る"));
  assert.ok(js.includes("終わって記録する") && js.includes("今週の自由練習"));
  assert.ok(js.includes('showView("free"') && js.includes("renderFree("));
  assert.ok(js.includes("/api/free-sessions/"));
  // freeMode closes every progress-writing path
  const saveBody = js.split("function scheduleSave()")[1].split("\nfunction ")[0];
  assert.ok(saveBody.includes("if (freeMode) return;"));
  const collectBody = js.split("function collectProgress()")[1]
    .split("\nfunction ")[0];
  assert.ok(collectBody.includes("if (freeMode)"));
  const autoBody = js.split("function applyShadowAutoChecks()")[1]
    .split("\nfunction ")[0];
  assert.ok(autoBody.includes("freeMode"));
  const shadowBody = js.split("function bindShadowBox()")[1]
    .split("\n// ---- 録音（ステップ2）")[0];
  assert.ok(shadowBody.includes("loggedIn && !freeMode"),
    "free practice does not fetch saved shadow recordings");
  assert.ok(shadowBody.includes("if (freeMode)"),
    "free shadow recordings stay local, never PUT to R2");
  // chunk retells in free practice use the local list, blind count is local
  assert.ok(js.includes("freeChunkList") && js.includes("freeBlind === 1"));
  // shared step-1 components, no questions on the free page
  assert.ok(js.includes("function chunkCardHtml()") &&
    js.includes("function shadowBoxHtml(ep)"));
  const freeBody = js.split("async function renderFree(arg)")[1]
    .split("\nconst FREE_MODE_HINTS")[0];
  assert.ok(freeBody.includes("chunkCardHtml()") &&
    freeBody.includes("shadowBoxHtml(ep)") &&
    freeBody.includes("focusCardsHtml(ep)") &&
    freeBody.includes("setupPlayer(ep)"));
  assert.ok(!freeBody.includes("questions") &&
    !freeBody.includes("transcript"));
  assert.match(css, /\.free-controls\{/);
  assert.match(css, /\.free-entry-btn\{/);
  assert.match(html, /app\.js\?v=66/);
  assert.match(html, /styles\.css\?v=66/);
  const migration = readFileSync(
    new URL("../migrations/014-free-sessions.sql", import.meta.url), "utf8");
  assert.match(migration, /CREATE TABLE IF NOT EXISTS free_sessions \(/);
  assert.match(migration, /mode TEXT NOT NULL CHECK \(mode IN \('listen', 'retell', 'shadow'\)\)/);
  assert.match(migration, /idx_free_sessions_user/);
  const schema = readFileSync(new URL("../schema.sql", import.meta.url), "utf8");
  assert.match(schema, /CREATE TABLE IF NOT EXISTS free_sessions \(/);
  assert.match(schema, /idx_free_sessions_user/);
});

// ---- issue #7: 聞き取り／アウトプット split + minimum completion ----
function pureBlock() {
  const src = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
  return src.split("/* pure-logic:start")[1]
    .split("/* pure-logic:end */")[0].split("*/").slice(1).join("*/");
}
function serverScoringBlock() {
  const src = readFileSync(new URL("../src/index.js", import.meta.url), "utf8");
  return src.split("/* scoring-logic:start")[1]
    .split("/* scoring-logic:end */")[0].split("*/").slice(1).join("*/");
}
const SCORING_FNS = "deriveStatus, computeListenScore, computeOutputScore, " +
  "computeDayScore, chunkGateDone, chunkRetellScore, shadowScore";

test("split scores: missing parts renormalize, all missing null, clamped", () => {
  const { computeListenScore, computeOutputScore, chunkRetellScore,
    shadowScore } = new Function(
    `${pureBlock()}; return { ${SCORING_FNS} };`)();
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

test("consistency: frontend and server scoring agree on >=10 inputs", () => {
  const front = new Function(`${pureBlock()}; return { ${SCORING_FNS} };`)();
  const server = new Function(
    `${serverScoringBlock()}; return { ${SCORING_FNS} };`)();
  // The two copies are kept character-identical (modulo surrounding text).
  const core = (block) => block.slice(
    block.indexOf("// ---- 完了の自動判定と点数"),
    block.indexOf("// ---- 2回目の区切り復述") > 0
      ? block.indexOf("// ---- 2回目の区切り復述") : undefined).trim();
  assert.equal(core(serverScoringBlock()), core(pureBlock()));
  const progressInputs = [
    null, {}, { blindDone: 1 }, { blindDone: 1, retellSkipped: true },
    { blindDone: 1, chunkRetells: [{ i: 0, durationSec: 8 }] },
    { blindDone: 1, chunkRetells: [{ i: 0, skipped: true }] },
    { blindDone: 3, retellDone: true, score: 3, shadowing: [true] },
    { blindDone: 2, retellDone: true },
    { status: "done", retellSkipped: true },
    { status: "done" }, { score: 2 }, { firstListenPct: 40 },
    { blindDone: 1, answers: [0, null] },
  ];
  for (const input of progressInputs)
    assert.equal(server.deriveStatus(input), front.deriveStatus(input),
      JSON.stringify(input));
  const listenInputs = [
    {}, { firstListenPct: 0 }, { firstListenPct: 100 },
    { firstListenPct: 55 }, { questionScore: 0, questionTotal: 4 },
    { questionScore: 4, questionTotal: 4 },
    { firstListenPct: 60, questionScore: 3, questionTotal: 4 },
    { firstListenPct: 250, questionScore: 9, questionTotal: 4 },
    { firstListenPct: -1 }, { questionScore: 2, questionTotal: 0 },
    { firstListenPct: 33, questionScore: 1, questionTotal: 3 },
  ];
  for (const input of listenInputs)
    assert.equal(server.computeListenScore(input),
      front.computeListenScore(input), JSON.stringify(input));
  const outputInputs = [
    {}, { retellScore: 80 }, { chunkScore: 67 }, { shadowScore: 33 },
    { answerErrorCount: 0 }, { answerErrorCount: 3 }, { aiErrorCount: 2 },
    { retellScore: 80, chunkScore: 67, shadowScore: 33,
      answerErrorCount: 1, aiErrorCount: 2 },
    { retellScore: 300, shadowScore: -10 },
    { chunkScore: 100, aiErrorCount: 0 },
    { retellScore: 45, answerErrorCount: 5 },
  ];
  for (const input of outputInputs) {
    assert.equal(server.computeOutputScore(input),
      front.computeOutputScore(input), JSON.stringify(input));
    assert.equal(server.computeDayScore({ retellScore: input.retellScore,
      aiErrorCount: input.aiErrorCount }),
      front.computeDayScore({ retellScore: input.retellScore,
        aiErrorCount: input.aiErrorCount }));
  }
  for (const [list, total] of [[[], 3], [[{ i: 0 }], 3],
      [[{ i: 0, skipped: true }], 3], [[{ i: 0 }, { i: 1 }], 2],
      [[{ i: 0 }], 0]])
    assert.equal(server.chunkRetellScore(list, total),
      front.chunkRetellScore(list, total));
  for (const list of [[], [false], [true, false], [true, true, false]])
    assert.equal(server.shadowScore(list), front.shadowScore(list));
});

test("minimum completion; old done episodes stay done (5 profiles)", () => {
  const { deriveStatus } = new Function(
    `${pureBlock()}; return { ${SCORING_FNS} };`)();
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
  for (const r of e.DB._state.progress.values())
    r.updated_at = "2026-12-19 01:00:00";
  e.DB._state.corrections.push(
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
  // Record card shows the two curves with their labels.
  const js = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
  assert.match(js, /data\.listenScores/);
  assert.match(js, /data\.outputScores/);
  assert.match(js, /"聞き取り"/);
  assert.match(js, /"アウトプット"/);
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
  e.DB._state.corrections.push(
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

// ---- issue #10: UI/UX redesign (4 rounds, practice page, hold-to-talk) ----
test("pure: roundState maps old progress to rounds (>=10 combos)", () => {
  const src = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
  const block = src.split("/* pure-logic:start")[1]
    .split("/* pure-logic:end */")[0].split("*/").slice(1).join("*/");
  const { roundState, canEnter, pickShadowTargets } = new Function(
    `${block}; return { roundState, canEnter, pickShadowTargets };`)();
  const ep = { retellCheckpoints: [{ t: 10 }, { t: 40 }, { t: 70 }],
    questions: [1, 2, 3, 4] };
  const cases = [
    [{}, "start", false],
    [{ blindDone: 0, firstListenPct: 50 }, "listen", false],
    [{ blindDone: 1 }, "speak", false],
    [{ blindDone: 1, firstListenPct: 50 }, "speak", false],
    // one chunk = gate passed = minimum done, but speak round not finished
    [{ blindDone: 1, chunkRetells: [{ i: 0, durationSec: 5 }] }, "speak", true],
    [{ blindDone: 2, chunkRetells: [{ i: 0 }, { i: 1 }, { i: 2 }] }, "shadow", true],
    [{ blindDone: 1, retellDone: true }, "shadow", true],
    [{ blindDone: 1, retellSkipped: true }, "shadow", true],
    [{ blindDone: 2, chunkRetells: [{ i: 0, skipped: true }, { i: 1, skipped: true }, { i: 2, skipped: true }] }, "shadow", false],
    [{ blindDone: 3, retellDone: true }, "check", true],
    [{ blindDone: 2, retellDone: true, shadowing: [true] }, "check", true],
    [{ blindDone: 3, retellDone: true, score: 3 }, "result", true],
    [{ blindDone: 3, retellDone: true, answers: [0, 1, 2, 3] }, "result", true],
    // old fully-done episode lands on result, segments stay done
    [{ blindDone: 3, retellDone: true, shadowing: [true, true], score: 4,
       firstListenPct: 70 }, "result", true],
  ];
  for (const [progress, round, minimumDone] of cases) {
    const st = roundState(progress, ep);
    assert.equal(st.round, round, JSON.stringify(progress));
    assert.equal(st.minimumDone, minimumDone, JSON.stringify(progress));
  }
  const old = roundState(cases.at(-1)[0], ep);
  assert.deepEqual(old.done, { listen: true, speak: true, shadow: true, check: true });
  // canEnter: no jumping ahead to an undone round
  assert.equal(canEnter("speak", {}, ep), false);
  assert.equal(canEnter("speak", { blindDone: 1 }, ep), true);
  assert.equal(canEnter("shadow", { blindDone: 1 }, ep), false);
  assert.equal(canEnter("shadow", { blindDone: 1, chunkRetells: [{ i: 0 }] }, ep), true);
  assert.equal(canEnter("check", { blindDone: 1, retellDone: true }, ep), false);
  assert.equal(canEnter("check", { blindDone: 3, retellDone: true }, ep), true);
  assert.equal(canEnter("result", { blindDone: 1, retellDone: true }, ep), true);
  assert.equal(canEnter("result", {}, ep), false);
  assert.equal(canEnter("listen", {}, ep), true);
});

test("pure: pickShadowTargets prefers short/skipped chunks, then memo, max 2", () => {
  const src = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
  const block = src.split("/* pure-logic:start")[1]
    .split("/* pure-logic:end */")[0].split("*/").slice(1).join("*/");
  const { pickShadowTargets } = new Function(
    `${block}; return { pickShadowTargets };`)();
  const lines = [{ t: 100, text: "a" }, { t: 130, text: "b" }, { t: 160, text: "c" }];
  const checkpoints = [{ t: 128 }, { t: 158 }, { t: 102 }];
  // short chunk near 128 -> line b first; skipped near 102 -> line a
  let got = pickShadowTargets({ shadowLines: lines, checkpoints,
    chunkRetells: [{ i: 0, durationSec: 2 }, { i: 2, skipped: true }],
    uncertainWords: [] });
  assert.deepEqual(got.map((x) => x.text), ["b", "a"]);
  assert.ok(got.every((x) => x.reason === "chunk"));
  // long chunks do not count; memo word near 160 picks c, then default fills
  got = pickShadowTargets({ shadowLines: lines, checkpoints,
    chunkRetells: [{ i: 0, durationSec: 9 }],
    uncertainWords: [{ heardText: "x", atSec: 161 }] });
  assert.deepEqual(got.map((x) => x.text), ["c", "a"]);
  assert.equal(got[0].reason, "memo");
  // nothing: first two lines, never more than 2
  got = pickShadowTargets({ shadowLines: lines, checkpoints,
    chunkRetells: [], uncertainWords: [] });
  assert.deepEqual(got.map((x) => x.text), ["a", "b"]);
  assert.deepEqual(pickShadowTargets({ shadowLines: [] }), []);
  assert.deepEqual(pickShadowTargets(null), []);
  // duplicates never repeat a line
  got = pickShadowTargets({ shadowLines: lines, checkpoints,
    chunkRetells: [{ i: 0, skipped: true }, { i: 0, durationSec: 1 }],
    uncertainWords: [{ atSec: 129 }] });
  assert.equal(new Set(got.map((x) => x.t)).size, got.length);
});

test("static: issue #10 UI wiring (hold-to-talk, beep, markers, practice modes)", () => {
  const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
  const js = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
  const css = readFileSync(new URL("../public/styles.css", import.meta.url), "utf8");
  assert.match(html, /app\.js\?v=66/);
  // hold-to-talk: pointer hold, <0.5s discarded, aria-pressed, live region
  assert.match(js, /function bindHoldToTalk/);
  assert.match(js, /heldMs < 500/);
  assert.match(js, /aria-pressed/);
  assert.match(js, /aria-live="polite"/);
  assert.match(js, /で止まりました/); // issue #27: live region only, no popup card
  assert.match(js, /今回は言わない/);
  assert.match(js, /今日はスキップ/);
  // checkpoint markers + beep before the point, setting persisted
  assert.match(js, /renderCheckpointMarkers/);
  assert.match(js, /jl-cp--current/);
  assert.match(js, /playCheckpointBeep/);
  assert.match(js, /jld-beep/);
  // shadow: folded text, waveform compare, AB count, rate, R key
  assert.match(js, /文を見る/);
  assert.match(js, /renderShadowWave/);
  assert.match(js, /wave-orig/);
  assert.match(js, /shadowLoopCount/);
  assert.match(js, /bindShadowKeysOnce/);
  // practice page: reviews + extra + old episodes with two modes
  assert.match(js, /data-practice-free/);
  assert.match(js, /聞いて言う/);
  assert.match(js, /data-practice-extra/);
  // result: two score cards + last-5 two-series chart, extra is primary
  assert.match(js, /function twoSeriesChartHtml/);
  assert.match(js, /jl-chart-\$\{kind\}/); assert.match(css, /--listen/);
  assert.match(js, /もう一段 聞く/);
  // layouts: desktop 3 columns, tablet sticky player, mobile thumb zone
  assert.match(css, /@media \(min-width:1100px\)/);
  assert.match(css, /grid-template-columns:minmax\(0,720px\) 300px/);
  assert.match(css, /@media \(min-width:720px\) and \(max-width:1099px\)/);
  assert.match(css, /env\(safe-area-inset-bottom\)/);
  assert.match(css, /prefers-reduced-motion:reduce/);
  // exactly one YT.Player construction stays (INVARIANTS 14)
  assert.equal((js.match(/new YT\.Player/g) || []).length, 1);
});

test("static: querySelector classes exist in index.html or JS templates", () => {
  const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
  const js = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
  const defined = new Set();
  for (const src of [html, js])
    for (const m of src.matchAll(/class="([^"]+)"/g))
      for (const c of m[1].split(/[^\w-]+/)) if (/^[a-z][\w-]*$/.test(c)) defined.add(c);
  for (const m of js.matchAll(/classList\.(?:add|toggle|contains)\("([\w-]+)"/g)) defined.add(m[1]);
  const missing = [];
  for (const m of js.matchAll(/querySelector(?:All)?\("\.([\w-]+)"\)/g))
    if (!defined.has(m[1])) missing.push(m[1]);
  assert.deepEqual(missing, [], `querySelector classes not found: ${missing.join(", ")}`);
});

test("pure: roundEnterBlock reasons + checkpoint markers visibility (issue #23)", () => {
  const { roundEnterBlock, checkpointMarkersVisible } = pureLogic();
  const ep = { questions: [1, 2, 3, 4], retellCheckpoints: [{ t: 1 }, { t: 2 }, { t: 3 }] };
  const fresh = { blindDone: 0, firstListenPct: null, chunkRetells: [] };
  assert.equal(roundEnterBlock("listen", fresh, ep), null);
  assert.equal(roundEnterBlock("speak", fresh, ep),
    "先に①を最後まで聞いてください。");
  assert.equal(roundEnterBlock("speak", { ...fresh, blindDone: 1 }, ep),
    "「どのくらい分かりましたか」を選んでから進んでください。");
  assert.equal(roundEnterBlock("speak",
    { ...fresh, blindDone: 1, firstListenPct: 50 }, ep), null);
  assert.equal(roundEnterBlock("shadow", { ...fresh, blindDone: 1, firstListenPct: 50 }, ep),
    "②が終わってから進んでください。");
  assert.equal(roundEnterBlock("check", { ...fresh, blindDone: 1, firstListenPct: 50 }, ep),
    "②が終わってから進んでください。");
  const gated = { blindDone: 2, firstListenPct: 50,
    chunkRetells: [{ i: 0, skipped: false, durationSec: 5 }] };
  assert.equal(roundEnterBlock("shadow", gated, ep), null);
  assert.equal(roundEnterBlock("check", gated, ep),
    "③が終わってから進んでください。");
  assert.equal(roundEnterBlock("result", fresh, ep),
    "①と②が終わると結果が見られます。");
  assert.equal(roundEnterBlock("result", gated, ep), null);
  // 合図标记只在合図で止まる场面
  const base = { chunkModeOn: true, freeMode: false, freeModeKind: null,
    curExtra: null, extraBlind: null, curRound: "listen" };
  assert.equal(checkpointMarkersVisible(base), false); // ①
  assert.equal(checkpointMarkersVisible({ ...base, curRound: "speak" }), true);
  assert.equal(checkpointMarkersVisible({ ...base, curRound: "shadow" }), false);
  assert.equal(checkpointMarkersVisible({ ...base, curRound: "check" }), false);
  assert.equal(checkpointMarkersVisible({ ...base, curRound: "speak", chunkModeOn: false }), false);
  assert.equal(checkpointMarkersVisible({ ...base, curExtra: 0, extraBlind: 1 }), true);
  assert.equal(checkpointMarkersVisible({ ...base, curExtra: 0, extraBlind: 0 }), false);
  assert.equal(checkpointMarkersVisible({ ...base, curExtra: 0, extraBlind: 2 }), false);
  assert.equal(checkpointMarkersVisible({ ...base, freeMode: true, freeModeKind: "retell" }), true);
  assert.equal(checkpointMarkersVisible({ ...base, freeMode: true, freeModeKind: "listen" }), false);
  assert.equal(checkpointMarkersVisible({ ...base, freeMode: true, freeModeKind: "shadow" }), false);
});

test("static: issue #23 layout (docked memo, no rail in practice, labelled progress)", () => {
  const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
  const js = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
  const css = readFileSync(new URL("../public/styles.css", import.meta.url), "utf8");
  const comp = readFileSync(new URL("../public/components.css", import.meta.url), "utf8");
  assert.match(html, /app\.js\?v=66/);
  assert.match(html, /id="memo-scrim"/);
  assert.match(html, /メモを書いている間、止まっています。Enterで続きます。/);
  // 进度条 5 段带文字 + aria-disabled toast
  assert.match(js, /PROGRESS_ROUNDS/);
  assert.match(js, /round-step-label/);
  assert.match(js, /aria-disabled/);
  assert.match(js, /aria-current", "step"/);
  assert.ok(!js.includes("round-bars") && !js.includes("jl-bar round-bar"));
  // 主栏内容：合図卡在①、言ったこと在②、侧栏无 side-* 卡
  assert.ok(!js.includes("side-focus") && !js.includes("side-said") &&
    !js.includes("side-shadow") && !js.includes("side-memo"));
  assert.match(js, /id="said-block"/);
  assert.match(js, /下の3つの合図を聞いてください/);
  assert.match(js, /rail-start/) && assert.match(js, /rail-result/);
  // 布局：练习两栏 360+1fr、開始/結果 1fr+340、侧栏无横向滚动
  assert.match(css, /grid-template-columns:360px minmax\(0,1fr\)/);
  assert.match(css, /grid-template-columns:minmax\(0,1fr\) 340px/);
  assert.match(css, /\.rail\{position:static;max-height:none;overflow:visible/);
  assert.match(css, /overflow-wrap:anywhere/);
  // 合図刻度+下方编号
  assert.match(comp, /\.jl-cp i\{[^}]*width:2px;height:12px/);
  assert.match(comp, /\.jl-cp b\{[^}]*font-size:10\.5px/);
  assert.match(comp, /\.jl-cp--done b\{color:var\(--good-ink\)\}/);
});

// ---- issue #25: quiet mode (typing instead of speaking) ----

function pureFns() {
  const src = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
  const block = src.split("/* pure-logic:start")[1]
    .split("/* pure-logic:end */")[0].split("*/").slice(1).join("*/");
  return new Function(`${block}; return { outputModeOf, typedChunkVerdict,
    imeEnterShouldSubmit, scoreRetellTyped, dictationDiff, dayOutputMode,
    freeModeLabelFor, deriveStatus, computeOutputScore };`)();
}

test("pure: quiet mode helpers (issue #25)", () => {
  const f = pureFns();
  assert.equal(f.outputModeOf("type", true), "type");
  assert.equal(f.outputModeOf("voice", true), "voice");
  assert.equal(f.outputModeOf(null, true), "voice");
  assert.equal(f.outputModeOf(null, false), "type");
  assert.equal(f.outputModeOf("bogus", false), "type");
  assert.equal(f.typedChunkVerdict(""), "skip");
  assert.equal(f.typedChunkVerdict("　"), "skip");
  assert.equal(f.typedChunkVerdict("あい"), "short");
  assert.equal(f.typedChunkVerdict("あいう。"), "short");
  assert.equal(f.typedChunkVerdict("watashi wa gakusei desu"), "romaji");
  assert.equal(f.typedChunkVerdict("わたしは学生です"), "ok");
  assert.equal(f.imeEnterShouldSubmit({ key: "Enter" }), true);
  assert.equal(f.imeEnterShouldSubmit({ key: "Enter", isComposing: true }), false);
  assert.equal(f.imeEnterShouldSubmit({ key: "Enter", keyCode: 229 }), false);
  assert.equal(f.imeEnterShouldSubmit({ key: "Enter", composing: true }), false);
  assert.equal(f.imeEnterShouldSubmit({ key: "a" }), false);
  // scoreRetellTyped: frames 50 + chars 50, no frames -> 25 cover part.
  const frames = [{ text: "○○のために" }, { text: "〜てしまう" }];
  assert.equal(f.scoreRetellTyped({ text: "", frames }).score, 0);
  assert.equal(f.scoreRetellTyped({ text: "あ".repeat(150), frames }).score, 50);
  assert.equal(f.scoreRetellTyped({
    text: "仕事のために勉強しました。" + "あ".repeat(140), frames }).score, 75);
  assert.equal(f.scoreRetellTyped({ text: "あ".repeat(150), frames: [] }).score, 75);
  assert.equal(f.scoreRetellTyped({ text: "あ".repeat(39), frames }).chars, 39);
  // dictationDiff ignores spaces and 、。
  const d = f.dictationDiff("今日は、いい天気です。", "きょうはいい天気です");
  assert.equal(d.total, 9);
  assert.ok(d.matched >= 7 && d.pct >= 70);
  assert.equal(f.dictationDiff("あいう", "あいう").pct, 100);
  assert.equal(f.dictationDiff("あいう", "").pct, 0);
  // dayOutputMode
  assert.equal(f.dayOutputMode(null), null);
  assert.equal(f.dayOutputMode({}), null);
  assert.equal(f.dayOutputMode({ chunkRetells: [{ i: 0, skipped: true }] }), null);
  assert.equal(f.dayOutputMode({ chunkRetells: [{ i: 0, durationSec: 5 }] }), "voice");
  assert.equal(f.dayOutputMode({ chunkRetells: [
    { i: 0, mode: "type", transcript: "書きました" }] }), "type");
  assert.equal(f.dayOutputMode({ chunkRetells: [
    { i: 0, durationSec: 5 }, { i: 1, mode: "type", transcript: "書きました" }] }),
    "mixed");
  assert.equal(f.dayOutputMode({ retellDone: true, retellMode: "type",
    retellTranscript: "書きました" }), "type");
  assert.equal(f.dayOutputMode({ dictations: [{ i: 0, self: "ok" }] }), "type");
  assert.equal(f.freeModeLabelFor("retell", "type"), "聞いて書く");
  assert.equal(f.freeModeLabelFor("shadow", "type"), "書き取る");
  assert.equal(f.freeModeLabelFor("retell", "voice"), "言う");
  // Typed output passes the same completion gate; weights unchanged.
  assert.equal(f.deriveStatus({ blindDone: 1, chunkRetells: [
    { i: 0, mode: "type", transcript: "書きました", typingSec: 20 }] }), "done");
  assert.equal(f.computeOutputScore({ retellScore: 80, chunkScore: 67,
    shadowScore: 33, aiErrorCount: 2, answerErrorCount: 1 }), 66);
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

test("static: quiet mode UI wiring + migration 015 (issue #25)", () => {
  const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
  const js = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
  const css = readFileSync(new URL("../public/styles.css", import.meta.url), "utf8");
  const schema = readFileSync(new URL("../schema.sql", import.meta.url), "utf8");
  const migration = readFileSync(
    new URL("../migrations/015-quiet-mode.sql", import.meta.url), "utf8");
  assert.match(html, /app\.js\?v=66/);
  assert.match(html, /quiet-chip/);
  assert.match(html, /aria-pressed="false"/);
  for (const s of ["今日は、どうやって言いますか。", "書いて言う（静かモード）",
    "書いたこと", "書けた・続きを聞く", "答え合わせ",
    "押すまで、元の文は出ません。", "白い点は書いた日です。",
    "声でもう一度", "jld-output-mode", "isComposing", "visualViewport",
    "聞いて書く", "書き取る", "この合図だけ声で言う"])
    assert.ok(js.includes(s), s);
  // (The pre-existing AI prompt in app.js names those words to forbid them.)
  for (const s of ["retell_mode", "dictations_json", "input_mode"])
    assert.ok(schema.includes(s) && migration.includes(s), s);
  assert.match(migration, /ALTER TABLE progress ADD COLUMN retell_mode/);
  assert.match(migration, /ALTER TABLE free_sessions ADD COLUMN input_mode/);
  assert.match(migration, /ALTER TABLE ai_corrections ADD COLUMN input_mode/);
  // 「声でもう一度」buttons keep voice labels in quiet mode, and entering
  // voice-again free practice must not rewrite the saved device mode.
  assert.ok(js.includes("[data-free-mode]:not([data-voice-again])"));
  assert.ok(js.includes('setOutputMode("voice", { temporary: true })'));
  assert.ok(js.includes("outputModeTemp"));
  assert.ok(!/bindVoiceAgain[\s\S]{0,300}setOutputMode\("voice"\);/.test(js));
  // No raw colours in the quiet-mode CSS block.
  const quietCss = css.split("静かモード（issue #25）")[1] || "";
  assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(quietCss));
});

// ---- issue #27: draft layer + step-2 workspace ----

test("pure: draft helpers + chunk replay start (issue #27)", () => {
  const src = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
  const block = src.split("/* pure-logic:start")[1]
    .split("/* pure-logic:end */")[0].split("*/").slice(1).join("*/");
  const f = new Function(`${block}; return { draftKeyOf, parseDraft,
    draftSavedText, chunkReplayStart };`)();
  assert.equal(f.draftKeyOf("2026-12-30", "chunk", 1),
    "jld-draft-2026-12-30-chunk-1");
  assert.deepEqual(f.parseDraft(null), { text: "", at: null });
  assert.deepEqual(f.parseDraft("旧の下書き"), { text: "旧の下書き", at: null });
  assert.deepEqual(f.parseDraft(JSON.stringify({ text: "文です", at: 123 })),
    { text: "文です", at: 123 });
  assert.deepEqual(f.parseDraft(JSON.stringify({ text: "文です" })),
    { text: "文です", at: null });
  assert.equal(f.draftSavedText(null), "");
  assert.match(f.draftSavedText(Date.now()), /^下書き保存済み \d{2}:\d{2}$/);
  const cps = [{ t: 130 }, { t: 165 }, { t: 198 }];
  assert.equal(f.chunkReplayStart(cps, 0, 100), 100);
  assert.equal(f.chunkReplayStart(cps, 1, 100), 130);
  assert.equal(f.chunkReplayStart(cps, 2, 100), 165);
  assert.equal(f.chunkReplayStart([], 1, 100), 100);
});

test("static: draft layer + chunk workspace wiring (issue #27)", () => {
  const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
  const js = readFileSync(new URL("../public/app.js", import.meta.url), "utf8");
  const css = readFileSync(new URL("../public/styles.css", import.meta.url), "utf8");
  assert.match(html, /app\.js\?v=66/);
  assert.match(html, /memo-draft-saved/);
  assert.match(html, /閉じても下書きは残ります/);
  for (const s of ["chunk-workspace", "chunk-rows", "data-chunk-auto",
    "この部分をもう一度聞く", "Enterでは進みません",
    "入力欄はずっとここにあります", "下書き保存済み",
    "\"retell\", 0, typedRetellText.value",
    "draftSave(current.episode.date, \"dictation\"",
    "draftSave(current.episode.date, \"memo\"",
    "data-rev-saved", "speak-next-hint",
    "もう一度聞いても、書いた文と記録は消えません"])
    assert.ok(js.includes(s), s);
  // The old popup-card behaviour is gone: replay never hides/clears input.
  assert.ok(!js.includes("openChunkCard"), "openChunkCard removed");
  assert.ok(!js.includes("closeChunkCard"), "closeChunkCard removed");
  assert.ok(!/typedInput\.value = ""/.test(js), "no typed-input clear");
  assert.ok(!/chunkDone = new Set\(\);\n    clearAB/.test(js),
    "replay does not reset chunkDone");
  // Checkpoint markers are buttons now.
  assert.ok(js.includes('data-cp="${i}"'));
  assert.ok(css.includes("button.jl-cp"));
  assert.ok(css.includes(".chunk-row.on"));
  // No raw colours in the issue-27 CSS block.
  const block = css.split("issue #27：②合図ワークスペース")[1] || "";
  assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(block));
});
