"use strict";

const app = document.getElementById("app");
const authArea = document.getElementById("auth-area");
const bottombar = document.getElementById("bottombar");
let loggedIn = false;
let userEmail = "";
let current = null; // { episode, progress, uncertainWords, checked }
let saveTimer = null;
let timerId = null;

const STATUS_LABEL = { not_started: "○ 未开始", in_progress: "● 进行中", done: "✓ 已完成" };
const STEPS = [
  { no: "01", name: "盲听抓结构", min: "4 分" },
  { no: "02", name: "结构题", min: "4 分" },
  { no: "03", name: "句型框架", min: "3 分" },
  { no: "04", name: "复述与套用", min: "6 分" },
  { no: "05", name: "短跟读 · 沉淀", min: "3 分" },
];
let curStep = 0;
const visited = new Set([0]);

function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  }[c]));
}

// Highlight ○○ slots in frame sentences (escape first, then wrap).
function frameHtml(text) {
  return esc(text).replace(/○○/g, '<span class="slot">○○</span>');
}

// 精读提取（第 5 步后折叠）：文型分级 / 常用表达 / 关键词。旧数据无此字段时不渲染。
function studyHtml(ep) {
  const sn = ep.studyNotes || {};
  const patterns = Array.isArray(sn.patterns) ? sn.patterns : [];
  const exprs = Array.isArray(sn.expressions) ? sn.expressions : [];
  const vocab = Array.isArray(sn.vocab) ? sn.vocab : [];
  if (!patterns.length && !exprs.length && !vocab.length) return "";
  const badge = (lv) => lv ? `<span class="lv lv-${esc(String(lv).slice(0, 2).toLowerCase())}">${esc(lv)}</span>` : "";
  return `
        <details class="study">
          <summary>精读提取（五步做完再看）<span class="study-count">文型 ${patterns.length} · 表达 ${exprs.length} · 关键词 ${vocab.length}</span></summary>
          <p class="hint">按 JLPT 等级标的固定句式和常用表达，认个脸熟就行，不用背。原句只引一句，替换例句换上你自己的生活说一遍。</p>
          ${patterns.length ? `<h3 class="section-title">固定句式（文型）</h3>
          ${patterns.map((x) => `
          <div class="study-item">
            <p class="study-head">${badge(x.level)}<span class="jp study-pattern">${esc(x.pattern)}</span></p>
            ${x.connection ? `<p class="study-sub">接续：<span class="jp">${esc(x.connection)}</span></p>` : ""}
            <p class="study-mean">${esc(x.meaning)}</p>
            ${x.original ? `<p class="study-orig jp">原句：${esc(x.original)}</p>` : ""}
            ${(x.examples || []).map((ex) => `<p class="study-ex jp">例：${esc(ex)}</p>`).join("")}
          </div>`).join("")}` : ""}
          ${exprs.length ? `<h3 class="section-title">常用表达 / 搭配</h3>
          ${exprs.map((x) => `
          <div class="study-item">
            <p class="study-head"><span class="jp study-pattern">${esc(x.text)}</span>${x.reading ? `<span class="study-reading jp">${esc(x.reading)}</span>` : ""}</p>
            <p class="study-mean">${esc(x.meaning)}</p>
            ${x.example ? `<p class="study-ex jp">例：${esc(x.example)}</p>` : ""}
          </div>`).join("")}` : ""}
          ${vocab.length ? `<h3 class="section-title">关键词（认读即可）</h3>
          <div class="vocab-grid">
          ${vocab.map((x) => `<p class="vocab-item">${badge(x.level)}<span class="jp vocab-word">${esc(x.word)}</span><span class="jp study-reading">${esc(x.reading || "")}</span><span class="vocab-mean">${esc(x.meaning)}</span></p>`).join("")}
          </div>` : ""}
        </details>`;
}

async function api(path, options = {}) {
  let res;
  try {
    res = await fetch(path, {
      headers: { "content-type": "application/json" },
      ...options,
    });
  } catch {
    throw new Error("网络没通，请求没发出去。检查网络后再重试。");
  }
  const data = await res.json().catch(() => ({}));
  if (res.status === 401) throw new Error("登录已过期，请重新登录后再保存。");
  if (!res.ok) throw new Error(data.error || `请求失败（${res.status}）`);
  return data;
}

function todayStr() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

// ---- theme ----
function renderThemeBtn() {
  document.querySelectorAll("[data-theme-choice]").forEach((b) =>
    b.classList.toggle("on", b.dataset.themeChoice === document.documentElement.dataset.theme));
}
document.querySelectorAll("[data-theme-choice]").forEach((b) => {
  b.onclick = () => {
    document.documentElement.dataset.theme = b.dataset.themeChoice;
    try { localStorage.setItem("jld-theme", b.dataset.themeChoice); } catch (e) { /* private mode */ }
    renderThemeBtn();
const themeToggle = document.getElementById("theme-toggle");
if (themeToggle) themeToggle.onclick = () => {
  const next = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
  document.documentElement.dataset.theme = next;
  try { localStorage.setItem("jld-theme", next); } catch (e) { /* private mode */ }
  renderThemeBtn();
};
  };
});
renderThemeBtn();

