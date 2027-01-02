// 部品。見た目は css/app.css、文字と間隔の決まりは ui.html で見られる。
import { html, useRef, useEffect, useState, useLayoutEffect } from "../lib.js";
import { player, prefs, setPref, fields, online, loggedIn, me, save, voiceMode, setMode, say, ui, login, sheet, clip, clipOn } from "../store.js";
import { record, playAudio, stopAudio } from "../recorder.js";
import { hhmm, clock } from "../core/text.js";
const P = {
  play: "M8 5.5v13l10.5-6.5z", pause: "M8 5.5h3v13H8zM13.5 5.5h3v13h-3z", back: "M12 5a7.5 7.5 0 1 1-7.3 5.8M12 2v6L7.5 5z", fwd: "M12 5a7.5 7.5 0 1 0 7.3 5.8M12 2v6l4.5-3z",
  more: "M5 12h.01M12 12h.01M19 12h.01", close: "M6 6l12 12M18 6L6 18", check: "M5 12.5l4.5 4.5L19 7.5",
  left: "M15 5l-7 7 7 7", right: "M9 5l7 7-7 7", menu: "M4 7h16M4 12h16M4 17h16", undo: "M9 7H4V2M4 7a9 9 0 1 1-1 7", plus: "M12 5v14M5 12h14",
};
export const Icon = ({ n, s = 20 }) => html`<svg class=${`ic ic-${n}`} viewBox="0 0 24 24" width=${s} height=${s} aria-hidden="true"><path d=${P[n]} /></svg>`;
export const Btn = ({ kind = "plain", children, ...o }) => html`<button type="button" class=${`btn btn-${kind}`} ...${o}>${children}</button>`;
export const Link = ({ children, cls = "", ...o }) => html`<button type="button" class=${`link ${cls}`} ...${o}>${children}</button>`;
export const Seg = ({ value, options, onPick, label, small }) => html`<div class=${`seg${small ? " seg-s" : ""}`} role="group" aria-label=${label}>${options.map(([v, l]) => html`<button type="button" aria-pressed=${String(v === value)} onClick=${() => onPick(v)}>${l}</button>`)}</div>`;
export const ModeSeg = () => html`<div class="mode"><${Seg} small label="出し方" value=${voiceMode.value ? "voice" : "type"} options=${[["type", "書く"], ["voice", "話す"]]} onPick=${setMode} /></div>`;
export const RateSeg = () => html`<${Seg} small label="速さ" value=${player.rate.value} options=${[[0.5, "0.5"], [0.75, "0.75"], [1, "1"]]} onPick=${(r) => player.setRate(r)} />`;
export const Zh = ({ children }) => children ? html`<p class="zh" lang="zh">${children}</p>` : null;
export const Switch = ({ on, onChange, children }) => html`<button type="button" class="switch" role="switch" aria-checked=${String(on)} onClick=${() => onChange(!on)}><i /><span>${children}</span></button>`;
export const Frame = ({ text, cls = "frame-xl" }) => html`<p class=${`${cls} print`}>${String(text).split(/([○〇]+)/).map((x) => /^[○〇]/.test(x) ? html`<i class="blank" />` : x)}</p>`;
export const LoginLine = ({ children }) => html`<p class="note">${children} <${Link} onClick=${login}>ログイン<//></p>`;
export const Wait = ({ children = "読み込んでいます…" }) => html`<div class="page wide"><p class="sub" role="status">${children}</p></div>`;
export const Sorry = ({ text, onRetry }) => html`<div class="page wide"><header class="head"><h1>読み込めませんでした。</h1><p class="sub">${text}</p></header><${Btn} kind="go" onClick=${onRetry}>もう一度読み込む<//></div>`;

