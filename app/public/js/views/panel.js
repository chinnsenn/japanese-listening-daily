import { html, useState, useRef, useEffect } from "../lib.js";
import { signal } from "../lib.js";
import { ui, prefs, setPref, say, loggedIn, me, online, ep, day, lines, player, peekWord, api, aiSet, setAi, login, logout, sync, cur } from "../store.js";
import { Icon, Btn, Link, Seg, Switch } from "./parts.js";
const close = () => { ui.value = { ...ui.value, sheet: null }; };
export const openAI = (text = "") => { ui.value = { ...ui.value, ai: true, sheet: null, quote: text }; };
export function Sheet({ title, children, onClose = close }) {
  const r = useRef(null); useEffect(() => { const was = document.activeElement; r.current?.focus({ preventScroll: true }); return () => was?.focus?.({ preventScroll: true }); }, []);
  const trap = (e) => { if (e.key !== "Tab") return; const list = [...r.current.querySelectorAll("button:not(:disabled),a[href],input,textarea,summary")].filter((x) => x.offsetParent), a = list[0], b = list.at(-1); if (e.shiftKey && (document.activeElement === a || document.activeElement === r.current)) { e.preventDefault(); b?.focus(); } else if (!e.shiftKey && document.activeElement === b) { e.preventDefault(); a?.focus(); } };
  return html`<div class="veil" onClick=${(e) => { if (e.target === e.currentTarget) onClose(); }}><div class="sheet" role="dialog" aria-modal="true" aria-label=${title} tabindex="-1" ref=${r} onKeyDown=${trap}><header><h2>${title}</h2><button type="button" class="key" aria-label="閉じる" onClick=${onClose}><${Icon} n="close" /></button></header><div class="sheet-b">${children}</div></div></div>`;
}
const to = (sheet) => { ui.value = { ...ui.value, sheet }; };
export function Menu() {
  const p = prefs.value;
  return html`<${Sheet} title="設定">
    <div class="set"><p>今日の出し方</p><${Seg} label="出し方" value=${p.mode} options=${[["type", "書く"], ["voice", "話す"]]} onPick=${(v) => setPref("mode", v)} /></div>
    <div class="set"><p>画面の色</p><${Seg} label="画面の色" value=${p.theme} options=${[["auto", "自動"], ["light", "明るい"], ["dark", "暗い"]]} onPick=${(v) => setPref("theme", v)} /></div>
    <${Switch} on=${p.cue} onChange=${(v) => setPref("cue", v)}>②で、部分の終わりに音を止める<//>
    <${Switch} on=${p.beep} onChange=${(v) => setPref("beep", v)}>止まる時に、小さい音を鳴らす<//>
    <${Switch} on=${p.video} onChange=${(v) => setPref("video", v)}>動画を見せる<//>
    <${Switch} on=${p.follow} onChange=${(v) => setPref("follow", v)}>③で、聞いている文についていく<//>
    <${Switch} on=${p.aiAuto} onChange=${(v) => setPref("aiAuto", v)}>原文を開いたら、AIがすぐ見る<//>
    <div class="set links"><${Link} onClick=${() => loggedIn.value ? to("ai") : login()}>AIの設定<//><${Link} onClick=${() => to("help")}>使い方とキー<//>
      ${loggedIn.value ? html`<${Link} onClick=${async () => { if (sync.pending) { await sync.flush(); if (sync.pending) { say("まだ保存できていない文があります。ネットにつながってから、もう一度押してください。"); return; } } logout(); }}>ログアウト<//>` : html`<${Link} onClick=${login}>ログイン<//>`}</div>
    ${me.value.email ? html`<p class="note">${me.value.email} でログインしています。</p>` : ""}<//>`;
}
// ---- AIの設定 ----
export const PROMPT = `你是一位精通中文的日语母语老师，正在帮一位中国学习者（JLPT N2 左右，听力和口语较弱）理解今天的日语精听片段。
回答的约定：
・默认用简体中文解释。只有学生明确要求用日语回答时，才改用日语。
・日语例句用简单、完整的句子，不要用省略的碎句；每个例句后面带中文意思。
・解释词句时讲清三件事：它在原句里是什么意思、和相近表达有什么区别、一个能套到自己生活里的例句。
・不堆语法术语，先讲人话，必要时再补术语名。
・练习题不要直接给答案，只给提示。
・不要太长，只讲关键的。`;
const models = signal(null);
export async function loadModels() { if (models.peek()?.models) return; const r = await api("/api/ai/models"); models.value = r.ok ? { ...r.data, models: [...new Set([r.data.defaultModel, ...(r.data.models || [])].filter(Boolean))] } : { configured: true, models: null, error: r.error }; }
const modelNow = () => aiSet.value.model || models.value?.defaultModel || models.value?.models?.[0] || "";
export function AiSet() {
  const [q, setQ] = useState(""), [p, setP] = useState(aiSet.value.prompt || PROMPT), m = models.value; useEffect(() => { loadModels(); }, []);
  const now = modelNow(), hits = (m?.models || []).filter((x) => x.toLowerCase().includes(q.trim().toLowerCase())), dirty = p.trim() !== (aiSet.value.prompt || PROMPT).trim();
  const pick = (x) => { setAi({ model: x }); setQ(""); say(`モデルを「${x}」にしました。`); };
  return html`<${Sheet} title="AIの設定"><div class="set col"><p>使うモデル</p><p class="sub" role="status">${!m ? "読み込んでいます…" : !m.configured ? "AIは、まだ設定されていません。" : now ? `今は ${now}` : "モデルがまだありません。下に名前を書いてください。"}${m?.error ? `　${m.error}` : ""}</p>
      <input class="line-in" value=${q} aria-label="モデルを探す" placeholder="名前で探す、または書く" autocomplete="off" autocapitalize="off" spellcheck=${false} onInput=${(e) => setQ(e.currentTarget.value)} onKeyDown=${(e) => { if (e.key === "Enter" && !e.isComposing && q.trim()) { e.preventDefault(); pick(hits[0] && hits.length === 1 ? hits[0] : q.trim()); } }} />
      ${q.trim() || (m?.models?.length || 0) <= 6 ? html`<ul class="models">${hits.slice(0, 30).map((x) => html`<li><button type="button" aria-pressed=${String(x === now)} onClick=${() => pick(x)}>${x === now ? html`<${Icon} n="check" s="16" />` : html`<i />`}${x}</button></li>`)}${q.trim() && !hits.includes(q.trim()) ? html`<li><button type="button" onClick=${() => pick(q.trim())}><${Icon} n="plus" s="16" />「${q.trim()}」を使う</button></li>` : ""}</ul>${hits.length > 30 ? html`<p class="note">ほかに${hits.length - 30}件あります。もう少し書いてください。</p>` : ""}` : html`<p class="note">${m?.models?.length || 0}件あります。名前を書くと、ここに出ます。</p>`}</div>
    <label class="set col"><p>AIへの最初の指示</p><textarea class="field plain" rows="9" lang="zh" value=${p} onInput=${(e) => setP(e.currentTarget.value)} /></label>
    <div class="foot"><${Btn} kind="go" disabled=${!dirty || !p.trim()} onClick=${() => { setAi({ prompt: p.trim() === PROMPT.trim() ? undefined : p, promptVersion: 3 }); say("保存しました。"); }}>保存<//>${p.trim() !== PROMPT.trim() ? html`<${Link} onClick=${() => { setP(PROMPT); setAi({ prompt: undefined, promptVersion: 3 }); say("最初の指示に戻しました。"); }}>最初の指示に戻す<//>` : ""}</div>
    <p class="note">自分のこと（仕事や、好きなこと）を足すと、例文が自分に合います。この指示は、この端末に残ります。</p><//>`;
}
export const Help = () => html`<${Sheet} title="使い方"><ol class="how"><li><b>聞く</b>止めないで1回。聞こえなかった所は「？」を押すだけです。</li><li><b>聞いて書く（話す）</b>部分に分けて、書くか話します。書いたものはすぐ残ります。1つできれば、その日は完了です。</li><li><b>答え合わせ</b>原文と並べて、違う所を見ます。</li><li><b>使う</b>同じ形で、自分のことを言います。</li></ol>
  <h3>キー</h3><dl class="kbd"><dt>スペース</dt><dd>聞く・止める</dd><dt>← →</dt><dd>5秒ずつ動く</dd><dt>？</dt><dd>聞こえなかった印</dd><dt>書いている時の Esc</dt><dd>聞く・止める</dd><dt>⌘ / Ctrl + Enter</dt><dd>次の部分へ</dd><dt>R を押している間</dt><dd>録音（話す時）</dd></dl><${Btn} onClick=${() => to("first")}>はじめの説明を見る<//><//>`;