// ---- shared UI helpers: skeleton / empty / error / toast ----
function skeletonToday() {
  return `<div class="wrap" aria-hidden="true"><aside>
    <div class="skel skel-line" style="width:45%"></div><div class="skel skel-title"></div>
    <div class="skel skel-line" style="width:70%"></div><div class="skel skel-line"></div>
    <div class="skel skel-line" style="width:85%"></div></aside><main>
    <div class="skel skel-line" style="width:30%"></div><div class="skel skel-title" style="width:65%"></div>
    <div class="skel skel-player"></div><div class="skel skel-line"></div>
    <div class="skel skel-line" style="width:80%"></div></main></div>`;
}
function skeletonSheet(cards = 4) {
  return `<div class="sheet" aria-hidden="true"><div class="skel skel-title" style="width:40%"></div>${
    Array.from({ length: cards }, () => `<div class="skel skel-card"></div>`).join("")}</div>`;
}
function emptyState(glyph, title, text, actionsHtml = "") {
  return `<div class="empty-state view-in"><p class="glyph">${glyph}</p>
    <h2>${title}</h2><p>${text}</p>
    ${actionsHtml ? `<div class="actions">${actionsHtml}</div>` : ""}</div>`;
}
function errorState(err, retryId) {
  return emptyState("!", "没打开这一页", `${esc(err.message)}。你的记录还在，没有丢。`,
    `<button type="button" class="btn" id="${retryId}">重试</button>
     <button type="button" class="btn ghost" data-go-today>回今日练习</button>`);
}
function bindEmptyActions(retryFn) {
  const retry = app.querySelector("[id$='-retry']");
  if (retry && retryFn) retry.onclick = retryFn;
  app.querySelectorAll("[data-go-today]").forEach((b) => { b.onclick = () => showView("today"); });
  app.querySelectorAll("[data-go-login]").forEach((b) => { b.onclick = () => { location.href = "/api/login"; }; });
}
let toastTimer = null;
function showToast(text) {
  const el = document.getElementById("toast");
  if (!el) return;
  el.textContent = text;
  el.classList.add("on");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove("on"), 3200);
}

function renderAuth() {
  authArea.innerHTML = loggedIn
    ? `<span class="who">${esc(userEmail)}</span><button type="button" class="icon-btn" id="logout-btn">退出</button>`
    : `<button type="button" class="icon-btn" id="login-btn">登录</button>`;
  const loginBtn = document.getElementById("login-btn");
  if (loginBtn) loginBtn.onclick = () => { location.href = "/api/login"; };
  const logoutBtn = document.getElementById("logout-btn");
  if (logoutBtn) logoutBtn.onclick = () => { location.href = "/cdn-cgi/access/logout"; };
}

let currentView = "today";
document.querySelectorAll(".tab").forEach((tab) => {
  tab.onclick = () => showView(tab.dataset.view);
});

function showView(view, arg) {
  currentView = view;
  document.querySelectorAll(".tab").forEach((t) =>
    t.classList.toggle("on", t.dataset.view === view));
  bottombar.hidden = view !== "today";
  clearInterval(timerId);
  if (view === "today") renderEpisode(arg);
  else if (view === "calendar") renderCalendar(arg);
  else if (view === "history") renderHistory();
  else if (view === "words") renderWords();
}

function defaultProgress() {
  return {
    answers: [], score: null, blindDone: 0,
    shadowing: [false, false, false], missedWordsText: "",
    status: "not_started", notes: "",
  };
}

async function loadEpisode(date) {
  if (!date) {
    const { episodes } = await api("/api/episodes");
    if (!episodes.length) return null;
    const today = todayStr();
    const pick = episodes.find((e) => e.date <= today) || episodes[episodes.length - 1];
    date = pick.date;
  }
  return api(`/api/episodes/${date}`);
}

