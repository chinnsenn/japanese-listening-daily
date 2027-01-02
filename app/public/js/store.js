// 画面の状態を1か所に。サーバーの記録（欄）→ day → 画面、の一方向だけに流れる。
import { signal, computed, effect, batch } from "./lib.js";
import { api, online } from "./api.js";
import { createSync, createOutbox } from "./core/sync.js";
import { dayFrom, dayState, nextStep, dayScores, partsOf, linesFor, shadowLines, textOf } from "./core/day.js";
import { carryCandidates, pickCarry, CARRY_MAX } from "./core/carry.js";
import { clock, normJa } from "./core/text.js";
import { createPlayer } from "./player.js";
import { youtubeEngine } from "./youtube.js";
import { beep, stopAudio } from "./recorder.js";
import { prefs, setPref, voiceMode, aloud, setMode, store, loadJson, saveJson } from "./prefs.js";
import { parseRoute, routeOf } from "./route.js";
export { online, api, prefs, setPref, voiceMode, aloud, setMode, loadJson, saveJson, store };

export const jstDay = (ms = Date.now()) => new Date(ms + 9 * 3600e3).toISOString().slice(0, 10);
export const today = signal(jstDay());
export const me = signal({ in: false, email: "", owner: false, expired: false });
export const loggedIn = computed(() => me.value.in);
export const toast = signal(null); let toastTimer = null;
export function say(text, action = null) { clearTimeout(toastTimer); toast.value = { text, action }; toastTimer = setTimeout(() => { toast.value = null; }, action ? 7000 : 3200); }

// ---- 回 ----
const FOCUS = [{ title: "誰が", hint: "誰が何をしましたか。する人と、される人は誰ですか。", zh: "谁对谁做了什么" }, { title: "否定", hint: "どこで「ない」「ません」と言いましたか。気持ちが変わったのはどこですか。", zh: "否定出现在哪里，态度在哪里转弯" }, { title: "理由と結果", hint: "なぜしましたか。結果はどうなりましたか。", zh: "原因和结果" }];
const RETELL = [{ jp: "誰が何をしましたか。なぜですか。結果はどうなりましたか。", zh: "谁做了什么，为什么，结果如何" }, { jp: "言えない言葉は、形や使い方を説明してください。", zh: "不会说的词，就解释它的样子和用法" }];
const three = (list) => { const ok = (list || []).filter((c) => c?.title && c?.hint); return ok.length === 3 ? ok : FOCUS; };
function normEp(e) {
  const sp = e.stepPrompts || {}, sn = e.studyNotes || {};
  return { ...e, focusCards: three(e.focusCards), questions: (e.questions || []).filter((q) => q?.question && Array.isArray(q.options)), expressions: e.expressions || [], extraSegments: e.extraSegments || [], sentenceParse: Array.isArray(e.sentenceParse) ? e.sentenceParse : [],
    stepPrompts: { ...sp, retell: sp.retell?.some?.((x) => x?.jp) ? sp.retell.filter((x) => x?.jp) : RETELL, frameQuestions: sp.frameQuestions || [], frameTasks: sp.frameTasks || [], shadow: sp.shadow || [] },
    studyNotes: { patterns: sn.patterns || [], expressions: sn.expressions || [], vocab: (sn.vocab || []).map((v) => ({ ...v, word: v.word || v.text || "" })).filter((v) => v.word) } };
}
const details = new Map(); // 日付 → サーバーの返事
export const latest = signal(null), cur = signal(null), loadError = signal("");
const empty = normEp({ date: "", issueNo: 0, title: "", channel: "", segmentStartSec: 0, segmentEndSec: 90, segmentLabel: "", videoId: "" });
export const ep = computed(() => cur.value?.ep || empty);
export const parts = computed(() => partsOf(ep.value));
export const lines = computed(() => linesFor(ep.value, ep.value.transcriptLines));
export const shadows = computed(() => shadowLines(ep.value));
export const rel = (t) => clock(t - ep.value.segmentStartSec);

