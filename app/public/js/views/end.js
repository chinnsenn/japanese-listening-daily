import { html, useState, useEffect } from "../lib.js";
import { player, ep, day, state, fields, setF, editCell, go, scores, tomorrow, ui, voiceMode, records, loadRecords, loggedIn, parts, outbox, today, freeHeard, shadows, openDate, latest, arrived, login } from "../store.js";
import { splitParts } from "../core/play.js";
import { rowDone, wholeDone, textOf } from "../core/day.js";
import { addDays, fmtDay, shortTitle, clock } from "../core/text.js";
import { Icon, Btn, Link, Zh, Field, SaveNote, Hold, ModeSeg, Mine, Seg, spoken, saveText } from "./parts.js";
import { PartRow, Angles, Helps, blobs } from "./write.js";
import { LineCard } from "./use.js";
const cell = (v) => ({ text: "", mode: "type", sec: 0, ...(v && typeof v === "object" ? v : {}) });
const Score = ({ name, v, prev, why }) => { const C = 2 * Math.PI * 34; return html`<div class="score">
  <svg class="ring" viewBox="0 0 84 84" role="img" aria-label=${`${name} ${v ?? "まだ"}点`}><circle cx="42" cy="42" r="34" class="ring-bg" /><circle cx="42" cy="42" r="34" class="ring-fg" stroke-dasharray=${C} stroke-dashoffset=${C * (1 - (v || 0) / 100)} /></svg>
  <div><p>${name}</p><b>${v ?? "—"}<small>${v === null ? "" : "点"}</small></b><span>${v === null ? why : prev === null || prev === undefined ? "" : v === prev ? "前回と同じ" : `前回は${prev}点`}</span></div></div>`; };
