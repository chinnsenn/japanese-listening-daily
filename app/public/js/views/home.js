import { html } from "../lib.js";
import { ep, day, state, next, go, latest, arrived, loggedIn, parts, voiceMode, cur, posOf, today, reviews, loadReviews, shadows, loadJson, openDate, fields } from "../store.js";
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
  return html`<div class="home">
    <${Cover} date=${e.date} no=${e.issueNo} title=${shortTitle(e.title, e.channel)} channel=${e.channel} len=${clock(e.segmentEndSec - e.segmentStartSec)} size="cover-l">${s.finished && html`<span class="stamp">済</span>`}<//>
    <div class="plan">
      ${lede && html`<p class="lede">${lede}</p>`}
      <ol>${rows.map((r, i) => html`${r.extra && !rows[i - 1].extra ? html`<li class="line"><span>${s.finished ? "ここまで終わりました" : "ここまでで、今日は完了です"}</span></li>` : ""}
        <li class=${`${r.done ? "done" : ""}${r.id === (warm ? "warm" : n.stage) ? " now" : ""}`}><button type="button" onClick=${() => go({ stage: r.id })}>
          <b>${r.done ? html`<${Icon} n="check" s="16" />` : r.free ? "" : i + (rows[0].free ? 0 : 1)}</b><span>${r.name}<small>${r.what}</small></span><em>${r.done ? "" : `約${r.min}分`}</em></button></li>`)}</ol>
      <${Btn} kind="go" id="start" onClick=${start}>${warm ? "始める" : n.label}<//>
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
