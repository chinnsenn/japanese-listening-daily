// 文字の計算だけ。DOMにも通信にも触らない。
export const clock = (sec) => { sec = Math.max(0, Math.floor(sec + 0.001)); return `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, "0")}`; };
export const normJa = (x) => String(x || "").replace(/[\s、。！？!?「」『』・…ー,.;:：；]/g, "");
export const jaLen = (x) => [...normJa(x)].length;
const WD = "日月火水木金土";
const parts = (d) => { const [y, m, n] = d.split("-").map(Number); return { y, m, n, w: new Date(Date.UTC(y, m - 1, n)).getUTCDay() }; };
export const weekday = (d) => parts(d).w;
export const fmtDay = (d) => { const p = parts(d); return `${p.m}月${p.n}日（${WD[p.w]}）`; };
export const addDays = (d, n) => { const x = new Date(`${d}T00:00:00Z`); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
export const hhmm = (ms) => { const d = new Date(ms); return `${d.getHours()}:${String(d.getMinutes()).padStart(2, "0")}`; };
// 一文として数えるか。ローマ字だけは変換を忘れた文、助詞や読点で終わる文はまだ途中。
export function writtenState(text) {
  const t = String(text || "").trim();
  if (!t) return "empty";
  if (/[A-Za-z]/.test(t) && !/[ぁ-んァ-ヶ一-龯]/.test(t)) return "romaji";
  if (jaLen(t) < 4) return "short";
  return /[をにがはので、]$/.test(t) && !/(ので|けど|から)$/.test(t) ? "open" : "ok";
}
// 題名から回の番号とチャンネル名を外して、表紙に書ける長さにする。
export function shortTitle(title, channel) {
  const key = (x) => String(x).toLowerCase().replace(/[^a-zぁ-んァ-ヶ一-龯0-9]/g, "");
  const list = String(title).split(/\s*[\/｜|]\s*/).map((x) => x.replace(/^(#\d+[.\s]?|\d+\.|\d+\s+(?=[ぁ-んァ-ヶ一-龯]))\s*/, "").trim()).filter(Boolean)
    .filter((x) => key(x) && !key(channel).includes(key(x)) && !key(x).startsWith(key(channel)));
  const ja = list.find((x) => /[ぁ-んァ-ヶ一-龯]/.test(x)) || list[0] || String(title);
  // 番組の決まり文句（「【中級】」「#日本語ポッドキャスト」「Ep.681」など）も外す。何も残らなければ、そのまま使う。
  const cut = ja.replace(/【[^】]*】|[#＃]\S+|N[1-5]\S*レベル|日本語ポッドキャスト\S*$/g, " ").replace(/\b(Japanese (Listening Practice|Podcast)|Season [\d-]+|Ep\.?\s*\d+)\b\s*(\d+[.．]\s*)?/gi, " ").replace(/\s+/g, " ").trim();
  return (/^『[^『』]+』$/.test(cut) ? cut.slice(1, -1) : cut) || ja;
}
// 書き取りの答え合わせ：元の文の字が、書いた文に順番どおり出てくるか（LCS）。
export function dictationDiff(target, typed) {
  const clean = (x) => [...String(x || "").replace(/[\s、。]/g, "")];
  const a = clean(target), b = clean(typed);
  const dp = Array.from({ length: a.length + 1 }, () => new Array(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--)
    dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  const marks = []; let i = 0, j = 0, hit = 0;
  while (i < a.length) {
    if (j < b.length && a[i] === b[j]) { marks.push([a[i], true]); hit++; i++; j++; }
    else if (j < b.length && dp[i][j + 1] > dp[i + 1][j]) j++;
    else { marks.push([a[i], false]); i++; }
  }
  return { marks, pct: a.length ? Math.round(hit / a.length * 100) : 0 };
}
// 直した所を自分の文の上に重ねる：[{text, fix?}] の並びに分ける。
export function markup(text, fixes) {
  let out = [{ text: String(text || "") }];
  for (const f of fixes) {
    if (!f.wrong) continue;
    out = out.flatMap((seg) => {
      if (seg.fix) return [seg];
      const k = seg.text.indexOf(f.wrong);
      if (k < 0) return [seg];
      return [{ text: seg.text.slice(0, k) }, { text: f.wrong, fix: f }, { text: seg.text.slice(k + f.wrong.length) }].filter((s) => s.text);
    });
  }
  return out;
}
