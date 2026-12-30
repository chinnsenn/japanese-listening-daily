// 昨日の続きと復習。1枚ずつ、出してから見る。
import { html, useState } from "../lib.js";
import { ui, latest, setF, editCell, fields, go, ep, cur, voiceMode, outbox, today, reviews, loggedIn, askSentence } from "../store.js";
import { GAP, afterCarry } from "../core/carry.js";
import { dictationDiff, normJa } from "../core/text.js";
import { Icon, Btn, Link, Zh, Field, Hold, Clip, Mine, Frame, spoken, Wait } from "./parts.js";
import { Verdict } from "./use.js";
import { blobs } from "./write.js";
const KIND = { mishear: "聞き違えた所", word: "メモした言葉", mark: "聞こえなかった所", grammar: "直した所", typo: "打ち間違い" };
export function Warm() {
  const [list] = useState(latest.value?.cards || []), [i, setI] = useState(0), [v, setV] = useState(""), [open, setOpen] = useState(false), [res, setRes] = useState([]), c = list[i];
  const end = () => { if (cur.value?.date === latest.value?.date) setF("warm", true); go({ stage: "listen" }); };
  if (!c) return html`<div class="page runner"><header class="head"><h1>${list.length ? `${list.length}枚終わりました。` : "昨日の続きは、ありません。"}</h1></header><ul class="res">${res.map((r) => html`<li><b class="print">${r.answer}</b><span>${r.done ? "2回続けて分かったので、終わりです。" : r.ok ? "明日もう一度出して、分かったら終わりです。" : "明日もう一度出します。"}</span></li>`)}</ul><div class="foot"><${Btn} kind="go" id="warm-end" onClick=${end}>① 聞くへ<//></div></div>`;
  const next = (ok) => { outbox.add(`/api/cards/${c.id}`, "POST", { ok, today: today.value }); latest.value = { ...latest.value, cards: latest.value.cards.filter((x) => x.id !== c.id) }; setRes([...res, { ...afterCarry(c, ok), ok }]); setI(i + 1); setV(""); setOpen(false); };
  const hit = normJa(v) && ([c.answer, c.reading].some((x) => x && normJa(x) === normJa(v)) || ([...c.answer].length > 8 && dictationDiff(c.answer, v).pct >= 90)), sentence = !c.front;
  return html`<div class="page runner"><p class="count">昨日の続き ${i + 1} / ${list.length}<span>${KIND[c.kind] || ""}</span></p>
    ${typeof c.t === "number" ? html`<${Clip} videoId=${c.videoId} a=${c.t} b=${c.end || c.t + 8} />` : ""}
    ${sentence ? html`<h1>${open ? html`<span class="print xl">${c.answer}</span>` : "聞こえたとおりに書いてください。"}</h1>` : html`<p class="print xl">${c.front.split(new RegExp(`(${GAP})`)).map((x) => x === GAP ? html`<span class=${`gap${open ? " open" : ""}`}>${open ? c.answer : ""}</span>` : x)}</p>`}
    ${!open ? html`<form onSubmit=${(e) => e.preventDefault()}><${Field} key=${i} auto id="warm-in" value=${v} label=${sentence ? "聞こえた文" : "入る言葉"} placeholder=${sentence ? "ひらがなでもいいです" : "入る言葉を書く（ひらがなでもいいです）"} onText=${setV} onNext=${() => setOpen(true)} /><div class="tools">${voiceMode.value ? html`<${Hold} onDone=${(r) => setV(r.text || v)} />` : ""}<${Btn} kind="go" id="warm-open" onClick=${() => setOpen(true)}>${v.trim() ? "答えを見る" : "分からないので、答えを見る"}<//></div></form>`
    : html`<div class="answer">${v.trim() && html`<p class="mine big">${v}${hit ? html` <span class="ok-line"><${Icon} n="check" s="18" />合っています</span>` : ""}</p>`}${c.reading ? html`<p><b>${c.reading}</b></p>` : ""}${!sentence && c.full && normJa(c.full) !== normJa(c.front.replace(GAP, c.answer)) ? html`<p class="print s">${c.full}</p>` : ""}<${Zh}>${c.zh}<//>${c.mine && html`<p class="sub">前は「<s>${c.mine}</s>」と書きました。</p>`}</div>
      <div class="foot two"><${Btn} id="warm-no" onClick=${() => next(false)}>まだあやしい<//><${Btn} kind="go" id="warm-ok" onClick=${() => next(true)}>もう大丈夫<//></div>`}
    <div class="foot quiet"><${Link} id="warm-skip" onClick=${end}>今日はとばして、①へ<//></div></div>`;
}
export function Review() {
  const { date, offset } = ui.value.review; return html`<${Run} key=${`${date}${offset}`} date=${date} offset=${offset} />`;
}
function Run({ date, offset }) {
  const e = ep.value, n = e.expressions.length, name = (k) => `rev-${offset}-${k}`, got = (k) => ({ text: "", mode: "type", sec: 0, ...(fields.value[name(k)]?.v || {}) }), [i, setI] = useState(() => { const k = e.expressions.findIndex((_, k) => !fields.value[name(k)]?.v?.self); return k < 0 ? 0 : k; }), [open, setOpen] = useState(false), [busy, setBusy] = useState(false), [res, setRes] = useState(null);
  if (e.date !== date) return html`<${Wait} />`;
  const back = () => go({ tab: "practice", stage: "home" }), x = e.expressions[i], u = got(i), f = name(i), voice = voiceMode.value;
  if (!x) {
    const bad = e.expressions.filter((_, k) => got(k).self && got(k).self !== "ok").length, words = cur.value?.words || [], rec = cur.value?.recording;
    return html`<div class="page runner"><header class="head"><h1>第${e.issueNo}回の復習が終わりました。</h1><p class="sub">${bad ? `すぐ出なかった文が${bad}つありました。` : "全部、すぐ出ました。"}${offset === 3 ? "次は4日後に、もう一度出します。" : "この回の復習は、これで終わりです。"}</p></header>
      ${words.length ? html`<h2>この回で聞き取れなかった言葉</h2><ul class="res">${words.map((w) => html`<li><b class="mine">${w.heardText}</b><span lang="zh">${[w.reading, w.meaning].filter(Boolean).join("：") || ""}</span></li>`)}</ul>` : ""}
      ${rec ? html`<h2>あの日の自分の声</h2><p><${Mine} src=${`/api/recordings/${date}`} sec=${rec.durationSec} label="聞いてみる" /></p>` : ""}
      <div class="foot"><${Btn} kind="go" id="rev-end" onClick=${back}>練習に戻る<//></div></div>`;
  }
  const sp = e.stepPrompts, fq = sp.frameQuestions[i], task = String(sp.frameTasks[i] || "自分のことで、1文作ってください。").replace(/^「.*?」で、/, "").replace(/声に出して言って|言って|話して/g, voice ? "言って" : "書いて"), q = offset === 3 && fq?.jp ? fq.jp : task;
  const next = (self) => {
    editCell(f, { self }); setOpen(false); setRes(null); const last = i === n - 1; setI(i + 1); document.querySelector(".scroll")?.scrollTo(0, 0);
    if (!last) return; const sentences = e.expressions.map((_, k) => got(k).text);
    if (loggedIn.value) { outbox.add(`/api/reviews/${date}/${offset}/complete`, "POST", { today: today.value, sentences }); if (reviews.value) reviews.value = { ...reviews.value, doneToday: (reviews.value.doneToday || 0) + 1, due: reviews.value.due.filter((d) => !(d.date === date && d.offsetDays === offset)) }; }
  };
  const ask = async () => { setBusy(true); setRes(await askSentence({ kind: "review", text: u.text, task: q, frameText: x.text, mode: u.mode === "voice" ? "voice" : "type", date })); setBusy(false); };
  return html`<div class="page runner"><p class="count">第${e.issueNo}回の復習 ${i + 1} / ${n}<span>${offset}日後</span></p><h1>${q}</h1>${offset === 3 && fq?.zh ? html`<${Zh}>${fq.zh}<//>` : ""}<${Frame} text=${x.text} />
    ${!open ? html`<${Field} key=${i} auto id="rev-in" f=${f} rows="2" value=${u.text} label="自分の文" placeholder="この形で答えてください" onText=${(text) => editCell(f, { text, mode: "type" })} onNext=${() => setOpen(true)} /><div class="tools">${voice ? html`<${Hold} onDone=${(r) => { blobs.set(`${date}|${f}`, r.blob); spoken(r, u, (p) => editCell(f, p)); }} />` : ""}<${Btn} kind="go" id="rev-open" onClick=${() => setOpen(true)}>原文を見る<//></div>`
    : html`${u.text ? html`<p class="mine big">${u.text}</p><div class="tools"><${Btn} kind="s" disabled=${busy} onClick=${ask}>${busy ? "見ています…" : "AIに見てもらう"}<//></div>${res ? html`<${Verdict} r=${res} />` : ""}` : ""}
      ${typeof x.originalT === "number" ? html`<${Clip} videoId=${e.videoId} a=${x.originalT} b=${Math.min(x.originalNext || x.originalT + 9, x.originalT + 20)} label="原音を聞く" />` : ""}<p class="print" data-sel>${x.original}</p><${Zh}>${x.meaning}<//>${(x.examples || []).slice(0, 2).map((y) => html`<p class="s" data-sel>${y}</p>`)}
      <div class="foot three">${[["ng", "出なかった"], ["mid", "時間がかかった"], ["ok", "すぐ出た"]].map(([r, l]) => html`<${Btn} kind=${r === "ok" ? "go" : "plain"} onClick=${() => next(r)}>${l}<//>`)}</div>`}
    <div class="foot quiet"><${Link} onClick=${back}>あとで続ける<//></div></div>`;
}
