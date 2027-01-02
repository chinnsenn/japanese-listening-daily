import { html, useState, useEffect } from "../lib.js";
import { go, ui, ep, day, state, scores, cur, latest, today, records, loadRecords, openDate, loggedIn, next, lines, login, rel, posOf } from "../store.js";
import { fmtDay, shortTitle, weekday, clock, markup, addDays } from "../core/text.js";
import { Icon, Btn, Link, Zh, Seg, Mine, Clip, Wait, Sorry } from "./parts.js";
import { Cover, About } from "./home.js";
import { KIND } from "./check.js";
const TYPE = { ...KIND, particle: "助詞", tense: "時制", conjugation: "活用", collocation: "組み合わせ", word_order: "語順", meaning: "意味", other: "そのほか" }, NAME = { done: "終わり", in_progress: "途中", not_started: "まだ" }, CLS = { done: "done", in_progress: "half", not_started: "none" };
const openPage = (date) => openDate(date, { tab: "records", stage: "home", dayPage: date });
// 今日の回は、まだサーバーに届いていない分も入れて見せる
const eps = () => (records.value?.episodes || []).map((e) => cur.value?.date === e.date && (state.value.finished || day.value.listened || state.value.gate) ? { ...e, status: state.value.finished || e.status === "done" ? "done" : "in_progress" } : e).sort((a, b) => a.date.localeCompare(b.date));
function Shelf({ list }) {
  const months = [...new Set(list.map((e) => e.date.slice(0, 7)))], [m, setM] = useState(months.at(-1) || today.value.slice(0, 7)), i = months.indexOf(m), [y, mo] = m.split("-").map(Number), lead = weekday(`${m}-01`), days = new Date(Date.UTC(y, mo, 0)).getUTCDate(), by = Object.fromEntries(list.map((e) => [e.date, e])), [flat, setFlat] = useState(false);
  return html`<div class="shelf-h"><h1>${y}年${mo}月</h1><span><button type="button" class="key" disabled=${i <= 0} aria-label="前の月" onClick=${() => setM(months[i - 1])}><${Icon} n="left" /></button><button type="button" class="key" disabled=${i >= months.length - 1} aria-label="次の月" onClick=${() => setM(months[i + 1])}><${Icon} n="right" /></button></span><${Seg} small label="見え方" value=${flat} options=${[[false, "棚"], [true, "一覧"]]} onPick=${setFlat} /></div>
    ${flat ? html`<ul class="past flat">${list.filter((e) => e.date.startsWith(m)).reverse().map((e) => html`<li><button type="button" onClick=${() => openPage(e.date)}><i class=${`dot c${weekday(e.date)}`} /><span>第${e.issueNo}回　${shortTitle(e.title, e.channel)}</span><small>${fmtDay(e.date)}・${NAME[e.status]}</small></button></li>`)}</ul>`
    : html`<div class="shelf"><div class="wd">${[..."日月火水木金土"].map((w) => html`<span>${w}</span>`)}</div><div class="grid">${Array.from({ length: lead }, () => html`<i />`)}${Array.from({ length: days }, (_, k) => { const n = k + 1, d = `${m}-${String(n).padStart(2, "0")}`, e = by[d]; return e ? html`<button type="button" class=${`book c${weekday(d)} ${CLS[e.status]}`} aria-label=${`${fmtDay(d)} 第${e.issueNo}回 ${shortTitle(e.title, e.channel)}、${NAME[e.status]}`} onClick=${() => openPage(d)}><b>${n}</b>${e.status === "done" ? html`<${Icon} n="check" s="14" />` : ""}</button>` : html`<span class="noday">${n}</span>`; })}</div>
      <p class="legend"><span><i class="book c3 done" />終わり</span><span><i class="book c3 half" />途中</span><span><i class="book c3 none" />まだ</span></p></div>`}`;
}
function Curves({ st }) {
  const [what, setWhat] = useState("score"), get = (l, k = "score") => Object.fromEntries((l || []).map((x) => [x.date, x[k]]));
  const sets = what === "score" ? [["a", "聞く", get(st.listenScores)], ["b", "出す", get(st.outputScores)]] : what === "first" ? [["a", "1回目", get(st.ratings, "pct")]] : [["b", "全体", get(st.retellScores)]];
  const dates = [...new Set(sets.flatMap(([, , m]) => Object.keys(m)))].sort().slice(-20), W = 340, H = 124, x = (i) => 8 + i * (W - 74) / Math.max(1, dates.length - 1), y = (v) => H - 14 - v / 100 * (H - 26);
  const last = sets.map(([c, l, m]) => { const i = dates.findLastIndex((d) => m[d] !== undefined); return i < 0 ? null : { c, l, i, v: m[dates[i]] }; }).filter(Boolean), gap = last.length === 2 && Math.abs(last[0].v - last[1].v) < 12 ? 7 : 0;
  return html`<div class="past-h"><h2>点の動き</h2><${Seg} small label="見るもの" value=${what} options=${[["score", "2つの点"], ["first", "1回目の分かり方"], ["whole", "全体の文"]]} onPick=${setWhat} /></div>${dates.length ? html`<figure class="curves"><svg viewBox=${`0 0 ${W} ${H}`} role="img" aria-label=${last.map((l) => `${l.l} ${l.v}`).join("、")}>${[0, 50, 100].map((v) => html`<line x1="8" x2=${W - 66} y1=${y(v)} y2=${y(v)} class="gridl" />`)}
      ${sets.map(([c, l, m]) => html`<path d=${dates.map((d, i) => [d, i]).filter(([d]) => m[d] !== undefined).map(([d, i], n) => `${n ? "L" : "M"}${x(i).toFixed(1)} ${y(m[d]).toFixed(1)}`).join("")} class=${`ln ${c}`} />${dates.map((d, i) => m[d] !== undefined ? html`<circle cx=${x(i)} cy=${y(m[d])} r="3" class=${`pt ${c}`}><title>${fmtDay(d)} ${l} ${m[d]}</title></circle>` : "")}`)}
      ${last.map((l, k) => html`<text x=${W - 60} y=${y(l.v) + 4 + (k === 0 ? (last[1]?.v > l.v ? gap : -gap) : (l.v > last[0].v ? -gap : gap))} class=${`lb ${l.c}`}>${l.l} ${l.v}</text>`)}</svg>
    <figcaption>${fmtDay(dates[0])}から、記録のある${dates.length}回分。100が一番上です。</figcaption></figure>` : html`<p class="sub">まだ記録がありません。</p>`}`;
}
function Words({ rc }) {
  const [tab, setTab] = useState("card"), [type, setType] = useState(""), t = today.value, cs = rc.corrections?.corrections || [], by = rc.corrections?.byType || {}, epOf = Object.fromEntries(rc.episodes.map((e) => [e.date, e])), cards = rc.cards, words = rc.words, shown = cs.filter((c) => !type || c.type === type);
  return html`<div class="past-h"><h2>言葉と、直した所</h2><${Seg} small label="種類" value=${tab} options=${[["card", `もう一度 ${cards.length}`], ["word", `言葉 ${words.length}`], ["fix", `直した所 ${rc.corrections?.total || 0}`]]} onPick=${setTab} /></div>
    ${tab === "fix" && Object.keys(by).length ? html`<div class="chips">${[["", "全部"], ...Object.entries(by).sort((a, b) => b[1] - a[1]).map(([k, n]) => [k, `${TYPE[k] || k} ${n}`])].map(([k, l]) => html`<button type="button" class="chip" aria-pressed=${String(type === k)} onClick=${() => setType(k)}>${l}</button>`)}</div>` : ""}
    <ul>${tab === "card" ? cards.map((c) => html`<li><div><p><b class="print">${c.answer}</b><small>${c.reading !== c.answer ? c.reading : ""}</small></p><${Zh}>${c.zh}<//><p class="sub">第${c.issueNo}回${c.mine ? html`で「<span class="mine">${c.mine}</span>」と書きました` : ""}</p></div><span class=${`nx${c.done ? " grad" : ""}`}>${c.done ? "覚えました" : c.due <= t ? "今日もう一度" : `次は${fmtDay(c.due)}`}</span></li>`)
      : tab === "word" ? words.map((w) => html`<li><div><p><b class="mine">${w.heardText}</b><small>${w.reading}</small></p>${w.meaning ? html`<${Zh}>${[w.meaning, w.difference].filter(Boolean).join(" ")}<//>${w.example ? html`<p class="s">${w.example}</p>` : ""}` : ""}<p class="sub"><${Link} onClick=${() => openPage(w.date)}>第${epOf[w.date]?.issueNo ?? ""}回（${fmtDay(w.date)}）<//></p></div></li>`)
      : shown.map((c) => html`<li><div><p><s>${c.errorOriginal || c.originalText}</s> <b class="print">${c.correctedText}</b></p><${Zh}>${c.explanation}<//><p class="sub"><${Link} onClick=${() => openPage(c.date)}>第${c.issueNo}回（${fmtDay(c.date)}）<//></p></div><span class="tag">${TYPE[c.type] || c.type}</span></li>`)}</ul>
    ${(tab === "card" ? cards : tab === "word" ? words : shown).length ? "" : html`<p class="sub">${tab === "card" ? "答え合わせで選んだ言葉が、ここに入ります。" : tab === "word" ? "聞こえなかった言葉を書くと、ここに入ります。" : "AIに見てもらった所が、ここに入ります。"}</p>`}`;
}
export function Records() {
  useEffect(() => { loadRecords(); }, []); const rc = records.value;
  if (ui.value.dayPage) return html`<${DayPage} date=${ui.value.dayPage} />`;
  if (!rc) return html`<${Wait} />`; if (rc.error) return html`<${Sorry} text=${rc.error} onRetry=${loadRecords} />`;
  const list = eps(), st = rc.stats, any = list.some((e) => e.status !== "not_started"), n = list.filter((e) => e.status === "done").length, rec = st?.recordings || [], sk = st?.streak;
  return html`<div class="page wide records">
    ${!any ? html`<header class="head"><h1>まだ何もありません。</h1><p class="sub">1回終わるごとに、ノートが1冊ずつ並びます。</p><div class="foot"><${Btn} kind="go" onClick=${() => go({ tab: "today", stage: "home" })}>今日の回へ<//></div></header>` : ""}
    <section class="activity"><div class="past-h"><h2>この2週間</h2><span class="sub">濃い＝終わり ・ 枠＝明日の復習</span></div>
      <div class="grid14">${Array.from({ length: 14 }, (_, i) => { const d = addDays(today.value, i - 12), x = list.find((e) => e.date === d);
        return html`<i class=${x?.status === "done" ? "done" : x?.status === "in_progress" ? "half" : i === 13 ? "next" : ""} title=${`${fmtDay(d)}${x ? ` 第${x.issueNo}回` : ""}`} />`; })}</div></section>
    <section>${sk && any ? html`<div class="nums"><p><b>${sk.current}</b>日続いています</p><p><b>${sk.longest}</b>日がいちばん長い</p><p><b>${sk.totalDays}</b>日練習しました</p><p><b>${n}</b>冊</p>${st.skipCount ? html`<p><b>${st.skipCount}</b>回、出さずに進みました</p>` : ""}</div>` : ""}<${Shelf} list=${list} /></section>
    ${!loggedIn.value ? html`<section><p class="sub">ログインすると、点の動きと、言葉の一覧が見られます。<${Link} onClick=${login}>ログイン<//></p></section>` : html`
    <section><${Curves} st=${st} /></section>
    <section class="words"><${Words} rc=${rc} /></section>
    ${rec.length ? html`<section class="recs"><h2>前の自分の声</h2>${rec.length > 1 ? html`<p class="sub">いちばん前と、いちばん新しい録音です。続けて聞いてみてください。</p>` : ""}<div class="foot">${(rec.length > 1 ? [rec[0], rec.at(-1)] : rec).map((r) => html`<${Mine} key=${r.date} src=${`/api/recordings/${r.date}`} sec=${r.durationSec} label=${`${fmtDay(r.date)} 第${r.issueNo}回`} />`)}</div>${rec.length > 2 ? html`<details><summary>全部の録音（${rec.length}）</summary><div class="foot">${[...rec].reverse().map((r) => html`<${Mine} key=${r.date} src=${`/api/recordings/${r.date}`} sec=${r.durationSec} label=${`${fmtDay(r.date)} 第${r.issueNo}回`} />`)}</div></details>` : ""}</section>` : ""}`}</div>`;
}
function DayPage({ date }) {
  const e = ep.value, d = day.value, s = state.value, list = eps(), i = list.findIndex((x) => x.date === date), rec = cur.value?.recording, sc = scores.value, isToday = date === latest.value?.date, words = d.marks.filter((m) => m.word), explained = cur.value?.words || [];
  if (e.date !== date) return html`<${Wait} />`;
  const wrote = d.rows.some((r) => r.text || r.sec) || d.whole.text, none = !d.listened && !wrote && !d.skipped, fx = d.check?.fixes || [], M = ({ text, row }) => markup(text, fx.filter((f) => f.row === row)).map((x) => x.fix ? html`<span class="corr"><s>${x.text}</s><i>${x.fix.right}</i></span>` : x.text), n = next.value;
  return html`<div class="page wide daypage"><div class="crumb"><${Link} onClick=${() => go({ tab: "records", stage: "home" })}><${Icon} n="left" s="18" />記録に戻る<//><span><button type="button" class="key" disabled=${i <= 0} aria-label="前の回" onClick=${() => openPage(list[i - 1].date)}><${Icon} n="left" /></button><button type="button" class="key" disabled=${i < 0 || i === list.length - 1} aria-label="次の回" onClick=${() => openPage(list[i + 1].date)}><${Icon} n="right" /></button></span></div>
    <div class="dp"><${Cover} date=${e.date} no=${e.issueNo} title=${shortTitle(e.title, e.channel)} channel=${e.channel} size="cover-m" />
      <div>${none ? html`<h1>${isToday ? "今日の回です。" : "まだ聞いていない回です。"}</h1><p class="sub">${isToday ? "" : "今日の分とは別に、いつでも始められます。"}${clock(e.segmentEndSec - e.segmentStartSec)}の話です。</p>`
        : html`<p class="sub">${[sc.listen !== null ? `聞き取り ${sc.listen}点` : "", sc.output !== null ? `アウトプット ${sc.output}点` : "", d.skipped && !wrote ? "この日は、出さずに進みました" : ""].filter(Boolean).join("　")}</p>
          ${wrote ? html`<h1>自分の文</h1><ol class="wrote">${d.rows.map((r, k) => html`<li class="mine">${r.text ? html`<${M} text=${r.text} row=${k} />` : html`<span class="faint">${r.sec ? "声だけ録りました" : "書いていません"}</span>`}</li>`)}</ol>${d.whole.text ? html`<p class="mine big"><${M} text=${d.whole.text} row="w" /></p>` : ""}` : html`<h1>聞くところまで終わっています。</h1><p class="sub">自分の文は、まだありません。</p>`}
          ${rec ? html`<p><${Mine} src=${`/api/recordings/${date}`} sec=${rec.durationSec} label="自分の録音" /></p>` : ""}
          ${words.length ? html`<h2>聞こえなかった言葉</h2><ul class="res">${words.map((m) => { const w = explained.find((x) => x.heardText === m.word); return html`<li><b class="mine">${m.word}</b><span lang="zh">${w?.meaning ? [w.reading, w.meaning].filter(Boolean).join("：") : m.t !== null ? rel(m.t) : ""}</span></li>`; })}</ul>` : ""}
          ${d.note ? html`<h2>ひとこと</h2><p class="mine">${d.note}</p>` : ""}
          ${e.retellText ? html`<h2>参考の文</h2><p class="print" data-sel>${e.retellText}</p>` : ""}
          ${e.transcriptLines ? html`<details><summary>原文（${lines.value.length}文）</summary>${lines.value.map((l) => html`<p class="print s" data-sel data-t=${l.t}>${l.text}</p>`)}</details>` : ""}`}
        <div class="foot"><${Btn} kind=${none || !s.finished ? "go" : "plain"} id="day-go" onClick=${() => go({ tab: "today", stage: none ? "listen" : n.stage === "end" ? "check" : n.stage })}>${none ? "この回を始める" : n.stage === "end" ? "③ 答え合わせを見る" : "続きから"}<//>${!none ? html`<${Btn} onClick=${() => go({ tab: "today", stage: "listen" })}>もう一度聞く<//>` : ""}</div><${About} /></div></div></div>`;
}
