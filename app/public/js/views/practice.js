import { html, useState, useEffect } from "../lib.js";
import { go, aloud, latest, loggedIn, reviews, records, loadReviews, loadRecords, openDate, arrived } from "../store.js";
import { fmtDay, shortTitle, weekday } from "../core/text.js";
import { Icon, Btn, Link, Seg, Wait, Sorry, LoginLine } from "./parts.js";
import { Cover } from "./home.js";
const startReview = (r) => openDate(r.date, { stage: "review", tab: "practice", review: { date: r.date, offset: r.offsetDays } });
const name = (r) => shortTitle(r.title, r.channel || "");
export function Practice() {
  useEffect(() => { loadReviews(); loadRecords(); }, []);
  const rv = reviews.value, rc = records.value; if (!rv || !rc) return html`<${Wait} />`;
  if (rc.error) return html`<${Sorry} text=${rc.error} onRetry=${() => { loadReviews(); loadRecords(); }} />`;
  const due = [...rv.due].sort((a, b) => a.overdueDays - b.overdueDays || b.date.localeCompare(a.date)), done = (rv.doneToday || 0) > 0, main = done ? null : due[0], later = done ? due : due.slice(1), typed = (rc.stats?.outputScores || []).filter((x) => x.mode === "type").slice(-3).reverse(), byDate = Object.fromEntries(rc.episodes.map((e) => [e.date, e]));
  const ex = (latest.value?.ep.extraSegments || []).map((x, i) => ({ x, i }));
  const more = later.length || rv.upcoming?.length ? html`<details class="later"><summary>${later.length ? `ほかに${later.length}回分、思い出せます` : "これからの予定"}</summary>${later.length ? html`<p class="sub">急がなくて大丈夫です。1日に1回分ずつで十分です。</p><ul>${later.map((r) => html`<li><button type="button" onClick=${() => startReview(r)}>第${r.issueNo}回　${name(r)}（${r.offsetDays}日後の分）</button></li>`)}</ul>` : ""}${rv.upcoming?.length ? html`<p class="sub">これから：${rv.upcoming.map((u) => `${fmtDay(u.dueDate)} 第${u.issueNo}回`).join("、")}</p>` : ""}</details>` : "";
  return html`<div class="page wide practice">${main ? html`<section class="today-rev"><div><h1>第${main.issueNo}回の文を、思い出します。</h1><p class="sub">「${name(main)}」から${main.expressions.length}つ。約3分です。</p><${Btn} kind="go" id="rev-start" onClick=${() => startReview(main)}>始める<//></div><${Cover} size="cover-s" date=${main.date} no=${main.issueNo} title=${name(main)} channel="" />${more}</section>`
      : done ? html`<section class="today-rev"><div><h1>今日の復習は終わりました。</h1><p class="sub">次の日に、また1回分だけ出します。</p></div>${more}</section>`
      : html`<header class="head"><h1>${loggedIn.value || due.length ? "今日の復習は、ありません。" : "復習は、まだありません。"}</h1><p class="sub">1回終わると、3日後と7日後に、その回の文の形をここで思い出します。待たずに、前の回を使うこともできます。</p>${!loggedIn.value ? html`<${LoginLine}>ログインすると、復習の記録が残ります。<//>` : ""}</header>${more}`}
    ${ex.length ? html`<section class="past"><h2>もう一段</h2><p class="sub">第${latest.value.ep.issueNo}回の話の続きです。</p><ul>${ex.map(({ x, i }) => html`<li><button type="button" onClick=${() => openDate(latest.value.date, { stage: "extra", seg: i })}><i class=${`dot c${weekday(latest.value.date)}`} /><span>${x.label || `続き${i + 1}`}</span><small>約${Math.max(1, Math.round((x.endSec - x.startSec) / 60))}分</small></button></li>`)}</ul></section>` : ""}
    ${typed.length ? html`<section class="voice-later"><h2>声を出せる場所に来たら</h2><p class="sub">書いた日の話を、今度は声で言ってみます。その日の記録は変わりません。</p><div class="foot">${typed.map((t) => byDate[t.date] ? html`<${Btn} onClick=${async () => { if (await openDate(t.date, { stage: "free", free: { kind: "retell" } })) aloud.value = true; }}>第${t.issueNo}回を声で<//>` : "")}</div></section>` : ""}
    <${Past} episodes=${rc.episodes.filter((e) => e.date !== latest.value?.date || !arrived.value)} week=${rc.stats?.freeThisWeek} />
  </div>`;
}
function Past({ episodes, week }) {
  const [how, setHow] = useState("listen"), [all, setAll] = useState(false), list = episodes.filter((e) => how === "listen" || e.status !== "not_started");
  if (!episodes.length) return null;
  return html`<section class="past"><div class="past-h"><h2>前の回を使う</h2><${Seg} small label="練習の種類" value=${how} options=${[["listen", "聞く"], ["retell", "思い出して出す"], ["shadow", "文を真似する"]]} onPick=${setHow} /></div>
    ${week ? html`<p class="sub">この7日で、${week}回練習しました。</p>` : ""}
    ${list.length ? html`<ul>${list.slice(0, all ? 200 : 5).map((e) => html`<li><button type="button" onClick=${() => e.status === "not_started" ? openDate(e.date, { tab: "records", stage: "home", dayPage: e.date }) : openDate(e.date, { stage: "free", free: { kind: how } })}><i class=${`dot c${weekday(e.date)}`} /><span>第${e.issueNo}回　${shortTitle(e.title, e.channel)}</span><small>${e.status === "not_started" ? "まだ聞いていません" : e.status === "done" ? fmtDay(e.date) : "途中です"}</small></button></li>`)}</ul>` : html`<p class="sub">まだ練習した回がありません。</p>`}
    ${!all && list.length > 5 ? html`<${Link} onClick=${() => setAll(true)}>全部見る（${list.length}回）<//>` : ""}</section>`;
}