// ---- 保存 ----
const isDev = () => /iPad|Tablet/.test(navigator.userAgent) ? "タブレット" : /Mobi|Android|iPhone/.test(navigator.userAgent) ? "スマホ" : "パソコン";
const F = signal({}); export const fields = F;
export const save = signal("idle"); // idle saving saved local guest expired full
const touched = new Set();
export const sync = createSync({
  store, dev: isDev(), busy: (n) => { const a = document.activeElement; return a?.dataset?.f === n; },
  send: (date, body) => api(`/api/day/${date}`, { method: "PUT", body, keepalive: document.visibilityState === "hidden" }),
  onChange: (date) => { if (date === cur.peek()?.date) F.value = sync.get(date); },
  onState: (s) => { save.value = s; if (s === "expired" && me.peek().in) me.value = { ...me.peek(), expired: true }; if (s === "saved" && me.peek().expired) me.value = { ...me.peek(), expired: false }; if (s === "full") say("この端末の空きがありません。ログインすると、サーバーに残せます。"); },
});
export const outbox = createOutbox({ store, key: () => `jld2-out:${me.peek().email || "guest"}`, send: (j) => api(j.path, { method: j.method, body: j.body }) });
export function setF(name, v, opts) { const d = cur.peek()?.date; if (!d) return; touched.add(d); sync.set(d, name, v, opts); }
export const day = computed(() => dayFrom(F.value, ep.value));
export const state = computed(() => dayState(day.value));
export const next = computed(() => nextStep(day.value, posOf(ep.value.date)));
export const scores = computed(() => dayScores(day.value, ep.value));
const cellOf = (n) => { const v = F.peek()[n]?.v; return v && typeof v === "object" ? v : { text: "", mode: "type", sec: 0 }; };
// 打っていた時間（考えて止まっている時間は8秒まで）
const lastKey = new Map();
const typed = (n, v) => { const now = Date.now(), gap = now - (lastKey.get(n) || now); lastKey.set(n, now); return Math.round(((v.typingSec || 0) + Math.min(gap, 8000) / 1000) * 10) / 10; };
export const editCell = (name, p) => { const v = cellOf(name); setF(name, { ...v, ...p, ...("text" in p && !("sec" in p) ? { typingSec: typed(name, v) } : {}) }); };
export const editRow = (i, p) => editCell(`row-${i}`, p);
export const editWhole = (p) => editCell("whole", p);
export const editUse = (key, p) => editCell(`use-${key}`, p);
export function useOther(name) { const o = F.peek()[name]?.other; if (!o) return; const mine = F.peek()[name].v; setF(name, o.v, { drop: true }); say("入れ替えました。", { label: "元に戻す", run: () => setF(name, mine) }); }

// どこまで聞いたか（この端末だけ）
const pos = signal(loadJson("jld2-pos", {}));
export const posOf = (date) => pos.value[date] || 0;
const keepPos = (date, t) => { if (!date) return; const p = { ...pos.peek() }; if (t) p[date] = Math.round(t); else delete p[date]; pos.value = Object.fromEntries(Object.entries(p).slice(-6)); saveJson("jld2-pos", pos.value); };

// ---- 場所 ----
export const ui = signal({ tab: "today", stage: "home", sheet: null, ai: false, quote: "", dayPage: null, seg: 0, free: null, review: null });
const show = (p) => { batch(() => { ui.value = { ...ui.peek(), ...p }; }); };
effect(() => { if (ui.value.stage !== "free") aloud.value = null; });
export function go(p, { replace = false } = {}) {
  player.pause(); stopAudio(); sync.flush();
  const u = { ...ui.peek(), sheet: null, ...p }; if (p.tab && !("stage" in p)) u.stage = "home"; if (!("dayPage" in p)) u.dayPage = null;
  if (u.stage === "home" && u.tab === "today" && latest.peek() && cur.peek()?.date !== latest.peek().date) use(latest.peek().date);
  const r = routeOf(u, cur.peek()?.date); if (r !== location.hash) history[replace ? "replaceState" : "pushState"](null, "", r || location.pathname);
  show(u); queueMicrotask(() => document.querySelector(".scroll")?.scrollTo(0, 0));
}
export const sheet = (name) => show({ sheet: name });
// 前の回を開く
export async function openDate(date, p = { stage: "listen" }) { if (cur.peek()?.date !== date && !await use(date)) return false; go({ tab: "today", ...p }); return true; }

