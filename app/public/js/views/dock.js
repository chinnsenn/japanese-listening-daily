// 下のプレーヤー。どの段でも同じ場所、同じ形。
import { html, useState, useRef, useLayoutEffect } from "../lib.js";
import { player, engine, prefs, setPref, ep, parts, day, state, say, ui } from "../store.js";
import { clock } from "../core/text.js";
import { setA, setB } from "../core/play.js";
import { Icon, Link, SaveStatus } from "./parts.js";
const RATES = [0.5, 0.75, 1, 1.25];
function Track({ stops }) {
  const { start, end } = player.ctx.value, dur = Math.max(1, end - start), pct = (t) => `${Math.max(0, Math.min(100, (t - start) / dur * 100))}%`, ab = player.ab.value, ps = parts.value;
  return html`<div class="track">
    <div class="track-in"><i class="track-fill" style=${`width:${pct(player.t.value)}`} />
      ${ab.a !== null && html`<i class="track-ab" style=${`left:${pct(ab.a)};width:${ab.b !== null ? `calc(${pct(ab.b)} - ${pct(ab.a)})` : "2px"}`} />`}
      ${day.value.marks.filter((m) => m.t !== null && m.t >= start && m.t <= end).map((m) => html`<i class="track-mark" style=${`left:${pct(m.t)}`} />`)}</div>
    <input type="range" id="seek" min="0" max=${dur} step="0.1" value=${player.t.value - start} aria-label="再生の位置" aria-valuetext=${clock(player.t.value - start)} onInput=${(e) => { const v = start + Number(e.currentTarget.value); if (ab.b !== null && (v < ab.a || v > ab.b)) player.ab.value = { a: null, b: null }; player.seek(v); }} />
    ${stops && ps.map((p, i) => html`<button type="button" class=${`stop${state.value.rows[i] ? " done" : ""}`} style=${`left:${pct((p.a + p.b) / 2)};`} aria-label=${`${i + 1}つ目の部分を聞く`} onClick=${() => { player.playRange(p.a, p.b, i); document.getElementById(`row-${i}`)?.focus({ preventScroll: true }); }}>${i + 1}</button>`)}
    ${stops && ps.slice(0, -1).map((p) => html`<i class="cut" style=${`left:${pct(p.b)}`} />`)}</div>`;
}
// 動画は index.html に1つだけある iframe を、この場所に重ねて見せる。作り直さないので、音は切れない。
function Video() {
  const ref = useRef(null);
  useLayoutEffect(() => { const box = document.getElementById("yt"), put = () => { const r = ref.current?.getBoundingClientRect(); if (r && box) { box.style.cssText = `left:${r.left}px;top:${r.top}px;width:${r.width}px;height:${r.height}px`; box.classList.add("on"); } }; put(); const o = new ResizeObserver(put); o.observe(ref.current); o.observe(document.getElementById("root")); window.addEventListener("resize", put); return () => { o.disconnect(); window.removeEventListener("resize", put); if (box) { box.classList.remove("on"); box.style.cssText = ""; } }; }, []);
  return html`<div class="video"><span ref=${ref} /></div>`;
}
export function Dock({ stops }) {
  const [more, setMore] = useState(false), { start, end } = player.ctx.value, on = player.playing.value, ab = player.ab.value, err = engine.error?.value;
  const setAB = () => { const t = player.t.value; if (ab.a === null) player.ab.value = setA(ab, t); else if (ab.b === null) { const r = setB(ab, t); if (r.error) say(r.error); else { player.ab.value = r; player.seek(r.a); if (!player.playing.value) player.play(); } } else player.ab.value = { a: null, b: null }; };
  return html`<footer class=${`dock${more ? " more" : ""}`} aria-label="プレーヤー">
    ${err ? html`<p class="dock-err" role="alert">${err} <${Link} onClick=${() => engine.retry()}>もう一度読み込む<//> <a href=${`https://www.youtube.com/watch?v=${encodeURIComponent(ep.value.videoId)}&t=${start}s`} target="_blank" rel="noopener">YouTubeで開く</a></p>` : ""}
    ${prefs.value.video && !ui.value.sheet ? html`<${Video} />` : ""}
    <${Track} stops=${stops} />
    <div class="dock-row">
      <span class="time">${clock(player.t.value - start)}<small> / ${clock(end - start)}</small></span>
      <div class="keys">
        <button type="button" class="key" aria-label="はじめに戻る" onClick=${() => player.seek(start)}><${Icon} n="undo" /></button>
        <button type="button" class="key" aria-label="5秒戻る" onClick=${() => player.skip(-5)}><${Icon} n="back" s="24" /><b>5</b></button>
        <button type="button" class=${`key key-play${player.busy.value ? " busy" : ""}`} aria-label=${on ? "止める" : "再生する"} onClick=${player.toggle}><${Icon} n=${on ? "pause" : "play"} s="28" /></button>
        <button type="button" class="key" aria-label="5秒進む" onClick=${() => player.skip(5)}><${Icon} n="fwd" s="24" /><b>5</b></button>
        <button type="button" class="key key-more" aria-label="ほかの操作" aria-expanded=${String(more)} onClick=${() => setMore(!more)}><${Icon} n="more" /></button>
      </div>
      <div class="extras">
        <button type="button" class="chip" onClick=${() => player.setRate(RATES[(RATES.indexOf(player.rate.value) + 1) % 4])} aria-label=${`速さ ${player.rate.value}倍`}>${player.rate.value}×</button>
        <button type="button" class="chip" id="ab" aria-pressed=${String(ab.a !== null)} onClick=${setAB}>${ab.a === null ? "ここから繰り返す" : ab.b === null ? `${clock(ab.a - start)}から → ここまで` : `${clock(ab.a - start)}–${clock(ab.b - start)} 解除`}</button>
        <button type="button" class="chip" aria-pressed=${String(player.loop.value)} onClick=${() => { player.loop.value = !player.loop.value; }}>全体を繰り返す</button>
        <button type="button" class="chip" aria-pressed=${String(prefs.value.video)} onClick=${() => setPref("video", !prefs.value.video)}>動画</button>
      </div>
    </div><p class="dock-status"><${SaveStatus} /><span>分からない所は「？」だけ、音は止まりません</span></p></footer>`;
}
