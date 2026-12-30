// プレーヤー。どこで止まるかは、押した瞬間に1つだけ決める（core/play.js）。
// engine：YouTube（youtube.js）。now・play・pause・seek・rate・load を持つ。
import { signal } from "./lib.js";
import { stopTarget, captureAt } from "./core/play.js";
export function createPlayer(engine, { say = () => {} } = {}) {
  const t = signal(0), playing = signal(false), rate = signal(1), ab = signal({ a: null, b: null }), loop = signal(false), busy = signal(false), range = signal(null);
  const ctx = signal({ videoId: "", start: 0, end: 1, stops: [], auto: false });
  let target = null, timer = null, onStop = () => {}, settle = null, began = 0, after = null;
  const aim = () => { const c = ctx.peek(); target = stopTarget({ from: t.value, stops: c.stops, end: c.end, auto: c.auto, range: range.value }); };
  const jump = (x) => { settle = { to: x, until: performance.now() + 2500 }; engine.seek(x); t.value = x; };
  const tick = () => {
    const now = engine.now(), c = ctx.peek(), st = engine.state?.() || "play";
    busy.value = st !== "play" && performance.now() - began > 700;
    if (st === "play") began = Math.max(began, performance.now() - 700);
    else if (performance.now() - began > 9000) { api.pause(); say("再生が始まりませんでした。もう一度押してください。"); return; }
    if (settle) { if (Math.abs(now - settle.to) > 1.5 && performance.now() < settle.until) return; settle = null; } // 移る前の、古い時刻は見ない
    t.value = Math.min(c.end, Math.max(c.start, now));
    const { a, b } = ab.value;
    if (a !== null && b !== null && !range.value) { if (now >= b || now < a - 1) jump(a); return; }
    if (target && now >= target.at - 0.05) {
      const hit = target, then = after;
      if (hit.why === "end" && loop.value) { jump(c.start); aim(); return; }
      api.pause(); jump(hit.at); range.value = null; after = null; onStop(hit); then?.(hit);
    }
  };
  const start = () => { began = performance.now(); engine.play(); playing.value = true; clearInterval(timer); timer = setInterval(tick, 100); };
  const api = {
    t, playing, rate, ab, loop, ctx, busy, range,
    load({ onStop: f = () => {}, at, ...o }) { api.pause(); ctx.value = { videoId: "", start: 0, end: 1, stops: [], auto: false, ...o }; onStop = f; after = null; ab.value = { a: null, b: null }; loop.value = false; range.value = null; const x = at ?? ctx.value.start; engine.load?.(ctx.value.videoId, x); jump(x); },
    play() { const c = ctx.peek(); range.value = null; after = null; if (t.value >= c.end - 0.3) jump(c.start); aim(); start(); },
    // この部分だけ：前の合図では止まらない。
    playRange(a, b, i = null, then = null) { ab.value = { a: null, b: null }; range.value = { a, b, i }; after = then; jump(a); aim(); start(); },
    pause() { clearInterval(timer); timer = null; busy.value = false; if (playing.value) { playing.value = false; engine.pause(); } },
    toggle() { playing.value ? api.pause() : range.value ? (aim(), start()) : api.play(); },
    seek(x) { const c = ctx.peek(), v = Math.max(c.start, Math.min(c.end, x)); if (range.value && (v < range.value.a || v >= range.value.b)) { range.value = null; after = null; } jump(v); aim(); },
    skip(d) { const { a, b } = ab.value; api.seek(a !== null && b !== null ? Math.min(b - 0.1, Math.max(a, t.value + d)) : t.value + d); },
    setRate(r) { rate.value = r; engine.rate(r); },
    setAuto(on) { if (ctx.peek().auto !== on) { ctx.value = { ...ctx.peek(), auto: on }; aim(); } },
    capture(back) { const c = ctx.peek(); return captureAt(t.value, c.start, c.end, back); },
  };
  // 動画の中の再生ボタンを押した時も、同じ決まりで動く。
  engine.on = (what) => {
    if (what === "pause") setTimeout(() => { if (playing.value && engine.state?.() === "pause") api.pause(); }, 500);
    else if (what === "play" && !playing.value) { t.value = engine.now(); aim(); playing.value = true; began = performance.now(); clearInterval(timer); timer = setInterval(tick, 100); }
    else if (what === "blocked") { api.pause(); say("ブラウザが音を止めました。もう一度押してください。"); }
    else if (what === "ended" && playing.value) { const hit = target; api.pause(); if (hit) { t.value = hit.at; range.value = null; onStop(hit); } }
  };
  return api;
}