function goStep(i, dir) {
  curStep = Math.max(0, Math.min(STEPS.length - 1, i));
  visited.add(curStep);
  document.querySelectorAll(".panel").forEach((p) => {
    const on = Number(p.dataset.step) === curStep;
    p.classList.toggle("on", on);
    p.classList.toggle("from-next", on && dir === "next");
    p.classList.toggle("from-prev", on && dir === "prev");
  });
  document.querySelectorAll(".step-link").forEach((el, j) => {
    el.classList.toggle("on", j === curStep);
    el.classList.toggle("done", j !== curStep && visited.has(j));
  });
  const bar = document.getElementById("prog-bar");
  if (bar) bar.style.width = `${((curStep + 1) / STEPS.length) * 100}%`;
  const note = document.getElementById("prog-note");
  if (note) note.textContent = `第 ${curStep + 1} 步，共 5 步`;
  document.getElementById("where-no").textContent = STEPS[curStep].no;
  document.getElementById("where-name").textContent = STEPS[curStep].name;
  document.getElementById("prev-btn").style.visibility = curStep === 0 ? "hidden" : "visible";
  document.getElementById("next-btn").textContent =
    curStep === STEPS.length - 1 ? "完成今天" : "下一步";
  window.scrollTo({ top: 0, behavior: "smooth" });
  if (window.matchMedia("(max-width: 880px)").matches) {
    const link = document.querySelectorAll(".step-link")[curStep];
    const stepsEl = document.querySelector(".steps");
    if (link && stepsEl) stepsEl.scrollTo({
      left: link.offsetLeft - stepsEl.clientWidth / 2 + link.clientWidth / 2,
      behavior: "smooth",
    });
    updateStepsFade();
  }
}
function updateStepsFade() {
  const steps = document.querySelector(".steps");
  if (!steps) return;
  steps.classList.toggle("fade-l", steps.scrollLeft > 8);
  steps.classList.toggle("fade-r", steps.scrollLeft < steps.scrollWidth - steps.clientWidth - 8);
}
document.getElementById("dock-replay").onclick = () => { if (current) replaySegment(); };
document.getElementById("prev-btn").onclick = () => goStep(curStep - 1, "prev");
document.getElementById("next-btn").onclick = () => {
  if (curStep === STEPS.length - 1) {
    // Finish: mark done (only if still untouched status) and save.
    if (loggedIn && current && current.progress.status === "not_started") {
      setStatus("done");
    }
    scheduleSave();
    if (loggedIn) showToast("✓ 今天完成");
    return;
  }
  goStep(curStep + 1, "next");
};

function setStatus(value) {
  if (current) current.progress.status = value;
  document.querySelectorAll("[data-status]").forEach((b) =>
    b.classList.toggle("on", b.dataset.status === value));
}

