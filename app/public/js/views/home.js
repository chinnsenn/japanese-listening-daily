import { html, useEffect } from "../lib.js";
import { ep, day, state, next, go, latest, arrived, loggedIn, parts, voiceMode, cur, posOf, today, reviews, loadReviews, shadows, loadJson, openDate, fields, tomorrow, records, loadRecords } from "../store.js";
import { shortTitle, fmtDay, weekday, clock, hhmm, addDays } from "../core/text.js";
import { Icon, Btn, Zh, LoginLine } from "./parts.js";
export const Cover = ({ date, no, title, channel, len, size = "", children }) => html`<div class=${`cover c${weekday(date)} ${size}`}>
  <div class="plate"><p class="plate-no">第${no}回<span>${fmtDay(date)}</span></p><p class="plate-title">${title}</p><p class="plate-ch">${channel}${len ? html`<span>${len}</span>` : ""}</p></div>${children}</div>`;
export const About = () => { const e = ep.value; return html`<details class="why"><summary>この回について</summary><p class="full">${e.title}</p><${Zh}>${e.whyText}<//><p><a href=${`https://www.youtube.com/watch?v=${encodeURIComponent(e.videoId)}&t=${e.segmentStartSec}s`} target="_blank" rel="noopener">YouTubeで開く（${e.segmentLabel}）</a></p>${/^https:\/\//.test(e.transcriptUrl || "") ? html`<p><a href=${e.transcriptUrl} target="_blank" rel="noopener">原文のあるページ</a>${e.transcriptLocator ? html` <small class="faint">${e.transcriptLocator}</small>` : ""}</p>` : ""}</details>`; };
const away = (() => { const t = loadJson("jld2-seen", ""), n = t ? Math.round((Date.parse(new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10)) - Date.parse(t)) / 86400e3) : 0; return n; })();
export function Home() {
  if (!arrived.value) return html`<${NoEpisode} />`;
  const e = ep.value, d = day.value, s = state.value, n = next.value, left = loggedIn.value ? (latest.value?.cards || []).length : 0, pos = posOf(e.date), N = parts.value.length, wrote = s.rows.filter(Boolean).length, min = (e.segmentEndSec - e.segmentStartSec) / 60;
  const fresh = !d.listened && !pos && !s.gate, warm = left > 0 && !d.warm && fresh, start = () => go({ stage: warm ? "warm" : n.stage });
  const rows = [
    ...(left && !d.warm ? [{ id: "warm", name: "昨日の続き", what: `聞き取れなかった所を${left}枚だけ`, min: 1, free: true }] : []),
    { id: "listen", name: "聞く", what: "止めないで1回", min: Math.max(1, Math.round(min + 0.3)), done: s.done.listen },
    { id: "write", name: voiceMode.value ? "聞いて話す" : "聞いて書く", what: wrote && !s.done.write ? `${N}つのうち${wrote}つ終わり` : `${N}つに分けて、自分の言葉で`, min: Math.max(3, Math.round(min * 3)), done: s.done.write },
    { id: "check", name: "答え合わせ", what: `問題${e.questions.length}つと、原文`, min: 3, done: s.done.check, extra: true },
    { id: "use", name: "使う", what: `文を${shadows.value.length}つ、自分のことを${d.use.length - shadows.value.length}つ`, min: 5, done: s.done.use, extra: true }];
  const at = Math.max(0, ...Object.values(fields.value).map((f) => f.at || 0));
  const lede = fresh && away >= 3 ? `${away}日ぶりですね。今日の回から始めましょう。聞いていない回は「記録」の棚にあります。`
    : s.finished && n.stage === "end" ? "今日の分は、全部終わっています。" : s.finished ? "今日の分は完了です。続きもできます。" : !fresh ? (at ? `${hhmm(at)} までの続きがあります。` : "途中からの続きがあります。") : "";
  useEffect(() => { if (loggedIn.value && !records.value) loadRecords(); }, []);
  const steps = rows.filter((r) => !r.free), nowId = warm ? "warm" : n.stage;
  const streak = records.value?.stats?.streak?.current;
  const bars = [10, 18, 8, 20, 12, 16, 6, 14, 19, 9, 15, 11];
  return html`<div class="home">
    <${Cover} date=${e.date} no=${e.issueNo} title=${shortTitle(e.title, e.channel)} channel=${e.channel} len=${clock(e.segmentEndSec - e.segmentStartSec)} size="cover-l">${s.finished && html`<span class="stamp">済</span>`}<//>
    <div class="plan">
      ${lede && html`<p class="lede">${lede}</p>`}
      ${left && !d.warm ? html`<section class="warm-card"><div><h2>昨日の続き ${left}枚</h2>
        <p class="sub">聞き取れなかった所だけ。連続2回できたら卒業します。</p>
        <p class="trust-tags"><span>打つたびに自動で保存</span><span>消えるのは、自分で消した時だけ</span><span>2台で書いても、両方残ります</span></p></div>
        <${Btn} onClick=${() => go({ stage: "warm" })}>先にやる<//></section>` : ""}
      <div class="stems">${steps.map((r, i) => html`<button type="button" class=${`stem s${i + 1}${r.done ? " done" : r.id === nowId ? " now" : " todo"}`} onClick=${() => go({ stage: r.id })}>
        <span class="stem-st">${r.done ? "完了" : r.id === nowId ? "いまここ" : r.extra ? "加分" : "未着手"}</span>
        <span class="stem-n">STEP ${i + 1}</span><b>${r.name}</b>
        <span class="stem-wave">${bars.map((h) => html`<i style=${`height:${h}px`} />`)}</span>
        <span class="stem-meta"><span>${r.what}</span><span>約${r.min}分</span></span></button>`)}</div>
      <section class="flow-card"><h2>今日の流れ</h2>
        <ol class="flow">${[...steps.map((r) => [r.name, r.done, r.id === nowId]), ["明日", false, false]].map(([name, done, now], i) => html`${i ? html`<li class="flow-arrow" aria-hidden="true">→</li>` : ""}<li class=${`flow-node${done ? " done" : now ? " now" : ""}`}><i>${done ? html`<${Icon} n="check" s="13" />` : i + 1}</i>${name}</li>`)}</ol>
        <ul class="conds">
          <li class=${d.listened ? "done" : ""}><i>${d.listened ? html`<${Icon} n="check" s="13" />` : ""}</i>1回聞く</li>
          <li class=${s.gate ? "done" : ""}><i>${s.gate ? html`<${Icon} n="check" s="13" />` : ""}</i>1つ書く（全体で40字、話すなら15秒でもいいです）</li>
        </ul>
        <p class="sub">完了の条件は、この2つだけです。残りは加分です。</p></section>
      <${Btn} kind="go" id="start" onClick=${start}>${warm ? "始める" : n.label}<//>
      <section class="tomorrow-card"><div class="grow">
        <p class="tomorrow-eyebrow">明日の回路</p>
        <p class="tomorrow-big">明日 6:00 ・ 第${e.issueNo + 1}回</p>
        <p class="tomorrow-sub">${tomorrow.value.length ? `今日直した所${tomorrow.value.length}枚は、明日の最初に出ます。` : "今日直した所は、明日の最初に出ます。"}3日後（${fmtDay(addDays(e.date, 3))}）と7日後（${fmtDay(addDays(e.date, 7))}）にも復習が置いてあります。</p>
        <div class="ticks">${Array.from({ length: 14 }, (_, i) => html`<i class=${i < Math.min(14, streak || 0) ? "on" : ""} />`)}</div></div>
        ${streak ? html`<div class="tomorrow-streak"><b>${streak}日</b><span>連続</span></div>` : ""}</section>
      ${!loggedIn.value && html`<${LoginLine}>ログインしなくても練習できます。ログインすると、書いたものが残って、ほかの端末でも続けられます。<//>`}
      <${About} />
    </div></div>`;
}
// 今日の回がまだ無い時も、できることを1つ出す。
export function NoEpisode() {
  const l = latest.value, t = today.value, early = new Date(Date.now() + 9 * 3600e3).getUTCHours() < 6, d = day.value, s = state.value, cards = loggedIn.value ? (l?.cards || []).length : 0, due = reviews.value?.due?.length || 0, n = next.value;
  if (!reviews.value) loadReviews();
  const half = l && !s.finished, main = half ? [`第${l.ep.issueNo}回${n.label === "始める" ? "を始める" : "の続きから"}`, () => go({ stage: n.stage })] : cards && !d.warm ? [`昨日の続きを${cards}枚やる`, () => go({ stage: "warm" })] : due ? ["復習を見る", () => go({ tab: "practice" })] : ["前の回を使って練習する", () => go({ tab: "practice" })];
  return html`<div class="home"><div class=${`cover cover-l c${weekday(t)} noep`}><div class="plate"><p class="plate-no">${l ? `第${l.ep.issueNo + 1}回` : ""}<span>${fmtDay(t)}</span></p><p class="plate-title faint">まだ届いていません</p><p class="plate-ch">毎朝6時に届きます</p></div></div>
    <div class="plan wait"><p class="lede">${early ? "今日の回は、朝6時に届きます。" : "今日の回は、まだ届いていません。"}</p><p class="sub">${half ? `待つ間に、前の回「${shortTitle(l.ep.title, l.ep.channel)}」${n.label === "始める" ? "" : "の続き"}ができます。` : "待つ間に、これまでの回で練習できます。"}</p>
    <${Btn} kind="go" id="start" onClick=${main[1]}>${main[0]}<//>${half && cards && !d.warm ? html`<${Btn} onClick=${() => go({ stage: "warm" })}>昨日の続きを${cards}枚やる<//>` : ""}${due && (half || cards) ? html`<${Btn} onClick=${() => go({ tab: "practice" })}>復習を見る<//>` : ""}</div></div>`;
}