// 打字機のように、書いている行をいつも画面の真ん中に置く。
export function center(e) {
  setTimeout(() => { const s = e?.closest(".scroll"), r = e?.closest(".row"); if (!s || !r || document.activeElement !== e) return; const a = s.getBoundingClientRect(), b = e.getBoundingClientRect(), d = b.top + b.height / 2 - (a.top + a.height / 2); if (Math.abs(d) > 24) s.scrollBy({ top: d, behavior: matchMedia("(prefers-reduced-motion:reduce)").matches ? "auto" : "smooth" }); }, 60);
}
// 自分の字の欄。打つたびに残る。変換中の Enter と Esc には何もしない。
// f は保存する欄の名前。書いている間は、ほかの端末の文で置き換わらない。
export function Field({ id, f, value, onText, placeholder, label, rows = 1, onNext, onFocus, auto }) {
  const ref = useRef(null), comp = useRef(false);
  const fit = () => { const e = ref.current; if (!e) return; e.style.height = "auto"; e.style.height = `${e.scrollHeight}px`; };
  useLayoutEffect(fit, [value]);
  useEffect(() => { let w = 0; const o = new ResizeObserver(([x]) => { if (x.contentRect.width !== w) { w = x.contentRect.width; fit(); } }); o.observe(ref.current); document.fonts?.ready.then(fit); return () => o.disconnect(); }, []);
  useEffect(() => { if (auto) ref.current?.focus({ preventScroll: true }); }, []);
  const key = (e) => {
    if (e.isComposing || comp.current || e.keyCode === 229) return;
    if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); player.toggle(); }
    if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); onNext?.(); }
  };
  return html`<textarea ref=${ref} id=${id} data-f=${f} class="mine field" rows=${rows} lang="ja" maxlength="3000" autocomplete="off" autocapitalize="off" spellcheck=${false} aria-label=${label} placeholder=${placeholder}
    value=${value} onInput=${(e) => onText(e.currentTarget.value)} onKeyDown=${key} onFocus=${() => { onFocus?.(); center(ref.current); }}
    onCompositionStart=${() => { comp.current = true; }} onCompositionEnd=${() => { comp.current = false; }} />`;
}
// いつ、どこに残ったかを必ず書く。残せていない時に「保存しました」とは言わない。
export function SaveNote({ f }) {
  const x = fields.value[f]; if (!x || (!x.at && !x.dirty)) return null;
  if (!loggedIn.value) return html`<span class="save">この端末にだけ残ります。<${Link} onClick=${login}>ログイン<//></span>`;
  if (me.value.expired) return html`<span class="save warn">この端末に残しました。<${Link} onClick=${login}>ログインし直す<//></span>`;
  if (x.dirty) return online.value ? html`<span class="save">保存しています…</span>` : html`<span class="save warn">この端末に残しました</span>`;
  return html`<span class="save">保存しました ${hhmm(x.at)}</span>`;
}
// 頂欄とプレーヤーの下に常駐する保存の状態。残せていない時に「保存済み」とは言わない。
export function saveText() {
  const xs = Object.values(fields.value), at = Math.max(0, ...xs.map((x) => x.at || 0)), dirty = xs.some((x) => x.dirty);
  if (!loggedIn.value) return { t: "この端末にだけ残ります", ok: false };
  if (me.value.expired) return { t: "この端末に残しました（ログインが切れています）", ok: false };
  if (dirty || save.value === "saving") return online.value ? { t: "保存しています…", ok: false } : { t: "この端末に残しました（ネットがありません）", ok: false };
  return at ? { t: `保存済み ${hhmm(at)} ・ この端末とサーバー`, ok: true } : { t: "書くと、打つたびに保存します", ok: true };
}
export const SaveStatus = ({ cls = "" }) => { const s = saveText(); return html`<span class=${`save-status${s.ok ? " ok" : " warn"} ${cls}`} role="status"><i />${s.t}</span>`; };
// ほかの端末で書いた、もう1つの文
export const Other = ({ o, onUse }) => o ? html`<p class="other">${o.dev || "別の端末"}で ${hhmm(o.at)} に書いた文もあります：<q class="mine">${o.v?.text ?? o.v}</q><${Link} onClick=${onUse}>こちらを使う<//></p>` : null;

