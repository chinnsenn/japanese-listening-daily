import { html, useState } from "../lib.js";
import { player, ep, parts, day, state, fields, editRow, editWhole, setF, useOther, rel, go, say, cue, voiceMode, mark, prefs, setPref, cur, loggedIn, api, scores, login } from "../store.js";
import { clock, hhmm, writtenState, jaLen } from "../core/text.js";
import { frameHits } from "../core/score.js";
import { Icon, Btn, Link, Zh, Field, SaveNote, Other, Hold, ModeSeg, Mine, spoken, Switch } from "./parts.js";
import { Memo, Marks } from "./listen.js";
export const blobs = new Map(); // この画面を開いている間だけ聞ける、部分ごとの声
export const byMode = (x, voice) => voice ? x : { jp: String(x.jp || "").replace(/言って|話して/g, "書いて"), zh: String(x.zh || "").replace(/说/g, "写") };
export function Tail({ f, r }) {
  const w = writtenState(r.text), x = fields.value[f];
  if (r.mode === "voice" && r.sec) return html`<${SaveNote} f=${f} />`;
  if (w === "romaji") return html`<span class="save warn">ローマ字のままです。</span>`;
  if (w === "short" || w === "open") return html`<span class="save">${w === "open" ? "文の途中です。" : "もう少しです。"}${x?.at && !x.dirty ? `${hhmm(x.at)} 保存` : ""}</span>`;
  return html`<${SaveNote} f=${f} />`;
}
// 1つの部分：聞く・書く・話すがいつも全部ある。
export function PartRow({ p, f, r, ok, active, setActive, onEdit, base, next }) {
  const i = p.i, [own, setOwn] = useState(null), t = player.t.value, now = player.playing.value && t >= p.a && t < p.b, stopped = cue.value?.i === i && !player.playing.value, voice = own ?? voiceMode.value, q = byMode(p, voice);
  const hear = () => (now ? player.pause() : player.playRange(p.a, p.b, i)), blob = blobs.get(`${cur.value?.date}|${f}`);
  return html`<li class=${`row${active ? " active" : ""}${now ? " now" : ""}${ok ? " ok" : ""}`} onPointerDown=${() => setActive(i)}>
    <button type="button" class="gutter" aria-label=${`${i + 1}つ目の部分だけ聞く（${clock(p.a - base)}から${clock(p.b - base)}）`} onClick=${hear}>
      <i style=${`height:${Math.max(0, Math.min(100, (t - p.a) / (p.b - p.a) * 100))}%`} /><b>${ok ? html`<${Icon} n="check" s="16" />` : i + 1}</b><span>${clock(p.a - base)}</span><span>${clock(p.b - base)}</span></button>
    <div class="cell">
      <p class="ask-jp">${q.jp}</p><${Zh}>${q.zh}<//>
      <${Field} id=${f} f=${f} value=${r.text} label=${`${i + 1}つ目`} placeholder=${voice ? "話すと、ここに文字が出ます。直せます。" : "ひらがなでもいいです"} onText=${(text) => onEdit({ text, ...(r.sec && r.mode === "voice" ? {} : { mode: "type" }) })} onFocus=${() => setActive(i)} onNext=${next} />
      <${Other} o=${r.other} onUse=${() => useOther(f)} />
      <div class="tools">
        <${Btn} kind=${stopped || now ? "s on" : "s"} data-hear onClick=${hear}><${Icon} n=${now ? "pause" : "play"} s="16" />${now ? "止める" : "ここを聞く"}<//>
        ${voice ? html`<${Hold} label=${r.sec ? "言い直す" : "押して話す"} onDone=${(x) => { blobs.set(`${cur.value?.date}|${f}`, x.blob); spoken(x, r, onEdit); }} />` : ""}
        ${blob && r.mode === "voice" ? html`<${Mine} src=${blob} sec=${r.sec} />` : ""}
        <${Link} cls="own" onClick=${() => setOwn(!voice)}>${voice ? "書く" : "声で"}<//>
        <span class="tail"><${Tail} f=${f} r=${r} /></span>
      </div></div></li>`;
}
export const Angles = ({ voice }) => { const sp = ep.value.stepPrompts; return html`<ol class="angles">${[...sp.retell, ...(sp.apply?.jp ? [sp.apply] : [])].map((x) => { const q = byMode(x, voice); return html`<li>${q.jp}<${Zh}>${q.zh}<//></li>`; })}</ol>`; };
export function Helps({ text }) {
  const e = ep.value, hits = frameHits(text, e.expressions.map((x) => x.text));
  return html`<details><summary>フレームを見る</summary>${e.expressions.map((x, i) => html`<p class="frame-s">${hits[i] ? html`<span class="ok-line"><${Icon} n="check" s="16" /></span> ` : ""}${x.text}</p>`)}</details>
    ${e.retellText || e.applyText ? html`<details><summary>参考の文を見る（自分で出してから）</summary><p class="print" data-sel>${e.retellText}</p>${e.applyText ? html`<p class="sub">自分のことなら</p><p class="print" data-sel>${e.applyText}</p>` : ""}</details>` : ""}`;
}
function Whole() {
  const d = day.value, e = ep.value, w = d.whole, n = jaLen(w.text), voice = voiceMode.value, [open, setOpen] = useState(false), [up, setUp] = useState(""), rec = cur.value?.recording, blob = blobs.get(`${cur.value?.date}|whole`), verb = voice ? "話" : "書";
  if (!open && !w.text && !w.sec) return html`<li class="row whole shut"><span class="gutter"><b>全</b></span><div class="cell"><${Link} cls="lg" id="open-whole" onClick=${() => setOpen(true)}>全体を、自分の言葉で${voice ? "話す" : "書く"}（できれば）<//></div></li>`;
  const enough = state.value.whole, sc = scores.value.whole;
  const send = async (x) => { if (!loggedIn.value) return; const c = cur.value; setUp("saving"); const r = await api(`/api/recordings/${c.date}?duration=${x.sec}`, { method: "PUT", raw: x.blob, type: x.type, ms: 90000 }); setUp(r.ok ? "" : "failed"); if (r.ok) { c.recording = r.data.recording; cur.value = { ...c }; } else say("録音を保存できませんでした。文字は残っています。", { label: "もう一度", run: () => send(x) }); };
  return html`<li class=${`row whole active${enough ? " ok" : ""}`}><span class="gutter"><b>${enough ? html`<${Icon} n="check" s="16" />` : "全"}</b></span><div class="cell">
    <p class="ask-jp">全体を、自分の言葉で${verb}${voice ? "して" : "いて"}ください。</p><${Angles} voice=${voice} />
    <${Field} id="whole" f="whole" rows="3" value=${w.text} label="全体" placeholder=${voice ? "話すと、ここに文字が出ます。" : "順番が違ってもいいです"} onText=${(text) => editWhole({ text, ...(w.sec && w.mode === "voice" ? {} : { mode: "type" }) })} />
    <${Other} o=${w.other} onUse=${() => useOther("whole")} />
    <div class="tools">${voice ? html`<${Hold} max=${180} label=${w.sec ? "もう一度話す" : "押して話す（3分まで）"} onDone=${(x) => { blobs.set(`${cur.value?.date}|whole`, x.blob); spoken(x, w, editWhole); send(x); }} />` : ""}
      ${blob || rec ? html`<${Mine} src=${blob || `/api/recordings/${cur.value.date}?v=${encodeURIComponent(rec.updatedAt || "")}`} sec=${blob ? w.sec : rec.durationSec} label="自分の録音" />` : ""}
      <${Btn} kind="s" onClick=${() => player.playRange(e.segmentStartSec, e.segmentEndSec)}><${Icon} n="play" s="16" />全体を聞く<//>
      <span class="tail">${up === "saving" ? html`<span class="save">録音を保存しています…</span>` : enough ? html`${sc !== null ? html`<span class="save">${sc}点　</span>` : ""}<${SaveNote} f="whole" />` : html`<span class="save">${voice || w.sec ? "15秒以上話すと、1つ終わります。" : `${n} / 40字`}</span>`}</span></div>
    ${voice && !loggedIn.value ? html`<p class="note">ログインすると、録音も残ります。<${Link} onClick=${login}>ログイン<//></p>` : ""}
    <${Helps} text=${w.text} /></div></li>`;
}
export function Write() {
  const d = day.value, s = state.value, ps = parts.value, e = ep.value, first = s.rows.findIndex((x) => !x), [active, setActive] = useState(first < 0 ? 0 : first), n = s.rows.filter(Boolean).length, v = voiceMode.value;
  const next = (i) => { if (i < ps.length - 1) { document.getElementById(`row-${i + 1}`)?.focus({ preventScroll: true }); setActive(i + 1); player.playRange(ps[i + 1].a, ps[i + 1].b, i + 1); } else player.pause(); };
  const skip = () => { if (!s.gate) { setF("skipped", true); say(`今日は${v ? "話さ" : "書か"}ずに進みます。回数だけ記録します。`, { label: "戻る", run: () => { setF("skipped", false); go({ stage: "write" }); } }); } go({ stage: "check" }); };
  return html`<div class="page write"><header class="head"><${ModeSeg} /><h1>もう一度聞いて、自分の言葉で${v ? "言い" : "書き"}ます。</h1>
      <p class="sub">${ps.length}つに分かれています。聞きながら${v ? "話して" : "書いて"}も、止めてからでもいいです。${prefs.value.cue ? "部分の終わりで、音だけ止まります。" : "音は止まりません。"}</p></header>
    <ol class="rows">${ps.map((p) => html`<${PartRow} key=${p.i} p=${p} f=${`row-${p.i}`} r=${d.rows[p.i]} ok=${s.rows[p.i]} active=${active === p.i} setActive=${setActive} onEdit=${(x) => editRow(p.i, x)} base=${e.segmentStartSec} next=${() => next(p.i)} />`)}<${Whole} /></ol>
    <div class="side-memo"><div class="memo-h"><h2>聞こえなかった所</h2><button type="button" class="btn btn-s" data-mark onClick=${() => mark()}>？ 今の所</button></div><${Memo} /><${Marks} />
      <${Switch} on=${prefs.value.cue} onChange=${(x) => setPref("cue", x)}>部分の終わりで、音を止める<//></div>
    <div class="foot">${s.gate && !d.skipped ? html`<p class="ok-line"><${Icon} n="check" />${n === ps.length ? `${n}つとも終わりました。` : `${n || 1}つ終わりました。`}${d.listened ? "今日の分は完了です。" : "①を聞くと、今日は完了です。"}</p>` : ""}
      <${Btn} kind="go" id="to-check" onClick=${skip}>${s.gate ? "答え合わせへ" : `${v ? "話さ" : "書か"}ないで、答え合わせへ`}<//>
      ${s.gate ? html`<${Btn} onClick=${() => go({ stage: "end" })}>今日はここまで<//>` : ""}</div></div>`;
}