function take(d) {
  const e = normEp(d.episode), x = { date: e.date, ep: e, words: d.words || [], recording: d.recording || null, cards: d.cards || [], at: Date.now(), raw: d };
  details.set(e.date, x);
  if (d.loggedIn !== me.peek().in || (d.email || "") !== me.peek().email) { me.value = { in: Boolean(d.loggedIn), email: d.email || "", owner: Boolean(d.isOwner), expired: false }; sync.login(d.email || ""); }
  sync.load(e.date, d.fields); return x;
}
function use(date) {
  const x = details.get(date); if (x) { batch(() => { cur.value = x; F.value = sync.get(date); }); if (Date.now() - x.at > 60000) fetchDay(date); return Promise.resolve(true); }
  return fetchDay(date, true);
}
async function fetchDay(date, open = false) {
  const r = await api(`/api/episodes/${date}?today=${today.peek()}`);
  if (!r.ok) { if (open) say(r.error); return false; }
  const x = take(r.data); if (open || cur.peek()?.date === date) batch(() => { cur.value = x; F.value = sync.get(date); }); return true;
}
export async function loadLatest() {
  today.value = jstDay(); const r = await api(`/api/episodes/latest?today=${today.peek()}`);
  if (!r.ok) { loadError.value = r.status === 404 ? "none" : r.error; return false; }
  const x = take(r.data); batch(() => { loadError.value = ""; latest.value = x; if (!cur.peek() || cur.peek().date === x.date || (ui.peek().stage === "home" && ui.peek().tab === "today")) { cur.value = x; F.value = sync.get(x.date); } });
  return true;
}
export const arrived = computed(() => latest.value?.date === today.value);
export async function boot() {
  const r = parseRoute(location.hash), ok = await loadLatest(); if (!ok) return;
  if (r.date && r.date !== latest.peek().date && !await use(r.date)) return go({ tab: "today", stage: "home" }, { replace: true });
  if (r.date && r.stage === "home" && r.tab === "today") return;
  go(r, { replace: true });
}
export const login = () => { try { sessionStorage.setItem("jld-back", location.hash); } catch { /* 戻る場所を覚えられないだけ */ } location.href = "/api/login"; };
export async function logout() { await sync.flush(); await api("/api/logout", { method: "POST" }); location.href = "/cdn-cgi/access/logout"; }

// ---- 音 ----
export const engine = window.__engine || youtubeEngine();
export const player = createPlayer(engine, { say });
export const cue = signal(null); // 止まった場所。書いている行とは別に持つ
const heard = (n) => { const d = day.peek(); if (d.listened < 3) setF("listened", Math.min(3, Math.max(d.listened + 1, n))); };
// 前の画面がこの端末にだけ残していた、フレームの下書き。④を開いた時に、空いている欄へ移す。
function adoptDrafts(date, n) {
  for (let i = 0; i < n; i++) for (const kind of ["answer", "frame"]) { const k = `jld-free-${date}-${kind}-${i}`, text = store.getItem(k)?.trim(); if (!text || cellOf(`use-f${i}`).text) continue; editCell(`use-f${i}`, { text, mode: "type", own: kind === "frame", sec: 0 }); store.removeItem(k); }
}
function loadStage(u, x) {
  if (u.stage === "use") adoptDrafts(x.date, Math.min(4, x.ep.expressions.length));
  const e = x.ep, span = { videoId: e.videoId, start: e.segmentStartSec, end: e.segmentEndSec }; cue.value = null;
  if (u.stage === "listen") player.load({ ...span, at: day.peek().listened ? span.start : Math.max(span.start, Math.min(span.end - 3, posOf(e.date) || 0)), onStop: ({ why }) => { if (why === "end") { keepPos(e.date, 0); heard(1); } } });
  else if (u.stage === "write") player.load({ ...span, stops: parts.peek().slice(0, -1).map((p) => p.b), auto: prefs.peek().cue, onStop: (h) => { const last = parts.peek().length - 1; if (h.why === "cue" && prefs.peek().beep) beep(); if (h.why === "end") heard(day.peek().listened ? 2 : 1); cue.value = { i: h.why === "end" ? last : h.i, why: h.why, n: Date.now() }; } });
  else if (u.stage === "extra") { const s = e.extraSegments[u.seg] || e.extraSegments[0]; if (s) player.load({ videoId: e.videoId, start: s.startSec, end: s.endSec, onStop: ({ why }) => { if (why === "end") { const v = F.peek()[`ex-${u.seg}`]?.v || {}; setF(`ex-${u.seg}`, { ...v, heard: Math.min(2, (v.heard || 0) + 1) }); } } }); }
  else if (u.stage === "free") player.load({ ...span, onStop: ({ why }) => { if (why === "end") freeHeard.value++; } });
  else if (["check", "parse", "use", "end", "home"].includes(u.stage)) player.load(span);
}
export const freeHeard = signal(0);
let at = ""; effect(() => { const u = ui.value, x = cur.value; if (!x) return; const k = `${u.stage}|${x.date}|${u.seg}|${u.free?.kind || ""}`; if (k === at) return; at = k; loadStage(u, x); });
effect(() => { if (ui.value.stage === "write") player.setAuto(prefs.value.cue); });
// ①の途中で離れても、続きから聞ける。
let was = false; effect(() => { const on = player.playing.value, d = cur.peek(); if (was && !on && d && ui.peek().stage === "listen" && !day.peek().listened) keepPos(d.date, player.t.peek() > d.ep.segmentStartSec + 2 ? player.t.peek() : 0); was = on; });
// ほかの回の数秒だけを聞く（昨日の続き・復習）
export const clipOn = signal("");
export function clip(videoId, a, b) {
  const id = `${videoId}|${a}`; if (clipOn.peek() === id && player.playing.peek()) { player.pause(); clipOn.value = ""; return; }
  if (player.ctx.peek().videoId !== videoId || player.ctx.peek().end < b) player.load({ videoId, start: Math.max(0, a - 60), end: b + 60, at: a });
  clipOn.value = id; player.playRange(a, b, null, () => { clipOn.value = ""; });
}

