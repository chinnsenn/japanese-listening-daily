// 原文の構造：一文ずつ、骨組み（主語 → 述語）から見る。
// 解析は原文の文を含むので、③を開いた後だけ、站長本人にだけ出る。
import { html } from "../lib.js";
import { ep, day, go } from "../store.js";
import { Btn, Zh } from "./parts.js";
const ROLE = { subj: "主語", obj: "対象", pred: "述語", mod: "修飾", conn: "つなぎ" };
export function Parse() {
  const d = day.value, list = ep.value.sentenceParse || [];
  if (!d.opened) return html`<div class="page parse"><header class="head">
    <p class="count">原文の構造</p><h1>答え合わせのあとで開きます。</h1>
    <p class="sub">先に見ると、聞く練習になりません。③で自分の文と原文を並べてから、ここで骨組みを見てください。</p></header>
    <div class="foot"><${Btn} kind="go" onClick=${() => go({ stage: "check" })}>③ 答え合わせへ<//></div></div>`;
  return html`<div class="page parse"><header class="head">
    <p class="count">原文の構造</p><h1>一文ずつ、骨組みを見る。</h1>
    <p class="sub">だれが・何を・どうする、だけ先に掴みます。修飾はあとから足してください。</p>
    <div class="parse-legend">${Object.entries(ROLE).map(([k, v]) => html`<span><span class=${`chunk c-${k}`}>${v}</span></span>`)}</div></header>
    ${list.length ? html`<div class="parse-list">${list.map((x, i) => html`<details open=${i === 0 || null}>
      <summary><span class="parse-no">${String(i + 1).padStart(2, "0")}</span>
        <span class="parse-sent">${x.chunks.map((c) => html`<span class=${`chunk c-${c.role}`}>${c.text}</span>`)}</span></summary>
      <div class="parse-body">
        ${x.skeleton && html`<p class="parse-skel"><b>${x.skeleton}</b><small>骨組み</small></p>`}
        ${x.mods?.length ? html`<ul class="parse-mods">${x.mods.map((m) => html`<li>${m}</li>`)}</ul>` : ""}
        <dl class="parse-kv">
          ${x.pattern && html`<dt>文型</dt><dd class="print s">${x.pattern}</dd>`}
          ${x.cue && html`<dt>聞く合図</dt><dd>${x.cue}</dd>`}
          ${x.zh && html`<dt>中文</dt><dd lang="zh">${x.zh}</dd>`}
        </dl>
      </div></details>`)}</div>`
    : html`<p class="sub">この期はまだありません。</p>`}
    <div class="foot"><${Btn} onClick=${() => go({ stage: "check" })}>③ 答え合わせへ戻る<//>
    <${Btn} kind="go" id="parse-to-use" onClick=${() => go({ stage: "use" })}>④ 使うへ<//></div></div>`;
}
