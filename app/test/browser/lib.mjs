// ブラウザの試験の共通部分。playwright-core と Chromium が要る：
//   npm i --no-save playwright-core && CHROMIUM=/path/to/chrome node test/browser/run.mjs
import { fileURLToPath } from "node:url"; import { dirname, join } from "node:path"; import { spawn } from "node:child_process";
export const PORT = Number(process.env.PORT || 8821), BASE = `http://localhost:${PORT}/`, OWNER = "owner@example.com";
const pw = (await import(process.env.PLAYWRIGHT || "playwright-core")).default, exe = process.env.CHROMIUM;
export const launch = async () => (pw.chromium || pw).launch({ headless: true, ...(exe ? { executablePath: exe } : {}), args: ["--no-sandbox", "--no-proxy-server", "--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream", "--autoplay-policy=no-user-gesture-required"] });
export async function serve() { const p = spawn(process.execPath, ["--no-warnings", join(dirname(fileURLToPath(import.meta.url)), "server.mjs"), String(PORT)], { stdio: ["ignore", "pipe", "inherit"] }); await new Promise((ok, no) => { p.stdout.on("data", (d) => String(d).includes("up") && ok()); p.on("exit", no); }); return p; }
export const ctl = async (q) => (await fetch(`${BASE}__ctl?${new URLSearchParams(q)}`)).json();
// 仮の YouTube。本物と同じ順で知らせる：始まる前は時刻0、読み込み中(3)を通って再生中(1)、cue 中の seekTo は動き出す。
export const fakeYouTube = (rate) => `(() => { const RATE = ${rate}; class P {
  constructor(id, o) { this.o = o; this.st = -1; this.base = 0; this.at = 0; this.r = 1; this.log = []; this.vid = o.videoId; this.start = o.playerVars?.start || 0; const f = document.createElement("iframe"); f.id = id; f.title = "video"; document.getElementById(id).replaceWith(f); window.__made = (window.__made || 0) + 1; window.__yt = this; setTimeout(() => { this.ok = true; o.events.onReady({ target: this }); }, 60); }
  getCurrentTime() { return this.st === 1 ? this.base + (performance.now() - this.at) / 1000 * RATE * this.r : this.st === -1 || this.st === 5 ? 0 : this.base; } getPlayerState() { return this.st; }
  set(s) { this.base = this.getCurrentTime() || this.base; this.at = performance.now(); this.st = s; this.log.push([s, Math.round(this.base * 10) / 10]); setTimeout(() => this.o.events.onStateChange({ data: s, target: this }), 0); }
  run(t) { clearTimeout(this.w); this.st = 3; this.base = t; setTimeout(() => this.o.events.onStateChange({ data: 3, target: this }), 0); this.w = setTimeout(() => { if (this.st === 3) this.set(1); }, 90); }
  playVideo() { if (this.st === 1 || this.st === 3) return; this.run(this.st === -1 || this.st === 5 ? this.start : this.base); }
  pauseVideo() { clearTimeout(this.w); if (this.st === 1 || this.st === 3) this.set(2); }
  seekTo(t) { this.log.push(["seek", t]); if (this.st === 1 || this.st === 3) this.run(t); else if (this.st === 2 || this.st === 0) this.base = t; else this.run(t); }
  loadVideoById(v) { this.vid = v.videoId; this.log.push(["load", v.videoId, v.startSeconds]); this.st = -1; this.run(v.startSeconds || 0); } cueVideoById(v) { clearTimeout(this.w); this.vid = v.videoId; this.start = v.startSeconds || 0; this.st = 5; this.base = 0; setTimeout(() => this.o.events.onStateChange({ data: 5, target: this }), 0); }
  setPlaybackRate(r) { this.base = this.getCurrentTime() || this.base; this.at = performance.now(); this.r = r; } unloadModule() {} destroy() {} } window.YT = { Player: P }; })();`;
const fakeEars = (text) => `window.webkitSpeechRecognition = window.SpeechRecognition = class { start() { this.on = true; } stop() { if (!this.on) return; this.on = false; const t = window.__heard ?? ${JSON.stringify(text)}; if (t) { const r = [{ transcript: t }]; r.isFinal = true; this.onresult?.({ resultIndex: 0, results: [r] }); } setTimeout(() => this.onend?.(), 20); } };`;
export async function person(b, { as = OWNER, phone = false, mode = "type", rate = 5, ears = "声で言った文です", first = false, dark = false } = {}) {
  const c = await b.newContext({ viewport: phone ? { width: 390, height: 844 } : { width: 1280, height: 800 }, isMobile: phone, hasTouch: phone, locale: "ja-JP", timezoneId: "Asia/Tokyo", permissions: ["microphone"], colorScheme: dark ? "dark" : "light", ...(phone ? { userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1", deviceScaleFactor: 2 } : {}) });
  c.setDefaultTimeout(6000); if (as) await c.addCookies([{ name: "as", value: encodeURIComponent(as), url: BASE }]);
  await c.route(/fonts\.(googleapis|gstatic)\.com/, (r) => process.env.FONTS ? r.continue() : r.abort());
  await c.addInitScript(fakeYouTube(rate)); await c.addInitScript(ears === null ? "delete window.webkitSpeechRecognition; delete window.SpeechRecognition;" : fakeEars(ears));
  await c.addInitScript(`window.__test = true; try { if (!localStorage.getItem("jld-output-mode")) localStorage.setItem("jld-output-mode", "${mode}"); ${first ? "" : 'localStorage.setItem("jld-onboarded-v2", "1");'} } catch {}`); return c;
}
export async function open(c, hash = "") { const p = await c.newPage(); p.errs = []; p.on("pageerror", (e) => p.errs.push(e.message)); p.on("console", (m) => { if (m.type() === "error" && !/Failed to load resource|ERR_FAILED/.test(m.text())) p.errs.push(m.text()); }); await p.goto(BASE + hash); await p.waitForFunction(() => window.__jl?.cur.value); await p.waitForTimeout(150); return p; }
export const yt = (p) => p.evaluate(() => ({ st: window.__yt?.st ?? null, t: Math.round((window.__yt?.getCurrentTime() || 0) * 10) / 10, vid: window.__yt?.vid, made: window.__made || 0, playing: window.__jl.player.playing.value, at: Math.round(window.__jl.player.t.value * 10) / 10 }));
export const until = async (f, what, ms = 8000) => { const t = Date.now(); let v; while (Date.now() - t < ms) { v = await f(); if (v) return v; await new Promise((r) => setTimeout(r, 60)); } throw new Error(`時間切れ：${what}`); };
export const row = (p, i) => p.locator(`#row-${i}`);
export const saved = (p) => until(() => p.evaluate(() => !window.__jl.sync.pending), "保存");
export const wide = (p) => p.evaluate(() => { const e = document.querySelector(".scroll"); return document.documentElement.scrollWidth > innerWidth + 1 || (e && e.scrollWidth > e.clientWidth + 1); });