async function renderEpisode(date) {
  app.innerHTML = skeletonToday();
  bottombar.hidden = true;
  let data;
  try {
    data = await loadEpisode(date);
  } catch (err) {
    app.innerHTML = errorState(err, "ep-retry");
    bindEmptyActions(() => renderEpisode(date));
    return;
  }
  if (!data) {
    app.innerHTML = emptyState("◎", "还没有练习", "每天早上 6 点准备新一期，明早再来。",
      `<button type="button" class="btn ghost" data-go-today>刷新看看</button>`);
    bindEmptyActions(null);
    return;
  }
  loggedIn = data.loggedIn;
  if (data.email) userEmail = data.email;
  renderAuth();
  current = {
    episode: data.episode,
    progress: data.progress || defaultProgress(),
    uncertainWords: data.uncertainWords || [],
    checked: data.progress?.score !== null && data.progress?.score !== undefined,
  };
  curStep = 0;
  visited.clear();
  visited.add(0);
  const ep = current.episode;
  const p = current.progress;
  const embed = `https://www.youtube-nocookie.com/embed/${encodeURIComponent(ep.videoId)}` +
    `?start=${ep.segmentStartSec}&end=${ep.segmentEndSec}&rel=0&cc_load_policy=0`;
  const watch = `https://www.youtube.com/watch?v=${encodeURIComponent(ep.videoId)}&t=${ep.segmentStartSec}s`;
  const missed = (p.missedWordsText || "").split("\n").slice(0, 3);
  while (missed.length < 3) missed.push("");
  const dis = loggedIn ? "" : "disabled";

  const transcriptBlock = (ep.transcriptText || ep.transcriptUrl) ? `
    <details>
      <summary>文本核对（盲听完再打开）</summary>
      ${ep.transcriptText ? `<p class="transcript jp">${esc(ep.transcriptText)}</p>` : ""}
      ${ep.transcriptLocator ? `<p>${esc(ep.transcriptLocator)}</p>` : ""}
      ${ep.transcriptUrl ? `<p><a href="${esc(ep.transcriptUrl)}" target="_blank" rel="noopener">官方文本页</a>。只对卡住的地方，不要逐句抄。</p>` : ""}
    </details>` : "";

  app.innerHTML = `
  <div class="wrap view-in">
    <aside class="rail">
      <p class="issue-no">第 ${ep.issueNo} 期 · ${esc(ep.date)}</p>
      <h1 class="ep-title jp">${esc(ep.title)}</h1>
      <p class="ep-meta">${esc(ep.channel)} · 片段 ${esc(ep.segmentLabel)}</p>
      ${ep.whyText ? `<p class="why">${esc(ep.whyText)}</p>` : ""}
      ${loggedIn ? "" : `<p class="why">现在是只读。登录后作答和记录按你的邮箱保存，只给你自己看。</p>`}
      <div class="budget">
        <h3>今天的时间预算</h3>
        ${STEPS.map((s) => `<div class="budget-row"><span>${s.name}</span><b>${s.min}</b></div>`).join("")}
        <div class="budget-total"><span>封顶，不听写</span><b>20 分</b></div>
      </div>
      <nav class="steps" id="step-nav">
        ${STEPS.map((s, i) => `
        <button type="button" class="step-link" data-i="${i}">
          <span class="no">${s.no}</span><span class="t">${s.name}</span><span class="m">${s.min}</span>
        </button>`).join("")}
      </nav>
      <div class="progress"><i id="prog-bar"></i></div>
      <p class="progress-note" id="prog-note">第 1 步，共 5 步</p>
    </aside>

    <main>
      <section class="panel" data-step="0">
        <p class="panel-kicker">STEP 01 · 约 4 分钟</p>
        <h2>盲听两遍，只抓结构</h2>
        <p class="lede">不暂停，不开字幕。不认识的词直接放过——你只需要听清下面三件事。整期 20 分钟封顶，不要逐句听写。</p>
        <div class="player-wrap">
          <div class="player"><iframe id="player" src="${embed}" title="YouTube" loading="lazy"
            allow="accelerometer; encrypted-media; picture-in-picture" allowfullscreen></iframe></div>
          <div class="audio-veil" id="audio-veil" role="button" tabindex="0" aria-label="音频模式，点按显示画面">
            <div><p class="big">音频模式</p><p>只听声音。点这里显示画面。</p></div>
          </div>
        </div>
        <div class="player-bar">
          <span class="seg">片段 ${esc(ep.segmentLabel)}</span>
          <button type="button" class="replay" id="replay-btn">↺ 从片段开头重播</button>
          <button type="button" class="replay" id="audio-mode-btn" aria-pressed="false">音频模式：关</button>
          <a href="${watch}" target="_blank" rel="noopener">在 YouTube 打开</a>
        </div>
        <p class="caption-note"><b>先关字幕。</b>播放器默认不开字幕，但你的 YouTube 账号偏好可能把它打开——看到字幕就点播放器的 CC 关掉，或者打开上面的音频模式遮住画面。</p>
        <div class="listen-for">
          <div><p class="q">听谁</p><p>谁在做什么？主体和对象是谁？</p></div>
          <div><p class="q">听否定</p><p>哪里说了「ない」「ません」？态度翻转在哪？</p></div>
          <div><p class="q">听因果</p><p>为什么做？结果怎么样？</p></div>
        </div>
        <ul class="checks">
          <li><label><input type="checkbox" id="blind-1" ${p.blindDone >= 1 ? "checked" : ""} ${dis}> 第一遍听完（没听懂的词已经放过了）</label></li>
          <li><label><input type="checkbox" id="blind-2" ${p.blindDone >= 2 ? "checked" : ""} ${dis}> 第二遍听完，能说出大意</label></li>
        </ul>
        ${transcriptBlock}
      </section>

      <section class="panel" data-step="1">
        <p class="panel-kicker">STEP 02 · 约 4 分钟</p>
        <h2>结构题</h2>
        <p class="lede">考主体与对象、肯定否定、原因结果、说话人意图，不考细节生词。题干和选项是日语，讲解是中文。</p>
        <div id="questions"></div>
        <div class="score-line">
          <button type="button" class="btn" id="check-answers">检查答案</button>
          <span class="score" id="score"></span>
        </div>
      </section>

      <section class="panel" data-step="2">
        <p class="panel-kicker">STEP 03 · 约 3 分钟</p>
        <h2>句型框架</h2>
        <p class="lede">带走框架，不背生词。空位里换上最简单的词，就能说你自己的事。</p>
        ${ep.expressions.map((e, i) => `
        <div class="frame">
          <span class="frame-no">FRAME ${i + 1}</span>
          <p class="frame-text jp">${frameHtml(e.text)}</p>
          ${e.reading ? `<p class="frame-mean jp">${esc(e.reading)}</p>` : ""}
          <p class="frame-mean">${esc(e.meaning)}</p>
          <p class="hint">开口说一句：把空位换成你自己的事，简单词就行。</p>
        </div>`).join("") || `<p class="hint">这一期没有句型框架。</p>`}
      </section>

      <section class="panel" data-step="3">
        <p class="panel-kicker">STEP 04 · 约 6 分钟</p>
        <h2>复述与套用</h2>
        <p class="lede">先自己开口说，再看参考。卡词就用描述绕开，不要停下来查词。</p>
        <div class="timer-row">
          <span class="timer" id="timer">1:00</span>
          <button type="button" class="btn ghost" id="timer-btn">开始 60 秒复述</button>
          <button type="button" class="replay" id="replay-btn-2">↺ 再听一遍片段</button>
        </div>
        <ul class="prompt-list">
          <li><span class="no">1</span><span>用自己的话复述这一段：谁做了什么、为什么、结果怎么样。</span></li>
          <li><span class="no">2</span><span>套到你身上：用上一步的框架，说你自己的事。</span></li>
          <li><span class="no">3</span><span>说不出的词，描述它的样子或用途，绕过去。</span></li>
        </ul>
        <details>
          <summary>复述与套用参考（自己说完再打开）</summary>
          <p class="jp">${esc(ep.retellText)}</p>
          <p class="jp">${esc(ep.applyText)}</p>
        </details>
      </section>

      <section class="panel" data-step="4">
        <p class="panel-kicker">STEP 05 · 约 3 分钟</p>
        <h2>短跟读 · 沉淀</h2>
        <p class="lede">只挑 1～2 句关键句跟读，不整段跟。没听懂的词只记真正卡住理解的，最多三个，其余放过。</p>
        <ul class="checks">
          ${["关键句 1 跟读完", "关键句 2 跟读完（可选）", "不看文本再跟一遍（可选）"].map((label, i) => `
          <li><label><input type="checkbox" class="shadow" data-i="${i}"
            ${p.shadowing[i] ? "checked" : ""} ${dis}> ${label}</label></li>`).join("")}
        </ul>
        <h3 class="section-title">卡住理解的词（最多 3 个）</h3>
        <div class="word-slots">
          ${missed.map((w, i) => `
          <div><label>词 ${i + 1}</label>
            <input type="text" class="missed-slot" value="${esc(w)}" placeholder="听到的样子" ${dis}></div>`).join("")}
        </div>
        <h3 class="section-title">听出来了，但意思不准</h3>
        <p class="hint">按听到的样子写下来，不确定汉字就写假名，可以附时间点或前后句。填完在聊天里跟助手说一声，讲解会写回这里。</p>
        <div id="uncertain-list"></div>
        ${loggedIn ? `
        <form class="inline-form" id="uncertain-form">
          <input type="text" id="uncertain-heard" placeholder="听到的词或句子" required>
          <input type="text" id="uncertain-context" placeholder="时间点或前后句（可不填）">
          <div><button type="submit" class="btn ghost">记下来</button></div>
        </form>` : `<p class="hint">登录后可以记自己的。</p>`}
        <div class="status-grid">
          <div><span class="field-label">状态</span>
            <span class="segmented status-seg" role="group" aria-label="完成状态">
              ${Object.entries(STATUS_LABEL).map(([v, label]) =>
                `<button type="button" data-status="${v}" class="${p.status === v ? "on" : ""}" ${dis}>${label.replace(/^[○●✓] /, "")}</button>`).join("")}
            </span></div>
          <div><span class="field-label">备注</span>
            <input type="text" id="notes" value="${esc(p.notes)}"
              placeholder="例如用时、卡住的地方" ${dis}></div>
        </div>
        <div class="save-feedback" id="save-feedback" aria-live="polite"></div>
        <div class="finish">
          <h3>今天到这里。</h3>
          <p>带走框架，比听写两分钟有用。明天早上 6 点，下一期。</p>
        </div>
        ${studyHtml(ep)}
      </section>
    </main>
  </div>`;

  bottombar.hidden = false;
  renderQuestions();
  renderUncertain();
  bindEpisodeEvents();
  goStep(0);
  if (current.checked) markAnswers(false);
}

