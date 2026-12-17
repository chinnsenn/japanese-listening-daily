"use strict";

const app = document.getElementById("app");
const authArea = document.getElementById("auth-area");
let loggedIn = false;
let userEmail = "";
let current = null; // { episode, progress, uncertainWords }
let saveTimer = null;

const STATUS_LABEL = { not_started: "○ 未开始", in_progress: "● 进行中", done: "✓ 已完成" };

function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  }[c]));
}

async function api(path, options = {}) {
  const res = await fetch(path, {
    headers: { "content-type": "application/json" },
    ...options,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `请求失败（${res.status}）`);
  return data;
}

function todayStr() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function renderAuth() {
  authArea.innerHTML = loggedIn
    ? `<span>已登录${userEmail ? `（${esc(userEmail)}）` : ""}</span> <button type="button" id="logout-btn">退出</button>`
    : `<button type="button" id="login-btn">登录</button>`;
  const loginBtn = document.getElementById("login-btn");
  if (loginBtn) loginBtn.onclick = () => { location.href = "/api/login"; };
  const logoutBtn = document.getElementById("logout-btn");
  if (logoutBtn) {
    logoutBtn.onclick = async () => {
      location.href = "/cdn-cgi/access/logout";
    };
  }
}


let currentView = "today";
document.querySelectorAll(".tab").forEach((tab) => {
  tab.onclick = () => showView(tab.dataset.view);
});

function showView(view, arg) {
  currentView = view;
  document.querySelectorAll(".tab").forEach((t) =>
    t.classList.toggle("is-active", t.dataset.view === view));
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

async function renderEpisode(date) {
  app.innerHTML = `<p class="loading">正在打开练习……</p>`;
  let data;
  try {
    data = await loadEpisode(date);
  } catch (err) {
    app.innerHTML = `<p class="empty-note">${esc(err.message)}</p>`;
    return;
  }
  if (!data) {
    app.innerHTML = `<p class="empty-note">还没有练习。每天早上 6 点准备新一期。</p>`;
    return;
  }
  loggedIn = data.loggedIn;
  renderAuth();
  current = {
    episode: data.episode,
    progress: data.progress || defaultProgress(),
    uncertainWords: data.uncertainWords || [],
    checked: data.progress?.score !== null && data.progress?.score !== undefined,
  };
  const ep = current.episode;
  const p = current.progress;
  const embed = `https://www.youtube-nocookie.com/embed/${encodeURIComponent(ep.videoId)}` +
    `?start=${ep.segmentStartSec}&end=${ep.segmentEndSec}&rel=0&cc_load_policy=0`;
  const watch = `https://www.youtube.com/watch?v=${encodeURIComponent(ep.videoId)}&t=${ep.segmentStartSec}s`;

  app.innerHTML = `
  <div class="episode-head">
    <p class="episode-meta">第 ${ep.issueNo} 期 · ${esc(ep.date)} · ${esc(ep.channel)} · 片段 ${esc(ep.segmentLabel)}</p>
    <p class="episode-title jp">${esc(ep.title)}</p>
    ${ep.whyText ? `<p class="why">${esc(ep.whyText)}</p>` : ""}
    ${loggedIn ? "" : `<p class="hint">现在是只读。登录后，作答和记录会按你的邮箱保存，只给你自己看。</p>`}
  </div>

  <section class="step">
    <div class="step-head"><span class="step-no">01</span><h2>盲听两遍</h2></div>
    <p class="hint">先不要开字幕。播放器已经限定在精听片段，听两遍，抓大意。</p>
    <div class="player"><iframe src="${embed}" title="YouTube" loading="lazy"
      allow="accelerometer; encrypted-media; picture-in-picture" allowfullscreen></iframe></div>
    <p class="hint"><a href="${watch}" target="_blank" rel="noopener">在 YouTube 打开（片段起点）</a></p>
    <ul class="checks">
      <li><label><input type="checkbox" id="blind-1" ${p.blindDone >= 1 ? "checked" : ""} ${loggedIn ? "" : "disabled"}> 第一遍听完</label></li>
      <li><label><input type="checkbox" id="blind-2" ${p.blindDone >= 2 ? "checked" : ""} ${loggedIn ? "" : "disabled"}> 第二遍听完</label></li>
    </ul>
    ${ep.transcriptUrl ? `
    <details>
      <summary>文本核对（盲听完再打开）</summary>
      <div class="body">
        <p>${esc(ep.transcriptLocator)}</p>
        <p><a href="${esc(ep.transcriptUrl)}" target="_blank" rel="noopener">官方文本页</a></p>
      </div>
    </details>` : ""}
  </section>

  <section class="step">
    <div class="step-head"><span class="step-no">02</span><h2>盲听选择题</h2></div>
    <p class="hint">题干和选项是日语。选完点检查答案，讲解是中文。</p>
    <div id="questions"></div>
    <div class="row">
      <button type="button" class="primary" id="check-answers">检查答案</button>
      <span class="score" id="score"></span>
    </div>
  </section>

  <section class="step">
    <div class="step-head"><span class="step-no">03</span><h2>关键表达</h2></div>
    <p class="hint">点开看读音和意思。</p>
    ${ep.expressions.map((e) => `
      <details class="expr">
        <summary><span class="term jp">${esc(e.text)}</span><span class="reading jp">${esc(e.reading)}</span></summary>
        <p class="meaning">${esc(e.meaning)}</p>
      </details>`).join("")}
  </section>

  <section class="step">
    <div class="step-head"><span class="step-no">04</span><h2>跟读三遍</h2></div>
    <ul class="checks">
      ${["看文本跟读", "只看关键词跟读", "不看文本跟读"].map((label, i) => `
      <li><label><input type="checkbox" class="shadow" data-i="${i}"
        ${p.shadowing[i] ? "checked" : ""} ${loggedIn ? "" : "disabled"}> ${label}</label></li>`).join("")}
    </ul>
  </section>

  <section class="step">
    <div class="step-head"><span class="step-no">05</span><h2>复述</h2></div>
    <p class="hint">先自己说一遍，再打开参考。</p>
    <details>
      <summary>复述参考</summary>
      <div class="body">
        <p class="jp">${esc(ep.retellText)}</p>
        <p class="jp">${esc(ep.applyText)}</p>
      </div>
    </details>
  </section>

  <section class="step">
    <div class="step-head"><span class="step-no">06</span><h2>没听出来的词</h2></div>
    <p class="hint">最多写 3 个，一行一个。</p>
    <textarea class="ruled" id="missed" rows="3" ${loggedIn ? "" : "disabled"}
      placeholder="一行一个">${esc(p.missedWordsText)}</textarea>
  </section>

  <section class="step">
    <div class="step-head"><span class="step-no">07</span><h2>听出来了，但意思不准</h2></div>
    <p class="hint">按听到的样子写下来，不确定汉字就写假名，可以附时间点或前后句。填完在聊天里跟助手说一声，讲解会写回这里。</p>
    <div id="uncertain-list"></div>
    ${loggedIn ? `
    <form class="inline-form" id="uncertain-form">
      <input type="text" id="uncertain-heard" placeholder="听到的词或句子" required>
      <input type="text" id="uncertain-context" placeholder="时间点或前后句（可不填）">
      <div><button type="submit">记下来</button></div>
    </form>` : `<p class="hint">登录后可以记自己的。</p>`}
  </section>

  <section class="step">
    <div class="step-head"><span class="step-no">记</span><h2>状态和备注</h2></div>
    <div class="inline-form">
      <select id="status" ${loggedIn ? "" : "disabled"}>
        ${Object.entries(STATUS_LABEL).map(([v, label]) =>
          `<option value="${v}" ${p.status === v ? "selected" : ""}>${label}</option>`).join("")}
      </select>
      <textarea id="notes" rows="2" ${loggedIn ? "" : "disabled"}
        placeholder="备注，例如用时、听写情况">${esc(p.notes)}</textarea>
      <span class="save-state" id="save-state">${loggedIn ? "改动会自动保存。" : ""}</span>
    </div>
  </section>`;

  renderQuestions();
  renderUncertain();
  bindEpisodeEvents();
  if (current.checked) markAnswers(false);
}

function renderQuestions() {
  const ep = current.episode;
  const p = current.progress;
  document.getElementById("questions").innerHTML = ep.questions.map((q, qi) => `
    <div class="question" data-qi="${qi}">
      <p class="jp">${qi + 1}. ${esc(q.question)}</p>
      ${q.options.map((opt, oi) => `
        <label class="option" data-oi="${oi}">
          <input type="radio" name="q${qi}" value="${oi}" ${p.answers[qi] === oi ? "checked" : ""}>
          <span class="jp">${esc(opt)}</span>
        </label>`).join("")}
      <p class="explanation" hidden>${esc(q.explanation || "")}</p>
    </div>`).join("");
}

function markAnswers(save = true) {
  const ep = current.episode;
  let score = 0;
  ep.questions.forEach((q, qi) => {
    const picked = current.progress.answers[qi];
    if (picked === q.answer) score += 1;
    const box = document.querySelector(`.question[data-qi="${qi}"]`);
    box.querySelectorAll(".option").forEach((el) => {
      const oi = Number(el.dataset.oi);
      el.classList.toggle("correct", oi === q.answer);
      el.classList.toggle("wrong", oi === picked && picked !== q.answer);
    });
    box.querySelector(".explanation").hidden = false;
  });
  current.progress.score = score;
  current.checked = true;
  document.getElementById("score").textContent = `答对 ${score} / ${ep.questions.length}`;
  if (save) scheduleSave();
}

function renderUncertain() {
  const list = document.getElementById("uncertain-list");
  if (!current.uncertainWords.length) {
    list.innerHTML = `<p class="hint">还没有记录。</p>`;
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
  p.blindDone = (document.getElementById("blind-1").checked ? 1 : 0) +
    (document.getElementById("blind-2").checked ? 1 : 0);
  p.shadowing = [...document.querySelectorAll(".shadow")].map((el) => el.checked);
  p.missedWordsText = document.getElementById("missed").value
    .split("\n").slice(0, 3).join("\n");
  p.status = document.getElementById("status").value;
  p.notes = document.getElementById("notes").value;
  return p;
}

function scheduleSave() {
  if (!loggedIn) return;
  const state = document.getElementById("save-state");
  if (state) state.textContent = "保存中……";
  clearTimeout(saveTimer);
  saveTimer = setTimeout(async () => {
    try {
      await api(`/api/progress/${current.episode.date}`, {
        method: "PUT",
        body: JSON.stringify(collectProgress()),
      });
      const el = document.getElementById("save-state");
      if (el) el.textContent = "记录已保存。";
    } catch (err) {
      const el = document.getElementById("save-state");
      if (el) el.textContent = `保存失败：${err.message}`;
    }
  }, 600);
}

function bindEpisodeEvents() {
  document.querySelectorAll("#questions input[type=radio]").forEach((radio) => {
    radio.onchange = () => {
      const qi = Number(radio.name.slice(1));
      current.progress.answers[qi] = Number(radio.value);
      if (current.checked) markAnswers();
      else scheduleSave();
    };
  });
  document.getElementById("check-answers").onclick = () => markAnswers();
  ["blind-1", "blind-2"].forEach((id) =>
    document.getElementById(id).onchange = scheduleSave);
  document.querySelectorAll(".shadow").forEach((el) => el.onchange = scheduleSave);
  document.getElementById("missed").oninput = scheduleSave;
  document.getElementById("status").onchange = scheduleSave;
  document.getElementById("notes").oninput = scheduleSave;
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
  app.innerHTML = `<p class="loading">正在打开日历……</p>`;
  let data;
  try {
    data = await api(`/api/calendar?month=${month}`);
  } catch (err) {
    app.innerHTML = `<p class="empty-note">${esc(err.message)}</p>`;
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
    <div class="calendar-head">
      <button type="button" id="cal-prev">上个月</button>
      <h2>${y} 年 ${m} 月</h2>
      <button type="button" id="cal-next">下个月</button>
    </div>
    <table class="calendar">
      <tr>${["日", "一", "二", "三", "四", "五", "六"].map((d) => `<th>${d}</th>`).join("")}</tr>
      <tr>${cells}</tr>
    </table>
    <div id="cal-detail"><p class="hint">点某一天看详情。未来日期早上 6 点自动准备新一期。</p></div>`;

  document.getElementById("cal-prev").onclick = () => renderCalendar(fmt(prev));
  document.getElementById("cal-next").onclick = () => renderCalendar(fmt(next));
  app.querySelectorAll(".cell").forEach((btn) => {
    btn.onclick = () => {
      const task = byDate.get(btn.dataset.date);
      const detail = document.getElementById("cal-detail");
      if (!task) {
        detail.innerHTML = `<p class="hint">${btn.dataset.date} 还没有练习。</p>`;
        return;
      }
      detail.innerHTML = `
        <div class="history-item">
          <p class="meta">第 ${task.issueNo} 期 · ${task.date} · ${esc(task.channel)} · ${STATUS_LABEL[task.status] || ""}</p>
          <p class="jp">${esc(task.title)}</p>
          <p class="meta">片段 ${esc(task.segmentLabel)}</p>
          <button type="button" id="cal-open">打开这一期</button>
        </div>`;
      document.getElementById("cal-open").onclick = () => showView("today", task.date);
    };
  });
}

async function renderHistory() {
  app.innerHTML = `<p class="loading">正在打开往期……</p>`;
  const { episodes } = await api("/api/episodes");
  if (!episodes.length) {
    app.innerHTML = `<p class="empty-note">还没有往期。</p>`;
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
      </div>`).join("")}`;
  app.querySelectorAll(".open-episode").forEach((btn) => {
    btn.onclick = () => showView("today", btn.dataset.date);
  });
}

async function renderWords() {
  if (!loggedIn) {
    app.innerHTML = `<p class="empty-note">登录后才能看自己的记录。</p>`;
    return;
  }
  app.innerHTML = `<p class="loading">正在打开记录……</p>`;
  const data = await api("/api/uncertain-words");
  const missedLines = data.missed.flatMap((m) =>
    m.text.split("\n").map((t) => t.trim()).filter(Boolean)
      .map((text) => ({ date: m.date, text })));
  app.innerHTML = `
    <section class="step">
      <div class="step-head"><span class="step-no">一</span><h2>没听出来的词</h2></div>
      ${missedLines.length ? missedLines.map((w) => `
        <div class="word-entry"><div class="heard jp">${esc(w.text)}</div>
        <div class="ctx">${w.date}</div></div>`).join("")
        : `<p class="hint">还没有记录。</p>`}
    </section>
    <section class="step">
      <div class="step-head"><span class="step-no">二</span><h2>听出来了，但意思不准</h2></div>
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
        </div>`).join("") : `<p class="hint">还没有记录。</p>`}
    </section>`;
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
