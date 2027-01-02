// Japanese Listening Daily — Cloudflare Worker + D1.
// Public read; any email login writes own records; admin token writes episodes.

import { ASSETS_MAP } from "./assets.generated.js";
import { deriveStatus, chunkRetellScore, shadowScore, listenScore as computeListenScore, outputScore as computeOutputScore, oldDayScore as computeDayScore } from "../public/js/core/score.js";
import { loadFields, viewFields, withWords, saveDay, absorbProgress, dueCards, answerCard, allCards } from "./day.js";
import { checkMessages, parseCheck } from "./daycheck.js";
import { linesFor } from "../public/js/core/day.js";

const COOKIE_NAME = "jld_session";
const SESSION_DAYS = 30;
const PUBLIC_CACHE = "public, max-age=60, s-maxage=300, stale-while-revalidate=600";
const NO_STORE = "no-store";
const DEFAULT_OWNER_EMAIL = "iamchinnsenn@gmail.com";

function ownerEmail(env) {
  return String(env.OWNER_EMAIL || DEFAULT_OWNER_EMAIL).trim().toLowerCase();
}

// Simple in-memory rate limit for public GETs.
// Limitation: counters live in one isolate and reset on cold start, so this
// only blunts bursts. Put Cloudflare rate-limiting rules in front for real
// protection if traffic ever matters.
const rateBuckets = new Map();
const RATE_LIMIT = 120; // requests per minute per IP
const RATE_WINDOW_MS = 60_000;

function rateLimited(request, limit = RATE_LIMIT, suffix = "") {
  const ip = request.headers.get("cf-connecting-ip") || "local";
  const key = suffix ? `${ip}:${suffix}` : ip;
  const now = Date.now();
  const bucket = rateBuckets.get(key);
  if (!bucket || now - bucket.start > RATE_WINDOW_MS) {
    rateBuckets.set(key, { start: now, count: 1 });
    return false;
  }
  bucket.count += 1;
  return bucket.count > limit;
}

function json(data, status = 200, cache = NO_STORE, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": cache,
      "x-content-type-options": "nosniff",
      ...extraHeaders,
    },
  });
}

function error(message, status = 400) {
  return json({ error: message }, status);
}

async function readJson(request) {
  try {
    return await request.json();
  } catch {
    return null;
  }
}

function timingSafeEqual(a, b) {
  const enc = new TextEncoder();
  const ba = enc.encode(String(a ?? ""));
  const bb = enc.encode(String(b ?? ""));
  let diff = ba.length ^ bb.length;
  const len = Math.max(ba.length, bb.length);
  for (let i = 0; i < len; i++) diff |= (ba[i] || 0) ^ (bb[i] || 0);
  return diff === 0;
}

function base64url(bytes) {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function sign(payload, secret) {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(payload));
  return base64url(new Uint8Array(sig));
}