// ---- 聞こえなかった所 ----
const uid = (p) => `${p}-${Date.now().toString(36)}${Math.floor(Math.random() * 36).toString(36)}`;
export function mark(word = "", t = player.capture(2)) {
  const w = word.trim(), old = w && day.peek().marks.find((m) => m.word === w); if (old) { say(`「${w}」は、もう書いてあります。`); return old; }
  const name = uid("mark"); setF(name, { t, word: w }); return { id: name.slice(5), t, word: w };
}
export function editMark(m, word) { setF(`mark-${m.id}`, { t: m.t, word: word.trim() }); }
export function dropMark(m) { const v = { t: m.t, word: m.word }; setF(`mark-${m.id}`, { ...v, gone: true }); say("消しました。", { label: "元に戻す", run: () => setF(`mark-${m.id}`, v) }); }
export function peekWord(text, t) { const ids = tomorrow.peek().map((c) => c.id), name = uid("peek"); setF(name, { t: t ?? null, text }); if (ids.length < CARRY_MAX) setIds([...ids, `p-${name.slice(5)}`]); else if (!day.peek().carry?.ids) setIds(ids); return ids.length < CARRY_MAX; }

// ---- 明日もう一度 ----
export const cands = computed(() => carryCandidates(day.value, lines.value, ep.value.segmentEndSec, cur.value?.words || []));
export const tomorrow = computed(() => pickCarry(cands.value, day.value.carry?.ids));
const setIds = (ids) => setF("carry", { ids, cards: pickCarry(cands.peek(), ids) });
export function toggleCarry(id) { const now = tomorrow.peek().map((c) => c.id); if (now.includes(id)) setIds(now.filter((x) => x !== id)); else if (now.length >= CARRY_MAX) say(`明日は${CARRY_MAX}枚までです。1枚外してから入れてください。`); else setIds([...now, id]); }
// 直しや印が変わったら、明日のカードも変える。開いただけの回では何もしない。
effect(() => { const c = tomorrow.value, d = day.value, date = cur.value?.date; if (!date || !loggedIn.value || !touched.has(date) || !(d.opened || state.value.finished)) return; if (JSON.stringify(d.carry?.cards || []) !== JSON.stringify(c)) queueMicrotask(() => { if (cur.peek()?.date === date) setF("carry", { ids: d.carry?.ids || null, cards: c }); }); });

