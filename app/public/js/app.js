// 入口。画面の枠（上の帯・まん中・下のプレーヤー）を置いて、場所に合うページを出す。
import { html, render, useRef, effect } from "./lib.js";
import { ep, ui, go, cur, latest, arrived, state, prefs, online, toast, voiceMode, boot, loadLatest, loadError, wire, me, login, today, saveJson, loadJson, player, engine, day, fields, sync } from "./store.js";
import { weekday } from "./core/text.js";
import { Icon, bindKeys, center, Wait, Sorry, Link, SaveStatus } from "./views/parts.js";
import { Home } from "./views/home.js";
import { Listen } from "./views/listen.js";
import { Write } from "./views/write.js";
import { Check } from "./views/check.js";
import { Parse } from "./views/parse.js";
import { Use } from "./views/use.js";
import { End, Extra, Free } from "./views/end.js";
import { Warm, Review } from "./views/cards.js";
import { Practice } from "./views/practice.js";
import { Records } from "./views/records.js";
import { Menu, AiSet, Help, First, AiPanel, Picker, openAI } from "./views/panel.js";
import { Dock } from "./views/dock.js";
const TABS = [["today", "今日"], ["practice", "練習"], ["records", "記録"]], STEP = [["listen", "聞く"], ["write", "書く"], ["check", "答え合わせ"], ["use", "使う"]];
const PAGES = { warm: Warm, listen: Listen, write: Write, check: Check, parse: Parse, use: Use, end: End, extra: Extra, free: Free, review: Review }, SHEETS = { menu: Menu, ai: AiSet, help: Help, first: First }, DOCKED = ["listen", "write", "check", "parse", "use", "extra", "free"];
const Tabs = ({ cls }) => html`<nav class=${cls} aria-label="場所">${TABS.map(([k, l]) => html`<button type="button" aria-current=${ui.value.tab === k ? "page" : null} onClick=${() => go({ tab: k, stage: "home" })}>${l}</button>`)}</nav>`;
function Top() {
  const u = ui.value, s = state.value, inDay = STEP.some(([k]) => k === u.stage), title = { warm: "昨日の続き", review: "復習", extra: "もう一段", free: "自由練習", end: "まとめ", parse: "原文の構造" }[u.stage], past = cur.value && latest.value && cur.value.date !== latest.value.date;
  const back = () => u.stage === "review" || u.stage === "free" ? go({ tab: "practice", stage: "home" }) : past ? go({ tab: "records", stage: "home", dayPage: cur.value.date }) : go({ tab: "today", stage: "home" });
  return html`<header class="top">${u.stage === "home" ? html`<b class="brand">精聴ノート</b><${Tabs} cls="tabs" />`
    : html`<button type="button" class="key back" aria-label="前の画面に戻る" onClick=${back}><${Icon} n="left" s="24" /></button>
      ${inDay ? html`<nav class="steps" aria-label="この回の流れ">${STEP.map(([k, l], i) => html`<button type="button" aria-current=${u.stage === k ? "step" : null} class=${s.done[k] ? "done" : ""} onClick=${() => go({ stage: k })}><b>${s.done[k] ? html`<${Icon} n="check" s="14" />` : i + 1}</b><span>${k === "write" && voiceMode.value ? "話す" : l}</span></button>`)}</nav>` : html`<b class="brand">${title}</b><i class="sp" />`}`}
    <div class="top-r"><${SaveStatus} cls="top-save" /><button type="button" class="top-ai" id="ai-open" onClick=${() => { if (u.ai) ui.value = { ...u, ai: false, quote: "" }; else openAI(); }}>AI<span>に聞く</span></button><button type="button" class="key" id="menu" aria-label="設定" onClick=${() => { ui.value = { ...ui.value, sheet: "menu" }; }}><${Icon} n="menu" s="22" /></button></div></header>`;
}
function Page() {
  const u = ui.value;
  if (!cur.value) return loadError.value ? loadError.value === "none" ? html`<div class="page wide"><header class="head"><h1>まだ、回がありません。</h1><p class="sub">毎朝6時に届きます。</p></header></div>` : html`<${Sorry} text=${loadError.value} onRetry=${boot} />` : html`<${Wait} />`;
  const P = u.stage !== "home" ? PAGES[u.stage] || Home : u.tab === "practice" ? Practice : u.tab === "records" ? Records : Home; return html`<${P} />`;
}
function App() {
  const u = ui.value, root = useRef(null), dock = cur.value && DOCKED.includes(u.stage), S = SHEETS[u.sheet], date = cur.value?.date, tint = u.stage === "home" && !u.dayPage ? arrived.value && latest.value?.date : date;
  return html`<div class=${`app c${weekday(tint || today.value)}${u.ai ? " with-ai" : ""} st-${u.stage}`} ref=${root}><${Top} />
    ${!online.value ? html`<p class="banner" role="status">ネットにつながっていません。書いたものは、この端末に残しています。</p>` : me.value.expired ? html`<p class="banner" role="status">ログインが切れました。書いたものは、この端末に残しています。<${Link} onClick=${login}>ログインし直す<//></p>` : ""}
    <main class="scroll" key=${`${u.stage}|${u.tab}|${date}|${u.dayPage || ""}|${u.seg}|${u.free?.kind || ""}|${u.review?.offset || ""}`}><${Page} /></main>
    ${dock ? html`<${Dock} stops=${u.stage === "write"} />` : u.stage === "home" ? html`<${Tabs} cls="btabs" />` : html`<i />`}
    ${u.ai && html`<${AiPanel} key=${u.quote || "x"} />`}${S && html`<${S} />`}<${Picker} root=${root} />
    <div class="toasts" role="status">${toast.value && html`<div class="toast"><span>${toast.value.text}</span>${toast.value.action && html`<button type="button" onClick=${() => { const a = toast.value.action; toast.value = null; a.run(); }}>${toast.value.action.label}</button>`}</div>`}</div></div>`;
}
effect(() => { const r = document.documentElement, t = prefs.value.theme; if (t === "dark" || t === "light") r.dataset.theme = t; else delete r.dataset.theme; });
effect(() => { const c = getComputedStyle(document.documentElement).getPropertyValue(`--c${weekday((ui.value.stage === "home" && !ui.value.dayPage ? arrived.value && latest.value : cur.value)?.date || today.value)}`).trim(); if (c) document.querySelector('meta[name="theme-color"]')?.setAttribute("content", c); });
// キーボードが出ると見える高さが変わる。枠をその高さに合わせ、書いている行を真ん中に戻す。
const fit = () => document.documentElement.style.setProperty("--vh", `${Math.round(window.visualViewport?.height || window.innerHeight)}px`), refit = () => { fit(); window.scrollTo(0, 0); const e = document.activeElement; if (e?.matches?.(".rows .field")) center(e); };
window.visualViewport?.addEventListener("resize", refit); window.addEventListener("resize", fit); fit();
bindKeys(); wire();
document.getElementById("root").replaceChildren(); render(html`<${App} />`, document.getElementById("root"));
try { const b = sessionStorage.getItem("jld-back"); if (b) { sessionStorage.removeItem("jld-back"); history.replaceState(null, "", b); } } catch { /* 戻る場所を覚えていないだけ */ }
await boot();
if (loadJson("jld-onboarded-v2", 0) !== 1 && cur.value) ui.value = { ...ui.value, sheet: "first" };
saveJson("jld2-seen", today.value);
if (window.__test) window.__jl = { player, engine, day, ui, state, fields, sync, ep, cur, prefs };