async function makeSessionCookie(env, email) {
  const exp = Math.floor(Date.now() / 1000) + SESSION_DAYS * 86400;
  const payload = base64url(new TextEncoder().encode(JSON.stringify({ email, exp })));
  const token = `${payload}.${await sign(payload, env.SESSION_SECRET)}`;
  return `${COOKIE_NAME}=${token}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${SESSION_DAYS * 86400}`;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

async function currentUser(request, env) {
  const accessEmail = (request.headers.get("cf-access-authenticated-user-email") || "")
    .trim().toLowerCase();
  if (EMAIL_RE.test(accessEmail)) return accessEmail;
  if (!env.SESSION_SECRET) return null;
  const cookie = request.headers.get("cookie") || "";
  const match = cookie.match(new RegExp(`(?:^|;\\s*)${COOKIE_NAME}=([^;]+)`));
  if (!match) return null;
  const [payload, sig] = match[1].split(".");
  if (!payload || !sig) return null;
  if (!timingSafeEqual(sig, await sign(payload, env.SESSION_SECRET))) return null;
  try {
    const b64 = payload.replace(/-/g, "+").replace(/_/g, "/");
    const data = JSON.parse(atob(b64 + "=".repeat((4 - (b64.length % 4)) % 4)));
    if (typeof data.exp !== "number" || data.exp <= Date.now() / 1000) return null;
    const email = String(data.email || env.OWNER_EMAIL || "").trim().toLowerCase();
    return EMAIL_RE.test(email) ? email : null;
  } catch {
    return null;
  }
}

function isAdmin(request, env) {
  if (!env.ADMIN_TOKEN) return false;
  const auth = request.headers.get("authorization") || "";
  return auth.startsWith("Bearer ") && timingSafeEqual(auth.slice(7), env.ADMIN_TOKEN);
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MONTH_RE = /^\d{4}-\d{2}$/;

function parseJsonField(value, fallback) {
  try {
    const parsed = JSON.parse(value);
    return parsed ?? fallback;
  } catch {
    return fallback;
  }
}


function progressForStatus(row) {
  if (!row) return null;
  return {
    status: row.status, blindDone: row.p_blind_done ?? row.blind_done ?? 0,
    score: row.p_score ?? row.score ?? null,
    firstListenPct: row.p_first_listen_pct ?? row.first_listen_pct ?? null,
    retellScore: row.p_retell_score ?? row.retell_score ?? null,
    retellDone: Boolean(row.p_retell_done ?? row.retell_done),
    retellSkipped: Boolean(row.p_retell_skipped ?? row.retell_skipped),
    shadowing: parseJsonField(row.p_shadowing_json ?? row.shadowing_json, []),
    chunkRetells: sanitizeChunkRetells(parseJsonField(
      row.p_chunk_retells_json ?? row.chunk_retells_json, [])),
    answers: parseJsonField(row.answers_json, []),
  };
}
function episodeSummary(row) {
  return {
    date: row.date,
    issueNo: row.issue_no,
    channel: row.channel,
    title: row.title,
    youtubeUrl: row.youtube_url,
    videoId: row.video_id,
    segmentStartSec: row.segment_start_sec,
    segmentEndSec: row.segment_end_sec,
    segmentLabel: row.segment_label,
    status: deriveStatus(progressForStatus(row)),
  };
}

// Per-step prompts built from this episode's actual content. Shadowing
// lines get their timestamp derived server-side from the private
// transcript (only the timestamp leaves, same rule as review originals).
// Frame questions (issue #4): one spoken-answer question per expression.
// Anything that does not line up with expressions (wrong length, empty
// jp) is dropped whole; the frontend then falls back to frameTasks text.
function sanitizeFrameQuestions(value, expressionCount) {
  if (!Array.isArray(value) || value.length !== expressionCount) return [];
  const out = value.map((x) => x && typeof x === "object"
    ? { jp: String(x.jp || "").trim().slice(0, 300),
        zh: String(x.zh || "").slice(0, 200) } : null);
  return out.every((x) => x && x.jp) ? out : [];
}

function stepPromptsView(row) {
  const sp = parseJsonField(row.step_prompts_json, {});
  if (!sp || typeof sp !== "object" || Array.isArray(sp)) return {};
  const out = { ...sp };
  out.frameQuestions = sanitizeFrameQuestions(sp.frameQuestions,
    parseJsonField(row.expressions_json, []).length);
  if (Array.isArray(sp.shadow)) {
    out.shadow = sp.shadow.map((l) => {
      if (!l || typeof l.text !== "string") return l;
      if (typeof l.t === "number") return l;
      const timing = originalTiming(row, { original: l.text });
      return typeof timing.originalT === "number"
        ? { ...l, t: timing.originalT, next: timing.originalNext } : l;
    });
  }
  return out;
}

// expressionCount gates frameQuestions (must be the same length, else
// dropped whole). previousFrameQuestions is the stored value, kept when
// a rewrite omits frameQuestions (INVARIANTS 17) but still length-gated
// against the new expressions.
function sanitizeStepPrompts(body, expressionCount = 0, previousFrameQuestions) {
  const sp = body && typeof body === "object" && !Array.isArray(body) ? body : {};
  const prompt = (x) => x && typeof x === "object"
    ? { jp: String(x.jp || "").slice(0, 300), zh: String(x.zh || "").slice(0, 200) } : null;
  return {
    retell: (Array.isArray(sp.retell) ? sp.retell.slice(0, 3) : []).map(prompt).filter((x) => x && x.jp),
    apply: prompt(sp.apply),
    frameTasks: (Array.isArray(sp.frameTasks) ? sp.frameTasks.slice(0, 4) : [])
      .map((x) => String(x || "").slice(0, 300)),
    frameQuestions: sanitizeFrameQuestions(
      sp.frameQuestions === undefined ? previousFrameQuestions : sp.frameQuestions,
      expressionCount),
    shadow: (Array.isArray(sp.shadow) ? sp.shadow.slice(0, 2) : [])
      .filter((x) => x && typeof x.text === "string" && x.text)
      .map((x) => ({ text: String(x.text).slice(0, 300),
                     note: String(x.note || "").slice(0, 200),
                     ...(typeof x.t === "number" ? { t: x.t } : {}),
                     ...(typeof x.next === "number" ? { next: x.next } : {}) })),
  };
}

// Retell checkpoints (issue #2): 2-4 pause points during pass 2 where the
// user says the chunk just heard in one sentence. Prompts give an angle
// only (no conclusions, no answers). Anything invalid is dropped whole
// ([]), and the frontend falls back to defaultCheckpoints.
function sanitizeRetellCheckpoints(body, segStart, segEnd) {
  if (!Array.isArray(body) || body.length < 2 || body.length > 4) return [];
  const start = Number(segStart) || 0, end = Number(segEnd) || 0;
  const out = [];
  for (const c of body) {
    const t = Number(c?.t);
    const jp = String(c?.jp || "").trim();
    if (!Number.isFinite(t) || !jp) return [];
    // Last point at most segEnd-1: at segEnd exactly it races the
    // segment-end handling and the card may never open.
    if (t < start + 5 || t > end - 1) return [];
    if (out.length && t - out[out.length - 1].t < 15) return [];
    out.push({ t, jp: jp.slice(0, 300), zh: String(c?.zh || "").slice(0, 200) });
  }
  return out;
}
// Chunk retells: transcript + duration only (no audio in v1), max 4,
// one per checkpoint index. Per-email private like retellTranscript.
function sanitizeChunkRetells(body) {
  if (!Array.isArray(body)) return [];
  const seen = new Set();
  const out = [];
  for (const c of body.slice(0, 8)) {
    const i = Number(c?.i);
    if (!Number.isInteger(i) || i < 0 || i > 3 || seen.has(i)) continue;
    seen.add(i);
    out.push({
      i,
      durationSec: Math.max(0, Math.min(180, Math.round(Number(c?.durationSec) || 0))),
      transcript: String(c?.transcript || "").slice(0, 400),
      ...(c?.skipped ? { skipped: true } : {}),
      // Quiet mode (issue #25): typed chunk sentences carry mode/typingSec.
      // Old entries have neither and read as voice.
      ...(c?.mode === "type" ? { mode: "type",
        typingSec: Math.max(0, Math.min(600,
          Math.round(Number(c?.typingSec) || 0))) } : {}),
      at: String(c?.at || "").slice(0, 40),
    });
    if (out.length >= 4) break;
  }
  return out.sort((a, b) => a.i - b.i);
}

// Extra segments (issue #5): 1-2 adjacent segments from the same video
// for optional practice after the main segment is done. Each segment is
// 60-150s and must not overlap the main segment or another extra
// segment (touching at a boundary is fine: adjacent means end == start).
// Invalid segments are dropped one by one; at most 2 are kept. Only
// whitelisted fields survive, so no transcript can ride along into the
// public detail. retellCheckpoints/focusCards follow the same rules as
// the main segment (checkpoints valid whole or dropped, exactly 3 cards).
function sanitizeExtraSegments(body, mainStart, mainEnd) {
  if (!Array.isArray(body)) return [];
  const taken = [{ startSec: Number(mainStart) || 0, endSec: Number(mainEnd) || 0 }];
  const out = [];
  for (const seg of body) {
    if (out.length >= 2) break;
    if (!seg || typeof seg !== "object") continue;
    const startSec = Math.round(Number(seg.startSec));
    const endSec = Math.round(Number(seg.endSec));
    if (!Number.isFinite(startSec) || !Number.isFinite(endSec)) continue;
    if (startSec < 0 || endSec - startSec < 60 || endSec - startSec > 150) continue;
    if (taken.some((t) => startSec < t.endSec && t.startSec < endSec)) continue;
    const entry = {
      startSec, endSec,
      label: String(seg.label || "").trim().slice(0, 60),
    };
    const checkpoints = sanitizeRetellCheckpoints(
      seg.retellCheckpoints, startSec, endSec);
    if (checkpoints.length) entry.retellCheckpoints = checkpoints;
    const cards = (Array.isArray(seg.focusCards) ? seg.focusCards : [])
      .filter((c) => c && typeof c === "object" && c.title && c.hint)
      .slice(0, 3)
      .map((c) => ({ title: String(c.title).slice(0, 60),
                     hint: String(c.hint).slice(0, 300),
                     zh: String(c.zh || "").slice(0, 200) }));
    if (cards.length === 3) entry.focusCards = cards;
    taken.push(entry);
    out.push(entry);
  }
  return out.sort((a, b) => a.startSec - b.startSec);
}
// Extra practice progress: one entry per extra segment, per-email like
// the rest of progress. blindDone is the 2 blind passes of the short
// flow; chunkRetells reuse the main sanitizer (transcripts stay in the
// owner's own progress). Extra entries never feed deriveStatus or the
// day score: finishing an extra segment changes neither.
function sanitizeExtraProgress(body) {
  if (!Array.isArray(body)) return [];
  const seen = new Set();
  const out = [];
  for (const entry of body.slice(0, 4)) {
    const i = Number(entry?.i);
    if (!Number.isInteger(i) || i < 0 || i > 1 || seen.has(i)) continue;
    seen.add(i);
    out.push({
      i,
      blindDone: Math.max(0, Math.min(2, Math.round(Number(entry?.blindDone) || 0))),
      chunkRetells: sanitizeChunkRetells(entry?.chunkRetells),
      doneAt: entry?.doneAt ? String(entry.doneAt).slice(0, 40) : null,
    });
  }
  return out.sort((a, b) => a.i - b.i);
}

// Dictations (issue #25): at most 3, whitelist only. The typed text is
// the learner's own production: own progress only, never public/stats.
function sanitizeDictations(body) {
  if (!Array.isArray(body)) return [];
  const seen = new Set();
  const out = [];
  for (const d of body.slice(0, 6)) {
    const i = Number(d?.i);
    if (!Number.isInteger(i) || i < 0 || i > 2 || seen.has(i)) continue;
    if (!["ok", "partly", "miss"].includes(d?.self)) continue;
    seen.add(i);
    out.push({ i, text: String(d?.text || "").slice(0, 200),
      self: d.self, at: String(d?.at || "").slice(0, 40) });
    if (out.length >= 3) break;
  }
  return out.sort((a, b) => a.i - b.i);
}
function sanitizeInputMode(value) {
  return value === "type" ? "type" : "voice";
}
// その日の出し方（issue #25）。public/app.js の dayOutputMode と同じ判定。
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

// Sentence-by-sentence structure parse (issue #31). Contains whole
// original sentences, so it is owner-only like the transcript. Only
// whitelisted roles/fields survive; anything malformed is dropped.
const PARSE_ROLES = new Set(["subj", "obj", "pred", "mod", "conn"]);
function sanitizeSentenceParse(value) {
  if (!Array.isArray(value)) return [];
  return value.slice(0, 60).map((x) => {
    if (!x || typeof x !== "object") return null;
    const chunks = (Array.isArray(x.chunks) ? x.chunks : []).slice(0, 24)
      .filter((c) => c && typeof c.text === "string" && c.text)
      .map((c) => ({ text: String(c.text).slice(0, 200),
                     role: PARSE_ROLES.has(c.role) ? c.role : "mod" }));
    if (!chunks.length) return null;
    return { chunks,
      skeleton: String(x.skeleton || "").slice(0, 300),
      mods: (Array.isArray(x.mods) ? x.mods : []).slice(0, 8)
        .map((m) => String(m || "").slice(0, 200)).filter(Boolean),
      pattern: String(x.pattern || "").slice(0, 300),
      cue: String(x.cue || "").slice(0, 300),
      zh: String(x.zh || "").slice(0, 300) };
  }).filter(Boolean);
}

function episodeDetail(row, email = "", env = {}) {
  const detail = {
    ...episodeSummary(row),
    transcriptUrl: row.transcript_url || "",
    transcriptLocator: row.transcript_locator || "",
    questions: parseJsonField(row.questions_json, []),
    // Timestamps of the public example sentences only; never transcript text.
    expressions: parseJsonField(row.expressions_json, []).map((e) => ({ ...e, ...originalTiming(row, e) })),
    studyNotes: parseJsonField(row.study_notes_json, { patterns: [], expressions: [], vocab: [] }),
    focusCards: parseJsonField(row.focus_cards_json, []),
    retellCheckpoints: parseJsonField(row.retell_checkpoints_json, []),
    // Extra segments are public practice material (times + prompts only);
    // re-validated on the way out so stored rows can never leak extra
    // fields or overlap a rewritten main segment.
    extraSegments: sanitizeExtraSegments(
      parseJsonField(row.extra_segments_json, []),
      row.segment_start_sec, row.segment_end_sec),
    stepPrompts: stepPromptsView(row),
    retellText: row.retell_text || "",
    applyText: row.apply_text || "",
    whyText: row.why_text || "",
  };
  // Transcript text is private study material: owner email only, never in
  // list/calendar summaries, never for anonymous or friend accounts.
  if (email && email === ownerEmail(env)) {
    // transcript_text holds either plain text (legacy) or JSON
    // {"lines":[{t,text}]} with per-sentence timestamps.
    const raw = row.transcript_text || "";
    detail.transcriptText = raw;
    try {
      const parsed = JSON.parse(raw);
      if (parsed && Array.isArray(parsed.lines)) {
        detail.transcriptLines = parsed.lines;
        detail.transcriptText = parsed.lines.map((l) => l.text).join("\n");
      }
    } catch { /* plain text legacy */ }
    // Structure parse: same privacy tier as the transcript (issue #31).
    detail.sentenceParse = sanitizeSentenceParse(
      parseJsonField(row.sentence_parse_json, []));
  }
  return detail;
}

function progressView(row) {
  if (!row) return null;
  return {
    answers: parseJsonField(row.answers_json, []),
    score: row.score,
    blindDone: row.blind_done,
    shadowing: parseJsonField(row.shadowing_json, [false, false, false]),
    missedWordsText: row.missed_words_text || "",
    firstListenPct: row.first_listen_pct ?? null,
    retellScore: row.retell_score ?? null,
    // Transcript of the user's own retelling: only ever returned inside
    // their own progress (per-email), never in public/stats payloads.
    retellTranscript: row.retell_transcript || "",
    retellDone: Boolean(row.retell_done),
    retellSkipped: Boolean(row.retell_skipped),
    retellMode: sanitizeInputMode(row.retell_mode),
    // Dictation text: own progress only, like chunkRetells.
    dictations: sanitizeDictations(parseJsonField(row.dictations_json, [])),
    // Chunk retell transcripts: own progress only, never public/stats.
    chunkRetells: sanitizeChunkRetells(parseJsonField(row.chunk_retells_json, [])),
    // Extra-segment practice: own progress only, like chunkRetells.
    extraProgress: sanitizeExtraProgress(
      parseJsonField(row.extra_progress_json, [])),
    status: deriveStatus(progressForStatus(row)),
    notes: row.notes || "",
    updatedAt: row.updated_at,
  };
}

function uncertainView(row) {
  return {
    id: row.id,
    date: row.date,
    heardText: row.heard_text,
    context: row.context || "",
    // Playback position (seconds in the original video) captured while
    // listening; null for words added without a position. Old rows: null.
    atSec: row.at_sec ?? null,
    status: row.status,
    reading: row.reading || "",
    meaning: row.meaning || "",
    difference: row.difference || "",
    example: row.example || "",
    createdAt: row.created_at,
    ...(row.user_email ? { userEmail: row.user_email } : {}),
  };
}

// Playback position for quick-captured words: whole seconds, sane range,
// anything else becomes null (no position) rather than an error.
function clampAtSec(value) {
  if (value === null || value === undefined || value === "") return null;
  const n = Number(value);
  if (!Number.isFinite(n)) return null;
  return Math.max(0, Math.min(86400, Math.round(n)));
}


// ---- review queue: each episode returns 3 and 7 days after its date ----
const REVIEW_OFFSETS = [3, 7];
function addDays(date, n) {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
function diffDays(a, b) { // a - b in whole days
  return Math.round((Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / 86400000);
}
function jstToday() {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Tokyo" }).format(new Date());
}
// Streak from active JST dates (progress touched that day). Today not yet
// active does not break the streak until the day ends; a missed day does.
function computeStreak(dates, today) {
  const set = new Set(dates.filter((d) => DATE_RE.test(d || "")));
  const sorted = [...set].sort();
  let longest = 0, run = 0, prev = null;
  for (const d of sorted) {
    run = prev && diffDays(d, prev) === 1 ? run + 1 : 1;
    longest = Math.max(longest, run);
    prev = d;
  }
  let current = 0;
  let cursor = set.has(today) ? today : addDays(today, -1);
  while (set.has(cursor)) { current += 1; cursor = addDays(cursor, -1); }
  return { current, longest, totalDays: set.size,
    todayDone: set.has(today), lastDate: sorted.at(-1) || null };
}
// ---- free practice (issue #6): re-practising a past episode ----
// Recorded separately in free_sessions, per email. It never writes
// progress, so the day score, the +3/+7 review queue and the streak
// (progress activity dates only, above) cannot move because of it.
const FREE_MODES = ["listen", "retell", "shadow"];
function freeSessionView(row) {
  return {
    id: row.id, date: row.date, issueNo: row.issue_no ?? null,
    mode: row.mode, durationSec: row.duration_sec,
    inputMode: sanitizeInputMode(row.input_mode),
    createdAt: row.created_at,
  };
}
// Last 4 seven-day buckets ending today (JST dates), oldest first.
// Mirrors freeWeeklyCounts in public/app.js.
function freeWeeklyBuckets(today, dates) {
  const buckets = [0, 1, 2, 3].map((i) => {
    const from = addDays(today, -27 + i * 7);
    return { from, to: addDays(from, 6), count: 0 };
  });
  for (const d of dates) {
    const bucket = buckets.find((b) => d >= b.from && d <= b.to);
    if (bucket) bucket.count += 1;
  }
  return buckets;
}
async function freeWeekly(env, email, today) {
  const { results } = await env.DB.prepare(
    `SELECT date(datetime(created_at, '+9 hours')) AS d
     FROM free_sessions WHERE user_email = ?
       AND date(datetime(created_at, '+9 hours')) >= ?`,
  ).bind(email, addDays(today, -27)).all();
  return freeWeeklyBuckets(today, results.map((r) => r.d).filter(Boolean));
}
// Find where a frame's original sentence sits in the timestamped transcript.
// Only the timestamp leaves the server; transcript text stays owner-only.
function originalTiming(row, expr) {
  if (typeof expr?.originalT === "number") {
    return { originalT: expr.originalT, originalNext: expr.originalNext || expr.originalT + 15 };
  }
  let lines = [];
  try { lines = JSON.parse(row.transcript_text || "{}").lines || []; } catch { /* legacy text */ }
  const norm = (x) => String(x || "").replace(/[\s、。！？!?「」『』・…ー]/g, "");
  const target = norm(expr?.original);
  if (!target || !lines.length) return {};
  let best = -1, bestScore = 0;
  lines.forEach((l, i) => {
    const t = norm(l.text);
    if (!t) return;
    let score = 0;
    if (t.includes(target) || target.includes(t)) score = Math.min(t.length, target.length);
    else { // longest common substring, cheap for short sentences
      for (let a = 0; a < target.length; a++)
        for (let b = a + 4; b <= target.length; b++)
          if (t.includes(target.slice(a, b))) score = Math.max(score, b - a);
    }
    if (score > bestScore) { bestScore = score; best = i; }
  });
  if (best < 0 || bestScore < Math.min(6, target.length)) return {};
  const t = Number(lines[best].t) || 0;
  const next = lines[best + 1] ? Number(lines[best + 1].t) : t + 15;
  return { originalT: t, originalNext: next > t ? next : t + 15 };
}


// ---- retelling recordings: latest one per user per episode, in R2 ----
function recordingKey(email, date) { return `${email}/${date}`; }
// ---- shadowing recordings (issue #3): up to 5 per user per episode ----
// Key carries the A point (whole seconds); b/duration live in metadata.
function shadowKey(email, date, a) { return `${email}/${date}/shadow-${a}`; }
async function shadowList(env, email, date) {
  if (!env.RECORDINGS || !email) return [];
  const prefix = `${email}/${date}/shadow-`;
  const listed = await env.RECORDINGS.list({ prefix });
  return (listed.objects || []).map((o) => {
    const a = Number(o.key.slice(prefix.length));
    const m = o.customMetadata || {};
    return { a, b: Number(m.b) || null,
      durationSec: Number(m.durationSec) || null,
      updatedAt: m.updatedAt || null, size: o.size,
      contentType: o.httpMetadata?.contentType || "" };
  }).filter((x) => Number.isInteger(x.a) && x.a >= 0)
    .sort((x, y) => x.a - y.a);
}
async function recordingMeta(env, email, date) {
  if (!env.RECORDINGS || !email) return null;
  try {
    const head = await env.RECORDINGS.head(recordingKey(email, date));
    if (!head) return null;
    return {
      durationSec: Number(head.customMetadata?.durationSec) || null,
      updatedAt: head.customMetadata?.updatedAt || null,
      size: head.size,
      contentType: head.httpMetadata?.contentType || "",
    };
  } catch { return null; }
}

// ---- AI ask helpers ----
// AI_MODELS (optional secret) overrides the list; otherwise the Worker asks
// the upstream OpenAI-compatible GET {AI_BASE_URL}/models with the key.
function aiOverrideModels(env) {
  return [...new Set(String(env.AI_MODELS || "").split(",")
    .map((x) => x.trim()).filter(Boolean))].slice(0, 500);
}
function aiBaseUrl(env) {
  // Returns { base } or { message } for a clear 503.
  if (!env.AI_BASE_URL || !env.AI_API_KEY) {
    return { message: "AIがまだ設定されていません。GitHubのSecretsに AI_BASE_URL と AI_API_KEY を追加して、もう一度デプロイしてください。" };
  }
  let base;
  try { base = new URL(String(env.AI_BASE_URL)); } catch {
    return { message: "AI_BASE_URLの形が正しくありません。GitHubのSecretsを確認してください。" };
  }
  const host = base.hostname.toLowerCase();
  const privateHost = host === "localhost" || host.endsWith(".local") ||
    host.endsWith(".internal") || host === "169.254.169.254" ||
    /^(10\.|127\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|0\.)/.test(host) ||
    host === "::1" || host.startsWith("[::1");
  if (base.protocol !== "https:" || privateHost || base.username || base.password) {
    return { message: "AI_BASE_URLは、公開されているhttpsのURLにしてください。" };
  }
  return { base: base.toString().replace(/\/+$/, "") };
}
// In-isolate cache for the upstream model list (key never stored in it).
let aiModelsCache = { base: "", models: [], expiresAt: 0 };
async function aiFetchModels(env) {
  const { base, message } = aiBaseUrl(env);
  if (message) throw new Error(message);
  const now = Date.now();
  if (aiModelsCache.base === base && aiModelsCache.expiresAt > now) {
    return aiModelsCache.models;
  }
  let upstream;
  try {
    upstream = await fetch(`${base}/models`, {
      headers: { authorization: `Bearer ${env.AI_API_KEY}` },
      signal: AbortSignal.timeout(15000),
    });
  } catch {
    throw new Error("モデルリストを取れませんでした。AI_BASE_URLを確認するか、下にモデル名を書いてください。");
  }
  if (!upstream.ok) {
    throw new Error(`モデルリストを取れませんでした（${upstream.status}）。AI_API_KEYを確認するか、下にモデル名を書いてください。`);
  }
  const data = await upstream.json().catch(() => null);
  const models = [...new Set((Array.isArray(data?.data) ? data.data : [])
    .map((m) => String(m?.id || "").trim()).filter(Boolean))].slice(0, 500);
  if (!models.length) {
    throw new Error("モデルリストが空でした。下にモデル名を書いてください。");
  }
  aiModelsCache = { base, models, expiresAt: now + 5 * 60_000 };
  return models;
}

// ---- AI check: correction of free production ----
// Kinds: retell (spoken retelling), frame (typed frame sentence), apply,
// review, answer (spoken answer to a frame question, issue #4).
// The prompt is built server-side so the structure is fixed; the model must
// answer JSON only. Errors are saved per email in ai_corrections.
const AI_CHECK_KINDS = ["retell", "frame", "apply", "review", "answer"];
const AI_ERROR_TYPES = ["particle", "tense", "conjugation", "collocation",
  "word_order", "meaning", "other"];
function pickAiModel(env, requested) {
  const allowed = aiOverrideModels(env);
  const model = String(requested || env.AI_DEFAULT_MODEL || allowed[0] || "")
    .trim().slice(0, 200);
  if (!model) return { error: "モデルを選んでください。AIに聞くの歯車から設定を開いてください。" };
  if (allowed.length && !allowed.includes(model)) {
    return { error: "このモデルは使えません。リストから選んでください。" };
  }
  return { model };
}
function buildAiCheckMessages({ kind, text, task, frameText, episode, inputMode }) {
  const frames = parseJsonField(episode?.expressions_json, [])
    .map((e) => `・${e.text}`).join("\n");
  // Quiet mode (issue #25): typed retell/answer gets its own note.
  // Voice wording below is unchanged, character for character.
  const typedNote = "これは、学生が聞いた直後に打った文です。IMEの変換違い（同音の漢字の違い）やひらがなだけの書き方、句読点のなさは、間違いに数えないでください。文法と意味だけ見てください。";
  const kindNote = inputMode === "type" && kind === "answer"
    ? typedNote + "まず、質問に答えているか、このフレームを使っているかを判断してください。答えになっていない、またはフレームを使っていないときは、meaning の間違いとして指摘し、usedFrame を false にしてください。"
    : inputMode === "type" && kind === "retell"
      ? typedNote
      : kind === "answer"
        ? "これは、質問に声で答えた文の音声認識の文字起こしです（課題がその質問です）。同音の漢字の違いや句読点のなさは、間違いに数えないでください。まず、質問に答えているか、このフレームを使っているかを判断してください。答えになっていない、またはフレームを使っていないときは、meaning の間違いとして指摘し、usedFrame を false にしてください。"
        : kind === "retell"
          ? "これは音声認識の文字起こしです。同音の漢字の違いや句読点のなさは、間違いに数えないでください。文法と意味だけ見てください。"
          : "これは学生が自分で書いた文です。";
  const system = `あなたは精通中文的日语母语老师，正在批改一位中国学习者自己产出的日语句子。水平约 JLPT N2，听力和口语较弱。
批改约定：
・只纠错，不重写他的风格：改好的句子尽量保留他原来的词和说法，只改错的地方。
・日语句子用简单、完整的说法，不要省略的碎句；不要混入中文 IT 词汇（比如「接口」「后台」「线程」），要用日语实际的说法。
・讲解用简体中文，短而具体，先讲人话，不堆语法术语。
・小毛病（不影响理解）也指出，但标成 minor；没错就说没错，不要硬找错。
・只输出 JSON，不要输出 JSON 以外的任何文字，不要用代码块包裹。JSON 的形：
{"verdict":"ok|minor|wrong","usedFrame":true,"errors":[{"type":"particle|tense|conjugation|collocation|word_order|meaning|other","original":"错的那一小段原文","corrected":"改好的那一小段","explanation":"中文讲解，一两句"}],"corrected":"整句改好的版本（没错时与原句相同）","comment":"中文总评，一句，先肯定再说最该改的一处"}
type 的意思：particle=助词，tense=时态，conjugation=活用（动词/形容词变形），collocation=搭配，word_order=语序，meaning=意思不对或没完成任务，other=其他。usedFrame 是布尔值：学生的句子用上了「使うフレーム」（没有指定时看本期框架）就填 true，没用上填 false。`;
  const user = [
    episode ? `今日の練習：第${episode.issue_no}回「${episode.title}」` : "",
    frames ? `この回のフレーム：\n${frames}` : "",
    frameText ? `使うフレーム：${frameText}` : "",
    task ? `課題：${task}` : "",
    kindNote,
    `学生の文：\n${text}`,
  ].filter(Boolean).join("\n\n");
  return [{ role: "system", content: system }, { role: "user", content: user }];
}
async function aiComplete(env, base, model, messages) {
  let upstream;
  try {
    upstream = await fetch(`${base}/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${env.AI_API_KEY}` },
      body: JSON.stringify({ model, messages, stream: false }),
      signal: AbortSignal.timeout(120000),
    });
  } catch {
    return { error: "AIサービスにつながりませんでした。AI_BASE_URLを確認してください。" };
  }
  const data = await upstream.json().catch(() => null);
  if (!upstream.ok) return { error: `エラー：${data?.error?.message || `うまくいきませんでした（${upstream.status}）`}` };
  return { content: data?.choices?.[0]?.message?.content };
}
function parseAiCheckResult(content) {
  let raw = String(content || "").trim()
    .replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  const start = raw.indexOf("{"), end = raw.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  let data;
  try { data = JSON.parse(raw.slice(start, end + 1)); } catch { return null; }
  if (!data || typeof data !== "object") return null;
  const errors = (Array.isArray(data.errors) ? data.errors : []).slice(0, 10)
    .filter((e) => e && typeof e === "object")
    .map((e) => ({
      type: AI_ERROR_TYPES.includes(e.type) ? e.type : "other",
      original: String(e.original || "").slice(0, 200),
      corrected: String(e.corrected || "").slice(0, 200),
      explanation: String(e.explanation || "").slice(0, 500),
    }))
    .filter((e) => e.original || e.explanation);
  const verdict = ["ok", "minor", "wrong"].includes(data.verdict)
    ? data.verdict : (errors.length ? "wrong" : "ok");
  return {
    verdict: errors.length ? verdict : "ok",
    // Missing/non-boolean usedFrame reads as false (issue #4).
    usedFrame: data.usedFrame === true,
    errors,
    corrected: String(data.corrected || "").slice(0, 2000),
    comment: String(data.comment || "").slice(0, 500),
  };
}
function correctionView(row) {
  return {
    id: row.id, date: row.date, issueNo: row.issue_no ?? null,
    kind: row.kind, originalText: row.original_text,
    type: row.error_type, errorOriginal: row.error_original || "",
    correctedText: row.corrected_text || "",
    explanation: row.explanation || "", createdAt: row.created_at,
    inputMode: sanitizeInputMode(row.input_mode),
  };
}
async function correctionsSummary(env, email, limit = 50) {
  const { results } = await env.DB.prepare(
    `SELECT c.*, e.date AS date, e.issue_no AS issue_no
     FROM ai_corrections c JOIN episodes e ON e.id = c.episode_id
     WHERE c.user_email = ? ORDER BY c.created_at DESC, c.id DESC LIMIT ?`,
  ).bind(email, limit).all();
  const { results: counts } = await env.DB.prepare(
    `SELECT error_type, COUNT(*) AS n FROM ai_corrections
     WHERE user_email = ? GROUP BY error_type`,
  ).bind(email).all();
  const byType = {};
  let total = 0;
  for (const c of counts) { byType[c.error_type] = c.n; total += c.n; }
  return { corrections: results.map(correctionView), byType, total };
}

// ---- learner summary for the daily task (issue #8) ----
// Admin-only snapshot of the owner's last N days (episode dates, JST),
// so material selection can adapt segment length / channel speed and
// recycle missed words and recurring AI errors. Owner email only: the
// caller cannot pick another user. Scores reuse the issue #7 split
// (聞き取り / アウトプット). No transcript, retell transcript, or chunk
// retell text is selected, so none of it can leave in the response;
// chunk_retells_json is read only to derive completion, as in stats.
async function learnerSummary(env, days) {
  const email = ownerEmail(env);
  const to = jstToday();
  const from = addDays(to, -(days - 1));
  const { results: rows } = await env.DB.prepare(
    `SELECT e.date AS date, e.issue_no AS issue_no, e.channel AS channel,
            e.segment_start_sec AS segment_start_sec,
            e.segment_end_sec AS segment_end_sec,
            e.questions_json AS questions_json,
            e.retell_checkpoints_json AS retell_checkpoints_json,
            p.status AS status, p.blind_done AS blind_done,
            p.score AS score, p.first_listen_pct AS first_listen_pct,
            p.retell_score AS retell_score, p.retell_done AS retell_done,
            p.retell_skipped AS retell_skipped,
            p.shadowing_json AS shadowing_json,
            p.chunk_retells_json AS chunk_retells_json,
            p.answers_json AS answers_json,
            p.retell_mode AS retell_mode,
            p.listen_score AS listen_score, p.output_score AS output_score,
            CASE WHEN p.retell_transcript <> '' THEN 1 ELSE 0 END
              AS has_retell_text,
            (SELECT AVG(json_extract(value, '$.typingSec'))
               FROM json_each(p.chunk_retells_json)
              WHERE json_extract(value, '$.mode') = 'type'
                AND json_extract(value, '$.skipped') IS NULL)
              AS typed_avg_sec,
            (SELECT COUNT(*) FROM json_each(p.dictations_json)
              WHERE json_extract(value, '$.self') = 'ok') AS dict_ok,
            (SELECT COUNT(*) FROM json_each(p.dictations_json)
              WHERE json_extract(value, '$.self') = 'partly') AS dict_partly,
            (SELECT COUNT(*) FROM json_each(p.dictations_json)
              WHERE json_extract(value, '$.self') = 'miss') AS dict_miss
     FROM episodes e
     LEFT JOIN progress p ON p.episode_id = e.id AND p.user_email = ?
     WHERE e.date >= ? AND e.date <= ? ORDER BY e.date ASC`,
  ).bind(email, from, to).all();
  const { results: aiCounts } = await env.DB.prepare(
    `SELECT e.date AS date, c.kind AS kind, COUNT(*) AS n
     FROM ai_corrections c JOIN episodes e ON e.id = c.episode_id
     WHERE c.user_email = ? AND e.date >= ? AND e.date <= ?
       AND c.error_type <> 'mishear'
     GROUP BY c.episode_id, c.kind`,
  ).bind(email, from, to).all();
  const aiByDate = new Map();
  for (const r of aiCounts) {
    const entry = aiByDate.get(r.date) || { answer: 0, other: 0 };
    if (r.kind === "answer") entry.answer += r.n; else entry.other += r.n;
    aiByDate.set(r.date, entry);
  }
  const episodes = rows.map((r) => {
    const ai = aiByDate.get(r.date);
    const checkpoints = parseJsonField(r.retell_checkpoints_json, []);
    return {
      date: r.date,
      issueNo: r.issue_no,
      channel: r.channel,
      segmentSeconds: Math.max(0,
        (Number(r.segment_end_sec) || 0) - (Number(r.segment_start_sec) || 0)),
      firstListenPct: r.first_listen_pct ?? null,
      listenScore: r.listen_score ?? computeListenScore({
        firstListenPct: r.first_listen_pct ?? null,
        questionScore: r.score ?? null,
        questionTotal: parseJsonField(r.questions_json, []).length,
      }),
      outputScore: r.output_score ?? computeOutputScore({
        retellScore: r.retell_score ?? null,
        chunkScore: chunkRetellScore(
          sanitizeChunkRetells(parseJsonField(r.chunk_retells_json, [])),
          Array.isArray(checkpoints) && checkpoints.length >= 2 &&
            checkpoints.length <= 4 ? checkpoints.length : 3),
        shadowScore: shadowScore(parseJsonField(r.shadowing_json, [])),
        answerErrorCount: ai && ai.answer > 0 ? ai.answer : null,
        aiErrorCount: ai && ai.other > 0 ? ai.other : null,
      }),
      completed: deriveStatus(progressForStatus(r)) === "done",
      // Quiet mode (issue #25): aggregates only, never typed text.
      outputMode: dayOutputMode({
        chunkRetells: sanitizeChunkRetells(
          parseJsonField(r.chunk_retells_json, [])),
        retellDone: Boolean(r.retell_done),
        retellTranscript: r.has_retell_text ? "x" : "",
        retellMode: sanitizeInputMode(r.retell_mode),
        dictations: ((r.dict_ok || 0) + (r.dict_partly || 0) +
          (r.dict_miss || 0)) ? [{}] : [],
      }),
      typedChunkAvgSec: r.typed_avg_sec === null ||
          r.typed_avg_sec === undefined
        ? null : Math.round(r.typed_avg_sec),
      dictationSelf: { ok: r.dict_ok || 0, partly: r.dict_partly || 0,
        miss: r.dict_miss || 0 },
    };
  });
  const average = (values) => {
    const present = values.filter((v) => v !== null && v !== undefined);
    return present.length
      ? Math.round(present.reduce((a, v) => a + v, 0) / present.length)
      : null;
  };
  const { results: missed } = await env.DB.prepare(
    `SELECT u.heard_text AS word, COUNT(*) AS n, MAX(e.date) AS last_date
     FROM uncertain_words u JOIN episodes e ON e.id = u.episode_id
     WHERE u.user_email = ? AND e.date >= ? AND e.date <= ?
     GROUP BY u.heard_text
     ORDER BY n DESC, last_date DESC, word ASC`,
  ).bind(email, from, to).all();
  const { results: typeCounts } = await env.DB.prepare(
    `SELECT c.error_type AS error_type, COUNT(*) AS n
     FROM ai_corrections c JOIN episodes e ON e.id = c.episode_id
     WHERE c.user_email = ? AND e.date >= ? AND e.date <= ?
     GROUP BY error_type`,
  ).bind(email, from, to).all();
  const byType = {};
  let total = 0;
  for (const c of typeCounts) { byType[c.error_type] = c.n; total += c.n; }
  const { results: recent } = await env.DB.prepare(
    `SELECT e.date AS date, e.issue_no AS issue_no, c.kind AS kind,
            c.error_type AS error_type,
            c.original_text AS original_text,
            c.corrected_text AS corrected_text
     FROM ai_corrections c JOIN episodes e ON e.id = c.episode_id
     WHERE c.user_email = ? AND e.date >= ? AND e.date <= ?
     ORDER BY c.created_at DESC, c.id DESC LIMIT 5`,
  ).bind(email, from, to).all();
  // 聞き違えた言葉（足しただけ。ほかの項目は変えない）。
  const { results: misheard } = await env.DB.prepare(
    `SELECT e.date AS date, c.error_original AS heard, c.corrected_text AS word
     FROM ai_corrections c JOIN episodes e ON e.id = c.episode_id
     WHERE c.user_email = ? AND e.date >= ? AND e.date <= ? AND c.error_type = 'mishear'
     ORDER BY e.date DESC, c.id DESC LIMIT 20`,
  ).bind(email, from, to).all();
  return {
    days, from, to,
    misheard: misheard.map((r) => ({ date: r.date, word: r.word, heard: r.heard })),
    listenScoreAvg: average(episodes.map((e) => e.listenScore)),
    outputScoreAvg: average(episodes.map((e) => e.outputScore)),
    completedCount: episodes.filter((e) => e.completed).length,
    voiceDays: episodes.filter((e) => e.outputMode === "voice").length,
    typedDays: episodes.filter((e) =>
      e.outputMode === "type" || e.outputMode === "mixed").length,
    episodes,
    missedWords: missed.map((r) => ({
      word: r.word, count: r.n, lastDate: r.last_date })),
    aiErrors: {
      byType, total,
      recent: recent.map((r) => ({
        date: r.date, issueNo: r.issue_no, kind: r.kind, type: r.error_type,
        originalText: r.original_text, correctedText: r.corrected_text })),
    },
  };
}

async function getEpisodeRow(env, date, email = "") {
  return env.DB.prepare(
    `SELECT e.*, p.status AS status, p.blind_done AS p_blind_done,
       p.score AS p_score, p.first_listen_pct AS p_first_listen_pct,
       p.retell_score AS p_retell_score, p.retell_done AS p_retell_done,
       p.retell_skipped AS p_retell_skipped,
       p.shadowing_json AS p_shadowing_json,
       p.chunk_retells_json AS p_chunk_retells_json FROM episodes e
     LEFT JOIN progress p ON p.episode_id = e.id AND p.user_email = ?
     WHERE e.date = ?`,
  ).bind(email || "", date).first();
}

// Shared by /api/episodes/:date and /api/episodes/latest (one request on load).
// 欄ごとの記録と、今日出す「昨日の続き」。どちらも本人の分だけ。
async function dayExtras(env, email, row, progress, today) {
  if (!email) return { today, fields: {}, cards: [], words: [] };
  const ep = episodeDetail(row, email, env);
  const { results: words } = await env.DB.prepare(
    `SELECT u.*, e.date AS date FROM uncertain_words u JOIN episodes e ON e.id = u.episode_id
     WHERE u.episode_id = ? AND u.user_email = ? ORDER BY u.id ASC`).bind(row.id, email).all();
  return { today, fields: withWords(viewFields(await loadFields(env, row.id, email), progress, ep), words),
    cards: await dueCards(env, email, today), words: words.map((w) => uncertainView({ ...w, user_email: undefined })) };
}
async function episodeDetailResponse(env, email, row, todayParam = "") {
  const today = DATE_RE.test(todayParam) ? todayParam : jstToday();
  const loggedIn = Boolean(email);
  let progress = null;
  let uncertainWords = [];
  if (loggedIn) {
    const p = await env.DB.prepare(
      "SELECT * FROM progress WHERE episode_id = ? AND user_email = ?")
      .bind(row.id, email).first();
    progress = progressView(p);
    const { results } = await env.DB.prepare(
      `SELECT u.*, e.date AS date FROM uncertain_words u
       JOIN episodes e ON e.id = u.episode_id
       WHERE u.episode_id = ? AND u.user_email = ?
       ORDER BY u.created_at ASC, u.id ASC`,
    ).bind(row.id, email).all();
    uncertainWords = results.map(uncertainView);
  }
  return json(
    { episode: episodeDetail(row, email, env), loggedIn, email,
      isOwner: Boolean(email) && email === ownerEmail(env), progress, uncertainWords,
      recording: await recordingMeta(env, email, row.date), ...(await dayExtras(env, email, row, progress, today)) },
    200,
    loggedIn ? NO_STORE : PUBLIC_CACHE,
    { vary: "cookie" },
  );
}

async function handleApi(request, env, url) {
  const path = url.pathname;
  const method = request.method;

  const email = await currentUser(request, env);

  if (method === "GET" && !path.startsWith("/api/admin")) {
    if (rateLimited(request)) return error("リクエストが多すぎます。少し待ってから試してください。", 429);
  }
  if (method !== "GET" && !path.startsWith("/api/admin")) {
    if (rateLimited(request, 300, `write:${email || "anon"}`)) {
      return error("リクエストが多すぎます。少し待ってから試してください。", 429);
    }
  }

  if (path === "/api/me" && method === "GET") {
    return json({ loggedIn: Boolean(email), email });
  }

  if (path === "/api/login" && method === "GET") {
    const headers = { location: new URL("/", request.url).toString() };
    if (email && env.SESSION_SECRET) {
      headers["set-cookie"] = await makeSessionCookie(env, email);
    }
    return new Response(null, { status: 302, headers });
  }

  if (path === "/api/login" && method === "POST") {
    if (!env.APP_PASSWORD || !env.SESSION_SECRET) return error("ログインの設定がまだ終わっていません。", 503);
    const body = await readJson(request);
    if (!body || !timingSafeEqual(body.password, env.APP_PASSWORD)) {
      return error("パスワードが違います。", 401);
    }
    return json({ ok: true }, 200, NO_STORE, {
      "set-cookie": await makeSessionCookie(
        env, String(env.OWNER_EMAIL || "iamchinnsenn@gmail.com").toLowerCase()),
    });
  }

  if (path === "/api/logout" && method === "POST") {
    return json({ ok: true }, 200, NO_STORE, {
      "set-cookie": `${COOKIE_NAME}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`,
    });
  }

  if (path === "/api/episodes" && method === "GET") {
    const { results } = await env.DB.prepare(
      `SELECT e.*, p.status AS status, p.blind_done AS p_blind_done,
       p.score AS p_score, p.first_listen_pct AS p_first_listen_pct,
       p.retell_score AS p_retell_score, p.retell_done AS p_retell_done,
       p.retell_skipped AS p_retell_skipped,
       p.shadowing_json AS p_shadowing_json,
       p.chunk_retells_json AS p_chunk_retells_json FROM episodes e
       LEFT JOIN progress p ON p.episode_id = e.id AND p.user_email = ?
       ORDER BY e.date DESC`,
    ).bind(email || "").all();
    return json({ episodes: results.map(episodeSummary) }, 200,
      email ? NO_STORE : PUBLIC_CACHE, { vary: "cookie" });
  }

  // Latest episode (today or most recent past; else earliest future) in one
  // request, so first load needs no list-then-detail round trips.
  if (path === "/api/episodes/latest" && method === "GET") {
    const todayParam = url.searchParams.get("today") || "", today = DATE_RE.test(todayParam) ? todayParam : jstToday();
    const row = await env.DB.prepare(
      `SELECT e.*, p.status AS status, p.blind_done AS p_blind_done,
       p.score AS p_score, p.first_listen_pct AS p_first_listen_pct,
       p.retell_score AS p_retell_score, p.retell_done AS p_retell_done,
       p.retell_skipped AS p_retell_skipped,
       p.shadowing_json AS p_shadowing_json,
       p.chunk_retells_json AS p_chunk_retells_json FROM episodes e
       LEFT JOIN progress p ON p.episode_id = e.id AND p.user_email = ?
       ORDER BY (e.date > ?) ASC, ABS(julianday(e.date) - julianday(?)) ASC
       LIMIT 1`,
    ).bind(email || "", today, today).first();
    if (!row) return error("まだ練習がありません。", 404);
    return episodeDetailResponse(env, email, row, url.searchParams.get("today") || "");
  }

  const episodeMatch = path.match(/^\/api\/episodes\/(\d{4}-\d{2}-\d{2})$/);
  if (episodeMatch && method === "GET") {
    const row = await getEpisodeRow(env, episodeMatch[1], email);
    if (!row) return error("この日は、まだ練習がありません。", 404);
    return episodeDetailResponse(env, email, row, url.searchParams.get("today") || "");
  }

  if (path === "/api/calendar" && method === "GET") {
    const month = url.searchParams.get("month") || "";
    if (!MONTH_RE.test(month)) return error("monthはYYYY-MMの形で書いてください。");
    const { results } = await env.DB.prepare(
      `SELECT e.*, p.status AS status, p.blind_done AS p_blind_done,
       p.score AS p_score, p.first_listen_pct AS p_first_listen_pct,
       p.retell_score AS p_retell_score, p.retell_done AS p_retell_done,
       p.retell_skipped AS p_retell_skipped,
       p.shadowing_json AS p_shadowing_json,
       p.chunk_retells_json AS p_chunk_retells_json FROM episodes e
       LEFT JOIN progress p ON p.episode_id = e.id AND p.user_email = ?
       WHERE substr(e.date, 1, 7) = ? ORDER BY e.date ASC`,
    ).bind(email || "", month).all();
    return json({ month, tasks: results.map(episodeSummary) }, 200,
      email ? NO_STORE : PUBLIC_CACHE, { vary: "cookie" });
  }

  // Visible progress: streak, first-listen self-ratings, recording list.
  // Everything is scoped to the signed-in email; anonymous gets 401.
  if (path === "/api/stats" && method === "GET") {
    if (!email) return error("ログインすると記録が見られます。", 401);
    const todayParam = url.searchParams.get("today") || "";
    const today = DATE_RE.test(todayParam) ? todayParam : jstToday();
    const { results: active } = await env.DB.prepare(
      `SELECT DISTINCT date(datetime(p.updated_at, '+9 hours')) AS d
       FROM progress p WHERE p.user_email = ?
         AND (p.status <> 'not_started' OR p.blind_done > 0
              OR p.score IS NOT NULL OR p.first_listen_pct IS NOT NULL
              OR (p.extra_progress_json IS NOT NULL
                  AND p.extra_progress_json <> '[]'))`,
    ).bind(email).all();
    const { results: days } = await env.DB.prepare("SELECT day AS d FROM active_days WHERE user_email = ?").bind(email).all();
    const { results: ratings } = await env.DB.prepare(
      `SELECT e.date AS date, e.issue_no AS issue_no,
              p.first_listen_pct AS first_listen_pct
       FROM progress p JOIN episodes e ON e.id = p.episode_id
       WHERE p.user_email = ? AND p.first_listen_pct IS NOT NULL
       ORDER BY e.date ASC`,
    ).bind(email).all();
    const { results: retell } = await env.DB.prepare(
      `SELECT e.date AS date, e.issue_no AS issue_no,
              p.retell_score AS retell_score, p.retell_skipped AS retell_skipped
       FROM progress p JOIN episodes e ON e.id = p.episode_id
       WHERE p.user_email = ?
         AND (p.retell_score IS NOT NULL OR p.retell_skipped = 1)
       ORDER BY e.date ASC`,
    ).bind(email).all();
    // Scores (issue #7): 聞き取り (first-listen self-rating + questions)
    // and アウトプット (retell / chunk retells / shadowing / spoken frame
    // answers / AI check), each renormalized over the parts present.
    // Spoken answers are the kind='answer' AI corrections; the AI-check
    // part counts every other kind, so one error is never counted twice.
    // A perfect AI check saves no rows, so it reads as "not done yet"
    // (missing part), never as a penalty. dayScores is the deprecated
    // pre-#7 series, kept one version for compatibility with the exact
    // old formula and row filter.
    const { results: dayRows } = await env.DB.prepare(
      `SELECT e.date AS date, e.issue_no AS issue_no,
              e.questions_json AS questions_json,
              e.retell_checkpoints_json AS retell_checkpoints_json,
              p.score AS score, p.first_listen_pct AS first_listen_pct,
              p.retell_score AS retell_score,
              p.retell_done AS retell_done,
              CASE WHEN p.retell_transcript <> '' THEN 1 ELSE 0 END
                AS has_retell_text,
              p.retell_mode AS retell_mode,
              p.dictations_json AS dictations_json,
              p.listen_score AS listen_score, p.output_score AS output_score,
              p.chunk_retells_json AS chunk_retells_json,
              p.shadowing_json AS shadowing_json
       FROM progress p JOIN episodes e ON e.id = p.episode_id
       WHERE p.user_email = ?
       ORDER BY e.date ASC`,
    ).bind(email).all();
    const { results: aiCounts } = await env.DB.prepare(
      `SELECT e.date AS date, e.issue_no AS issue_no, c.kind AS kind,
              COUNT(*) AS n FROM ai_corrections c
       JOIN episodes e ON e.id = c.episode_id
       WHERE c.user_email = ? AND c.error_type <> 'mishear'
       GROUP BY c.episode_id, c.kind`,
    ).bind(email).all();
    const aiByDate = new Map();
    for (const r of aiCounts) {
      const entry = aiByDate.get(r.date) ||
        { issueNo: r.issue_no, answer: 0, other: 0, total: 0 };
      if (r.kind === "answer") entry.answer += r.n; else entry.other += r.n;
      entry.total += r.n;
      aiByDate.set(r.date, entry);
    }
    const dayScores = dayRows
      .filter((r) => (r.retell_score !== null && r.retell_score !== undefined) ||
        (r.score !== null && r.score !== undefined))
      .map((r) => {
        const score = computeDayScore({
          retellScore: r.retell_score, questionScore: r.score,
          questionTotal: parseJsonField(r.questions_json, []).length,
          aiErrorCount: aiByDate.has(r.date) ? aiByDate.get(r.date).total : null,
        });
        return score === null ? null
          : { date: r.date, issueNo: r.issue_no, score };
      }).filter(Boolean);
    const scoreRows = new Map(dayRows.map((r) => [r.date, r]));
    for (const [date, ai] of aiByDate)
      if (!scoreRows.has(date))
        scoreRows.set(date, { date, issue_no: ai.issueNo });
    const listenScores = [];
    const outputScores = [];
    for (const r of [...scoreRows.values()]
        .sort((a, b) => a.date.localeCompare(b.date))) {
      const ai = aiByDate.get(r.date);
      const checkpoints = parseJsonField(r.retell_checkpoints_json, []);
      const listen = r.listen_score ?? computeListenScore({
        firstListenPct: r.first_listen_pct ?? null,
        questionScore: r.score ?? null,
        questionTotal: parseJsonField(r.questions_json, []).length,
      });
      if (listen !== null)
        listenScores.push({ date: r.date, issueNo: r.issue_no, score: listen });
      const output = r.output_score ?? computeOutputScore({
        retellScore: r.retell_score ?? null,
        chunkScore: chunkRetellScore(
          sanitizeChunkRetells(parseJsonField(r.chunk_retells_json, [])),
          Array.isArray(checkpoints) && checkpoints.length >= 2 &&
            checkpoints.length <= 4 ? checkpoints.length : 3),
        shadowScore: shadowScore(parseJsonField(r.shadowing_json, [])),
        answerErrorCount: ai && ai.answer > 0 ? ai.answer : null,
        aiErrorCount: ai && ai.other > 0 ? ai.other : null,
      });
      if (output !== null)
        outputScores.push({ date: r.date, issueNo: r.issue_no, score: output,
          // Quiet mode (issue #25): how the day was produced. Mode only,
          // never the typed text itself.
          mode: dayOutputMode({
            chunkRetells: sanitizeChunkRetells(
              parseJsonField(r.chunk_retells_json, [])),
            retellDone: Boolean(r.retell_done),
            retellTranscript: r.has_retell_text ? "x" : "",
            retellMode: sanitizeInputMode(r.retell_mode),
            dictations: sanitizeDictations(
              parseJsonField(r.dictations_json, [])),
          }),
          answerErrors: ai ? ai.answer : 0,
          aiErrors: ai ? ai.other : 0 });
    }
    const { results: eps } = await env.DB.prepare(
      "SELECT date, issue_no, title FROM episodes ORDER BY date ASC").all();
    const epByDate = new Map(eps.map((e) => [e.date, e]));
    const recordings = [];
    if (env.RECORDINGS) {
      let cursor;
      do {
        const page = await env.RECORDINGS.list(
          { prefix: `${email}/`, cursor, limit: 100 });
        for (const obj of page.objects || []) {
          const date = obj.key.slice(email.length + 1);
          if (!DATE_RE.test(date)) continue;
          const ep = epByDate.get(date);
          recordings.push({
            date,
            issueNo: ep?.issue_no ?? null,
            title: ep?.title || "",
            durationSec: Number(obj.customMetadata?.durationSec) || null,
            updatedAt: obj.customMetadata?.updatedAt || null,
          });
        }
        cursor = page.truncated ? page.cursor : undefined;
      } while (cursor);
      recordings.sort((a, b) => a.date.localeCompare(b.date));
    }
    const free = await freeWeekly(env, email, today);
    return json({
      today,
      // Free practice counts only here; the streak above reads progress
      // activity dates only and never looks at free_sessions.
      freeWeekly: free,
      freeThisWeek: free[free.length - 1].count,
      streak: computeStreak([...active, ...days].map((r) => r.d), today),
      ratings: ratings.map((r) => ({ date: r.date, issueNo: r.issue_no,
        pct: r.first_listen_pct })),
      retellScores: retell.filter((r) => r.retell_score !== null &&
          r.retell_score !== undefined)
        .map((r) => ({ date: r.date, issueNo: r.issue_no, score: r.retell_score })),
      skipCount: retell.filter((r) => r.retell_skipped).length,
      listenScores,
      outputScores,
      // Deprecated (issue #7): pre-split day score, kept one version.
      dayScores,
      recordings,
      corrections: await correctionsSummary(env, email, 5),
    });
  }

  // Free practice of a past episode (issue #6): one row per finished
  // session, per email. Writing here never touches progress/reviews.
  const freeMatch = path.match(/^\/api\/free-sessions\/(\d{4}-\d{2}-\d{2})$/);
  if (freeMatch && method === "POST") {
    if (!email) return error("ログインすると記録できます。", 401);
    const body = await readJson(request);
    if (!body || !FREE_MODES.includes(body.mode)) {
      return error("modeは listen、retell、shadow のどれかにしてください。");
    }
    const row = await getEpisodeRow(env, freeMatch[1], email);
    if (!row) return error("この日は、まだ練習がありません。", 404);
    const durationSec = Math.max(0, Math.min(3600,
      Math.round(Number(body.durationSec) || 0)));
    const inputMode = sanitizeInputMode(body.inputMode);
    const result = await env.DB.prepare(
      `INSERT INTO free_sessions (episode_id, user_email, mode, duration_sec, input_mode)
       VALUES (?, ?, ?, ?, ?)`,
    ).bind(row.id, email, body.mode, durationSec, inputMode).run();
    const saved = await env.DB.prepare(
      `SELECT f.*, e.date AS date, e.issue_no AS issue_no
       FROM free_sessions f JOIN episodes e ON e.id = f.episode_id
       WHERE f.id = ? AND f.user_email = ?`,
    ).bind(result.meta?.last_row_id ?? null, email).first();
    const weekly = await freeWeekly(env, email, jstToday());
    return json({ ok: true,
      session: saved ? freeSessionView(saved)
        : { id: result.meta?.last_row_id ?? null, date: freeMatch[1],
            issueNo: row.issue_no, mode: body.mode, durationSec,
            inputMode, createdAt: null },
      freeWeekly: weekly,
      freeThisWeek: weekly[weekly.length - 1].count }, 201);
  }

  if (path === "/api/free-sessions" && method === "GET") {
    if (!email) return error("ログインすると記録が見られます。", 401);
    const from = url.searchParams.get("from") || "";
    const to = url.searchParams.get("to") || "";
    if ((from && !DATE_RE.test(from)) || (to && !DATE_RE.test(to)) ||
        (from && to && from > to)) {
      return error("fromとtoはYYYY-MM-DDの形で書いてください。");
    }
    // from/to filter on the JST date the session was recorded.
    const { results } = await env.DB.prepare(
      `SELECT f.*, e.date AS date, e.issue_no AS issue_no
       FROM free_sessions f JOIN episodes e ON e.id = f.episode_id
       WHERE f.user_email = ?
         ${from ? "AND date(datetime(f.created_at, '+9 hours')) >= ?" : ""}
         ${to ? "AND date(datetime(f.created_at, '+9 hours')) <= ?" : ""}
       ORDER BY f.created_at DESC, f.id DESC LIMIT 200`,
    ).bind(email, ...(from ? [from] : []), ...(to ? [to] : [])).all();
    return json({ sessions: results.map(freeSessionView) });
  }

  if (path === "/api/uncertain-words" && method === "GET") {
    if (!email) return error("ログインすると記録が見られます。", 401);
    const { results } = await env.DB.prepare(
      `SELECT u.*, e.date AS date FROM uncertain_words u
       JOIN episodes e ON e.id = u.episode_id
       WHERE u.user_email = ?
       ORDER BY u.created_at DESC, u.id DESC`,
    ).bind(email).all();
    const { results: missed } = await env.DB.prepare(
      `SELECT e.date AS date, p.missed_words_text AS missed_words_text
       FROM progress p JOIN episodes e ON e.id = p.episode_id
       WHERE p.user_email = ? AND p.missed_words_text <> '' ORDER BY e.date DESC`,
    ).bind(email).all();
    return json({
      uncertainWords: results.map(uncertainView),
      missed: missed.map((r) => ({ date: r.date, text: r.missed_words_text })),
    });
  }

  const progressMatch = path.match(/^\/api\/progress\/(\d{4}-\d{2}-\d{2})$/);
  if (progressMatch && method === "PUT") {
    if (!email) return error("ログインすると保存できます。", 401);
    const body = await readJson(request);
    if (!body) return error("リクエストの内容がJSONではありません。");
    const row = await getEpisodeRow(env, progressMatch[1], email);
    if (!row) return error("この日は、まだ練習がありません。", 404);
    // Manual status is retired: completion is derived below (minimum:
    // blind >= 1 + speaking gate; questions/shadowing are bonus only,
    // issue #7). body.status is ignored.
    const answers = Array.isArray(body.answers) ? body.answers.slice(0, 20) : [];
    const shadowing = Array.isArray(body.shadowing)
      ? [0, 1, 2].map((i) => Boolean(body.shadowing[i]))
      : [false, false, false];
    const blindDone = Math.max(0, Math.min(3, Number(body.blindDone) || 0));
    const score = body.score === null || body.score === undefined
      ? null
      : Math.max(0, Math.min(100, Number(body.score) || 0));
    const firstListenPct = body.firstListenPct === null ||
        body.firstListenPct === undefined
      ? null
      : Math.max(0, Math.min(100, Math.round(Number(body.firstListenPct) || 0)));
    const retellScore = body.retellScore === null ||
        body.retellScore === undefined
      ? null
      : Math.max(0, Math.min(100, Math.round(Number(body.retellScore) || 0)));
    const retellDone = body.retellDone ? 1 : 0;
    const retellSkipped = body.retellSkipped ? 1 : 0;
    const existing = await env.DB.prepare(
      "SELECT * FROM progress WHERE episode_id = ? AND user_email = ?")
      .bind(row.id, email).first();
    const chunkRetells = body.chunkRetells === undefined
      ? sanitizeChunkRetells(parseJsonField(existing?.chunk_retells_json, []))
      : sanitizeChunkRetells(body.chunkRetells);
    // Extra practice rides along but never feeds deriveStatus/day score.
    const extraProgress = body.extraProgress === undefined
      ? sanitizeExtraProgress(parseJsonField(existing?.extra_progress_json, []))
      : sanitizeExtraProgress(body.extraProgress);
    // Quiet mode (issue #25): omitted keeps the stored value, like
    // chunkRetells above.
    const retellMode = body.retellMode === undefined
      ? sanitizeInputMode(existing?.retell_mode)
      : sanitizeInputMode(body.retellMode);
    const dictations = body.dictations === undefined
      ? sanitizeDictations(parseJsonField(existing?.dictations_json, []))
      : sanitizeDictations(body.dictations);
    const gatedStatus = deriveStatus({
      status: existing?.status, blindDone, score, firstListenPct,
      retellScore, retellDone: Boolean(retellDone),
      retellSkipped: Boolean(retellSkipped), shadowing, answers,
      chunkRetells,
    });
    await env.DB.prepare(
      `INSERT INTO progress (episode_id, user_email, answers_json, score, blind_done,
         shadowing_json, missed_words_text, status, notes, first_listen_pct,
         retell_score, retell_transcript, retell_done, retell_skipped,
         chunk_retells_json, extra_progress_json, retell_mode,
         dictations_json, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
       ON CONFLICT(episode_id, user_email) DO UPDATE SET
         answers_json=excluded.answers_json, score=excluded.score,
         blind_done=excluded.blind_done, shadowing_json=excluded.shadowing_json,
         missed_words_text=excluded.missed_words_text, status=excluded.status,
         notes=excluded.notes, first_listen_pct=excluded.first_listen_pct,
         retell_score=excluded.retell_score,
         retell_transcript=excluded.retell_transcript,
         retell_done=excluded.retell_done,
         retell_skipped=excluded.retell_skipped,
         chunk_retells_json=excluded.chunk_retells_json,
         extra_progress_json=excluded.extra_progress_json,
         retell_mode=excluded.retell_mode,
         dictations_json=excluded.dictations_json,
         updated_at=datetime('now')`,
    ).bind(
      row.id,
      email,
      JSON.stringify(answers),
      score,
      blindDone,
      JSON.stringify(shadowing),
      String(body.missedWordsText || "").slice(0, 2000),
      gatedStatus,
      String(body.notes || "").slice(0, 2000),
      firstListenPct,
      retellScore,
      String(body.retellTranscript || "").slice(0, 4000),
      retellDone,
      retellSkipped,
      JSON.stringify(chunkRetells),
      JSON.stringify(extraProgress),
      retellMode,
      JSON.stringify(dictations),
    ).run();
    // 前の画面からの保存。新しい画面の欄にも入れ、点数は計算し直す。
    await env.DB.prepare("UPDATE progress SET listen_score = NULL, output_score = NULL WHERE episode_id = ? AND user_email = ?").bind(row.id, email).run();
    const saved = await env.DB.prepare("SELECT * FROM progress WHERE episode_id = ? AND user_email = ?").bind(row.id, email).first();
    await absorbProgress(env, { ep: episodeDetail(row, email, env), episodeId: row.id, email, progress: progressView(saved) });
    return json({ ok: true });
  }

  // 1日の記録（作り直し 2026-12-30）：触った欄だけを送り、欄ごとに新しい方を残す。
  const dayMatch = path.match(/^\/api\/day\/(\d{4}-\d{2}-\d{2})$/);
  if (dayMatch && method === "PUT") {
    if (!email) return error("ログインすると保存できます。", 401);
    const body = await readJson(request);
    if (!body) return error("リクエストの内容がJSONではありません。");
    const row = await getEpisodeRow(env, dayMatch[1], email);
    if (!row) return error("この日は、まだ練習がありません。", 404);
    const progressRow = await env.DB.prepare("SELECT * FROM progress WHERE episode_id = ? AND user_email = ?").bind(row.id, email).first();
    const saved = await saveDay(env, { ep: episodeDetail(row, email, env), episodeId: row.id, email, body, progressRow, progress: progressView(progressRow), today: jstToday() });
    return json({ ok: true, ...saved });
  }

  if (path === "/api/cards" && method === "GET") {
    if (!email) return error("ログインすると見られます。", 401);
    return json({ cards: await allCards(env, email) });
  }
  const cardMatch = path.match(/^\/api\/cards\/(\d+)$/);
  if (cardMatch && method === "POST") {
    if (!email) return error("ログインすると保存できます。", 401);
    const body = await readJson(request) || {};
    const saved = await answerCard(env, email, Number(cardMatch[1]), Boolean(body.ok), DATE_RE.test(body.today || "") ? body.today : jstToday());
    return saved ? json({ ok: true, card: saved }) : error("このカードは見つかりません。", 404);
  }

  if (path === "/api/uncertain-words" && method === "POST") {
    if (!email) return error("ログインすると保存できます。", 401);
    const body = await readJson(request);
    if (!body || !DATE_RE.test(body.date || "") || !String(body.heardText || "").trim()) {
      return error("dateとheardTextが必要です。");
    }
    const row = await getEpisodeRow(env, body.date, email);
    if (!row) return error("この日は、まだ練習がありません。", 404);
    const heardText = String(body.heardText).trim().slice(0, 500);
    const context = String(body.context || "").slice(0, 500);
    const atSec = clampAtSec(body.atSec);
    // Quick capture while listening can repeat a word already noted (step 5
    // form, right-click menu): merge into the existing entry instead of
    // duplicating it, filling in the position/context only when missing.
    const existing = await env.DB.prepare(
      `SELECT * FROM uncertain_words
       WHERE episode_id = ? AND user_email = ? AND heard_text = ?`,
    ).bind(row.id, email, heardText).first();
    if (existing) {
      await env.DB.prepare(
        `UPDATE uncertain_words
         SET at_sec = COALESCE(at_sec, ?),
             context = CASE WHEN context = '' THEN ? ELSE context END,
             updated_at = datetime('now')
         WHERE id = ? AND user_email = ?`,
      ).bind(atSec, context, existing.id, email).run();
      return json({ ok: true, id: existing.id, deduped: true,
        atSec: existing.at_sec ?? atSec });
    }
    const result = await env.DB.prepare(
      `INSERT INTO uncertain_words (episode_id, user_email, heard_text, context, at_sec)
       VALUES (?, ?, ?, ?, ?)`,
    ).bind(row.id, email, heardText, context, atSec).run();
    return json({ ok: true, id: result.meta?.last_row_id ?? null, atSec }, 201);
  }

  // Step-5 card queue: transcript context around a noted word. Transcript is
  // owner-only material, so this returns lines only to the owner email and
  // only for their own word; everyone else gets an empty list.
  const uncertainCtxMatch = path.match(/^\/api\/uncertain-words\/(\d+)\/context$/);
  if (uncertainCtxMatch && method === "GET") {
    if (!email) return error("ログインすると見られます。", 401);
    const row = await env.DB.prepare(
      `SELECT u.at_sec AS at_sec, e.transcript_text AS transcript_text
       FROM uncertain_words u JOIN episodes e ON e.id = u.episode_id
       WHERE u.id = ? AND u.user_email = ?`,
    ).bind(Number(uncertainCtxMatch[1]), email).first();
    if (!row) return error("その言葉は見つかりません。", 404);
    if (email !== ownerEmail(env) || typeof row.at_sec !== "number")
      return json({ lines: [], ownerOnly: email !== ownerEmail(env) });
    let lines = [];
    try {
      const parsed = JSON.parse(row.transcript_text || "");
      if (parsed && Array.isArray(parsed.lines)) lines = parsed.lines;
    } catch { /* plain-text legacy: no timed lines */ }
    let idx = lines.findIndex((l, i) =>
      row.at_sec >= l.t && (i === lines.length - 1 || row.at_sec < lines[i + 1].t));
    if (idx < 0) idx = lines.length - 1;
    const slice = idx < 0 ? [] : lines.slice(Math.max(0, idx - 1), idx + 2)
      .map((l, i) => ({ t: l.t, text: String(l.text || ""),
        current: Math.max(0, idx - 1) + i === idx }));
    return json({ lines: slice, ownerOnly: false });
  }

  const uncertainMatch = path.match(/^\/api\/uncertain-words\/(\d+)$/);
  if (uncertainMatch && method === "PATCH") {
    // Edit own entry from step 5 (word/context/position). Changing the word
    // itself invalidates any written explanation, so it goes back to
    // 待讲解 with the explanation cleared.
    if (!email) return error("ログインすると直せます。", 401);
    const body = await readJson(request);
    const id = Number(uncertainMatch[1]);
    // Status-only mark from the step-5 queue （分かりました → 已讲解）.
    if (body && !String(body.heardText || "").trim() &&
        ["待讲解", "已讲解"].includes(body.status)) {
      const own = await env.DB.prepare(
        "SELECT * FROM uncertain_words WHERE id = ? AND user_email = ?",
      ).bind(id, email).first();
      if (!own) return error("その言葉は見つかりません。", 404);
      await env.DB.prepare(
        `UPDATE uncertain_words SET status = ?, updated_at = datetime('now')
         WHERE id = ? AND user_email = ?`,
      ).bind(body.status, id, email).run();
      return json({ ok: true, id, status: body.status });
    }
    if (!body || !String(body.heardText || "").trim()) {
      return error("heardTextが必要です。");
    }
    const existing = await env.DB.prepare(
      "SELECT * FROM uncertain_words WHERE id = ? AND user_email = ?",
    ).bind(id, email).first();
    if (!existing) return error("その言葉は見つかりません。", 404);
    const heardText = String(body.heardText).trim().slice(0, 500);
    const context = String(body.context || "").slice(0, 500);
    const atSec = body.atSec === undefined
      ? (existing.at_sec ?? null) : clampAtSec(body.atSec);
    if (heardText !== existing.heard_text) {
      const clash = await env.DB.prepare(
        `SELECT * FROM uncertain_words
         WHERE episode_id = ? AND user_email = ? AND heard_text = ?`,
      ).bind(existing.episode_id, email, heardText).first();
      if (clash && clash.id !== id) {
        return error("同じ言葉がすでにあります。", 409);
      }
      await env.DB.prepare(
        `UPDATE uncertain_words
         SET heard_text = ?, context = ?, at_sec = ?, status = '待讲解',
             reading = '', meaning = '', difference = '', example = '',
             updated_at = datetime('now')
         WHERE id = ? AND user_email = ?`,
      ).bind(heardText, context, atSec, id, email).run();
    } else {
      await env.DB.prepare(
        `UPDATE uncertain_words
         SET heard_text = ?, context = ?, at_sec = ?,
             updated_at = datetime('now')
         WHERE id = ? AND user_email = ?`,
      ).bind(heardText, context, atSec, id, email).run();
    }
    return json({ ok: true, id, heardText, context, atSec });
  }
  if (uncertainMatch && method === "DELETE") {
    if (!email) return error("ログインすると消せます。", 401);
    await env.DB.prepare("DELETE FROM uncertain_words WHERE id = ? AND user_email = ?")
      .bind(Number(uncertainMatch[1]), email).run();
    return json({ ok: true });
  }


  if (path === "/api/reviews" && method === "GET") {
    const todayParam = url.searchParams.get("today") || "";
    const today = DATE_RE.test(todayParam) ? todayParam : jstToday();
    const { results: eps } = await env.DB.prepare(
      `SELECT e.*, p.status AS status, p.missed_words_text AS missed_words_text
       FROM episodes e
       LEFT JOIN progress p ON p.episode_id = e.id AND p.user_email = ?
       ORDER BY e.date ASC`,
    ).bind(email || "").all();
    let reviewRows = [], uncertainRows = [];
    if (email) {
      ({ results: reviewRows } = await env.DB.prepare(
        "SELECT * FROM reviews WHERE user_email = ?").bind(email).all());
      ({ results: uncertainRows } = await env.DB.prepare(
        `SELECT u.*, e.date AS date FROM uncertain_words u
         JOIN episodes e ON e.id = u.episode_id
         WHERE u.user_email = ? ORDER BY u.created_at ASC, u.id ASC`,
      ).bind(email).all());
    }
    const reviewByKey = new Map(reviewRows.map((r) => [`${r.episode_id}:${r.offset_days}`, r]));
    const due = [], upcoming = [];
    for (const row of eps) {
      // 言うか書くかして終わった回だけ。聞いていない回は、思い出せないので出さない。
      // ログインしていない人の記録はサーバーに無いので、画面の方で選ぶ。
      if (email && row.status !== "done" && !REVIEW_OFFSETS.some((o) => reviewByKey.has(`${row.id}:${o}`))) continue;
      REVIEW_OFFSETS.forEach((offset, i) => {
        const dueDate = addDays(row.date, offset);
        const rec = reviewByKey.get(`${row.id}:${offset}`);
        if (rec?.done_at) return;
        if (dueDate > today) {
          upcoming.push({ date: row.date, issueNo: row.issue_no, title: row.title,
            round: i + 1, offsetDays: offset, dueDate });
          return;
        }
        due.push({
          ...episodeSummary(row),
          round: i + 1, offsetDays: offset, dueDate,
          overdueDays: diffDays(today, dueDate),
          expressions: parseJsonField(row.expressions_json, [])
            .map((e) => ({ ...e, ...originalTiming(row, e) })),
          missedWords: String(row.missed_words_text || "").split("\n")
            .map((x) => x.trim()).filter(Boolean),
          uncertainWords: uncertainRows.filter((u) => u.episode_id === row.id).map(uncertainView),
          sentences: rec ? parseJsonField(rec.sentences_json, []) : [],
          // 思い出すための質問。どちらも公開している文。
          frameQuestions: stepPromptsView(row).frameQuestions || [],
          frameTasks: stepPromptsView(row).frameTasks || [],
        });
      });
    }
    due.sort((a, b) => a.dueDate.localeCompare(b.dueDate) || a.date.localeCompare(b.date));
    if (email) for (const d of due) d.recording = await recordingMeta(env, email, d.date);
    upcoming.sort((a, b) => a.dueDate.localeCompare(b.dueDate));
    // 復習は1日に1回ずつ勧めるので、今日もう終わったかも返す。
    const doneToday = reviewRows.filter((r) => r.done_at && new Date(`${r.done_at.replace(" ", "T")}Z`).getTime() + 9 * 3600e3 >= Date.parse(`${today}T00:00:00Z`)).length;
    return json({ today, loggedIn: Boolean(email), due, doneToday,
      nextDueDate: upcoming[0]?.dueDate || null, upcoming: upcoming.slice(0, 6) },
      200, email ? NO_STORE : PUBLIC_CACHE, { vary: "cookie" });
  }

  const reviewMatch = path.match(/^\/api\/reviews\/(\d{4}-\d{2}-\d{2})\/(3|7)(\/complete)?$/);
  if (reviewMatch && (method === "PUT" || method === "POST")) {
    if (!email) return error("ログインすると保存できます。", 401);
    const [, date, offsetStr, complete] = reviewMatch;
    const offset = Number(offsetStr);
    const body = await readJson(request) || {};
    const today = DATE_RE.test(body.today || "") ? body.today : jstToday();
    if (addDays(date, offset) > today) return error("この復習は、まだ日が来ていません。");
    const row = await getEpisodeRow(env, date, email);
    if (!row) return error("この日は、まだ練習がありません。", 404);
    const sentences = Array.isArray(body.sentences)
      ? body.sentences.slice(0, 6).map((x) => String(x || "").slice(0, 500)) : [];
    await env.DB.prepare(
      `INSERT INTO reviews (episode_id, user_email, offset_days, due_date,
         sentences_json, done_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ${complete ? "datetime('now')" : "NULL"}, datetime('now'))
       ON CONFLICT(episode_id, user_email, offset_days) DO UPDATE SET
         sentences_json=excluded.sentences_json,
         done_at=${complete ? "COALESCE(reviews.done_at, datetime('now'))" : "reviews.done_at"},
         updated_at=datetime('now')`,
    ).bind(row.id, email, offset, addDays(date, offset), JSON.stringify(sentences)).run();
    return json({ ok: true, done: Boolean(complete) });
  }


  // Shadowing recordings (issue #3). Listed before the retelling match so
  // /shadow paths never fall into it; retelling key/interface unchanged.
  const shadowListMatch = path.match(/^\/api\/recordings\/(\d{4}-\d{2}-\d{2})\/shadow$/);
  if (shadowListMatch && method === "GET") {
    if (!email) return error("ログインすると聞けます。", 401);
    if (!env.RECORDINGS) return error("録音の保存先がまだありません。", 503);
    return json({ recordings: await shadowList(env, email, shadowListMatch[1]) },
      200, NO_STORE, { vary: "cookie" });
  }
  const shadowMatch = path.match(/^\/api\/recordings\/(\d{4}-\d{2}-\d{2})\/shadow\/(\d+)$/);
  if (shadowMatch && method === "PUT") {
    if (!email) return error("ログインすると保存できます。", 401);
    if (!env.RECORDINGS) return error("録音の保存先がまだありません。", 503);
    if (rateLimited(request, 60, `shadow:${email}`)) {
      return error("録音が多すぎます。少し待ってから試してください。", 429);
    }
    const [, date, aStr] = shadowMatch;
    const a = Number(aStr);
    const row = await getEpisodeRow(env, date, email);
    if (!row) return error("この日は、まだ練習がありません。", 404);
    const contentType = (request.headers.get("content-type") || "").split(";")[0].trim();
    if (!/^audio\/(webm|mp4|ogg|mpeg|wav|x-m4a|aac)$/.test(contentType)) {
      return error("音声の形式が合いません。");
    }
    const durationSec = Number(url.searchParams.get("duration")) || 0;
    if (durationSec > 30) return error("30秒以内にしてください。区間を短くしてください。", 413);
    const bRaw = Number(url.searchParams.get("b"));
    const b = Number.isFinite(bRaw) && bRaw > a ? Math.round(bRaw * 10) / 10 : null;
    if (b !== null && b - a > 30) return error("区間は30秒以内にしてください。", 413);
    const buf = await request.arrayBuffer();
    if (!buf.byteLength) return error("録音が空です。");
    if (buf.byteLength > 2 * 1024 * 1024) return error("録音が大きすぎます。30秒以内にしてください。", 413);
    const updatedAt = new Date().toISOString();
    await env.RECORDINGS.put(shadowKey(email, date, a), buf, {
      httpMetadata: { contentType },
      customMetadata: { a: String(a), b: b === null ? "" : String(b),
        durationSec: String(Math.round(durationSec)), updatedAt },
    });
    // At most 5 per episode: the 6th replaces the oldest (never the new one).
    let list = await shadowList(env, email, date);
    while (list.length > 5) {
      const oldest = list.filter((x) => x.a !== a)
        .sort((x, y) => String(x.updatedAt || "").localeCompare(String(y.updatedAt || "")) || x.a - y.a)[0];
      if (!oldest) break;
      await env.RECORDINGS.delete(shadowKey(email, date, oldest.a));
      list = list.filter((x) => x.a !== oldest.a);
    }
    return json({ ok: true, recording: { a, b,
      durationSec: Math.round(durationSec), updatedAt,
      size: buf.byteLength, contentType }, recordings: list });
  }
  if (shadowMatch && method === "GET") {
    if (!email) return error("ログインすると聞けます。", 401);
    if (!env.RECORDINGS) return error("録音の保存先がまだありません。", 503);
    const obj = await env.RECORDINGS.get(shadowKey(email, shadowMatch[1], Number(shadowMatch[2])));
    if (!obj) return error("この区間の録音はまだありません。", 404);
    return new Response(obj.body, { headers: {
      "content-type": obj.httpMetadata?.contentType || "audio/webm",
      "cache-control": NO_STORE,
      "x-content-type-options": "nosniff",
    } });
  }
  if (shadowMatch && method === "DELETE") {
    if (!email) return error("ログインすると消せます。", 401);
    if (env.RECORDINGS) await env.RECORDINGS.delete(shadowKey(email, shadowMatch[1], Number(shadowMatch[2])));
    return json({ ok: true });
  }

  const recordingMatch = path.match(/^\/api\/recordings\/(\d{4}-\d{2}-\d{2})$/);
  if (recordingMatch && method === "PUT") {
    if (!email) return error("ログインすると保存できます。", 401);
    if (!env.RECORDINGS) return error("録音の保存先がまだありません。", 503);
    const date = recordingMatch[1];
    const row = await getEpisodeRow(env, date, email);
    if (!row) return error("この日は、まだ練習がありません。", 404);
    const contentType = (request.headers.get("content-type") || "").split(";")[0].trim();
    if (!/^audio\/(webm|mp4|ogg|mpeg|wav|x-m4a|aac)$/.test(contentType)) {
      return error("音声の形式が合いません。");
    }
    const buf = await request.arrayBuffer();
    if (!buf.byteLength) return error("録音が空です。");
    if (buf.byteLength > 10 * 1024 * 1024) return error("録音が大きすぎます。3分以内にしてください。", 413);
    const durationSec = Math.max(0, Math.min(600,
      Number(url.searchParams.get("duration")) || 0));
    const updatedAt = new Date().toISOString();
    await env.RECORDINGS.put(recordingKey(email, date), buf, {
      httpMetadata: { contentType },
      customMetadata: { durationSec: String(Math.round(durationSec)), updatedAt },
    });
    return json({ ok: true, recording: { durationSec: Math.round(durationSec),
      updatedAt, size: buf.byteLength, contentType } });
  }
  if (recordingMatch && method === "GET") {
    if (!email) return error("ログインすると聞けます。", 401);
    if (!env.RECORDINGS) return error("録音の保存先がまだありません。", 503);
    const obj = await env.RECORDINGS.get(recordingKey(email, recordingMatch[1]));
    if (!obj) return error("この回の録音はまだありません。", 404);
    return new Response(obj.body, { headers: {
      "content-type": obj.httpMetadata?.contentType || "audio/webm",
      "cache-control": NO_STORE,
      "x-content-type-options": "nosniff",
    } });
  }
  if (recordingMatch && method === "DELETE") {
    if (!email) return error("ログインすると消せます。", 401);
    if (env.RECORDINGS) await env.RECORDINGS.delete(recordingKey(email, recordingMatch[1]));
    return json({ ok: true });
  }

  // ---- AI ask: single provider configured by GitHub Secrets ----
  // AI_BASE_URL / AI_API_KEY / AI_MODELS / AI_DEFAULT_MODEL are injected by CI
  // as Worker secrets. base_url and key never reach the frontend; the panel
  // only picks a model. CF Access protects /api/login only, so /api/ai/*
  // verifies the session cookie itself (currentUser above).
  if (path === "/api/ai/models" && method === "GET") {
    if (!email) return error("AIに聞くにはログインしてください。", 401);
    const configured = Boolean(env.AI_BASE_URL && env.AI_API_KEY);
    const override = aiOverrideModels(env);
    if (!configured || override.length) {
      return json({
        configured,
        models: override,
        source: override.length ? "secret" : "none",
        defaultModel: String(env.AI_DEFAULT_MODEL || override[0] || ""),
      });
    }
    try {
      const models = await aiFetchModels(env);
      return json({
        configured: true,
        models,
        source: "upstream",
        defaultModel: String(env.AI_DEFAULT_MODEL || models[0] || ""),
      });
    } catch (e) {
      // Still 200 so the panel can show the reason and offer manual entry.
      return json({
        configured: true,
        models: [],
        source: "upstream",
        defaultModel: String(env.AI_DEFAULT_MODEL || ""),
        error: e.message,
      });
    }
  }
  if (path === "/api/ai/chat" && method === "POST") {
    if (!email) return error("AIに聞くにはログインしてください。", 401);
    if (rateLimited(request, 20, `ai:${email}`)) {
      return error("AIへの質問が多すぎます。少し待ってから試してください。", 429);
    }
    const { base, message } = aiBaseUrl(env);
    if (message) return error(message, 503);
    const body = await readJson(request);
    if (!body) return error("リクエストの内容がJSONではありません。");
    // AI_MODELS set = allowlist. Unset = upstream /models list or manual name.
    const picked = pickAiModel(env, body.model);
    if (picked.error) return error(picked.error);
    const model = picked.model;
    const messages = Array.isArray(body.messages) ? body.messages : null;
    if (!messages || !messages.length || messages.length > 30) {
      return error("質問の内容が正しくありません。");
    }
    let total = 0;
    const clean = [];
    for (const m of messages) {
      const role = ["system", "user", "assistant"].includes(m?.role) ? m.role : null;
      const content = typeof m?.content === "string" ? m.content : null;
      if (!role || content === null || content.length > 12000) {
        return error("質問の内容が正しくありません。");
      }
      total += content.length;
      clean.push({ role, content });
    }
    if (total > 40000) return error("質問が長すぎます。短くしてください。");
    const upstreamUrl = `${base}/chat/completions`;
    let upstream;
    try {
      upstream = await fetch(upstreamUrl, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${env.AI_API_KEY}`,
        },
        body: JSON.stringify({ model, messages: clean, stream: Boolean(body.stream) }),
        signal: AbortSignal.timeout(120000),
      });
    } catch {
      return error("AIサービスにつながりませんでした。AI_BASE_URLを確認してください。", 502);
    }
    return new Response(upstream.body, {
      status: upstream.status,
      headers: {
        "content-type": upstream.headers.get("content-type") || "application/json; charset=utf-8",
        "cache-control": NO_STORE,
        "x-content-type-options": "nosniff",
      },
    });
  }

  // 自分の文と原文を比べる（②の文をまとめて）。原文はサーバーの中だけで使う。
  if (path === "/api/ai/day-check" && method === "POST") {
    if (!email) return error("AIに見てもらうにはログインしてください。", 401);
    if (rateLimited(request, 20, `ai:${email}`)) return error("AIへの質問が多すぎます。少し待ってから試してください。", 429);
    const { base, message } = aiBaseUrl(env);
    if (message) return error(message, 503);
    const body = await readJson(request);
    if (!body || !DATE_RE.test(body.date || "")) return error("date（YYYY-MM-DD）が必要です。");
    const texts = (Array.isArray(body.texts) ? body.texts : []).slice(0, 5).map((x) => ({ row: x?.row === "w" ? "w" : Number(x?.row), text: String(x?.text || "").trim().slice(0, 2000), mode: x?.mode === "voice" ? "voice" : "type" }))
      .filter((x) => x.text && (x.row === "w" || (Number.isInteger(x.row) && x.row >= 0 && x.row <= 3)));
    if (!texts.length) return error("先に②で文を書いてください。");
    const row = await getEpisodeRow(env, body.date, email);
    if (!row) return error("この日は、まだ練習がありません。", 404);
    const picked = pickAiModel(env, body.model);
    if (picked.error) return error(picked.error);
    const ep = episodeDetail(row, email, env), lines = linesFor(ep, ep.transcriptLines);
    const answer = await aiComplete(env, base, picked.model, checkMessages(ep, lines, texts));
    if (answer.error) return error(answer.error, 502);
    const fixes = parseCheck(answer.content, { ep, lines, texts });
    if (!fixes) return error("AIの返事を読み取れませんでした。もう一度試してください。", 502);
    return json({ ok: true, fixes });
  }

  // AI check of free production. Login only; errors saved per email.
  // Re-checking the same sentence replaces its old errors (no double count).
  if (path === "/api/ai/check" && method === "POST") {
    if (!email) return error("AIにチェックしてもらうにはログインしてください。", 401);
    if (rateLimited(request, 20, `ai:${email}`)) {
      return error("AIへの質問が多すぎます。少し待ってから試してください。", 429);
    }
    const { base, message } = aiBaseUrl(env);
    if (message) return error(message, 503);
    const body = await readJson(request);
    if (!body) return error("リクエストの内容がJSONではありません。");
    const kind = AI_CHECK_KINDS.includes(body.kind) ? body.kind : null;
    const text = String(body.text || "").trim().slice(0, 2000);
    if (!kind || !text) return error("チェックする文を書いてください。");
    if (!DATE_RE.test(body.date || "")) return error("date（YYYY-MM-DD）が必要です。");
    const row = await getEpisodeRow(env, body.date, email);
    if (!row) return error("この日は、まだ練習がありません。", 404);
    const picked = pickAiModel(env, body.model);
    if (picked.error) return error(picked.error);
    const inputMode = sanitizeInputMode(body.inputMode);
    const messages = buildAiCheckMessages({
      kind, text, inputMode,
      task: String(body.task || "").slice(0, 500),
      frameText: String(body.frameText || "").slice(0, 300),
      episode: row,
    });
    const answer = await aiComplete(env, base, picked.model, messages);
    if (answer.error) return error(answer.error, 502);
    const result = parseAiCheckResult(answer.content);
    if (!result) {
      return error("AIの返事を読み取れませんでした。もう一度試してください。", 502);
    }
    await env.DB.prepare(
      `DELETE FROM ai_corrections
       WHERE user_email = ? AND episode_id = ? AND kind = ? AND original_text = ?`,
    ).bind(email, row.id, kind, text).run();
    for (const e of result.errors) {
      await env.DB.prepare(
        `INSERT INTO ai_corrections (episode_id, user_email, kind, original_text,
           error_type, error_original, corrected_text, explanation, input_mode)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).bind(row.id, email, kind, text, e.type, e.original,
        result.corrected || e.corrected, e.explanation, inputMode).run();
    }
    return json({ ok: true, ...result, saved: result.errors.length });
  }

  if (path === "/api/corrections" && method === "GET") {
    if (!email) return error("ログインすると記録が見られます。", 401);
    return json(await correctionsSummary(env, email, 100));
  }

  if (path === "/api/admin/episodes" && method === "POST") {
    if (!isAdmin(request, env)) return error("管理者キーが違います。", 401);
    const body = await readJson(request);
    if (!body || !DATE_RE.test(body.date || "")) return error("date（YYYY-MM-DD）が必要です。");
    const required = ["issueNo", "channel", "title", "youtubeUrl", "videoId", "segmentLabel"];
    for (const field of required) {
      if (body[field] === undefined || body[field] === "") return error(`${field}がありません。`);
    }
    // A rewrite that carries stepPrompts but omits frameQuestions keeps
    // the stored questions (INVARIANTS 17); omitting stepPrompts whole
    // keeps everything via the CASE below.
    let previousFrameQuestions;
    if (body.stepPrompts && typeof body.stepPrompts === "object" &&
        body.stepPrompts.frameQuestions === undefined) {
      const existing = await getEpisodeRow(env, body.date, "");
      previousFrameQuestions =
        parseJsonField(existing?.step_prompts_json, {}).frameQuestions;
    }
    // Upsert the episode only; progress rows are never touched here.
    await env.DB.prepare(
      `INSERT INTO episodes (date, issue_no, channel, title, youtube_url, video_id,
         segment_start_sec, segment_end_sec, segment_label, transcript_url,
         transcript_locator, transcript_text, questions_json, expressions_json,
         retell_text, apply_text, why_text, study_notes_json, focus_cards_json, step_prompts_json,
         retell_checkpoints_json, extra_segments_json, sentence_parse_json, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
       ON CONFLICT(date) DO UPDATE SET
         issue_no=excluded.issue_no, channel=excluded.channel, title=excluded.title,
         youtube_url=excluded.youtube_url, video_id=excluded.video_id,
         segment_start_sec=excluded.segment_start_sec,
         segment_end_sec=excluded.segment_end_sec, segment_label=excluded.segment_label,
         transcript_url=excluded.transcript_url,
         transcript_locator=excluded.transcript_locator,
         transcript_text=CASE WHEN ? THEN excluded.transcript_text
                              ELSE episodes.transcript_text END,
         questions_json=excluded.questions_json,
         expressions_json=excluded.expressions_json,
         retell_text=excluded.retell_text, apply_text=excluded.apply_text,
         why_text=excluded.why_text,
         study_notes_json=CASE WHEN ? THEN excluded.study_notes_json
                               ELSE episodes.study_notes_json END,
         focus_cards_json=CASE WHEN ? THEN excluded.focus_cards_json
                               ELSE episodes.focus_cards_json END,
         step_prompts_json=CASE WHEN ? THEN excluded.step_prompts_json
                               ELSE episodes.step_prompts_json END,
         retell_checkpoints_json=CASE WHEN ? THEN excluded.retell_checkpoints_json
                               ELSE episodes.retell_checkpoints_json END,
         extra_segments_json=CASE WHEN ? THEN excluded.extra_segments_json
                               ELSE episodes.extra_segments_json END,
         sentence_parse_json=CASE WHEN ? THEN excluded.sentence_parse_json
                               ELSE episodes.sentence_parse_json END,
         updated_at=datetime('now')`,
    ).bind(
      body.date,
      Number(body.issueNo),
      String(body.channel),
      String(body.title),
      String(body.youtubeUrl),
      String(body.videoId),
      Number(body.segmentStartSec) || 0,
      Number(body.segmentEndSec) || 0,
      String(body.segmentLabel),
      String(body.transcriptUrl || ""),
      String(body.transcriptLocator || ""),
      (Array.isArray(body.transcriptLines)
        ? JSON.stringify({ lines: body.transcriptLines
            .filter((l) => l && typeof l.text === "string")
            .map((l) => ({ t: Number(l.t) || 0, text: String(l.text).slice(0, 500) })) })
        : String(body.transcriptText || "")).slice(0, 60000),
      JSON.stringify(Array.isArray(body.questions) ? body.questions : []),
      JSON.stringify(Array.isArray(body.expressions) ? body.expressions : []),
      String(body.retellText || ""),
      String(body.applyText || ""),
      String(body.whyText || ""),
      JSON.stringify(body.studyNotes && typeof body.studyNotes === "object"
        ? body.studyNotes : { patterns: [], expressions: [], vocab: [] }).slice(0, 60000),
      JSON.stringify(Array.isArray(body.focusCards)
        ? body.focusCards.slice(0, 3)
            .filter((c) => c && typeof c === "object")
            .map((c) => ({ title: String(c.title || "").slice(0, 60),
                           hint: String(c.hint || "").slice(0, 300),
                           zh: String(c.zh || "").slice(0, 200) }))
        : []).slice(0, 10000),
      JSON.stringify(sanitizeStepPrompts(body.stepPrompts,
        Array.isArray(body.expressions) ? body.expressions.length : 0,
        previousFrameQuestions)).slice(0, 10000),
      JSON.stringify(sanitizeRetellCheckpoints(body.retellCheckpoints,
        Number(body.segmentStartSec) || 0, Number(body.segmentEndSec) || 0)),
      JSON.stringify(sanitizeExtraSegments(body.extraSegments,
        Number(body.segmentStartSec) || 0, Number(body.segmentEndSec) || 0)),
      JSON.stringify(sanitizeSentenceParse(body.sentenceParse)).slice(0, 60000),
      // Bound last: placeholders for the CASEs in ON CONFLICT above.
      (body.transcriptText === undefined && body.transcriptLines === undefined) ? 0 : 1,
      body.studyNotes === undefined ? 0 : 1,
      body.focusCards === undefined ? 0 : 1,
      body.stepPrompts === undefined ? 0 : 1,
      body.retellCheckpoints === undefined ? 0 : 1,
      body.extraSegments === undefined ? 0 : 1,
      body.sentenceParse === undefined ? 0 : 1,
    ).run();
    const row = await getEpisodeRow(env, body.date, email);
    return json({ ok: true, episode: episodeSummary(row) }, 201);
  }

  // Daily-task learner summary (issue #8): owner data only, whatever
  // query params say; days is clamped to 1-30 (default 7).
  if (path === "/api/admin/learner-summary" && method === "GET") {
    if (!isAdmin(request, env)) return error("管理者キーが違います。", 401);
    const daysParam = url.searchParams.get("days");
    const rawDays = daysParam === null ? NaN : Number(daysParam);
    const days = Number.isFinite(rawDays)
      ? Math.max(1, Math.min(30, Math.trunc(rawDays))) : 7;
    return json(await learnerSummary(env, days));
  }

  const adminUncertainMatch = path.match(/^\/api\/admin\/uncertain-words\/(\d+)$/);
  if (adminUncertainMatch && method === "PATCH") {
    if (!isAdmin(request, env)) return error("管理者キーが違います。", 401);
    const body = await readJson(request);
    if (!body) return error("リクエストの内容がJSONではありません。");
    await env.DB.prepare(
      `UPDATE uncertain_words SET reading = ?, meaning = ?, difference = ?,
         example = ?, status = '已讲解', updated_at = datetime('now') WHERE id = ?`,
    ).bind(
      String(body.reading || ""),
      String(body.meaning || ""),
      String(body.difference || ""),
      String(body.example || ""),
      Number(adminUncertainMatch[1]),
    ).run();
    return json({ ok: true });
  }

  if (path === "/api/admin/uncertain-words" && method === "GET") {
    if (!isAdmin(request, env)) return error("管理者キーが違います。", 401);
    const { results } = await env.DB.prepare(
      `SELECT u.*, e.date AS date FROM uncertain_words u
       JOIN episodes e ON e.id = u.episode_id
       WHERE u.status = '待讲解' ORDER BY u.created_at ASC, u.id ASC`,
    ).all();
    return json({ pending: results.map(uncertainView) });
  }

  return error("このAPIはありません。", 404);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname.startsWith("/api/")) {
      try {
        return await handleApi(request, env, url);
      } catch (err) {
        return error(`サーバーで問題が起きました：${err.message}`, 500);
      }
    }
    if (env.ASSETS) { const r = await env.ASSETS.fetch(request); if (r.status !== 404) return r; }
    const asset = ASSETS_MAP[url.pathname];
    if (asset) return new Response(asset.bodyBase64 ? Uint8Array.from(atob(asset.bodyBase64), (c) => c.charCodeAt(0)) : asset.body, { headers: { "content-type": asset.contentType, "cache-control": "public, max-age=86400" } });
    return new Response("Not found", { status: 404 });
  },
};
