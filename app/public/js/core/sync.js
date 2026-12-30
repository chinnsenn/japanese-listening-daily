// 書いたものを失わないための部品。どの欄も「この端末に置く → サーバーへ送る」の順で、
// 送れるまで端末に残る。サーバーは欄ごとに新しい方を残し、食い違った古い文も返してくれる。
//   store: localStorage の形  send(date, body): { ok, status, data }  busy(name): 今その欄に書いているか
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
export function createSync({ store, send, clock = () => Date.now(), busy = () => false, onChange = () => {}, onState = () => {}, dev = "", delay = 800, timer = (f, ms) => setTimeout(f, ms), untimer = (t) => clearTimeout(t) }) {
  let who = "guest", running = null, wait = null, tries = 0;
  const days = new Map(), held = new Map();
  const PRE = "jld2:", key = (date, w = who) => `${PRE}${w}:${date}`;
  const read = (k) => { try { return JSON.parse(store.getItem(k)) || {}; } catch { return {}; } };
  const get = (date) => days.get(date) || {};
  const dirtyOf = (f) => Object.fromEntries(Object.entries(f).filter(([, x]) => x.dirty));
  // 端末に置くのは、まだ送れていない欄だけ。別のタブが置いた欄は消さない。
  function keep(date) {
    const old = read(key(date)), mine = get(date), out = dirtyOf(mine);
    for (const [n, f] of Object.entries(old)) if (!mine[n] || (f.dirty && f.at > mine[n].at)) out[n] = f;
    try { Object.keys(out).length ? store.setItem(key(date), JSON.stringify(out)) : store.removeItem(key(date)); return true; } catch { onState("full"); return false; }
  }
  const put = (date, next) => { days.set(date, next); keep(date); onChange(date); };
  const storedDates = (w = who) => { const out = [], pre = `${PRE}${w}:`; for (let i = 0; i < store.length; i++) { const k = store.key(i); if (k?.startsWith(pre)) out.push(k.slice(pre.length)); } return out; };

  function load(date, fields) {
    const cur = get(date), next = {}, left = read(key(date));
    for (const [n, r] of Object.entries(fields || {})) {
      const l = cur[n];
      if (l?.dirty) { next[n] = l; continue; }
      if (l && r.at < l.at) { next[n] = l; continue; } // 送った後に届いた、古い返事
      const f = { v: r.v, at: r.at, base: r.at, dev: r.dev || "", other: r.other || null };
      if (l && busy(n) && !same(l.v, r.v)) { held.set(`${date}|${n}`, f); next[n] = l; } else next[n] = f;
    }
    for (const [n, l] of Object.entries(cur)) if (l.dirty || (busy(n) && !next[n])) next[n] = l;
    for (const [n, l] of Object.entries(left)) if (l.dirty && (!next[n]?.dirty || l.at > next[n].at)) next[n] = l;
    put(date, next); if (Object.values(next).some((f) => f.dirty)) schedule(0);
    return next;
  }
  function set(date, name, v, { drop = false } = {}) {
    const cur = get(date), p = cur[name];
    put(date, { ...cur, [name]: { v, at: Math.max(clock(), (p?.at || 0) + 1), base: p?.base || 0, dirty: true, dev, drop: drop || Boolean(p?.dirty && p.drop), other: drop ? null : p?.other || null } });
    onState(who === "guest" ? "guest" : "saving"); schedule(delay);
  }
  // 書き終わって欄を離れた時：待たせていた、ほかの端末の文を入れる。
  function release(date, name) {
    const k = `${date}|${name}`, f = held.get(k); held.delete(k);
    if (f && !get(date)[name]?.dirty) put(date, { ...get(date), [name]: f });
  }
  function schedule(ms) { if (who === "guest") return; untimer(wait); wait = timer(() => { wait = null; flush(); }, ms); }
  async function push(date) {
    if (!days.has(date)) days.set(date, read(key(date)));
    const sent = dirtyOf(get(date)), names = Object.keys(sent); if (!names.length) return true;
    const me = who, res = await send(date, { now: clock(), dev, fields: names.map((name) => ({ name, v: sent[name].v, at: sent[name].at, base: sent[name].base || 0, ...(sent[name].drop ? { drop: true } : {}) })) });
    if (me !== who) return false;
    if (!res.ok) { onState(res.status === 401 ? "expired" : "local"); return res.status === 404 || res.status === 400 ? "drop" : false; }
    const next = { ...get(date) };
    for (const n of names) {
      const l = next[n], r = res.data.fields?.[n]; if (!l) continue;
      const still = l.at === sent[n].at;
      if (!r) { if (still) next[n] = { ...l, dirty: false }; continue; }
      const f = { v: r.v, at: r.at, base: r.at, dev: r.dev || "", other: r.other || null };
      if (still) { if (busy(n) && !same(l.v, r.v)) { held.set(`${date}|${n}`, f); next[n] = { ...l, dirty: false }; } else next[n] = f; }
      else if (same(r.v, sent[n].v)) next[n] = { ...l, base: r.at, at: Math.max(l.at, r.at + 1), drop: false, other: r.other || null };
      /* 送っている間に書き足し、しかもほかの端末が勝った時：base を変えない。次に送る時、食い違いとして残る */
    }
    put(date, next); return true;
  }
  function flush() {
    if (who === "guest") return Promise.resolve(false);
    if (running) return running.then(() => flush());
    const dates = [...new Set([...days.keys(), ...storedDates()])].filter((d) => Object.values({ ...read(key(d)), ...get(d) }).some((f) => f.dirty));
    if (!dates.length) return Promise.resolve(true);
    running = (async () => { let ok = true; for (const d of dates) { const r = await push(d); if (r === false) { ok = false; break; } } return ok; })().finally(() => { running = null; });
    return running.then((ok) => {
      if (!ok) { schedule([4000, 12000, 40000][Math.min(tries++, 2)]); return false; }
      tries = 0; const more = [...days.values()].some((x) => Object.values(x).some((f) => f.dirty));
      if (more) schedule(delay); else onState("saved"); return true;
    });
  }
  // ログインした時：ログイン前にこの端末で書いたものを、その人の記録に足す。
  function login(email) {
    const guest = storedDates("guest"); who = email || "guest"; days.clear(); held.clear();
    if (!email) return;
    for (const date of guest) {
      const g = read(key(date, "guest")), mine = read(key(date)); for (const [n, f] of Object.entries(g)) if (!mine[n] || f.at > mine[n].at) mine[n] = { ...f, dirty: true, base: 0 };
      try { store.setItem(key(date), JSON.stringify(mine)); store.removeItem(key(date, "guest")); } catch { onState("full"); }
    }
  }
  // 別のタブが書いた時
  function heard(k) { const pre = `${PRE}${who}:`; if (!k?.startsWith(pre)) return; const date = k.slice(pre.length); if (!days.has(date)) return;
    const next = { ...get(date) }; let hit = false; for (const [n, f] of Object.entries(read(k))) if (!busy(n) && (!next[n] || f.at > next[n].at)) { next[n] = f; hit = true; } if (hit) { days.set(date, next); onChange(date); } }
  return { load, set, get, release, flush, login, heard, storedDates, get who() { return who; }, get pending() { return [...days.keys(), ...storedDates()].some((d) => Object.values({ ...read(key(d)), ...get(d) }).some((f) => f.dirty)); } };
}
// 1回だけの記録（カードの答え・復習・自由練習）。つながらない時は順番に待たせて、後で送る。
export function createOutbox({ store, send, key = () => "jld2-out:guest" }) {
  let running = null; const read = () => { try { return JSON.parse(store.getItem(key())) || []; } catch { return []; } }, write = (l) => { try { l.length ? store.setItem(key(), JSON.stringify(l)) : store.removeItem(key()); } catch { /* 入らない時は、今回だけ送る */ } };
  const flush = () => running ||= (async () => { for (;;) { const [job] = read(); if (!job) return true; const r = await send(job); if (!r.ok && (r.status === 0 || r.status === 401 || r.status === 429 || r.status >= 500)) return false; write(read().filter((x) => x.id !== job.id)); } })().finally(() => { running = null; });
  return { add(path, method, body) { write([...read(), { id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`, path, method, body }]); return flush(); }, flush, get size() { return read().length; } };
}
