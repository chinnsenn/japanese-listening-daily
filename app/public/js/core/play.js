// どこで止まるか。押した瞬間に1つだけ決め、前の合図には戻らない。
// stops：区切りの終わり（秒）。auto：区切りで止まるか。range：この部分だけ聞く。
export function stopTarget({ from, stops = [], end, auto, range = null }) {
  if (range) return { at: Math.min(range.b, end), why: "range", i: range.i ?? null };
  if (auto) {
    const i = stops.findIndex((s) => s > from + 0.4);
    if (i >= 0 && stops[i] < end - 0.2) return { at: stops[i], why: "cue", i };
  }
  return { at: end, why: "end", i: null };
}
// 区間を合図で分ける。合図が2〜4個なければ3等分。最後の合図から終わりまでは最後の部分に入れる。
export function splitParts(start, end, checkpoints) {
  let cps = (checkpoints || []).filter((c) => c && c.t > start && c.t < end);
  if (cps.length < 2 || cps.length > 4) cps = [1, 2, 3].map((k) => ({ t: Math.min(Math.round(start + (end - start) * k / 3), end - 1), jp: "ここまでを、一文で言ってください。", zh: "用一句话说刚才这一小段" }));
  return cps.map((c, i) => ({ i, a: i ? cps[i - 1].t : start, b: i === cps.length - 1 ? end : c.t, cue: c.t, jp: c.jp, zh: c.zh || "" }));
}
export const partAt = (parts, t) => { const i = parts.findIndex((p) => t < p.b - 0.05); return i < 0 ? parts.length - 1 : i; };
// AB：Bは必ずAより0.3秒以上後ろ。
export const setA = (ab, t) => ({ a: t, b: ab.b !== null && ab.b <= t + 0.3 ? null : ab.b });
export const setB = (ab, t) => ab.a === null ? { error: "先にAを決めてください。" } : t <= ab.a + 0.3 ? { error: "BはAより後ろにしてください。" } : { a: ab.a, b: t };
// 聞こえてから押すまでの遅れを引く。書く時は6秒、？を押す時は2秒。
export const captureAt = (now, start, end, back) => Math.round(Math.max(start, Math.min(end, now) - back));
