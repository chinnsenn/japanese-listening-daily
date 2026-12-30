// 「明日もう一度」：聞き違い → メモ → 打ち間違い → 文法の順に、最大3枚。2回続けて分かったら終わり。
import { normJa } from "./text.js";
export const CARRY_MAX = 3;
const RANK = { mishear: 0, word: 1, mark: 1, typo: 2, grammar: 3 };
export const GAP = "＿＿＿＿";
export const lineAt = (lines, t) => { const i = lines.findLastIndex((l) => l.t <= t + 0.5); return i < 0 || t - lines[i].t > 20 ? null : { ...lines[i], i, end: lines[i + 1]?.t ?? lines[i].t + 8 }; };
const blank = (text, word) => word && text.includes(word) ? text.replace(word, GAP) : "";

// 今日の間違いと印から、明日のカードの候補を作る。同じ所の印と直しは1枚にする。
export function carryCandidates(d, lines, end, words = []) {
  const fixes = (d.check?.fixes || []).filter((f) => f.kind !== "missing"), out = [];
  const clip = (t) => { const l = lineAt(lines, t); return l ? { t: l.t, end: Math.min(l.end, end) } : { t, end: Math.min(t + 8, end) }; };
  for (const f of fixes) {
    const line = typeof f.t === "number" ? lineAt(lines, f.t) : null, mine = f.row === "w" ? d.whole.text : d.rows[f.row]?.text || "";
    const front = (line && blank(line.text, f.right)) || blank(mine.replace(f.wrong, f.right), f.right) || GAP;
    out.push({ id: `f-${f.id}`, kind: f.kind, front, answer: f.right, reading: f.reading || "", mine: f.wrong, full: line?.text || mine.replace(f.wrong, f.right), zh: f.zh || "", ...(typeof f.t === "number" ? clip(f.t) : { t: null, end: null }), sort: f.t ?? 9999 });
  }
  for (const m of d.marks) {
    const at = typeof m.t === "number", line = at ? lineAt(lines, m.t + 1) : null, info = words.find((w) => w.heardText === m.word);
    if (at && fixes.some((f) => typeof f.t === "number" && (Math.abs(f.t - m.t) <= 6 || lineAt(lines, f.t)?.i === line?.i))) continue;
    out.push({ id: `m-${m.id}`, kind: m.word ? "word" : "mark", front: "", answer: line?.text || m.word || "", reading: "", mine: m.word || "", full: line?.text || "", zh: info?.meaning || "", ...(at ? clip(m.t + 1) : { t: null, end: null }), sort: m.t ?? 9999 });
  }
  for (const p of d.peek) {
    const line = typeof p.t === "number" ? lineAt(lines, p.t) : null;
    out.push({ id: `p-${p.id}`, kind: "word", front: (line && blank(line.text, p.text)) || GAP, answer: p.text, reading: p.reading || "", mine: "", full: line?.text || p.text, zh: p.zh || "", ...(typeof p.t === "number" ? clip(p.t) : { t: null, end: null }), sort: p.t ?? 9999 });
  }
  const seen = new Set();
  return out.filter((c) => c.answer && !seen.has(normJa(c.answer)) && seen.add(normJa(c.answer))).sort((a, b) => RANK[a.kind] - RANK[b.kind] || a.sort - b.sort).map(({ sort, ...c }) => c);
}
export const pickCarry = (cands, chosen = null) => (Array.isArray(chosen) ? chosen.map((id) => cands.find((c) => c.id === id)).filter(Boolean) : cands).slice(0, CARRY_MAX);
export function afterCarry(card, ok) {
  const streak = ok ? (card.streak || 0) + 1 : 0;
  return { ...card, streak, done: streak >= 2 };
}