function renderQuestions() {
  const ep = current.episode;
  const p = current.progress;
  document.getElementById("questions").innerHTML = ep.questions.map((q, qi) => `
    <div class="q" data-qi="${qi}">
      <div class="q-head"><span class="q-no">Q${qi + 1}</span>
        <p class="q-text jp">${esc(q.question)}</p></div>
      <div class="opts">
      ${q.options.map((opt, oi) => `
        <label class="opt" data-oi="${oi}">
          <input type="radio" name="q${qi}" value="${oi}" ${p.answers[qi] === oi ? "checked" : ""}>
          <span class="key">${"ABCDE"[oi] || oi + 1}</span>
          <span class="jp">${esc(opt)}</span>
        </label>`).join("")}
      </div>
      <p class="explain" hidden>${esc(q.explanation || "")}</p>
    </div>`).join("");
}

function markAnswers(save = true) {
  const ep = current.episode;
  let score = 0;
  ep.questions.forEach((q, qi) => {
    const picked = current.progress.answers[qi];
    if (picked === q.answer) score += 1;
    const box = document.querySelector(`.q[data-qi="${qi}"]`);
    if (!box) return;
    box.querySelectorAll(".opt").forEach((el) => {
      const oi = Number(el.dataset.oi);
      el.classList.toggle("right", oi === q.answer);
      el.classList.toggle("wrong", oi === picked && picked !== q.answer);
    });
    const ex = box.querySelector(".explain");
    if (ex) { ex.hidden = false; ex.classList.add("show"); }
  });
  current.progress.score = score;
  current.checked = true;
  const scoreEl = document.getElementById("score");
  if (scoreEl) scoreEl.textContent = `${score} / ${ep.questions.length}`;
  if (save) scheduleSave();
}