// 押している間だけ録る。始めたら必ず音を止め、どこで離しても必ず終わる。
let live = null;
export function Hold({ label = "押して話す", max = 60, onDone, big }) {
  const [sec, setSec] = useState(-1), [busy, setBusy] = useState(false), st = useRef(null), btn = useRef(null), done = useRef(onDone); done.current = onDone;
  const reset = (job) => { if (st.current === job) { st.current = null; live = null; } setSec(-1); setBusy(false); };
  const finish = async (job) => { if (job.end) return; job.end = true; setBusy(true); const r = await job.rec.stop(); reset(job); if (r.ms < 500) say("短すぎました。押したまま話してください。"); else done.current(r); };
  const start = (e) => {
    if (st.current) return; e?.preventDefault?.(); player.pause(); stopAudio();
    const job = st.current = { up: false, rec: null, end: false }; live = stop; setSec(0);
    record({ max, onTick: (s) => st.current === job && setSec(s), onLimit: () => finish(job), cancelled: () => job.up })
      .then((rec) => { if (!rec) { reset(job); say("マイクの準備ができました。もう一度、押したまま話してください。"); return; } job.rec = rec; if (job.up) finish(job); })
      .catch((err) => { reset(job); say(err.message); });
  };
  const stop = () => { const job = st.current; if (!job || job.up) return; job.up = true; if (job.rec) finish(job); };
  useLayoutEffect(() => { btn.current._start = start; }, []); // 画面に出た時にはもう、R キーで始められる
  useEffect(() => {
    const up = () => stop(), hide = () => { if (document.hidden) stop(); };
    window.addEventListener("pointerup", up); window.addEventListener("pointercancel", up); window.addEventListener("blur", up); document.addEventListener("visibilitychange", hide);
    return () => { window.removeEventListener("pointerup", up); window.removeEventListener("pointercancel", up); window.removeEventListener("blur", up); document.removeEventListener("visibilitychange", hide); stop(); };
  }, []);
  return html`<button ref=${btn} type="button" class=${`hold${big ? " hold-big" : ""}`} data-hold disabled=${busy} aria-pressed=${String(sec >= 0 && !busy)} onPointerDown=${start} onContextMenu=${(e) => e.preventDefault()}
    onKeyDown=${(e) => { if ((e.key === " " || e.key === "Enter") && !e.repeat) { e.preventDefault(); e.stopPropagation(); start(); } }} onKeyUp=${(e) => { if (e.key === " " || e.key === "Enter") { e.preventDefault(); e.stopPropagation(); stop(); } }}>
    <i />${busy ? "文字にしています…" : sec >= 0 ? html`話してください <b>${clock(sec)}</b>` : label}</button>`;
}
// 声の結果を欄に入れる。前の文は「元に戻す」で返せる。
export function spoken(r, old, edit) {
  if (!r.text) { edit({ mode: "voice", sec: r.sec }); say(old.text ? "声を録りました。文字は、前のまま残しました。" : "声を録りました。文字にできなかったので、よければ書き足してください。"); return; }
  edit({ text: r.text, mode: "voice", sec: r.sec }); if (old.text?.trim() && old.text !== r.text) say("前の文を、声の文に入れ替えました。", { label: "元に戻す", run: () => edit({ text: old.text, mode: old.mode, sec: old.sec }) });
}
export const Bars = ({ seed, live: on }) => html`<span class=${`bars${on ? " on" : ""}`} aria-hidden="true">${Array.from({ length: 36 }, (_, i) => html`<i style=${`height:${18 + ((i * 37 + seed * 53) % 70)}%`} />`)}</span>`;
// 自分の録音を聞く
export function Mine({ src, sec, label = "自分の声" }) {
  const [h, setH] = useState(null); useEffect(() => () => h?.stop(), [h]);
  return html`<${Btn} kind="s" class="btn btn-s" onClick=${() => { if (h) { h.stop(); return; } player.pause(); setH(playAudio(src, { onEnd: () => setH(null), onError: () => say("録音を聞けませんでした。") })); }}><${Icon} n=${h ? "pause" : "play"} s="16" />${label}${sec ? ` ${clock(sec)}` : ""}<//>`;
}
// 動画の数秒だけを聞く
export function Clip({ videoId, a, b, label = "この部分を聞く" }) {
  const on = clipOn.value === `${videoId}|${a}` && player.playing.value;
  return html`<button type="button" class="clip" aria-pressed=${String(on)} onClick=${() => clip(videoId, a, b)}><${Icon} n=${on ? "pause" : "play"} s="18" /><${Bars} seed=${a} live=${on} /><span>${on ? "止める" : label}</span></button>`;
}

// キー：入力欄の外だけ。スペースは再生と停止にしか使わない。
export function bindKeys() {
  const typing = (e) => e.target.closest?.("input,textarea,select,[contenteditable]");
  document.addEventListener("keydown", (e) => {
    if (e.metaKey || e.ctrlKey || e.altKey || typing(e)) return;
    if (e.key === "Escape") { if (ui.value.sheet || ui.value.ai) ui.value = { ...ui.value, sheet: null, ai: false }; return; }
    if (!document.querySelector(".dock") || ui.value.sheet) return;
    if (e.code === "Space") { if (e.target.closest?.("button,a,summary") && !e.target.closest(".dock")) return; e.preventDefault(); if (!e.repeat) player.toggle(); }
    else if (e.key === "ArrowLeft") { e.preventDefault(); player.skip(-5); }
    else if (e.key === "ArrowRight") { e.preventDefault(); player.skip(5); }
    else if (e.key.toLowerCase() === "r" && !e.repeat && voiceMode.value) { const b = document.querySelector(".row.active [data-hold]") || document.querySelector("[data-hold]"); b?._start?.(e); }
    else if (e.key === "?" || e.key === "/") { e.preventDefault(); document.querySelector("[data-mark]")?.click(); }
  });
  document.addEventListener("keyup", (e) => { if (e.key.toLowerCase() === "r" && live && !typing(e)) live(); });
}
export { sheet };