export function End() {
  const e = ep.value, d = day.value, s = state.value, sc = scores.value, t = tomorrow.value, st = records.value?.stats, prev = (l) => (l || []).filter((x) => x.date < e.date).at(-1)?.score ?? null;
  useEffect(() => { if (loggedIn.value && !records.value) loadRecords(); }, []);
  const past = e.date !== latest.value?.date, usen = d.use.filter((u) => !u.done).length;
  return html`<div class="page end"><header class="head">${s.finished ? html`<span class="stamp big">済</span>` : ""}<div><h1>${s.finished ? (past ? "この回は終わりです。" : "今日の分は終わりです。") : "ここまで残しました。"}</h1><p class="sub">第${e.issueNo}回　${shortTitle(e.title, e.channel)}</p></div></header>
    <div class="scores"><${Score} name="聞き取り" v=${sc.listen} prev=${prev(st?.listenScores)} why="①の答えで出ます" /><${Score} name="アウトプット" v=${sc.output} prev=${prev(st?.outputScores)} why="書くか話すと出ます" /></div>
    <section class="closure"><h2>閉じているか、確かめます</h2><ul>
      <li class=${s.finished ? "done" : ""}><i>${s.finished ? html`<${Icon} n="check" s="13" />` : ""}</i><span>完了の条件（1回聞く＋1つ出す）${s.finished ? "を満たしました" : "は、まだです"}</span></li>
      <li class=${t.length ? "done" : ""}><i>${t.length ? html`<${Icon} n="check" s="13" />` : ""}</i><span>${t.length ? `直した所${t.length}枚は、明日の最初に出ます（2回できたら卒業）` : "明日もう一度やる言葉は、まだありません"}</span></li>
      <li class="done"><i><${Icon} n="check" s="13" /></i><span>復習は${fmtDay(addDays(e.date, 3))}と${fmtDay(addDays(e.date, 7))}に置いてあります。過ぎても消えません</span></li>
      <li class=${saveText().ok ? "done" : ""}><i>${saveText().ok ? html`<${Icon} n="check" s="13" />` : ""}</i><span>${saveText().t}</span></li>
    </ul></section>
    <details class="how-s"><summary>点の付け方</summary><p class="sub">聞き取りは、1回目の分かり方と問題が半分ずつ。聞き違い1つで5点引きます。アウトプットは、全体の文30、部分の文20、真似・書き取り15、質問の答え15、AIの直し20です。やっていない所は数えません。</p></details>
    <section class="after"><h2>これから</h2><ol>
      <li><b>明日</b><div>${!loggedIn.value ? html`<p>ログインすると、今日の間違いを明日の朝に出します。<${Link} onClick=${login}>ログイン<//></p>` : t.length ? html`<p>始める前に、${t.length}枚だけもう一度。</p><ul>${t.map((c) => html`<li>${[...c.answer].length > 16 ? `${[...c.answer].slice(0, 15).join("")}…` : c.answer}</li>`)}</ul>` : html`<p>もう一度やる言葉はありません。${!d.opened ? html`<${Link} onClick=${() => go({ stage: "check" })}>答え合わせをすると、ここに入ります。<//>` : ""}</p>`}</div></li>
      ${e.expressions.length ? html`<li><b>${fmtDay(addDays(e.date, 3))}</b><div><p>この回の文の形${e.expressions.length}つを、質問で思い出します。</p></div></li><li><b>${fmtDay(addDays(e.date, 7))}</b><div><p>もう一度、同じ形で自分のことを言います。</p></div></li>` : ""}</ol></section>
    ${!d.listened && html`<section class="more-today"><p class="sub">①を1回聞くと、${past ? "この回は" : "今日は"}完了になります。</p><${Btn} onClick=${() => go({ stage: "listen" })}>① 聞く<//></section>`}
    ${(!d.opened || !s.done.use) && html`<section class="more-today"><h2>時間があれば</h2><div class="foot">${!s.gate ? html`<${Btn} onClick=${() => go({ stage: "write" })}>② ${voiceMode.value ? "聞いて話す" : "聞いて書く"}<//>` : ""}${!d.opened ? html`<${Btn} onClick=${() => go({ stage: "check" })}>③ 答え合わせ（約3分）<//>` : ""}${d.opened && !s.done.use ? html`<${Btn} onClick=${() => go({ stage: "use" })}>④ ${s.use ? "使うの続き" : "使う"}（約${Math.max(1, usen)}分）<//>` : ""}</div></section>`}
    ${e.extraSegments.length ? html`<section class="more-today"><h2>もう一段</h2>${e.extraSegments.map((x, i) => html`<p class="sub">${x.label || "同じ話の続きです"}。</p><${Btn} onClick=${() => go({ stage: "extra", seg: i })}><${Icon} n=${fields.value[`ex-${i}`]?.v?.done ? "check" : "play"} s="18" />続きの${Math.max(1, Math.round((x.endSec - x.startSec) / 60))}分を聞く<//>`)}</section>` : ""}
    <section class="memo-day"><h2>ひとこと</h2><${Field} id="note" f="note" value=${d.note} label="ひとこと" placeholder="今日気づいたこと（なくてもいいです）" onText=${(note) => setF("note", note)} /><${SaveNote} f="note" /></section>
    <div class="foot"><${Btn} kind="go" id="end-home" onClick=${() => past ? go({ tab: "records", stage: "home" }) : go({ stage: "home", tab: "today" })}>${past ? "記録に戻る" : "表紙に戻る"}<//><${Link} onClick=${() => go({ tab: "records", stage: "home", dayPage: e.date })}>この日のページを見る<//></div></div>`;
}
export function Extra() {
  const i = ui.value.seg, x = ep.value.extraSegments[i], [active, setActive] = useState(0);
  if (!x) return html`<div class="page"><h1>この回には、続きがありません。</h1></div>`;
  const ps = splitParts(x.startSec, x.endSec, x.retellCheckpoints), head = fields.value[`ex-${i}`]?.v || {}, rows = ps.map((p) => cell(fields.value[`ex-${i}-${p.i}`]?.v)), any = rows.some(rowDone), v = voiceMode.value;
  const next = (k) => { if (k < ps.length - 1) { document.getElementById(`ex-${i}-${k + 1}`)?.focus({ preventScroll: true }); setActive(k + 1); player.playRange(ps[k + 1].a, ps[k + 1].b, k + 1); } };
  return html`<div class="page write"><header class="head"><${ModeSeg} /><p class="count">もう一段</p><h1>${x.label || "続きの話です"}。</h1><p class="sub">1回聞いてから、${ps.length}つに分けて${v ? "話します" : "書きます"}。今日の点には入りません。${head.heard ? `（${head.heard}回聞きました）` : ""}</p></header>
    ${x.focusCards ? html`<ol class="cues">${x.focusCards.map((c) => html`<li><h2><mark>${c.title.replace(/[「」]/g, "")}</mark></h2><p>${c.hint}</p><${Zh}>${c.zh}<//></li>`)}</ol>` : ""}
    <ol class="rows">${ps.map((p) => html`<${PartRow} key=${p.i} p=${p} f=${`ex-${i}-${p.i}`} r=${{ ...rows[p.i], other: fields.value[`ex-${i}-${p.i}`]?.other }} ok=${rowDone(rows[p.i])} active=${active === p.i} setActive=${setActive} onEdit=${(y) => editCell(`ex-${i}-${p.i}`, y)} base=${x.startSec} next=${() => next(p.i)} />`)}</ol>
    <div class="foot"><${Btn} kind="go" id="extra-end" onClick=${() => { if (head.heard || any) setF(`ex-${i}`, { ...head, done: true }); go({ stage: "end" }); }}>終わる<//></div></div>`;
}
// 前の回の自由練習。その日の記録と点は変えない。
const KIND = { listen: "聞く", retell: "思い出して出す", shadow: "文を真似する" };
export function Free() {
  const kind = ui.value.free.kind, e = ep.value, f = `free-${kind}-${today.value.replace(/-/g, "")}`, r = cell(fields.value[f]?.v), [t0] = useState(Date.now()), [k, setK] = useState(0), v = voiceMode.value, [did, setDid] = useState(false), sf = (i) => `${f}x${i}`, at = (i) => cell(fields.value[sf(i)]?.v);
  useEffect(() => { freeHeard.value = 0; }, []);
  const done = kind === "listen" ? freeHeard.value > 0 : kind === "retell" ? wholeDone(r) || rowDone(r) : did;
  const finish = () => { if (done && loggedIn.value) { outbox.add(`/api/free-sessions/${e.date}`, "POST", { mode: kind, durationSec: Math.round((Date.now() - t0) / 1000), inputMode: v ? "voice" : "type" }); records.value = null; } go({ tab: "practice", stage: "home" }); };
  const s = shadows.value[k], blob = blobs.get(`${e.date}|${f}`), before = day.value.whole.text || day.value.rows.map((x) => x.text).filter(Boolean).join("。");
  return html`<div class=${`page ${kind === "shadow" ? "use" : ""}`}><header class="head">${kind !== "listen" ? html`<${ModeSeg} />` : ""}<p class="count">自由練習・${KIND[kind]}</p><h1>第${e.issueNo}回　${shortTitle(e.title, e.channel)}</h1><p class="sub">この練習では、前の記録と点は変わりません。</p></header>
    ${kind === "listen" ? html`<ol class="cues">${e.focusCards.map((c) => html`<li><h2><mark>${c.title.replace(/[「」]/g, "")}</mark></h2><p>${c.hint}</p></li>`)}</ol>${freeHeard.value ? html`<p class="ok-line"><${Icon} n="check" />${freeHeard.value}回聞きました。</p>` : html`<${Btn} kind="go" id="free-go" onClick=${() => player.play()}><${Icon} n="play" />聞き始める<//>`}`
    : kind === "retell" ? html`<${Angles} voice=${v} /><${Field} id="free-retell" f=${f} rows="3" value=${r.text} label="自分の文" placeholder=${v ? "話すと、ここに文字が出ます。" : "覚えていることだけでいいです"} onText=${(text) => editCell(f, { text, mode: "type" })} />
        <div class="tools">${v ? html`<${Hold} max=${180} label=${r.sec ? "もう一度話す" : "押して話す（3分まで）"} onDone=${(x) => { blobs.set(`${e.date}|${f}`, x.blob); spoken(x, r, (p) => editCell(f, p)); }} />` : ""}${blob ? html`<${Mine} src=${blob} sec=${r.sec} />` : ""}<span class="tail"><${SaveNote} f=${f} /></span></div>
        <${Helps} text=${r.text} />${before ? html`<details><summary>あの日の自分の文を見る</summary><p class="mine big">${before}</p></details>` : ""}`
    : s ? html`<ol class="dots free-dots">${shadows.value.map((_, i) => html`<li><button type="button" class=${`${at(i).done ? "done" : ""}${i === k ? " on" : ""}`} aria-label=${`${i + 1}つ目`} onClick=${() => setK(i)}>${i + 1}</button></li>`)}</ol><${LineCard} key=${k} s=${s} keep=${false} f=${sf(k)} u=${{ ...at(k), other: null }} edit=${(p) => { editCell(sf(k), p); if (p.done) setDid(true); }} done=${() => k < shadows.value.length - 1 && setK(k + 1)} />` : html`<p>この回には、真似する文がありません。</p>`}
    <div class="foot"><${Btn} kind=${done ? "go" : "plain"} id="free-end" onClick=${finish}>${done ? "終わる" : "やめる"}<//></div></div>`;
}