function renderUncertain() {
  const list = document.getElementById("uncertain-list");
  if (!list) return;
  if (!current.uncertainWords.length) {
    list.innerHTML = `<div class="empty-inline"><span>还没有记录。做练习时卡住的词会记到这里。</span><button type="button" data-go-today>去今日练习</button></div>`;
    bindEmptyActions(null);
    return;
  }
  list.innerHTML = current.uncertainWords.map((w) => `
    <div class="word-entry">
      <span class="state">${esc(w.status)}</span>
      <div class="heard jp">${esc(w.heardText)}</div>
      ${w.context ? `<div class="ctx">${esc(w.context)}</div>` : ""}
      ${w.status === "已讲解" ? `
      <dl>
        <dt>读音</dt><dd class="jp">${esc(w.reading)}</dd>
        <dt>意思</dt><dd>${esc(w.meaning)}</dd>
        <dt>区别</dt><dd>${esc(w.difference)}</dd>
        <dt>套用</dt><dd class="jp">${esc(w.example)}</dd>
      </dl>` : ""}
      ${loggedIn ? `<button type="button" class="delete-word" data-id="${w.id}">删除</button>` : ""}
    </div>`).join("");
  list.querySelectorAll(".delete-word").forEach((btn) => {
    btn.onclick = async () => {
      await api(`/api/uncertain-words/${btn.dataset.id}`, { method: "DELETE" });
      current.uncertainWords = current.uncertainWords.filter((w) => w.id !== Number(btn.dataset.id));
      renderUncertain();
    };
  });
}

function collectProgress() {
  const p = current.progress;
  const blind1 = document.getElementById("blind-1");
  const blind2 = document.getElementById("blind-2");
  if (blind1 && blind2) {
    p.blindDone = (blind1.checked ? 1 : 0) + (blind2.checked ? 1 : 0);
  }
  const shadows = [...document.querySelectorAll(".shadow")];
  if (shadows.length) p.shadowing = shadows.map((el) => el.checked);
  const slots = [...document.querySelectorAll(".missed-slot")];
  if (slots.length) {
    p.missedWordsText = slots.map((el) => el.value.trim()).filter(Boolean)
      .slice(0, 3).join("\n");
  }
  const statusOn = document.querySelector("[data-status].on");
  if (statusOn) p.status = statusOn.dataset.status;
  const notesEl = document.getElementById("notes");
  if (notesEl) p.notes = notesEl.value;
  return p;
}

function setSaveFeedback(html) {
  const dock = document.getElementById("save-state");
  const inline = document.getElementById("save-feedback");
  if (inline) inline.innerHTML = html;
  if (dock) dock.textContent = inline ? "" : dock.textContent;
}
function scheduleSave() {
  if (!loggedIn || !current) return;
  const dock = document.getElementById("save-state");
  if (dock) dock.textContent = "保存中……";
  setSaveFeedback("<span>保存中……</span>");
  clearTimeout(saveTimer);
  saveTimer = setTimeout(async () => {
    try {
      await api(`/api/progress/${current.episode.date}`, {
        method: "PUT",
        body: JSON.stringify(collectProgress()),
      });
      if (dock) dock.textContent = "已保存";
      setSaveFeedback("<span>✓ 记录已保存</span>");
    } catch (err) {
      if (dock) dock.textContent = "保存失败";
      setSaveFeedback(`<span class="err">保存失败：${esc(err.message)}</span>
        <button type="button" id="save-retry">重试</button>`);
      const retry = document.getElementById("save-retry");
      if (retry) retry.onclick = scheduleSave;
    }
  }, 600);
}

function replaySegment() {
  const ep = current.episode;
  const frame = document.getElementById("player");
  if (frame) {
    frame.src = `https://www.youtube-nocookie.com/embed/${encodeURIComponent(ep.videoId)}` +
      `?start=${ep.segmentStartSec}&end=${ep.segmentEndSec}&rel=0&cc_load_policy=0&autoplay=1`;
  }
  goStep(0);
}

