// 自分の文を、原文と比べて直す。AI の返事はそのまま信じない：
// 聞き違いの正しい言葉は原文に本当にあること、直す所は自分の文に本当にあることを、ここで確かめる。
import { normJa } from "../public/js/core/text.js";
import { partsOf } from "../public/js/core/day.js";

export function checkMessages(ep, lines, texts) {
  const parts = partsOf(ep), inPart = (p, i) => lines.filter((l) => l.t < p.b && (i === 0 || l.t >= p.a - 0.5)), hasVoice = texts.some((x) => x.mode === "voice"), hasType = texts.some((x) => x.mode !== "voice");
  const system = `你是精通中文的日语母语老师。学生（JLPT N2 左右的中国学习者）听完一段日语后，凭记忆用自己的话写出或说出听到的内容。你手里有原文。
你的任务：把学生的文和原文对照，找出下面四类问题。
1. mishear（听错）：内容或词和原文不一样，是因为没听对。地名、人名、数字、关键词听成别的音，都算这一类。right 必须是原文里真实出现的词，一字不差地照抄原文。
2. typo（打错）：音听对了，但假名漏字、多字，或者汉字选错。${hasVoice ? "标着「声」的文是语音识别的结果，不要报 typo。" : ""}
3. grammar（文法）：助词、活用、时态、搭配不对。
4. missing（没写到）：这一段最关键的一件事完全没提到。每段最多一条，只提示该再听哪里，不要直接说出答案。
约定：
・学生是用自己的话概括，不需要和原文逐字一样。说法不同但意思对，就不是错。不要硬找错，没有就返回空数组。
・全部用平假名写、没有句号、口语化，都不算错。
・学生的词和原文对不上时，先想是不是把原文里发音相近的词听错了。绝不能把听错的词当成正确的词留着。
・wrong 必须是学生文里连续的一小段，一字不差。越短越好，只包含错的部分。
・zh 用简体中文，一两句，具体说错在哪里，不堆术语。
・reading 写 right 的平假名读法。
・只输出 JSON，不要代码块：{"errors":[{"part":1,"kind":"mishear|typo|grammar|missing","wrong":"","right":"","reading":"","zh":""}]}
part 是段的编号；全体的文用 "w"。missing 的 wrong 留空，right 写一个日语短语说明缺的是哪方面（例：「場所」「理由」）。`;
  const user = [`原文：\n${parts.map((p, i) => `【${i + 1}】\n${inPart(p, i).map((l) => l.text).join("\n") || "（なし）"}`).join("\n")}`,
    `学生の文：\n${texts.map((x) => `【${x.row === "w" ? "w（全体）" : x.row + 1}】${x.mode === "voice" ? "〔声〕" : hasType ? "〔書〕" : ""}${x.text}`).join("\n")}`].join("\n\n");
  return [{ role: "system", content: system }, { role: "user", content: user }];
}
export function parseCheck(content, { ep, lines, texts }) {
  const raw = String(content || ""), a = raw.indexOf("{"), b = raw.lastIndexOf("}"); if (a < 0 || b <= a) return null;
  let data; try { data = JSON.parse(raw.slice(a, b + 1)); } catch { return null; }
  if (!data || !Array.isArray(data.errors)) return null;
  const parts = partsOf(ep), s = (x, n) => String(x ?? "").trim().slice(0, n), out = [], seen = new Set(), missing = new Set();
  for (const e of data.errors.slice(0, 20)) {
    if (!e || typeof e !== "object") continue;
    const row = String(e.part) === "w" ? "w" : Number(e.part) - 1, src = texts.find((x) => x.row === row); if (!src) continue;
    const part = row === "w" ? { a: ep.segmentStartSec, b: ep.segmentEndSec } : parts[row], own = lines.filter((l) => l.t < part.b && l.t >= part.a - 1);
    let kind = s(e.kind, 10); const wrong = s(e.wrong, 200), right = s(e.right, 200), zh = s(e.zh, 500), reading = s(e.reading, 100);
    if (kind === "missing") { if (row === "w" || missing.has(row) || !right) continue; missing.add(row); out.push({ id: `${row}-m`, row, kind, wrong: "", right, reading: "", zh, t: own[0]?.t ?? part.a, end: part.b }); continue; }
    if (!["mishear", "typo", "grammar"].includes(kind) || !wrong || !right || wrong === right || !src.text.includes(wrong)) continue;
    const key = normJa(right), line = key ? (own.find((l) => normJa(l.text).includes(key)) || lines.find((l) => normJa(l.text).includes(key))) : null;
    if (kind === "mishear" && !line) continue; // 原文に無い言葉には直さない
    if (kind === "typo" && src.mode === "voice") continue;
    const id = `${row}-${kind[0]}-${out.length}`; if (seen.has(`${row}|${wrong}`)) continue; seen.add(`${row}|${wrong}`);
    const at = kind === "grammar" ? null : line, i = at ? lines.indexOf(at) : -1;
    out.push({ id, row, kind, wrong, right, reading: normJa(reading) === key ? "" : reading, zh, t: at ? at.t : null, end: at ? Math.min(ep.segmentEndSec, lines[i + 1]?.t ?? at.t + 8) : null });
  }
  return out;
}
