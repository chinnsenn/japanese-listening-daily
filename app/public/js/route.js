// アドレスの # の後ろ。開き直しても、ブラウザの「戻る」でも、同じ場所に着く。
const DAY = /^\d{4}-\d{2}-\d{2}$/, STAGES = ["listen", "write", "check", "parse", "use", "end"];
const base = { tab: "today", stage: "home", dayPage: null, seg: 0, free: null, review: null };
export function parseRoute(hash) {
  const [a, b, c] = String(hash || "").replace(/^#\/?/, "").split("/");
  if (a === "practice") return { ...base, tab: "practice" };
  if (a === "records") return DAY.test(b || "") ? { ...base, tab: "records", dayPage: b, date: b } : { ...base, tab: "records" };
  if (a === "warm") return { ...base, stage: "warm" };
  if (a === "review" && DAY.test(b || "") && /^[37]$/.test(c || "")) return { ...base, tab: "practice", stage: "review", date: b, review: { date: b, offset: Number(c) } };
  if (DAY.test(a || "")) {
    if (STAGES.includes(b)) return { ...base, date: a, stage: b };
    if (b === "extra") return { ...base, date: a, stage: "extra", seg: c === "2" ? 1 : 0 };
    if (b === "free" && ["listen", "retell", "shadow"].includes(c)) return { ...base, date: a, stage: "free", free: { kind: c } };
  }
  return base;
}
export function routeOf(u, date) {
  if (u.stage === "home") return u.tab === "today" ? "" : u.dayPage ? `#/records/${u.dayPage}` : `#/${u.tab}`;
  if (u.stage === "warm") return "#/warm";
  if (u.stage === "review") return `#/review/${u.review.date}/${u.review.offset}`;
  if (u.stage === "extra") return `#/${date}/extra/${u.seg + 1}`;
  if (u.stage === "free") return `#/${date}/free/${u.free.kind}`;
  return `#/${date}/${u.stage}`;
}
