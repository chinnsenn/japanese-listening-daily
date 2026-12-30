// サーバーとの話。失敗しても投げない：{ ok, status, data }。つながらない時は status 0。
import { signal } from "./lib.js";
export const online = signal(typeof navigator === "undefined" || navigator.onLine !== false);
export async function api(path, { method = "GET", body, raw, type, keepalive = false, signal: stop, ms = 25000 } = {}) {
  const c = new AbortController(), t = setTimeout(() => c.abort(), ms); stop?.addEventListener("abort", () => c.abort(), { once: true });
  try {
    const r = await fetch(path, { method, keepalive, signal: c.signal, headers: { ...(raw ? { "content-type": type } : body !== undefined ? { "content-type": "application/json" } : {}) }, body: raw || (body !== undefined ? JSON.stringify(body) : undefined) });
    online.value = true;
    const json = (r.headers.get("content-type") || "").includes("json"), data = json ? await r.json().catch(() => null) : null;
    if (!json) return { ok: false, status: r.ok ? 502 : r.status, data: null, error: "うまくいきませんでした。もう一度試してください。" };
    return { ok: r.ok, status: r.status, data, error: r.ok ? "" : String(data?.error?.message || data?.error || `うまくいきませんでした（${r.status}）`) };
  } catch {
    if (!stop?.aborted && navigator.onLine === false) online.value = false;
    return { ok: false, status: 0, data: null, error: "ネットにつながりませんでした。もう一度試してください。" };
  } finally { clearTimeout(t); }
}