export const First = () => { const done = (v) => { setPref("mode", v); try { localStorage.setItem("jld-onboarded-v2", "1"); } catch { /* 次も出るだけ */ } close(); }; return html`<${Sheet} title="はじめに" onClose=${() => done(prefs.value.mode)}><p class="lg">毎朝、日本人が普通に話している1〜3分が届きます。</p><p>聞いて、自分の言葉で出して、原文と比べて、自分のことに使います。15分くらいです。</p><h3>今日は、声を出せますか。</h3><div class="two-pick">
  <button type="button" class="bigpick" onClick=${() => done("type")}><b>書く</b><span>図書館やカフェで。全部、声を出さずにできます。</span></button><button type="button" class="bigpick" onClick=${() => done("voice")}><b>話す</b><span>家で。押している間だけ録音します。</span></button></div><p class="sub">②と④の右上で、いつでも変えられます。</p><//>`; };
// ---- AIに聞く ----
const logs = signal({}), busy = signal(false); let stopIt = null;
function context() {
  const e = ep.value, d = day.value; if (!e.date) return "";
  const mine = [...d.rows.map((r, i) => r.text ? `${i + 1}. ${r.text}` : ""), d.whole.text ? `全体：${d.whole.text}` : ""].filter(Boolean).join("\n"), src = (e.transcriptLines || lines.value).map((l) => l.text).join("\n").slice(0, 6000);
  return `今日の練習：第${e.issueNo}回「${e.title}」（${e.channel}）、区間 ${e.segmentLabel}。\n文のフレーム：\n${e.expressions.map((x) => `・${x.text}${x.original ? `（音声の文：${x.original}）` : ""}`).join("\n")}${src ? `\n原文：\n${src}` : ""}${mine ? `\n学生が書いた文：\n${mine}` : ""}`;
}
async function ask(text) {
  const q = text.trim(), k = ep.peek().date || "all"; if (!q || busy.peek()) return;
  if (!online.peek()) { say("今はネットがありません。"); return; }
  const put = (f) => { logs.value = { ...logs.peek(), [k]: f(logs.peek()[k] || []) }; }, tail = (content, more = {}) => put((l) => [...l.slice(0, -1), { role: "assistant", content, ...more }]);
  put((l) => [...l, { role: "user", content: q }, { role: "assistant", content: "", wait: true }]); busy.value = true;
  await loadModels(); const model = modelNow(); if (!model) { tail("モデルを選んでください。右上のメニューの「AIの設定」で選べます。", { bad: true }); busy.value = false; return; }
  const c = new AbortController(); stopIt = () => c.abort(); let out = "", due = 0;
  try {
    const hist = (logs.peek()[k] || []).filter((m) => !m.wait && !m.bad).slice(-12).map(({ role, content }) => ({ role, content }));
    const r = await fetch("/api/ai/chat", { method: "POST", headers: { "content-type": "application/json" }, signal: c.signal, body: JSON.stringify({ model, stream: true, messages: [{ role: "system", content: `${aiSet.peek().prompt || PROMPT}\n\n${context()}` }, ...hist] }) });
    if (!r.ok || !(r.headers.get("content-type") || "").includes("event-stream")) { const d = await r.json().catch(() => null); tail(d?.error?.message || d?.error || d?.choices?.[0]?.message?.content || `うまくいきませんでした（${r.status}）`, { bad: !d?.choices }); return; }
    const rd = r.body.getReader(), dec = new TextDecoder(); let buf = "";
    for (;;) { const { done, value } = await rd.read(); if (done) break; buf += dec.decode(value, { stream: true }); const ls = buf.split("\n"); buf = ls.pop();
      for (const l of ls) { if (!l.startsWith("data:") || l.includes("[DONE]")) continue; try { out += JSON.parse(l.slice(5)).choices?.[0]?.delta?.content || ""; } catch { /* 間の行 */ } }
      if (performance.now() - due > 60) { due = performance.now(); if (out) tail(out, { live: true }); } }
    tail(out || "返事が空でした。もう一度試してください。", { bad: !out });
  } catch { tail(out || (c.signal.aborted ? "止めました。" : "ネットにつながりませんでした。もう一度試してください。"), { bad: !out }); } finally { busy.value = false; stopIt = null; }
}
const fmt = (t, on) => { let s = t; if (on && (s.match(/\*\*/g) || []).length % 2) s = s.replace(/\*\*([^*]*)$/, "$1"); return s.split(/(\*\*.+?\*\*|`[^`]+`)/).map((x) => x.startsWith("**") && x.length > 4 ? html`<b>${x.slice(2, -2)}</b>` : x.startsWith("`") && x.length > 2 ? html`<code>${x.slice(1, -1)}</code>` : x.replace(/^#+\s*/, "")); };
export function AiPanel() {
  const [v, setV] = useState(""), q = ui.value.quote, box = useRef(null), stick = useRef(true), log = logs.value[ep.value.date || "all"] || [], ref = useRef(null), comp = useRef(false);
  useEffect(() => { loadModels(); if (matchMedia("(hover:hover) and (pointer:fine)").matches) ref.current?.focus({ preventScroll: true }); }, []);
  useEffect(() => { if (stick.current && box.current) box.current.scrollTop = box.current.scrollHeight; });
  const send = (t) => { if (busy.value) { say("AIが答えています。終わったら送ってください。"); setV(t); return; } setV(""); stick.current = true; ask(t); };
  const quick = q ? [["意味は？", `「${q}」はどんな意味ですか。元の文の中での意味も教えてください。`], ["例文", `「${q}」を使った簡単な例文を3つください。`], ["似た言葉との違い", `「${q}」と似ている表現との違いを教えてください。`]] : [["この回の文型を説明", "この回の文型を、順番に説明してください。"], ["私の文を自然に", "私が書いた文を、もっと自然な日本語にしてください。どこを変えたかも教えてください。"], ["ヒントだけください", "聞き取れなかったところがあります。どこに気をつけて聞けばいいですか。答えは言わないで、ヒントだけください。"]];
  const x = html`<button type="button" class="key" aria-label="閉じる" onClick=${() => { ui.value = { ...ui.value, ai: false, quote: "" }; }}><${Icon} n="close" /></button>`;
  if (!loggedIn.value) return html`<aside class="ai" aria-label="AIに聞く"><header><h2>AIに聞く</h2>${x}</header><div class="ai-b"><p>AIに聞くには、ログインしてください。</p><${Btn} kind="go" onClick=${login}>ログイン<//></div></aside>`;
  return html`<aside class="ai" aria-label="AIに聞く"><header><h2>AIに聞く</h2>${x}</header>
    <div class="ai-b" ref=${box} onScroll=${(e) => { const b = e.currentTarget; stick.current = b.scrollHeight - b.scrollTop - b.clientHeight < 80; }}>${q && html`<p class="quote print">${q}</p>`}${!log.length && html`<p class="sub">今日の回と、自分の文を見ながら答えます。中国語で聞いても大丈夫です。題名、原文、自分の文を、設定したAIサービスにだけ送ります。</p>`}
      ${log.map((m) => html`<div class=${m.role === "user" ? "msg me" : "msg"} lang=${m.role === "user" ? "ja" : "zh"}>${m.wait ? html`<p class="sub" role="status">考えています…</p>` : m.content.split("\n").map((l) => l.trim() ? html`<p>${fmt(l, m.live)}</p>` : "")}</div>`)}</div>
    <div class="quick">${quick.map(([l, t]) => html`<button type="button" class="chip" disabled=${busy.value} onClick=${() => send(t)}>${l}</button>`)}</div>
    <form onSubmit=${(e) => { e.preventDefault(); if (v.trim() && !comp.current) send(v); }}><textarea ref=${ref} rows="1" value=${v} aria-label="質問" placeholder="質問を書く" onInput=${(e) => { const t = e.currentTarget; setV(t.value); t.style.height = "auto"; t.style.height = `${Math.min(t.scrollHeight, 130)}px`; }} onCompositionStart=${() => { comp.current = true; }} onCompositionEnd=${() => { comp.current = false; }}
      onKeyDown=${(e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey || e.shiftKey) && !e.isComposing && !comp.current) { e.preventDefault(); if (v.trim()) send(v); } if (e.key === "Escape" && !e.isComposing) { e.stopPropagation(); ui.value = { ...ui.value, ai: false, quote: "" }; } }} />${busy.value ? html`<${Btn} onClick=${() => stopIt?.()}>止める<//>` : html`<${Btn} kind="go" type="submit" disabled=${!v.trim()}>送る<//>`}</form></aside>`;
}
// 言葉を選ぶと出る、小さい道具
export function Picker({ root }) {
  const [s, setS] = useState(null);
  useEffect(() => {
    const f = () => { const g = document.getSelection(), t = g && !g.isCollapsed ? g.toString().trim() : "", el = g?.anchorNode?.parentElement?.closest?.("[data-sel]"); if (!t || !el || !root.current || t.length > 200) { setS(null); return; }
      const r = g.getRangeAt(0).getBoundingClientRect(), b = root.current.getBoundingClientRect(), half = 176; setS({ t, at: el.dataset.t ? Number(el.dataset.t) : null, x: Math.max(Math.min(half, b.width / 2), Math.min(b.width - half, r.left - b.left + r.width / 2)), y: Math.max(60, r.bottom - b.top + 60 > b.height - 110 ? r.top - b.top - 54 : r.bottom - b.top + 8) }); };
    document.addEventListener("selectionchange", f); document.addEventListener("scroll", f, true); return () => { document.removeEventListener("selectionchange", f); document.removeEventListener("scroll", f, true); };
  }, []);
  if (!s) return null;
  const off = () => { document.getSelection()?.removeAllRanges(); setS(null); }, inDay = Boolean(cur.value) && ui.value.stage !== "review";
  const copy = async () => { try { await navigator.clipboard.writeText(s.t); say("コピーしました。"); } catch { say("コピーできませんでした。"); } off(); };
  return html`<div class="picker" role="toolbar" aria-label="選んだ言葉" style=${`left:${s.x}px;top:${s.y}px`} onPointerDown=${(e) => e.preventDefault()}>
    ${s.at !== null && document.querySelector(".dock") ? html`<button type="button" onClick=${() => { player.playRange(s.at, Math.min(s.at + 9, player.ctx.value.end)); off(); }}>聞く</button>` : ""}
    ${inDay && s.t.length <= 60 ? html`<button type="button" onClick=${() => { say(peekWord(s.t, s.at) ? "「明日もう一度」に入れました。" : "明日は3枚入っています。③の一覧で入れ替えられます。"); off(); }}>明日もう一度</button>` : ""}
    <button type="button" onClick=${() => { openAI(s.t); off(); }}>AIに聞く</button><button type="button" onClick=${copy}>コピー</button></div>`;
}
