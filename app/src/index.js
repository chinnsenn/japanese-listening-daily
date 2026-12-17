// Japanese Listening Daily — Cloudflare Worker + D1.
// Public read, owner login writes, admin token writes new episodes.

import { ASSETS_MAP } from "./assets.generated.js";

const COOKIE_NAME = "jld_session";
const SESSION_DAYS = 30;
const PUBLIC_CACHE = "public, max-age=60, s-maxage=300, stale-while-revalidate=600";
const NO_STORE = "no-store";

// Simple in-memory rate limit for public GETs.
// Limitation: counters live in one isolate and reset on cold start, so this
// only blunts bursts. Put Cloudflare rate-limiting rules in front for real
// protection if traffic ever matters.
const rateBuckets = new Map();
const RATE_LIMIT = 120; // requests per minute per IP
const RATE_WINDOW_MS = 60_000;

function rateLimited(request) {
  const ip = request.headers.get("cf-connecting-ip") || "local";
  const now = Date.now();
  const bucket = rateBuckets.get(ip);
  if (!bucket || now - bucket.start > RATE_WINDOW_MS) {
    rateBuckets.set(ip, { start: now, count: 1 });
    return false;
  }
  bucket.count += 1;
  return bucket.count > RATE_LIMIT;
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

async function makeSessionCookie(env) {
  const exp = Math.floor(Date.now() / 1000) + SESSION_DAYS * 86400;
  const payload = base64url(new TextEncoder().encode(JSON.stringify({ exp })));
  const token = `${payload}.${await sign(payload, env.SESSION_SECRET)}`;
  return `${COOKIE_NAME}=${token}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${SESSION_DAYS * 86400}`;
}

async function isLoggedIn(request, env) {
  const accessEmail = request.headers.get("cf-access-authenticated-user-email");
  if (accessEmail && timingSafeEqual(accessEmail.toLowerCase(), String(env.OWNER_EMAIL || "iamchinnsenn@gmail.com").toLowerCase())) return true;
  if (!env.SESSION_SECRET) return false;
  const cookie = request.headers.get("cookie") || "";
  const match = cookie.match(new RegExp(`(?:^|;\\s*)${COOKIE_NAME}=([^;]+)`));
  if (!match) return false;
  const [payload, sig] = match[1].split(".");
  if (!payload || !sig) return false;
  if (!timingSafeEqual(sig, await sign(payload, env.SESSION_SECRET))) return false;
  try {
    const data = JSON.parse(atob(payload.replace(/-/g, "+").replace(/_/g, "/")));
    return typeof data.exp === "number" && data.exp > Date.now() / 1000;
  } catch {
    return false;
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
    status: row.status || "not_started",
  };
}

function episodeDetail(row) {
  return {
    ...episodeSummary(row),
    transcriptUrl: row.transcript_url || "",
    transcriptLocator: row.transcript_locator || "",
    questions: parseJsonField(row.questions_json, []),
    expressions: parseJsonField(row.expressions_json, []),
    retellText: row.retell_text || "",
    applyText: row.apply_text || "",
    whyText: row.why_text || "",
  };
}

function progressView(row) {
  if (!row) return null;
  return {
    answers: parseJsonField(row.answers_json, []),
    score: row.score,
    blindDone: row.blind_done,
    shadowing: parseJsonField(row.shadowing_json, [false, false, false]),
    missedWordsText: row.missed_words_text || "",
    status: row.status,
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
    status: row.status,
    reading: row.reading || "",
    meaning: row.meaning || "",
    difference: row.difference || "",
    example: row.example || "",
    createdAt: row.created_at,
  };
}

async function getEpisodeRow(env, date) {
  return env.DB.prepare(
    `SELECT e.*, p.status AS status FROM episodes e
     LEFT JOIN progress p ON p.episode_id = e.id WHERE e.date = ?`,
  ).bind(date).first();
}

async function handleApi(request, env, url) {
  const path = url.pathname;
  const method = request.method;

  if (method === "GET" && !path.startsWith("/api/admin")) {
    if (rateLimited(request)) return error("请求太频繁，稍后再试。", 429);
  }

  if (path === "/api/me" && method === "GET") {
    return json({ loggedIn: await isLoggedIn(request, env) });
  }

  if (path === "/api/login" && method === "GET") {
    return Response.redirect(new URL("/", request.url), 302);
  }

  if (path === "/api/login" && method === "POST") {
    if (!env.APP_PASSWORD || !env.SESSION_SECRET) return error("登录尚未配置。", 503);
    const body = await readJson(request);
    if (!body || !timingSafeEqual(body.password, env.APP_PASSWORD)) {
      return error("密码不对。", 401);
    }
    return json({ ok: true }, 200, NO_STORE, {
      "set-cookie": await makeSessionCookie(env),
    });
  }

  if (path === "/api/logout" && method === "POST") {
    return json({ ok: true }, 200, NO_STORE, {
      "set-cookie": `${COOKIE_NAME}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`,
    });
  }

  if (path === "/api/episodes" && method === "GET") {
    const { results } = await env.DB.prepare(
      `SELECT e.*, p.status AS status FROM episodes e
       LEFT JOIN progress p ON p.episode_id = e.id ORDER BY e.date DESC`,
    ).all();
    return json({ episodes: results.map(episodeSummary) }, 200, PUBLIC_CACHE);
  }

  const episodeMatch = path.match(/^\/api\/episodes\/(\d{4}-\d{2}-\d{2})$/);
  if (episodeMatch && method === "GET") {
    const date = episodeMatch[1];
    const row = await getEpisodeRow(env, date);
    if (!row) return error("这一天还没有练习。", 404);
    const loggedIn = await isLoggedIn(request, env);
    let progress = null;
    let uncertainWords = [];
    if (loggedIn) {
      const p = await env.DB.prepare("SELECT * FROM progress WHERE episode_id = ?")
        .bind(row.id).first();
      progress = progressView(p);
      const { results } = await env.DB.prepare(
        `SELECT u.*, e.date AS date FROM uncertain_words u
         JOIN episodes e ON e.id = u.episode_id
         WHERE u.episode_id = ? ORDER BY u.created_at ASC, u.id ASC`,
      ).bind(row.id).all();
      uncertainWords = results.map(uncertainView);
    }
    return json(
      { episode: episodeDetail(row), loggedIn, progress, uncertainWords },
      200,
      loggedIn ? NO_STORE : PUBLIC_CACHE,
    );
  }

  if (path === "/api/calendar" && method === "GET") {
    const month = url.searchParams.get("month") || "";
    if (!MONTH_RE.test(month)) return error("month 需要 YYYY-MM 格式。");
    const { results } = await env.DB.prepare(
      `SELECT e.*, p.status AS status FROM episodes e
       LEFT JOIN progress p ON p.episode_id = e.id
       WHERE substr(e.date, 1, 7) = ? ORDER BY e.date ASC`,
    ).bind(month).all();
    return json({ month, tasks: results.map(episodeSummary) }, 200, PUBLIC_CACHE);
  }

  if (path === "/api/uncertain-words" && method === "GET") {
    if (!(await isLoggedIn(request, env))) return error("登录后才能看记录。", 401);
    const { results } = await env.DB.prepare(
      `SELECT u.*, e.date AS date FROM uncertain_words u
       JOIN episodes e ON e.id = u.episode_id
       ORDER BY u.created_at DESC, u.id DESC`,
    ).all();
    const { results: missed } = await env.DB.prepare(
      `SELECT e.date AS date, p.missed_words_text AS missed_words_text
       FROM progress p JOIN episodes e ON e.id = p.episode_id
       WHERE p.missed_words_text <> '' ORDER BY e.date DESC`,
    ).all();
    return json({
      uncertainWords: results.map(uncertainView),
      missed: missed.map((r) => ({ date: r.date, text: r.missed_words_text })),
    });
  }

  const progressMatch = path.match(/^\/api\/progress\/(\d{4}-\d{2}-\d{2})$/);
  if (progressMatch && method === "PUT") {
    if (!(await isLoggedIn(request, env))) return error("登录后才能保存。", 401);
    const body = await readJson(request);
    if (!body) return error("请求内容不是 JSON。");
    const row = await getEpisodeRow(env, progressMatch[1]);
    if (!row) return error("这一天还没有练习。", 404);
    const status = ["not_started", "in_progress", "done"].includes(body.status)
      ? body.status
      : "in_progress";
    const answers = Array.isArray(body.answers) ? body.answers.slice(0, 20) : [];
    const shadowing = Array.isArray(body.shadowing)
      ? [0, 1, 2].map((i) => Boolean(body.shadowing[i]))
      : [false, false, false];
    const blindDone = Math.max(0, Math.min(2, Number(body.blindDone) || 0));
    const score = body.score === null || body.score === undefined
      ? null
      : Math.max(0, Math.min(100, Number(body.score) || 0));
    await env.DB.prepare(
      `INSERT INTO progress (episode_id, answers_json, score, blind_done, shadowing_json,
         missed_words_text, status, notes, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
       ON CONFLICT(episode_id) DO UPDATE SET
         answers_json=excluded.answers_json, score=excluded.score,
         blind_done=excluded.blind_done, shadowing_json=excluded.shadowing_json,
         missed_words_text=excluded.missed_words_text, status=excluded.status,
         notes=excluded.notes, updated_at=datetime('now')`,
    ).bind(
      row.id,
      JSON.stringify(answers),
      score,
      blindDone,
      JSON.stringify(shadowing),
      String(body.missedWordsText || "").slice(0, 2000),
      status,
      String(body.notes || "").slice(0, 2000),
    ).run();
    return json({ ok: true });
  }

  if (path === "/api/uncertain-words" && method === "POST") {
    if (!(await isLoggedIn(request, env))) return error("登录后才能保存。", 401);
    const body = await readJson(request);
    if (!body || !DATE_RE.test(body.date || "") || !String(body.heardText || "").trim()) {
      return error("需要 date 和 heardText。");
    }
    const row = await getEpisodeRow(env, body.date);
    if (!row) return error("这一天还没有练习。", 404);
    const result = await env.DB.prepare(
      `INSERT INTO uncertain_words (episode_id, heard_text, context)
       VALUES (?, ?, ?)`,
    ).bind(
      row.id,
      String(body.heardText).trim().slice(0, 500),
      String(body.context || "").slice(0, 500),
    ).run();
    return json({ ok: true, id: result.meta?.last_row_id ?? null }, 201);
  }

  const uncertainMatch = path.match(/^\/api\/uncertain-words\/(\d+)$/);
  if (uncertainMatch && method === "DELETE") {
    if (!(await isLoggedIn(request, env))) return error("登录后才能删除。", 401);
    await env.DB.prepare("DELETE FROM uncertain_words WHERE id = ?")
      .bind(Number(uncertainMatch[1])).run();
    return json({ ok: true });
  }

  if (path === "/api/admin/episodes" && method === "POST") {
    if (!isAdmin(request, env)) return error("管理员密钥不对。", 401);
    const body = await readJson(request);
    if (!body || !DATE_RE.test(body.date || "")) return error("需要 date（YYYY-MM-DD）。");
    const required = ["issueNo", "channel", "title", "youtubeUrl", "videoId", "segmentLabel"];
    for (const field of required) {
      if (body[field] === undefined || body[field] === "") return error(`缺少 ${field}。`);
    }
    // Upsert the episode only; progress rows are never touched here.
    await env.DB.prepare(
      `INSERT INTO episodes (date, issue_no, channel, title, youtube_url, video_id,
         segment_start_sec, segment_end_sec, segment_label, transcript_url,
         transcript_locator, questions_json, expressions_json, retell_text,
         apply_text, why_text, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
       ON CONFLICT(date) DO UPDATE SET
         issue_no=excluded.issue_no, channel=excluded.channel, title=excluded.title,
         youtube_url=excluded.youtube_url, video_id=excluded.video_id,
         segment_start_sec=excluded.segment_start_sec,
         segment_end_sec=excluded.segment_end_sec, segment_label=excluded.segment_label,
         transcript_url=excluded.transcript_url,
         transcript_locator=excluded.transcript_locator,
         questions_json=excluded.questions_json,
         expressions_json=excluded.expressions_json,
         retell_text=excluded.retell_text, apply_text=excluded.apply_text,
         why_text=excluded.why_text, updated_at=datetime('now')`,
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
      JSON.stringify(Array.isArray(body.questions) ? body.questions : []),
      JSON.stringify(Array.isArray(body.expressions) ? body.expressions : []),
      String(body.retellText || ""),
      String(body.applyText || ""),
      String(body.whyText || ""),
    ).run();
    const row = await getEpisodeRow(env, body.date);
    return json({ ok: true, episode: episodeSummary(row) }, 201);
  }

  const adminUncertainMatch = path.match(/^\/api\/admin\/uncertain-words\/(\d+)$/);
  if (adminUncertainMatch && method === "PATCH") {
    if (!isAdmin(request, env)) return error("管理员密钥不对。", 401);
    const body = await readJson(request);
    if (!body) return error("请求内容不是 JSON。");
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
    if (!isAdmin(request, env)) return error("管理员密钥不对。", 401);
    const { results } = await env.DB.prepare(
      `SELECT u.*, e.date AS date FROM uncertain_words u
       JOIN episodes e ON e.id = u.episode_id
       WHERE u.status = '待讲解' ORDER BY u.created_at ASC, u.id ASC`,
    ).all();
    return json({ pending: results.map(uncertainView) });
  }

  return error("没有这个接口。", 404);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname.startsWith("/api/")) {
      try {
        return await handleApi(request, env, url);
      } catch (err) {
        return error(`服务器出错：${err.message}`, 500);
      }
    }
    if (env.ASSETS) return env.ASSETS.fetch(request);
    const asset = ASSETS_MAP[url.pathname];
    if (asset) return new Response(asset.body, { headers: { "content-type": asset.contentType, "cache-control": "public, max-age=300" } });
    return new Response("Not found", { status: 404 });
  },
};
