// 端末ごとの設定。前の画面と同じ名前で残すので、選んだものがそのまま続く。
import { signal, computed } from "./lib.js";
const KEYS = { mode: ["jld-output-mode"], theme: ["jld-theme"], cue: ["jld-chunk-mode"], beep: ["jld-beep"], video: ["jld-video"], follow: ["jld-t-follow"], aiAuto: ["jld-ai-auto"] };
const DEF = { mode: "type", theme: "auto", cue: true, beep: false, video: false, follow: true, aiAuto: false };
export const store = (() => { try { const k = "jld-try"; localStorage.setItem(k, "1"); localStorage.removeItem(k); return localStorage; } catch { const m = new Map(); return { get length() { return m.size; }, key: (i) => [...m.keys()][i] ?? null, getItem: (k) => m.get(k) ?? null, setItem: (k, v) => { m.set(k, String(v)); }, removeItem: (k) => { m.delete(k); } }; } })();
const read = (k) => { const s = store.getItem(KEYS[k][0]); return s === null ? DEF[k] : typeof DEF[k] === "boolean" ? s === "1" : s; };
export const prefs = signal(Object.fromEntries(Object.keys(DEF).map((k) => [k, read(k)])));
export function setPref(k, v) { prefs.value = { ...prefs.value, [k]: v }; try { k === "theme" && v === "auto" ? store.removeItem(KEYS.theme[0]) : store.setItem(KEYS[k][0], typeof v === "boolean" ? (v ? "1" : "0") : v); } catch { /* 残せなくても、今回は使える */ } }
// 「声でもう一度」の間だけの出し方。いつもの出し方（prefs.mode）は変えない。null＝いつもどおり。
export const aloud = signal(null);
export const voiceMode = computed(() => aloud.value ?? prefs.value.mode === "voice");
export const setMode = (v) => { if (aloud.peek() === null) setPref("mode", v); else aloud.value = v === "voice"; };
export const loadJson = (k, d) => { try { return JSON.parse(store.getItem(k)) ?? d; } catch { return d; } };
export const saveJson = (k, v) => { try { store.setItem(k, JSON.stringify(v)); } catch { /* 同上 */ } };