function bindEpisodeEvents() {
  const stepsEl = document.querySelector(".steps");
  if (stepsEl) { stepsEl.onscroll = updateStepsFade; updateStepsFade(); }
  document.querySelectorAll(".step-link").forEach((el) => {
    el.onclick = () => goStep(Number(el.dataset.i), Number(el.dataset.i) >= curStep ? "next" : "prev");
  });
  document.querySelectorAll("#questions input[type=radio]").forEach((radio) => {
    radio.onchange = () => {
      const qi = Number(radio.name.slice(1));
      current.progress.answers[qi] = Number(radio.value);
      if (current.checked) markAnswers();
      else scheduleSave();
    };
  });
  document.getElementById("check-answers").onclick = () => markAnswers();
  ["blind-1", "blind-2"].forEach((id) => {
    const el = document.getElementById(id);
    if (el) el.onchange = scheduleSave;
  });
  document.querySelectorAll(".shadow").forEach((el) => { el.onchange = scheduleSave; });
  document.querySelectorAll(".missed-slot").forEach((el) => { el.oninput = scheduleSave; });
  document.querySelectorAll("[data-status]").forEach((b) => {
    b.onclick = () => { setStatus(b.dataset.status); scheduleSave(); };
  });
  const veil = document.getElementById("audio-veil");
  const audioBtn = document.getElementById("audio-mode-btn");
  const setAudioMode = (on) => {
    if (veil) veil.classList.toggle("on", on);
    if (audioBtn) {
      audioBtn.textContent = on ? "音频模式：开" : "音频模式：关";
      audioBtn.setAttribute("aria-pressed", String(on));
    }
  };
  if (audioBtn) audioBtn.onclick = () => setAudioMode(!veil.classList.contains("on"));
  if (veil) {
    veil.onclick = () => setAudioMode(false);
    veil.onkeydown = (e) => { if (e.key === "Enter" || e.key === " ") setAudioMode(false); };
  }
  const notesEl = document.getElementById("notes");
  if (notesEl) notesEl.oninput = scheduleSave;
  const replayBtn = document.getElementById("replay-btn");
  if (replayBtn) replayBtn.onclick = replaySegment;
  const replayBtn2 = document.getElementById("replay-btn-2");
  if (replayBtn2) replayBtn2.onclick = replaySegment;
  const timerBtn = document.getElementById("timer-btn");
  if (timerBtn) {
    timerBtn.onclick = () => {
      clearInterval(timerId);
      let left = 60;
      const el = document.getElementById("timer");
      const render = () => {
        el.textContent = `${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")}`;
      };
      render();
      timerId = setInterval(() => {
        left -= 1;
        render();
        if (left <= 0) { clearInterval(timerId); el.textContent = "0:00"; }
      }, 1000);
    };
  }
  const form = document.getElementById("uncertain-form");
  if (form) {
    form.onsubmit = async (event) => {
      event.preventDefault();
      const heardText = document.getElementById("uncertain-heard").value.trim();
      const context = document.getElementById("uncertain-context").value.trim();
      const { id } = await api("/api/uncertain-words", {
        method: "POST",
        body: JSON.stringify({ date: current.episode.date, heardText, context }),
      });
      current.uncertainWords.push({
        id, date: current.episode.date, heardText, context,
        status: "待讲解", reading: "", meaning: "", difference: "", example: "",
      });
      form.reset();
      renderUncertain();
    };
  }
}

