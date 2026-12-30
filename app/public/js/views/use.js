import { html, useState, useEffect, useRef } from "../lib.js";
import { player, ep, shadows, day, state, editUse, useOther, go, say, voiceMode, askSentence, loggedIn, cur, api } from "../store.js";
import { dictationDiff } from "../core/text.js";
import { playAudio } from "../recorder.js";
import { Icon, Btn, Link, Zh, Field, SaveNote, Other, Hold, Seg, ModeSeg, RateSeg, Mine, Frame, spoken } from "./parts.js";
import { blobs, Tail } from "./write.js";
const SELF = { voice: [["ok", "言えた"], ["mid", "つまった"], ["ng", "言えなかった"]], type: [["ok", "聞こえた"], ["mid", "少し迷った"], ["ng", "聞こえなかった"]] };
const Self = ({ kind, value, onPick }) => html`<div class="self"><p>どうでしたか。</p><div>${SELF[kind].map(([v, l]) => html`<button type="button" class="pick" aria-pressed=${String(value === v)} onClick=${() => onPick(v)}>${l}</button>`)}</div></div>`;
// 真似する（声）と書き取り（書く）。edit に渡す先を変えれば、自由練習でも同じ形で使える。
export function LineCard({ s, u, f, edit, done, keep = true }) {
  const voice = voiceMode.value, diff = u.shown ? dictationDiff(s.text, u.text) : null, end = Math.min(s.next || s.t + 9, s.t + 28), blob = blobs.get(`${cur.value?.date}|${f}`), [cmp, setCmp] = useState(0), timer = useRef(null);
  const listen = () => player.playRange(s.t, end), date = cur.value?.date;
  const [saved, setSaved] = useState(null); useEffect(() => { if (!voice || !loggedIn.value || blob) return; let on = true; api(`/api/recordings/${date}/shadow`).then((r) => { if (on && r.ok) setSaved(r.data.recordings.find((x) => Math.abs(x.a - Math.round(s.t)) < 1) || null); }); return () => { on = false; }; }, [voice, date, f]);
  const src = blob || (saved ? `/api/recordings/${date}/shadow/${saved.a}?v=${encodeURIComponent(saved.updatedAt || "")}` : null);
  const both = () => { setCmp(1); player.playRange(s.t, end, null, () => { setCmp(2); playAudio(src, { onEnd: () => setCmp(0), onError: () => say("録音を聞けませんでした。") }); }); };
  useEffect(() => () => clearTimeout(timer.current), []);
  const onVoice = async (x) => {
    blobs.set(`${date}|${f}`, x.blob); edit({ rec: (u.rec || 0) + 1, sec: x.sec, mode: "voice" });
    if (!keep || !loggedIn.value) return; const r = await api(`/api/recordings/${date}/shadow/${Math.round(s.t)}?b=${end}&duration=${x.sec}`, { method: "PUT", raw: x.blob, type: x.type, ms: 60000 }); if (!r.ok) say("録音を保存できませんでした。この画面では聞けます。");
  };
  if (voice) return html`<div class="card"><p class="count">真似する</p><p class="print xl" data-sel data-t=${s.t}>${s.text}</p>${s.note ? html`<p class="sub">${s.note}</p>` : ""}
    <div class="trio"><${Btn} onClick=${listen}><${Icon} n="play" s="18" />原音を聞く<//><${Hold} big max=${30} label=${src ? "もう一度録る" : "押して、真似して言う"} onDone=${onVoice} />
      <${Btn} id="ab-play" disabled=${!src} onClick=${both}>${cmp === 1 ? "原音…" : cmp === 2 ? "自分の声…" : "原音 → 自分"}<//>${src ? html`<${Mine} src=${src} sec=${blob ? u.sec : saved?.durationSec} />` : ""}</div>
    <div class="slow"><span>速さ</span><${RateSeg} /></div>
    ${src || u.rec ? html`<${Self} kind="voice" value=${u.self} onPick=${(v) => { edit({ self: v, done: true, mode: "voice" }); done(); }} />` : ""}</div>`;
  return html`<div class="card"><p class="count">書き取り</p><h1>聞こえたとおりに書いてください。</h1>
    <div class="trio"><${Btn} id="dict-hear" onClick=${listen}><${Icon} n="play" s="18" />聞く<//><${RateSeg} /></div>
    ${!u.shown ? html`<${Field} id=${f} f=${f} rows="2" value=${u.text} label="書き取り" placeholder="ひらがなでもいいです" onText=${(text) => edit({ text, mode: "type" })} onNext=${() => u.text.trim() && edit({ shown: true })} />
        <${Other} o=${u.other} onUse=${() => useOther(f)} />
        <div class="tools"><${Btn} kind="go" id="dict-check" disabled=${!u.text.trim()} onClick=${() => { player.pause(); edit({ shown: true, mode: "type" }); }}>答えを見る<//><span class="tail"><${SaveNote} f=${f} /></span></div>`
      : html`<p class="mine big">${u.text}</p><p class="print xl diff" data-sel data-t=${s.t}>${diff.marks.map(([c, ok]) => ok ? c : html`<u>${c}</u>`)}</p>
        <p class="sub">${diff.pct === 100 ? "全部聞き取れました。" : `${diff.pct}%書けました。赤い所が、聞こえなかった所か、書き方が違う所です。`}</p>
        <${Self} kind="type" value=${u.self} onPick=${(v) => { edit({ self: v, done: true, mode: "type" }); done(); }} /><${Link} onClick=${() => edit({ shown: false })}>もう一度書く<//>`}</div>`;
}
const clean = (t, voice) => { const x = String(t || "声に出して言ってください。○○を自分のことに変えてください。簡単な言葉で大丈夫です。").replace(/^「.*?」で、/, ""); return voice ? x : x.replace(/声に出して言って/g, "書いて").replace(/言って|話して/g, "書いて"); };
export function Verdict({ r }) { return html`<div class=${`verdict ${r.ok ? "ok" : "ng"}`}>${r.used !== undefined && !r.ok && !r.used ? html`<p>この形は、まだ使えていません。</p>` : ""}<${Zh}>${r.zh}<//>${(r.errs || []).map((f) => html`<p><s>${f.wrong}</s><b class="red">${f.right}</b></p><${Zh}>${f.zh}<//>`)}${r.corrected && r.errs?.length ? html`<p class="print s" data-sel>${r.corrected}</p>` : ""}</div>`; }
function FrameCard({ u, done }) {
  const e = ep.value, x = e.expressions[u.i], q = e.stepPrompts.frameQuestions[u.i], f = `use-${u.key}`, voice = voiceMode.value, [own, setOwn] = useState(u.own || !q?.jp), [busy, setBusy] = useState(false), r = u.res, edit = (p) => editUse(u.key, p);
  const task = own || !q?.jp ? clean(e.stepPrompts.frameTasks[u.i], voice) : q.jp;
  const ask = async () => { const text = day.value.use.find((y) => y.key === u.key).text; edit({ own, done: true }); setBusy(true); const res = await askSentence({ kind: own ? "frame" : "answer", text, task, frameText: x.text, mode: u.mode === "voice" ? "voice" : "type" }); setBusy(false); if (res) edit({ res, done: true, own }); };
  return html`<div class="card"><p class="count">自分のことに使う</p>
    <${Frame} text=${x.text} /><${Zh}>${x.meaning}<//>
    <div class="qa">${q?.jp ? html`<${Seg} small label="出し方" value=${own} options=${[[false, "質問に答える"], [true, "自由に作る"]]} onPick=${setOwn} />` : ""}<h1>${task}</h1>${!own && q?.zh ? html`<${Zh}>${q.zh}<//>` : ""}</div>
    <${Field} id=${f} f=${f} rows="2" value=${u.text} label="自分の文" placeholder=${voice ? "話すと、ここに文字が出ます。" : "この形を使って書いてください"} onText=${(text) => edit({ text, res: null, own, ...(u.sec && u.mode === "voice" ? {} : { mode: "type" }) })} onNext=${ask} />
    <${Other} o=${u.other} onUse=${() => useOther(f)} />
    <div class="tools">${voice && html`<${Hold} label="押して話す" onDone=${(y) => { blobs.set(`${cur.value?.date}|${f}`, y.blob); spoken(y, u, (p) => edit({ ...p, res: null, own })); }} />`}<${Btn} kind=${r ? "plain" : "go"} id="frame-check" disabled=${busy || !u.text.trim()} onClick=${ask}>${busy ? "見ています…" : r ? "もう一度見てもらう" : "AIに見てもらう"}<//><span class="tail"><${Tail} f=${f} r=${u} /></span></div>
    ${r ? html`<${Verdict} r=${r} />` : ""}
    <details><summary>原文と例文</summary>${typeof x.originalT === "number" ? html`<p><${Btn} kind="s" onClick=${() => player.playRange(x.originalT, Math.min(x.originalNext || x.originalT + 9, x.originalT + 20))}><${Icon} n="play" s="16" />原音を聞く<//></p>` : ""}<p class="print s" data-sel>${x.original}</p>${(x.examples || []).map((y) => html`<p class="s" data-sel>${y}</p>`)}</details>
    ${u.text.trim() && (u.done || r) ? html`<${Btn} kind="go" id="use-next" onClick=${() => { if (!u.done) edit({ done: true, own }); done(); }}>次へ<//>` : u.text.trim() && !busy ? html`<${Link} onClick=${() => { edit({ done: true, own }); done(); }}>AIに見てもらわずに、次へ<//>` : ""}</div>`;
}
export function Use() {
  const d = day.value, list = d.use, first = list.findIndex((u) => !u.done), [k, setK] = useState(first < 0 ? 0 : first), u = list[Math.min(k, list.length - 1)];
  useEffect(() => { player.pause(); }, [k]);
  if (!u) return html`<div class="page use"><h1>この回には、使う文がありません。</h1><div class="foot"><${Btn} kind="go" onClick=${() => go({ stage: "end" })}>今日のまとめへ<//></div></div>`;
  const next = () => { if (k < list.length - 1) { setK(k + 1); document.querySelector(".scroll")?.scrollTo(0, 0); } else go({ stage: "end" }); };
  return html`<div class="page use"><div class="use-h"><ol class="dots">${list.map((x, i) => html`<li><button type="button" class=${`${x.done ? "done" : ""}${i === k ? " on" : ""}`} aria-label=${`${i + 1}枚目${x.done ? "（終わり）" : ""}`} aria-current=${i === k ? "step" : null} onClick=${() => setK(i)}>${x.done ? html`<${Icon} n="check" s="14" />` : i + 1}</button></li>`)}</ol><${ModeSeg} /></div>
    ${u.kind === "line" ? html`<${LineCard} key=${u.key} s=${shadows.value[u.i]} u=${u} f=${`use-${u.key}`} edit=${(p) => editUse(u.key, p)} done=${next} />` : html`<${FrameCard} key=${u.key} u=${u} done=${next} />`}
    <div class="foot quiet">${!u.done && html`<${Link} onClick=${next}>${k === list.length - 1 ? "とばして終わる" : "これはとばす"}<//>`}<${Link} onClick=${() => go({ stage: "end" })}>今日はここまで<//></div></div>`;
}