// ---- AI ----
export const aiSet = signal(loadJson("jld-ai-settings", {}));
export const setAi = (p) => { const v = { ...aiSet.peek(), ...p }; for (const k of Object.keys(v)) if (v[k] === undefined) delete v[k]; aiSet.value = v; saveJson("jld-ai-settings", v); };
export const checking = signal("");
export const needAi = () => { if (!loggedIn.peek()) { say("AIに見てもらうには、ログインしてください。", { label: "ログイン", run: login }); return false; } if (!online.peek()) { say("ネットにつながったら、もう一度押してください。"); return false; } return true; };
export async function runCheck() {
  if (checking.peek() || !needAi()) return; const date = cur.peek().date, d = day.peek();
  const texts = [...d.rows.map((r, i) => ({ row: i, text: r.text, mode: r.mode })), { row: "w", text: d.whole.text, mode: d.whole.mode }].filter((x) => x.text.trim());
  checking.value = date; const r = await api("/api/ai/day-check", { method: "POST", ms: 130000, body: { date, model: aiSet.peek().model || "", texts } }); checking.value = "";
  if (!r.ok) { say(r.error, { label: "もう一度", run: runCheck }); return; }
  if (cur.peek()?.date !== date) return; const no = d.check?.no || [];
  setF("check", { at: Date.now(), no, fixes: r.data.fixes.filter((f) => !no.includes(`${f.wrong}→${f.right}`)) });
}
export function dropFix(f) { const c = F.peek().check.v; setF("check", { ...c, no: [...(c.no || []), `${f.wrong}→${f.right}`].slice(-30), fixes: c.fixes.filter((x) => x.id !== f.id) }); say("この指摘を外しました。点数からも外します。", { label: "元に戻す", run: () => setF("check", c) }); }
// 1つの文を見てもらう（質問への答え・自由な文・復習）
export async function askSentence({ kind, text, task = "", frameText = "", mode = "type", date = cur.peek()?.date }) {
  if (!needAi()) return null; const r = await api("/api/ai/check", { method: "POST", ms: 130000, body: { date, kind, text, task, frameText, inputMode: mode, model: aiSet.peek().model || "" } });
  if (!r.ok) { say(r.error); return null; } const c = r.data.result || r.data;
  return { ok: c.verdict === "ok" && !(c.errors || []).length && (kind !== "answer" || c.usedFrame !== false), used: c.usedFrame === true, zh: c.comment || "", corrected: c.corrected || "", errs: (c.errors || []).map((e) => ({ wrong: e.original, right: e.corrected, zh: e.explanation })) };
}

// ---- 練習と記録の一覧 ----
export const reviews = signal(null), records = signal(null);
export async function loadReviews() { const r = await api(`/api/reviews?today=${today.peek()}`); if (r.ok) reviews.value = { ...r.data, due: loggedIn.peek() ? r.data.due : r.data.due.filter((x) => sync.storedDates().includes(x.date)) }; else if (!reviews.peek()) reviews.value = { error: r.error, due: [] }; }
export async function loadRecords() {
  const t = today.peek(), inn = loggedIn.peek(), none = { ok: true, data: null };
  const [a, b, c, d, w] = await Promise.all([api("/api/episodes"), inn ? api(`/api/stats?today=${t}`) : none, inn ? api("/api/corrections") : none, inn ? api("/api/cards") : none, inn ? api("/api/uncertain-words") : none]);
  if (!a.ok) { if (!records.peek()) records.value = { error: a.error }; return; }
  records.value = { episodes: a.data.episodes, stats: b.data, corrections: c.data, cards: d.data?.cards || [], words: w.data?.words || w.data?.uncertainWords || [] };
}

// ---- いつ送るか、いつ取り直すか ----
export function wire() {
  const out = () => { player.playing.peek() || 0; sync.flush(); outbox.flush(); };
  window.addEventListener("online", () => { online.value = true; out(); }); window.addEventListener("offline", () => { online.value = false; });
  window.addEventListener("pagehide", out); window.addEventListener("storage", (e) => sync.heard(e.key));
  let left = Date.now(); document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") { left = Date.now(); out(); return; } out(); if (Date.now() - left > 20000 || jstDay() !== today.peek()) { loadLatest(); const c = cur.peek(); if (c && c.date !== latest.peek()?.date) fetchDay(c.date); } });
  document.addEventListener("focusout", (e) => { const n = e.target?.dataset?.f, d = cur.peek()?.date; if (n && d) queueMicrotask(() => { sync.release(d, n); sync.flush(); }); });
  window.addEventListener("popstate", async () => { const r = parseRoute(location.hash); player.pause(); stopAudio(); if (r.date && cur.peek()?.date !== r.date) await use(r.date); else if (!r.date && r.tab === "today" && latest.peek()) await use(latest.peek().date); show({ sheet: null, ...r }); });
  outbox.flush();
}
export { textOf, normJa };
