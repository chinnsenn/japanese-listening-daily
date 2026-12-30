// 用户故事 S1〜S16 を、実際の操作で確かめる。{ 名前: async ({ b, phone, ok, person, open }) => {} }
import { yt, ctl, until, row, saved, wide, OWNER, BASE } from "./lib.mjs";
const TEXT = ["藤い市というところに来ています", "橋の写真を撮るために、朝5時に起きました", "町の名物はレンコンです"], DAY = () => new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10);
const FIXES = { errors: [{ part: 1, kind: "mishear", wrong: "藤い市", right: "岩国市", reading: "いわくにし", zh: "地名听错了。" }, { part: 2, kind: "typo", wrong: "起き", right: "出ました", zh: "编造的" }, { part: 3, kind: "mishear", wrong: "名物", right: "存在しない言葉", zh: "编造的" }] };
export const toWrite = async (p) => { await p.click("#start"); await p.click("#listen-go"); await p.waitForSelector(".rates", { timeout: 40000 }); await p.click(".rates button:nth-child(3)"); await p.waitForSelector("#row-0"); };
export const quickWrite = async (p) => { await p.evaluate((d) => { location.hash = `#/${d}/write`; }, DAY()); await p.waitForSelector("#row-0"); };

export const stories = {
  "S1 開くと、次にすることが1つだけ大きく出る": async ({ p, phone, ok }) => {
    const box = await p.locator("#start").boundingBox(), h = p.viewportSize().height; ok(box && box.y + box.height <= h, `主ボタンがスクロールなしで見える（${Math.round(box.y + box.height)} / ${h}）`);
    ok(await p.locator(".home .btn-go").count() === 1, "主ボタンは1つ"); ok((await p.locator(".plan .line").innerText()).includes("今日は完了"), "完了の線がある"); ok(/約\d分/.test(await p.locator(".plan").innerText()), "かかる時間が書いてある");
    ok(!await wide(p), "横にはみ出さない");
  },
  "S3 止めないで1回聞く。？は音を止めない。書くと止まり、残すと続く": async ({ p, ok }) => {
    await p.click("#start"); ok(await p.locator("#listen-go").count() === 1, "始める前は、聞き始めるだけ"); ok((await yt(p)).st !== 1, "勝手に鳴らない"); await p.click("#listen-go"); await until(async () => (await yt(p)).st === 1, "再生");
    await until(async () => (await yt(p)).at > 32, "少し進む"); await p.click("[data-mark]"); ok((await yt(p)).playing, "？を押しても止まらない"); ok(await p.locator(".marks li").count() === 1, "印が付く");
    const t = (await yt(p)).at; await p.locator("#memo").pressSequentially("れんこん"); ok(!(await yt(p)).playing, "書き始めると止まる"); await p.press("#memo", "Enter"); await until(async () => (await yt(p)).playing, "残すと続きから");
    const m = await p.evaluate(() => window.__jl.day.value.marks.find((x) => x.word).t); ok(m <= t && m >= t - 12, `時刻は少し前に戻す（${m} / ${t}）`);
    ok((await yt(p)).at >= t - 3, "最初からではなく、止めた所から"); await p.waitForSelector(".rates", { timeout: 40000 }); ok(await p.locator(".rates button").count() === 5, "5つから選ぶ"); await p.click(".rates button:nth-child(3)"); await p.waitForSelector("#row-0"); ok(true, "選ぶと②へ");
    await saved(p); const w = await ctl({ sql: "SELECT heard_text w FROM uncertain_words" }); ok(w.length === 1 && w[0].w === "れんこん", "言葉がサーバーにも残る");
  },
  "S3 途中で離れても、続きから聞ける": async ({ c, p, open, ok }) => {
    await p.click("#start"); await p.click("#listen-go"); await until(async () => (await yt(p)).at > 40, "進む"); await p.click(".back"); await p.waitForSelector("#start"); ok((await p.innerText("#start")).includes("続き"), "続きから、と出る"); const q = await open(c); await q.click("#start"); await q.click("#listen-go"); await until(async () => (await yt(q)).playing && (await yt(q)).st === 1, "再生"); ok((await yt(q)).at > 36, "前の所から");
  },
  "S4 ②は最初から3つとも書ける。何をしても文が残る": async ({ c, p, open, ok, phone }) => {
    await toWrite(p); for (let i = 0; i < 3; i++) ok(await row(p, i).isVisible(), `${i + 1}つ目の欄がある`);
    for (let i = 0; i < 3; i++) { await row(p, i).click(); await p.keyboard.type(TEXT[i]); } const all = () => p.evaluate(() => [0, 1, 2].map((i) => document.getElementById(`row-${i}`).value));
    ok(JSON.stringify(await all()) === JSON.stringify(TEXT), "3つとも別の文"); await p.locator(".row .gutter").nth(1).click(); await p.waitForTimeout(300); ok(JSON.stringify(await all()) === JSON.stringify(TEXT), "もう一度聞いても残る");
    await p.locator(".mode button").nth(1).click(); await p.locator(".mode button").first().click(); ok(JSON.stringify(await all()) === JSON.stringify(TEXT), "話す／書くを切り替えても残る");
    await saved(p); ok((await p.locator(".row").first().innerText()).includes("保存しました"), "保存した時刻が出る"); await p.reload(); await p.waitForSelector("#row-0"); await p.waitForTimeout(300); ok(JSON.stringify(await all()) === JSON.stringify(TEXT), "開き直しても、同じ場所で残る");
    ok(await p.locator(".ok-line").first().innerText().then((x) => x.includes("完了")), "完了と出る"); const r = await ctl({ sql: "SELECT status, chunk_retells_json j FROM progress" }); ok(r[0].status === "done" && JSON.parse(r[0].j).length === 3, "今までの表にも完了が入る"); ok(!await wide(p), "横にはみ出さない");
  },
  "S4 書いている行は、画面の真ん中に来る": async ({ p, phone, ok }) => {
    await toWrite(p); if (phone) await p.setViewportSize({ width: 390, height: 510 }); await row(p, 1).click(); await p.keyboard.type("橋の写真を"); await p.waitForTimeout(700); const d = await p.evaluate(() => { const s = document.querySelector(".scroll").getBoundingClientRect(), f = document.getElementById("row-1").getBoundingClientRect(); return { off: (f.top + f.height / 2) - (s.top + s.height / 2), h: s.height, vis: f.top >= s.top && f.bottom <= s.bottom }; });
    ok(d.vis, "見えている"); ok(Math.abs(d.off) < d.h * 0.3, `真ん中の近く（${Math.round(d.off)}px / ${Math.round(d.h)}）`);
  },
  "S5 全体の文：40字で1つ終わり。参考の文は、自分で開くまで見えない": async ({ p, ok }) => {
    await quickWrite(p); await p.click("#open-whole"); ok(await p.locator(".whole details[open]").count() === 0, "参考は閉じている"); await p.click("#whole"); await p.keyboard.type("短い文です"); await p.waitForTimeout(100); ok((await p.locator(".whole .tail").innerText()).includes("/ 40字"), "あと何字か出る");
    await p.keyboard.type("。話す人は岩国市というところに来ています。橋の写真を撮るために朝早く家を出ました。"); await until(() => p.locator(".row.whole.ok").count(), "終わりの印"); await saved(p); const r = await ctl({ sql: "SELECT retell_done d, retell_score s, retell_mode m FROM progress" }); ok(r[0].d === 1 && r[0].s > 0 && r[0].m === "type", "点と一緒に残る");
  },
  "S6 問題 → 原文と並べる → AIは原文と比べて、聞き違いを分ける。無い言葉には直さない": async ({ p, ok }) => {
    await ctl({ ai: JSON.stringify(FIXES) }); await quickWrite(p); for (let i = 0; i < 3; i++) { await row(p, i).click(); await p.keyboard.type(TEXT[i]); } await p.click("#to-check");
    ok(!(await p.locator(".scroll").innerText()).includes("岩国市で"), "原文はまだ出ない"); for (const k of [1, 1, 3, 1]) { await p.locator(".opts button").nth(k - 1).click(); ok(await p.locator(".explain .zh").count() === 1, "中国語の説明がすぐ出る"); await p.click("#q-next"); }
    ok((await p.locator(".quiz h1").innerText()).includes("3つ合って"), "合った数"); await p.click("#open-text"); await p.waitForSelector("#pairs"); ok(await p.locator(".pair").count() === 3, "3つに並ぶ"); ok((await p.locator(".pair").first().innerText()).includes("岩国市というところに来ています"), "原文が横にある");
    await p.click("#ai-check"); await p.waitForSelector(".fixrow"); const t = await p.locator(".fixes").allInnerTexts(); ok(t.join().includes("聞き違い") && t.join().includes("岩国市"), "聞き違いと、正しい言葉"); ok(!t.join().includes("存在しない言葉"), "原文に無い直しは出ない");
    await p.locator(".fixrow .btn").first().click(); await until(async () => (await yt(p)).st === 1, "その数秒を聞く"); const a = await yt(p); ok(Math.abs(a.t - 29) < 6, `その文の所から（${a.t}）`); await until(async () => !(await yt(p)).playing, "そこで止まる"); ok((await yt(p)).at <= 38, "先へ行かない");
    const before = await p.evaluate(() => window.__jl.cur && document.querySelectorAll(".fixrow").length); await p.locator(".fixrow .link").first().click(); ok(await p.locator(".fixrow").count() === before - 1, "違うと思ったら外せる"); await p.locator(".toast button").click(); await until(async () => await p.locator(".fixrow").count() === before, "元に戻せる");
    const sent = (await ctl({})).find((x) => x.m === "AI").b.messages.map((m) => m.content).join(); ok(sent.includes("岩国市というところに来ています") && sent.includes("藤い市"), "原文と自分の文の両方を送っている");
  },
  "S7 印は原文の上に出る。選んだ言葉は明日に入る。3枚まで": async ({ p, ok, phone }) => {
    await toWrite(p); await p.click("[data-mark]"); await row(p, 0).click(); await p.keyboard.type(TEXT[0]); await p.click("#to-check"); await p.click("#open-text"); await p.waitForSelector("#pairs");
    await p.evaluate(() => { const e = [...document.querySelectorAll(".org .print")].find((x) => x.textContent.includes("レンコンという")).firstChild, i = e.textContent.indexOf("レンコン"), r = document.createRange(); e.parentElement.scrollIntoView({ block: "center" }); r.setStart(e, i); r.setEnd(e, i + 4); const s = getSelection(); s.removeAllRanges(); s.addRange(r); });
    await p.waitForSelector(".picker"); const x = await p.locator(".picker").boundingBox(); ok(x.x >= 0 && x.x + x.width <= p.viewportSize().width + 1, "道具が画面の中に出る"); await p.locator(".picker button", { hasText: "明日もう一度" }).click(); await until(async () => (await p.locator(".tray").innerText()).includes("レンコン"), "一覧に入る");
    await saved(p); const c = await ctl({ sql: "SELECT card_json j, due_date d FROM cards" }); ok(c.some((k) => JSON.parse(k.j).answer === "レンコン"), "カードになる"); ok(c[0].d > DAY(), "明日出る");
  },
  "S2 昨日の続き：聞く・書く・見る。飛ばしてもよい": async ({ c, p, open, ok }) => {
    await quickWrite(p); await row(p, 0).click(); await p.keyboard.type(TEXT[0]); await saved(p); const ep = (await ctl({ sql: "SELECT id FROM episodes ORDER BY date DESC LIMIT 1 OFFSET 1" }))[0].id;
    for (const [i, w] of ["岩国市", "レンコン"].entries()) await ctl({ sql: `INSERT INTO cards (episode_id, user_email, source, card_json, due_date) VALUES (${ep}, '${OWNER}', 's${i}', '${JSON.stringify({ kind: "mishear", front: `今、＿＿＿＿です。`, answer: w, reading: "よみ", mine: "x", full: `今、${w}です。`, zh: "讲解", t: 29, end: 37 })}', '${DAY()}') RETURNING 1` }); await ctl({ sql: "DELETE FROM day_fields RETURNING name" }); await ctl({ sql: "DELETE FROM progress RETURNING 1" });
    const q = await open(c); ok((await q.locator(".plan").innerText()).includes("2枚だけ"), "表紙に枚数"); await q.click("#start"); await q.waitForSelector("#warm-in"); ok(!(await q.locator(".scroll").innerText()).includes("岩国市"), "先に答えは出ない"); await q.locator(".clip").click(); await until(async () => (await yt(q)).st === 1, "その数秒を聞く"); const v = await yt(q); ok(v.vid === "video000008" && v.t >= 28, `昨日の動画の、その所（${v.vid} ${v.t}）`);
    await q.fill("#warm-in", "岩国市"); await q.click("#warm-open"); ok((await q.locator(".answer").innerText()).includes("合っています"), "合っていると分かる"); await q.click("#warm-ok"); await q.click("#warm-open"); await q.click("#warm-no"); ok((await q.locator(".res").innerText()).includes("明日もう一度出します"), "いつまた出るか分かる"); await q.waitForTimeout(300);
    const r = await ctl({ sql: "SELECT streak, last_on FROM cards ORDER BY id" }); ok(r[0].streak === 1 && r[1].streak === 0 && r[0].last_on === DAY(), "答えが残る"); await q.click("#warm-end"); await q.waitForSelector("#listen-go"); await q.click("#listen-go"); await until(async () => (await yt(q)).st === 1, "今日の動画"); ok((await yt(q)).vid === "video000009", "今日の動画に戻る");
  },
  "S8 使う：書き取りは答えを見るまで文が無い。文の形はAIが見る": async ({ p, ok }) => {
    await quickWrite(p); await p.evaluate((d) => { location.hash = `#/${d}/use`; }, DAY()); await p.waitForSelector("#dict-hear"); ok(!(await p.content()).includes("あんまり人がいないんですけど、朝は"), "書き取りの文はページのどこにも無い");
    await p.click("#dict-hear"); await until(async () => (await yt(p)).st === 1, "聞く"); await p.fill("#use-l0", "あんまり人がいないけど、朝は静かでいいですね"); await p.click("#dict-check"); ok((await p.locator(".card").innerText()).includes("%書けました"), "どれだけ書けたか"); await p.locator(".pick").first().click(); await p.locator(".foot .link").first().click();
    ok((await p.locator(".card h1").innerText()).includes("どこに住んで"), "質問が出る"); await p.fill("#use-f0", "私は鎌倉というところに住んでいます。"); await ctl({ ai: '{"verdict":"ok","usedFrame":true,"errors":[],"corrected":"","comment":"句型用上了。"}' }); await p.click("#frame-check"); await p.waitForSelector(".verdict.ok"); ok(true, "使えたと出る"); await p.click("#use-next"); ok(await p.locator("#use-f1").count() === 1, "次の形へ");
    await saved(p); const r = await ctl({ sql: "SELECT shadowing_json s, dictations_json d FROM progress" }); ok(JSON.parse(r[0].s)[0] === true && JSON.parse(r[0].d)[0].self === "ok", "今までの表にも入る");
  },
  "S9 もう一段と自由練習は、今日の点を変えない": async ({ p, ok }) => {
    await quickWrite(p); await row(p, 0).click(); await p.keyboard.type(TEXT[1]); await saved(p); const before = await ctl({ sql: "SELECT output_score o, status s, chunk_retells_json c FROM progress" });
    await p.evaluate((d) => { location.hash = `#/${d}/extra/1`; }, DAY()); await p.waitForSelector("#ex-0-0"); await p.fill("#ex-0-0", "お店の話をしています"); await p.click("#extra-end"); await saved(p); const after = await ctl({ sql: "SELECT output_score o, status s, chunk_retells_json c, extra_progress_json x FROM progress" }); ok(after[0].o === before[0].o && after[0].c === before[0].c, "点も文も同じ"); ok(JSON.parse(after[0].x)[0].chunkRetells[0].transcript.includes("お店"), "もう一段の文は別に残る");
  },
  "S9 声でもう一度：前の回を声で。いつもの出し方も、その日の記録も変わらない": async ({ c, open, ok }) => {
    const e = (await ctl({ sql: "SELECT id, date FROM episodes ORDER BY date DESC LIMIT 1 OFFSET 2" }))[0]; await ctl({ sql: `INSERT INTO progress (episode_id, user_email, blind_done, status, retell_done, retell_mode, retell_transcript, retell_score) VALUES (${e.id}, '${OWNER}', 1, 'done', 1, 'type', '話す人は町を歩いています。', 60) RETURNING 1` });
    const all = () => ctl({ sql: "SELECT * FROM progress" }), before = JSON.stringify(await all()), p = await open(c, "#/practice"), mode = () => p.evaluate(() => localStorage.getItem("jld-output-mode"));
    await p.locator(".voice-later .btn").first().click(); await p.waitForSelector("[data-hold]"); ok((await p.locator(".mode button").nth(1).getAttribute("aria-pressed")) === "true", "話す、になっている"); ok(await mode() === "type", "いつもの出し方は、書く、のまま");
    const b = await p.locator("[data-hold]").first().boundingBox(); await p.mouse.move(b.x + 20, b.y + 10); await p.mouse.down(); await p.waitForTimeout(900); await p.mouse.up(); await until(async () => (await p.inputValue("#free-retell")).length > 0, "文字になる"); await saved(p);
    await p.click("#free-end"); await p.waitForSelector(".practice"); await p.waitForTimeout(300); const f = await ctl({ sql: "SELECT mode m, input_mode i FROM free_sessions" }); ok(f.length === 1 && f[0].m === "retell" && f[0].i === "voice", "自由練習に1回残る"); ok(JSON.stringify(await all()) === before, "その日の記録は、1つも変わらない");
    await p.evaluate((d) => { location.hash = `#/${d}/write`; }, DAY()); await p.waitForSelector("#row-0"); ok((await p.locator(".mode button").nth(0).getAttribute("aria-pressed")) === "true", "今日の②は、書く、のまま"); ok(await mode() === "type", "残した設定も同じ");
  },
  "S13 前の画面がこの端末に残した下書きも、④で続きが書ける": async ({ c, p, open, ok }) => {
    await p.evaluate((d) => { localStorage.setItem(`jld-free-${d}-answer-0`, "東京に住んでいます"); localStorage.setItem(`jld-free-${d}-frame-1`, "あんまり時間がないんですけど"); }, DAY());
    const q = await open(c, `#/${DAY()}/use`); await q.locator(".dots button").nth(2).click(); ok(await q.inputValue("#use-f0") === "東京に住んでいます", "答えの下書き"); await q.locator(".dots button").nth(3).click(); ok(await q.inputValue("#use-f1") === "あんまり時間がないんですけど", "自分の文の下書き");
    await saved(q); ok((await ctl({ sql: "SELECT count(*) n FROM day_fields WHERE name LIKE 'use-f%'" }))[0].n === 2, "サーバーにも残る"); ok((await q.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith("jld-free-")).length)) === 0, "二重に残さない"); ok(!q.errs.length, q.errs.join());
  },
  "S10 復習：練習した回だけ、1つずつ。終わると次の日まで勧めない": async ({ c, p, open, ok }) => {
    const e = (await ctl({ sql: "SELECT id, date FROM episodes ORDER BY date DESC LIMIT 1 OFFSET 4" }))[0]; await ctl({ sql: `INSERT INTO progress (episode_id, user_email, blind_done, status, retell_done) VALUES (${e.id}, '${OWNER}', 1, 'done', 1) RETURNING 1` });
    const q = await open(c, "#/practice"); await q.waitForSelector("#rev-start"); ok((await q.locator(".today-rev h1").innerText()).includes("第5回"), "練習した回だけ"); ok(!/遅れ/.test(await q.innerText(".scroll")), "遅れ、とは書かない"); await q.click("#rev-start"); await q.waitForSelector("#rev-in"); ok(!(await q.innerText(".scroll")).includes("岩国市"), "原文は後");
    for (let i = 0; i < 3; i++) { await q.fill("#rev-in", `復習の文${i + 1}です。`); await q.click("#rev-open"); await q.waitForSelector(".foot.three"); await q.locator(".foot.three .btn").nth(i).click(); } ok((await q.innerText("h1")).includes("終わりました"), "終わり"); await q.waitForTimeout(300); const r = await ctl({ sql: "SELECT sentences_json s, done_at d, offset_days o FROM reviews" }); ok(r.length === 1 && r[0].d && JSON.parse(r[0].s)[1] === "復習の文2です。", "文と、終わった日が残る");
    await q.click("#rev-end"); await until(async () => (await q.innerText(".scroll")).includes("今日の復習は終わりました"), "今日はもう勧めない");
  },
  "S11 記録：棚から、その日のページ。前の記録もそのまま見える": async ({ c, p, open, ok }) => {
    const e = (await ctl({ sql: "SELECT id, date FROM episodes ORDER BY date DESC LIMIT 1 OFFSET 2" }))[0]; await ctl({ sql: `INSERT INTO progress (episode_id, user_email, blind_done, status, retell_done, retell_transcript, retell_score, first_listen_pct, score, answers_json, notes) VALUES (${e.id}, '${OWNER}', 3, 'done', 1, '前の画面で残した全体の文です', 77, 60, 3, '[0,1,2,1]', '前のひとこと') RETURNING 1` }); await ctl({ sql: `INSERT INTO uncertain_words (episode_id, user_email, heard_text, at_sec, status, reading, meaning) VALUES (${e.id}, '${OWNER}', 'シャキ', 100, '已讲解', 'しゃき', '脆脆的') RETURNING 1` });
    const q = await open(c, "#/records"); await q.waitForSelector(".grid"); ok(await q.locator(".curves svg path").count() >= 2, "点の線"); await q.locator(`.book[aria-label*="第7回"]`).click(); await q.waitForSelector(".dp"); const t = await q.innerText(".dp"); ok(t.includes("前の画面で残した全体の文です") && t.includes("前のひとこと") && t.includes("脆脆的"), "前の文・ひとこと・言葉の説明が見える"); await q.goBack(); await q.waitForSelector(".grid"); ok(true, "ブラウザの戻るで棚に戻る"); ok(!await wide(q), "横にはみ出さない");
  },
  "S13 2台：食い違っても両方残り、選び直せる": async ({ b, p, person, open, ok }) => {
    const c2 = await person(b, { phone: true }), q = await open(c2); await quickWrite(p); await quickWrite(q); await row(p, 1).click(); await p.keyboard.type("パソコンで先に書いた文"); await saved(p);
    await c2.setOffline(true); await row(q, 1).click(); await q.keyboard.type("スマホの文"); await q.waitForTimeout(300); ok(!(await q.locator(".row").nth(1).innerText()).includes("保存しました"), "切れている時に「保存しました」と言わない"); await row(p, 1).click(); await p.keyboard.press("End"); await p.keyboard.type("を、もっと直した"); await saved(p); await p.evaluate(() => document.activeElement.blur()); await q.evaluate(() => document.activeElement.blur()); await c2.setOffline(false); await q.evaluate(() => window.dispatchEvent(new Event("online"))); await saved(q);
    await until(async () => await row(q, 1).inputValue() === "パソコンで先に書いた文を、もっと直した", "新しい方が残る"); ok((await q.locator(".other").innerText()).includes("スマホの文"), "古い方も見える"); await q.locator(".other .link").click(); await until(async () => await row(q, 1).inputValue() === "スマホの文", "選び直せる"); await saved(q);
    await p.reload(); await p.waitForSelector("#row-1"); await until(async () => await row(p, 1).inputValue() === "スマホの文", "もう1台にも出る"); await c2.close();
  },
  "S13 ネットが切れても書ける。つながったら送る": async ({ c, p, ok }) => {
    await quickWrite(p); await ctl({ fail: 1 }); await row(p, 0).click(); await p.keyboard.type("サーバーがだめな時の文"); await p.waitForTimeout(1300); ok(!(await p.locator(".row").first().innerText()).includes("保存しました"), "うそを言わない"); await p.reload(); await p.waitForSelector("#row-0"); await until(async () => await row(p, 0).inputValue() === "サーバーがだめな時の文", "開き直しても残る"); await ctl({ fail: 0 }); await p.evaluate(() => window.dispatchEvent(new Event("online"))); await saved(p); const r = await ctl({ sql: "SELECT value_json v FROM day_fields WHERE name = 'row-0'" }); ok(JSON.parse(r[0].v).text === "サーバーがだめな時の文", "届いた");
  },
  "S14 AIに聞く：流れて出る。鍵は画面に無い": async ({ p, ok }) => {
    await ctl({ ai: "「〜ために」表示**目的**。\n例：写真を撮るために行きます。" }); await p.click("#ai-open"); await p.waitForSelector(".ai form"); await p.locator(".ai textarea").fill("「ために」は？"); await p.locator(".ai form .btn").click(); await until(async () => (await p.locator(".ai-b").innerText()).includes("写真を撮るために"), "返事"); ok(await p.locator(".ai-b b", { hasText: "目的" }).count() === 1, "太字が効く"); ok(!(await p.content()).includes("never-in-the-browser"), "鍵が無い"); ok(!await wide(p), "横にはみ出さない");
  },
  "S16 ログインしていない人・別の人には、原文も記録も見えない": async ({ b, p, person, open, ok }) => {
    await quickWrite(p); await row(p, 0).click(); await p.keyboard.type("持ち主だけの文です"); await saved(p);
    for (const as of ["friend@example.com", null]) { const c = await person(b, { as }), q = await open(c); await quickWrite(q); ok(await row(q, 0).inputValue() === "", `${as || "ログイン前"}：文が空`); await row(q, 0).click(); await q.keyboard.type("自分の文を書きます"); await q.click("#to-check"); await q.click("#open-text"); await q.waitForSelector("#pairs"); const t = await q.content(); ok(!t.includes("お店はまだ開いていません") && !t.includes("持ち主だけの文"), "原文が無い"); if (!as) { ok((await q.innerText(".scroll")).includes("ログインすると"), "ログインの案内"); const D = DAY(); await c.addCookies([{ name: "as", value: encodeURIComponent("friend2@example.com"), url: BASE }]); const z = await open(c, `#/${D}/write`); await until(async () => await row(z, 0).inputValue() === "自分の文を書きます", "ログイン前の文が続く"); await saved(z); } await c.close(); }
  },
  "はじめの1回だけ、出し方を選ぶ": async ({ b, person, open, ok }) => {
    const c = await person(b, { first: true, as: null }), q = await open(c); await q.waitForSelector(".bigpick"); await q.locator(".bigpick").nth(1).click(); ok(await q.evaluate(() => window.__jl.prefs.value.mode) === "voice", "話すを選べる"); const z = await open(c); await z.waitForTimeout(300); ok(await z.locator(".sheet").count() === 0, "次は出ない"); await c.close();
  },
};