async function renderCalendar(monthArg) {
  const now = new Date();
  const month = monthArg ||
    `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
  app.innerHTML = skeletonSheet(5);
  let data;
  try {
    data = await api(`/api/calendar?month=${month}`);
  } catch (err) {
    app.innerHTML = errorState(err, "cal-retry");
    bindEmptyActions(() => renderCalendar(month));
    return;
  }
  const [y, m] = month.split("-").map(Number);
  const first = new Date(y, m - 1, 1);
  const daysInMonth = new Date(y, m, 0).getDate();
  const byDate = new Map(data.tasks.map((t) => [t.date, t]));
  const today = todayStr();
  const prev = new Date(y, m - 2, 1);
  const next = new Date(y, m, 1);
  const fmt = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;

  let cells = "";
  for (let i = 0; i < first.getDay(); i++) cells += `<td class="empty"></td>`;
  for (let day = 1; day <= daysInMonth; day++) {
    const date = `${month}-${String(day).padStart(2, "0")}`;
    const task = byDate.get(date);
    const future = date > today;
    cells += `<td class="${date === today ? "today" : ""}">
      <button type="button" class="cell" data-date="${date}">
        <span class="day-no">${day}</span>
        ${task ? `<span class="day-task">第${task.issueNo}期 ${esc(task.channel)}</span>
                  <span class="day-status">${STATUS_LABEL[task.status] || ""}</span>`
               : future ? `<span class="day-task">待准备</span>` : ""}
      </button></td>`;
    if ((first.getDay() + day) % 7 === 0 && day < daysInMonth) cells += `</tr><tr>`;
  }

  app.innerHTML = `
  <div class="sheet view-in">
    <div class="calendar-head">
      <button type="button" class="btn ghost" id="cal-prev">上个月</button>
      <h2>${y} 年 ${m} 月</h2>
      <button type="button" class="btn ghost" id="cal-next">下个月</button>
    </div>
    <table class="calendar">
      <tr>${["日", "一", "二", "三", "四", "五", "六"].map((d) => `<th>${d}</th>`).join("")}</tr>
      <tr>${cells}</tr>
    </table>
    <div id="cal-detail"><p class="hint">点某一天看详情。未来日期早上 6 点自动准备新一期。</p></div>
  </div>`;

  document.getElementById("cal-prev").onclick = () => renderCalendar(fmt(prev));
  document.getElementById("cal-next").onclick = () => renderCalendar(fmt(next));
  app.querySelectorAll(".cell").forEach((btn) => {
    btn.onclick = () => {
      const task = byDate.get(btn.dataset.date);
      const detail = document.getElementById("cal-detail");
      if (!task) {
        detail.innerHTML = `<div class="empty-inline"><span>${btn.dataset.date} 还没有练习。</span><button type="button" data-go-today>去今日练习</button></div>`; bindEmptyActions(null);
        return;
      }
      detail.innerHTML = `
        <div class="history-item">
          <p class="meta">第 ${task.issueNo} 期 · ${task.date} · ${esc(task.channel)} · ${STATUS_LABEL[task.status] || ""}</p>
          <p class="jp"><b>${esc(task.title)}</b></p>
          <p class="meta">片段 ${esc(task.segmentLabel)}</p>
          <button type="button" class="btn" id="cal-open">打开这一期</button>
        </div>`;
      document.getElementById("cal-open").onclick = () => showView("today", task.date);
    };
  });
}

async function renderHistory() {
  app.innerHTML = skeletonSheet(5);
  let episodes;
  try {
    ({ episodes } = await api("/api/episodes"));
  } catch (err) {
    app.innerHTML = errorState(err, "hist-retry");
    bindEmptyActions(renderHistory);
    return;
  }
  if (!episodes.length) {
    app.innerHTML = emptyState("≡", "还没有往期", "做完今天这一期，这里就会有记录。",
      `<button type="button" class="btn" data-go-today>去今日练习</button>`);
    bindEmptyActions(null);
    return;
  }
  const done = episodes.filter((e) => e.status === "done").length;
  let streak = 0;
  const dates = new Set(episodes.filter((e) => e.status === "done").map((e) => e.date));
  const cursor = new Date();
  if (!dates.has(todayStr())) cursor.setDate(cursor.getDate() - 1);
  for (;;) {
    const s = `${cursor.getFullYear()}-${String(cursor.getMonth() + 1).padStart(2, "0")}-${String(cursor.getDate()).padStart(2, "0")}`;
    if (!dates.has(s)) break;
    streak += 1;
    cursor.setDate(cursor.getDate() - 1);
  }
  app.innerHTML = `
  <div class="sheet view-in">
    <h2>往期</h2>
    <div class="stats">
      <div><b>${episodes.length}</b><span>累计期数</span></div>
      <div><b>${done}</b><span>完成天数</span></div>
      <div><b>${streak}</b><span>连续天数</span></div>
    </div>
    ${episodes.map((e) => `
      <div class="history-item">
        <p class="meta">第 ${e.issueNo} 期 · ${e.date} · ${esc(e.channel)} · ${STATUS_LABEL[e.status] || ""}</p>
        <button type="button" class="open-episode jp" data-date="${e.date}">${esc(e.title)}</button>
        <p class="meta">片段 ${esc(e.segmentLabel)}</p>
      </div>`).join("")}
  </div>`;
  app.querySelectorAll(".open-episode").forEach((btn) => {
    btn.onclick = () => showView("today", btn.dataset.date);
  });
}

async function renderWords() {
  if (!loggedIn) {
    app.innerHTML = emptyState("あ", "登录后看自己的记录", "没听懂的词按邮箱保存，只给你自己看。",
      `<button type="button" class="btn" data-go-login>登录</button>
       <button type="button" class="btn ghost" data-go-today>先看今日练习</button>`);
    bindEmptyActions(null);
    return;
  }
  app.innerHTML = skeletonSheet(4);
  let data;
  try {
    data = await api("/api/uncertain-words");
  } catch (err) {
    app.innerHTML = errorState(err, "words-retry");
    bindEmptyActions(renderWords);
    return;
  }
  const missedLines = data.missed.flatMap((m) =>
    m.text.split("\n").map((t) => t.trim()).filter(Boolean)
      .map((text) => ({ date: m.date, text })));
  app.innerHTML = `
  <div class="sheet view-in">
    <h2>没听懂的词</h2>
    <h3 class="section-title">卡住理解的词</h3>
    ${missedLines.length ? missedLines.map((w) => `
      <div class="word-entry"><div class="heard jp">${esc(w.text)}</div>
      <div class="ctx">${w.date}</div></div>`).join("")
      : `<div class="empty-inline"><span>还没有记录。做练习时卡住的词会记到这里。</span><button type="button" data-go-today>去今日练习</button></div>`}
    <h3 class="section-title">听出来了，但意思不准</h3>
    ${data.uncertainWords.length ? data.uncertainWords.map((w) => `
      <div class="word-entry">
        <span class="state">${esc(w.status)} · ${w.date}</span>
        <div class="heard jp">${esc(w.heardText)}</div>
        ${w.context ? `<div class="ctx">${esc(w.context)}</div>` : ""}
        ${w.status === "已讲解" ? `
        <dl>
          <dt>读音</dt><dd class="jp">${esc(w.reading)}</dd>
          <dt>意思</dt><dd>${esc(w.meaning)}</dd>
          <dt>区别</dt><dd>${esc(w.difference)}</dd>
          <dt>套用</dt><dd class="jp">${esc(w.example)}</dd>
        </dl>` : ""}
      </div>`).join("") : `<div class="empty-inline"><span>还没有记录。做练习时卡住的词会记到这里。</span><button type="button" data-go-today>去今日练习</button></div>`}
  </div>`;
  bindEmptyActions(null);
}

(async () => {
  try {
    const me = await api("/api/me");
    loggedIn = me.loggedIn;
    userEmail = me.email || "";
  } catch {
    loggedIn = false;
    userEmail = "";
  }
  renderAuth();
  showView("today");
})();
