import { html, useState, useEffect, useRef } from "../lib.js";
import { player, ep, parts, lines, shadows, day, setF, rel, go, runCheck, checking, dropFix, cands, tomorrow, toggleCarry, voiceMode, online, prefs, setPref, loggedIn, me, cur, login } from "../store.js";
import { markup, clock, normJa } from "../core/text.js";
import { Icon, Btn, Link, Zh, Mine, Switch } from "./parts.js";
import { blobs } from "./write.js";
export const KIND = { mishear: "聞き違い", typo: "打ち間違い", grammar: "文法", missing: "足りない所", word: "メモ", mark: "？" };
// 問題の答えが、原文のどこで言われているか（原文が見られる人だけ）
function whereIs(text) {
  const x = normJa(text); let best = null, n = 6;
  for (const l of ep.value.transcriptLines ? lines.value : []) { const y = normJa(l.text); for (let i = 0; i + n <= x.length; i++) while (i + n <= x.length && y.includes(x.slice(i, i + n))) { best = l; n++; } }
  return best;
}
const until = (l) => { const ls = lines.value, i = ls.indexOf(l); return Math.min(ep.value.segmentEndSec, ls[i + 1]?.t ?? l.t + 9, l.t + 20); };
function Quiz() {
  const d = day.value, qs = ep.value.questions, cur0 = d.answers.findIndex((a) => a === null), right = d.answers.filter((a, i) => a === qs[i].answer).length, [seen, setSeen] = useState(null), at = seen ?? cur0;
  if (!qs.length) return null;
  if (at < 0) {
    const Ans = ({ i }) => { const q = qs[i]; return html`<li class=${d.answers[i] === q.answer ? "hit" : "miss"}><span>${q.question}</span><b>${q.options[q.answer]}</b><${Zh}>${q.explanation}<//></li>`; };
    const ids = qs.map((_, i) => i), miss = ids.filter((i) => d.answers[i] !== qs[i].answer), hit = ids.filter((i) => !miss.includes(i));
    return html`<section class="quiz done"><h1>${qs.length}つのうち、${right}つ合っていました。</h1>${miss.length ? html`<ol class="qdone">${miss.map((i) => html`<${Ans} i=${i} />`)}</ol>` : ""}
      ${hit.length ? html`<details><summary>合っていた答えを見る（${hit.length}）</summary><ol class="qdone">${hit.map((i) => html`<${Ans} i=${i} />`)}</ol></details>` : ""}
      <p><${Link} onClick=${() => { setF("answers", qs.map(() => null)); setSeen(null); }}>問題をもう一度やる<//></p></section>`;
  }
  const q = qs[at], a = d.answers[at], l = whereIs(q.options[q.answer] || "");
  return html`<section class="quiz"><p class="count">問題 ${at + 1} / ${qs.length}</p><h1>${q.question}</h1>
    <div class="opts">${q.options.map((o, i) => html`<button type="button" disabled=${a !== null} class=${a === null ? "" : i === q.answer ? "hit" : i === a ? "miss" : "dim"} onClick=${() => { setF("answers", d.answers.map((x, k) => k === at ? i : x)); setSeen(at); }}>${a !== null && i === q.answer ? html`<${Icon} n="check" s="18" />` : a === i ? html`<${Icon} n="close" s="18" />` : html`<i />`}<span>${o}</span></button>`)}</div>
    ${a !== null && html`<div class="explain"><b>${a === q.answer ? "合っています。" : "ちがいます。"}</b><${Zh}>${q.explanation}<//><${Btn} kind="go" id="q-next" onClick=${() => setSeen(null)}>${cur0 < 0 ? "結果を見る" : "次の問題"}<//></div>`}
    ${a === null && html`<p class="fix"><${Link} onClick=${() => l ? player.playRange(l.t, until(l)) : player.play()}>${l ? "この部分を聞く" : "もう一度聞く"}<//></p>`}</section>`;
}
const Fix = ({ f }) => html`<li class=${`fixrow k-${f.kind}`}><p><span class="tag">${KIND[f.kind]}</span>${f.wrong ? html`<s>${f.wrong}</s><b class="red">${f.right}</b>${f.reading && html`<small>${f.reading}</small>`}` : html`<b class="red">${f.right}</b>`}</p><${Zh}>${f.zh}<//>
  <div class="tools">${typeof f.t === "number" ? html`<${Btn} kind="s" onClick=${() => player.playRange(f.t, f.end || f.t + 8)}><${Icon} n="play" s="16" />${rel(f.t)} を聞く<//>` : ""}<${Link} onClick=${() => dropFix(f)}>これは違うと思う<//></div></li>`;
const Marked = ({ text, fixes }) => html`<p class="mine big">${markup(text, fixes).map((s) => s.fix ? html`<span class="corr"><s>${s.text}</s><i>${s.fix.right}</i></span>` : s.text)}</p>`;
function Line({ l, out }) {
  const d = day.value, ls = lines.value, n = ls.indexOf(l), nextT = out ? l.t + 15 : ls[n + 1]?.t ?? ep.value.segmentEndSec, [show, setShow] = useState(false), ref = useRef(null);
  const marks = out ? [] : d.marks.filter((m) => m.t !== null && m.t + 1 >= l.t && m.t + 1 < nextT), si = out ? -1 : shadows.value.findIndex((s) => normJa(l.text).includes(normJa(s.text)) || (Math.abs(s.t - l.t) < 0.6)), u = si >= 0 ? d.use.find((x) => x.key === `l${si}`) : null, hidden = u && !voiceMode.value && !u.shown && !u.done && !show;
  const t = player.t.value, now = player.playing.value && t >= l.t && t < nextT, words = cur.value?.words || [];
  useEffect(() => { if (now && prefs.value.follow && !document.activeElement?.matches?.("input,textarea")) { const b = ref.current?.getBoundingClientRect(), s = ref.current?.closest(".scroll")?.getBoundingClientRect(); if (b && s && (b.bottom > s.bottom - 20 || b.top < s.top + 20)) ref.current.scrollIntoView({ block: "center", behavior: "smooth" }); } }, [now]);
  return html`<p ref=${ref} class=${`line${now ? " now" : ""}${marks.length ? " marked" : ""}`}><button type="button" class="ts" aria-label=${`${out ? clock(l.t) : rel(l.t)}から聞く`} onClick=${() => out ? player.playRange(l.t, l.t + 15) : now ? player.pause() : player.playRange(l.t, until(l))}>${out ? clock(l.t) : rel(l.t)}</button>
    ${hidden ? html`<span class="hide">この文は、④で書き取ります。<${Link} onClick=${() => setShow(true)}>今見る<//></span>` : html`<span class="print" data-sel data-t=${out ? null : l.t}>${l.text}</span>`}
    ${marks.map((m) => { const w = m.word && words.find((x) => x.heardText === m.word); return html`<em class="qmark">${m.word ? html`？ <span class="mine">${m.word}</span>` : "？ 聞こえなかった所"}${w?.meaning ? html`<span class="zh" lang="zh">${w.reading ? `${w.reading}：` : ""}${w.meaning}${w.difference ? ` ${w.difference}` : ""}</span>` : ""}</em>`; })}</p>`;
}
function Pair({ p }) {
  const r = day.value.rows[p.i], f = `row-${p.i}`, fx = (day.value.check?.fixes || []).filter((x) => x.row === p.i), ls = lines.value.filter((l) => (p.i === 0 || l.t >= p.a - 0.3) && l.t < p.b - 0.3), blob = blobs.get(`${cur.value?.date}|${f}`);
  return html`<li class="pair"><div class="side me"><h3>${p.i + 1}<span>自分の文</span></h3>${r.text ? html`<${Marked} text=${r.text} fixes=${fx} />` : html`<p class="faint">${r.sec ? "声だけ録りました。" : "書いていません。"}<${Link} onClick=${() => go({ stage: "write" })}>今から書く<//></p>`}
      ${blob ? html`<${Mine} src=${blob} sec=${r.sec} />` : ""}${fx.length ? html`<ul class="fixes">${fx.map((x) => html`<${Fix} key=${x.id} f=${x} />`)}</ul>` : ""}</div>
    <div class="side org"><h3><span>原文</span></h3>${ls.length ? ls.map((l) => html`<${Line} key=${l.t} l=${l} />`) : html`<p class="faint">ここの文は、公開していません。</p>`}</div></li>`;
}
export const Tray = ({ title = "明日もう一度" }) => {
  const on = tomorrow.value.map((c) => c.id), list = cands.value, name = (c) => c.front && c.kind !== "word" ? c.answer : c.mine || c.answer;
  return html`<section class="tray"><h2>${title}<small>${on.length} / 3枚</small></h2>
    ${!loggedIn.value ? html`<p class="sub">ログインすると、明日の朝、始める前に出します。<${Link} onClick=${login}>ログイン<//></p>` : list.length ? html`<p class="sub">明日の朝、始める前に出します。押すと、入れたり外したりできます。</p>` : html`<p class="sub">まだありません。原文の言葉を選ぶと、ここに入ります。</p>`}
    ${list.length ? html`<ul>${list.map((c) => html`<li><button type="button" aria-pressed=${String(on.includes(c.id))} onClick=${() => toggleCarry(c.id)}><${Icon} n=${on.includes(c.id) ? "check" : "plus"} s="16" /><span>${[...name(c)].length > 18 ? `${[...name(c)].slice(0, 17).join("")}…` : name(c)}</span><small>${KIND[c.kind]}</small></button></li>`)}</ul>` : ""}</section>`;
};
const Notes = () => {
  const sn = ep.value.studyNotes, n = sn.patterns.length + sn.expressions.length + sn.vocab.length; if (!n) return null;
  return html`<details class="notes"><summary>文型と言葉（${n}）</summary>
    ${sn.patterns.map((x) => html`<div class="note-i"><p><b class="print" data-sel>${x.pattern}</b><small>${[x.level, x.connection].filter(Boolean).join("・")}</small></p><${Zh}>${x.meaning}<//>${(x.examples || []).map((y) => html`<p class="print s" data-sel>${y}</p>`)}</div>`)}
    ${[...sn.expressions.map((x) => ({ ...x, word: x.text })), ...sn.vocab].map((x) => html`<div class="note-i word"><p><b class="print" data-sel>${x.word}</b><small>${[x.reading, x.level].filter(Boolean).join("・")}</small></p><${Zh}>${x.meaning}<//>${x.example ? html`<p class="print s" data-sel>${x.example}</p>` : ""}</div>`)}</details>`;
};
export function Check() {
  const d = day.value, e = ep.value, fx = d.check?.fixes || [], wf = fx.filter((f) => f.row === "w"), wrote = d.rows.some((r) => r.text) || d.whole.text, busy = checking.value === e.date, left = d.answers.filter((a) => a === null).length, owner = Boolean(e.transcriptLines);
  useEffect(() => { if (d.opened && prefs.value.aiAuto && !d.check && wrote && loggedIn.value) runCheck(); }, [d.opened]);
  const outside = owner ? e.transcriptLines.filter((l) => !lines.value.includes(l)) : [], count = (k) => fx.filter((f) => f.kind === k).length, kinds = ["mishear", "typo", "grammar", "missing"].filter(count).map((k) => `${KIND[k]}${count(k)}`).join("、");
  return html`<div class="page check"><${Quiz} />
    ${!d.opened ? html`<div class="gatebox"><${Btn} kind=${left ? "plain" : "go"} id="open-text" onClick=${() => { setF("opened", true); setTimeout(() => document.getElementById("pairs")?.scrollIntoView({ behavior: "smooth", block: "start" }), 60); }}>${left ? "問題をとばして、原文を開く" : "自分の文と、原文を並べる"}<//></div>`
    : html`<section id="pairs"><header class="head"><h1>自分の文と、原文です。</h1><p class="sub">原文の時間を押すと、そこだけ聞けます。分からない言葉は、選ぶと調べられます。${owner ? "" : "ここには、公開している文だけが出ます。"}</p>
        ${wrote && html`<div class="aibar">${d.check ? html`<p><b>${fx.length ? `${fx.length}か所、見てほしい所があります。` : "直す所はありませんでした。"}</b>${kinds ? html`<span class="sub">${kinds}　</span>` : ""}<${Link} disabled=${busy} onClick=${runCheck}>${busy ? "見ています…" : "もう一度見てもらう"}<//></p>`
          : html`<${Btn} kind="go" id="ai-check" disabled=${busy} onClick=${runCheck}>${busy ? "原文と比べています…" : "AIに見てもらう"}<//><p class="sub">${!loggedIn.value ? "ログインすると、AIに見てもらえます。" : online.value ? "聞き違い、打ち間違い、文法を分けて直します。" : "今はネットがありません。原文と自分で比べられます。"}</p>`}</div>`}
        <${Switch} on=${prefs.value.follow} onChange=${(v) => setPref("follow", v)}>聞いている文についていく<//></header>
      <ol class="pairs">${parts.value.map((p) => html`<${Pair} key=${p.i} p=${p} />`)}
        ${d.whole.text && html`<li class="pair"><div class="side me"><h3>全<span>全体の文</span></h3><${Marked} text=${d.whole.text} fixes=${wf} />${wf.length ? html`<ul class="fixes">${wf.map((f) => html`<${Fix} key=${f.id} f=${f} />`)}</ul>` : ""}</div><div class="side org"><h3><span>参考の文</span></h3><p class="print" data-sel>${e.retellText}</p></div></li>`}</ol>
      ${outside.length ? html`<details class="outside"><summary>区間の外の原文も見る（${outside.length}文）</summary>${outside.map((l) => html`<${Line} key=${l.t} l=${l} out />`)}</details>` : ""}
      <${Tray} /><${Notes} />
      <div class="foot"><${Btn} id="to-parse" onClick=${() => go({ stage: "parse" })}>原文の構造を見る<//><${Btn} kind="go" id="to-use" onClick=${() => go({ stage: "use" })}>④ 使うへ<//><${Btn} onClick=${() => go({ stage: "end" })}>今日はここまで<//></div></section>`}
  </div>`;
}
