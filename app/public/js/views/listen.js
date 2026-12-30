import { html, useState, useRef, useEffect } from "../lib.js";
import { player, ep, day, setF, mark, editMark, dropMark, rel, go } from "../store.js";
import { clock } from "../core/text.js";
import { Icon, Btn, Link, Zh, Seg } from "./parts.js";
import { openAI } from "./panel.js";
const RATE = [[10, "ほとんど分からない"], [30, "少し"], [50, "半分くらい"], [70, "だいたい"], [90, "ほぼ全部"]];
const rateName = (v) => (RATE.find((r) => r[0] === v) || RATE.reduce((a, r) => Math.abs(r[0] - v) < Math.abs(a[0] - v) ? r : a))[1];
// 書き始めたら止め、残したら続きから。止める前に鳴っていた時だけ戻す。
export function Memo() {
  const [w, setW] = useState(""), was = useRef(false), at = useRef(null), comp = useRef(false);
  const begin = (v) => { if (v && at.current === null) { at.current = player.capture(6); was.current = player.playing.value; player.pause(); } setW(v); };
  const end = (save) => { if (save && w.trim()) mark(w, at.current ?? player.capture(6)); const r = was.current; setW(""); at.current = null; was.current = false; if (r) player.toggle(); };
  return html`<form class="memo" onSubmit=${(e) => { e.preventDefault(); if (!comp.current) end(true); }}>
    <input id="memo" class="mine" value=${w} lang="ja" maxlength="200" autocomplete="off" placeholder="聞こえたまま書く" aria-label="聞こえた言葉を書く" onInput=${(e) => begin(e.currentTarget.value)}
      onCompositionStart=${() => { comp.current = true; }} onCompositionEnd=${() => { comp.current = false; }}
      onKeyDown=${(e) => { if (e.key === "Escape" && !e.isComposing && !comp.current) { e.preventDefault(); e.stopPropagation(); end(false); } }} onBlur=${() => { if (!w.trim() && at.current !== null) end(false); }} />
    ${w && html`<span class="memo-at">${rel(at.current ?? player.capture(6))}</span><${Btn} kind="s" type="submit">残す<//>`}</form>`;
}
function Mark({ m }) {
  const [ed, setEd] = useState(false), ref = useRef(null), comp = useRef(false); useEffect(() => { if (ed) ref.current?.focus(); }, [ed]);
  const keep = () => { const v = ref.current?.value ?? ""; setEd(false); if (v.trim() !== m.word) editMark(m, v); };
  return html`<li>${m.t !== null ? html`<button type="button" class="ts" aria-label=${`${rel(m.t)}から聞く`} onClick=${() => player.playRange(m.t, Math.min(m.t + 8, player.ctx.value.end))}>▶ ${rel(m.t)}</button>` : html`<i />`}
    ${ed ? html`<input ref=${ref} class="mine" lang="ja" maxlength="200" aria-label="言葉を直す" value=${m.word} onBlur=${keep} onCompositionStart=${() => { comp.current = true; }} onCompositionEnd=${() => { comp.current = false; }} onKeyDown=${(e) => { if (comp.current || e.isComposing) return; if (e.key === "Enter") { e.preventDefault(); keep(); } if (e.key === "Escape") { e.stopPropagation(); ref.current.value = m.word; keep(); } }} />`
      : html`<button type="button" class=${m.word ? "mine w" : "q w"} aria-label=${m.word ? `「${m.word}」を直す` : "聞こえた言葉を書く"} onClick=${() => setEd(true)}>${m.word || "？"}</button>`}
    <span class="mark-r">${m.word && html`<button type="button" class="x" aria-label=${`「${m.word}」をAIに聞く`} onClick=${() => openAI(m.word)}>AI</button>`}<button type="button" class="x" aria-label="消す" onClick=${() => dropMark(m)}><${Icon} n="close" s="16" /></button></span></li>`;
}
export const Marks = () => html`<ul class="marks">${day.value.marks.map((m) => html`<${Mark} key=${m.id} m=${m} />`)}</ul>`;
export function Listen() {
  const d = day.value, e = ep.value, len = e.segmentEndSec - e.segmentStartSec, on = player.playing.value, [ran, setRan] = useState(on), mid = player.t.value > e.segmentStartSec + 0.5, began = ran || on, ask = d.listened > 0 && d.rating === null, rate = useRef(null), at = (t) => `${Math.max(0, Math.min(100, (t - e.segmentStartSec) / len * 100))}%`;
  useEffect(() => { if (on) setRan(true); }, [on]);
  useEffect(() => { if (ask) rate.current?.focus({ preventScroll: true }); }, [ask]);
  return html`<div class="page listen">
    <div class="axis" aria-hidden="true"><i class="axis-now" style=${`height:${at(player.t.value)}`} />${d.marks.filter((m) => m.t !== null).map((m) => html`<b style=${`top:${at(m.t)}`}>？</b>`)}<span>0:00</span><span>${clock(len)}</span></div>
    <div class="body">
      ${ask ? html`<section class="rate" ref=${rate} tabindex="-1"><h1>1回目は、どのくらい分かりましたか。</h1><p class="sub">選ぶと、次へ進みます。</p>
        <div class="rates">${RATE.map(([v, l]) => html`<button type="button" onClick=${() => { setF("rating", v); go({ stage: "write" }); }}><i style=${`--v:${v}%`} />${l}</button>`)}</div></section>`
      : html`<h1>${d.listened ? "もう一度聞けます。" : "止めないで、最後まで聞きます。"}</h1>
        <p class="sub">${d.listened ? `1回目は「${rateName(d.rating)}」にしました。` : "全部分からなくても大丈夫です。この3つだけ、耳で探してください。"}</p>`}
      <ol class="cues">${e.focusCards.map((c) => html`<li><h2><mark>${c.title.replace(/[「」]/g, "")}</mark></h2><p>${c.hint}</p><${Zh}>${c.zh}<//></li>`)}</ol>
      ${!ask ? html`<div class="listen-act">
        ${!began && !d.listened ? html`<${Btn} kind="go" id="listen-go" onClick=${() => player.play()}><${Icon} n="play" />${mid ? "続きから聞く" : "聞き始める"}<//>`
          : html`<button type="button" class="ask" data-mark onClick=${() => { mark(); }}><b>？</b>聞こえなかった<small>音は止まりません</small></button>`}
        ${began || d.marks.length || d.listened ? html`<${Memo} />` : ""}
      </div>` : ""}
      <${Marks} />
      ${!d.listened && html`<p class="fix"><${Link} onClick=${() => { player.pause(); setF("listened", 1); }}>もう聞き終わっています<//></p>`}
      ${d.listened && !ask ? html`<div class="foot"><${Btn} kind="go" id="to-write" onClick=${() => go({ stage: "write" })}>② へ進む<//></div>
        <details><summary>記録を直す</summary><div class="set"><p>聞いた回数</p><${Seg} small label="聞いた回数" value=${Math.min(3, d.listened)} options=${[[1, "1回"], [2, "2回"], [3, "3回以上"]]} onPick=${(n) => setF("listened", n)} /></div>
          <div class="set"><p>1回目の分かり方</p><${Link} onClick=${() => setF("rating", null)}>選び直す<//></div><p><${Link} onClick=${() => { setF("listened", 0); setF("rating", null); }}>まだ聞いていないことにする<//></p></details>` : ""}
    </div></div>`;
}
