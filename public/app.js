const $ = (selector) => document.querySelector(selector);
let state = { courses: [] };
let logs = [];
let screen = "control";
let toastTimer;

function request(path, options = {}) {
  return fetch(path, {
    headers: { "Content-Type": "application/json", ...(options.headers || {}) },
    ...options
  }).then(async (response) => {
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || "请求失败。");
    return data;
  });
}

function toast(message) {
  const element = $("#toast");
  element.textContent = message;
  element.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => element.classList.remove("show"), 3200);
}

function text(value) {
  return String(value || "");
}

function duration(seconds) {
  const value = Math.max(0, Math.floor(Number(seconds) || 0));
  const hour = Math.floor(value / 3600);
  const minute = Math.floor((value % 3600) / 60);
  const second = String(value % 60).padStart(2, "0");
  return hour ? hour + ":" + String(minute).padStart(2, "0") + ":" + second : minute + ":" + second;
}

function activeCourse() {
  return state.courses[0] || null;
}

function statusText(status) {
  return {
    idle: "等待开始",
    "waiting-login": "等待登录",
    paused: "已暂停",
    running: "后台运行中",
    "needs-adapter": "需要站点适配器",
    blocked: "需要人工处理",
    finished: "队列已完成"
  }[status] || "未就绪";
}

function lessonStatus(item) {
  const progress = percentage(item.platformProgress);
  const knownProgress = progress !== null;
  const hours = numberValue(item.learningHours);
  const prefix = hours === null ? "" : hours + " 学时 · ";
  if (item.platformCompleted) return [prefix + "100%", "skipped"];
  if (item.openedAt) return [knownProgress ? prefix + progress + "%" : "正在学习", "opened"];
  if (knownProgress) return [prefix + progress + "%", ""];
  return ["待处理", ""];
}

function numberValue(value) {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function percentage(value) {
  const number = numberValue(value);
  return number !== null && number >= 0 && number <= 100 ? number : null;
}

function renderCourse() {
  const course = activeCourse();
  $("#empty-course").classList.toggle("hidden", Boolean(course));
  $("#course-view").classList.toggle("hidden", !course);
  if (!course) return;

  $("#course-name").textContent = text(course.name);
  $("#course-url").textContent = text(course.url);
  $("#course-url").href = course.url;
  $("#open-course").href = course.url;
  $("#course-edit-url").value = course.url;
  $("#course-edit-name").value = text(course.name);
  const status = $("#course-status");
  status.textContent = course.status === "running" && !course.extensionOnline ? "等待扩展连接" : statusText(course.status);
  status.className = "status " + course.status;
  $("#run-queue").hidden = course.status === "running" || course.status === "finished";
  $("#pause-queue").hidden = course.status !== "running";

  const alert = course.alerts && course.alerts[0];
  const loginPrompt = course.status === "waiting-login" ?
    "尚未检测到已登录的学习页。请在已打开的学习页面完成登录；扩展读取到课程目录后会自动开始。" : "";
  const alertText = loginPrompt || alert && alert.message || "";
  $("#course-alert").textContent = alertText;
  $("#course-alert").classList.toggle("hidden", !alertText);
  $("#course-alert").classList.toggle("notice", Boolean(loginPrompt));

  const playing = course.currentPlayback || {};
  const knownPlayback = Number.isFinite(playing.percent);
  const platformActivity = course.activities.find((item) => item.key === playing.key) ||
    course.activities.find((item) => item.openedAt && !item.platformCompleted && !item.completedAt);
  const platformValue = percentage(platformActivity && platformActivity.platformProgress);
  const knownPlatformProgress = platformValue !== null;
  const overallProgress = percentage(course.platformOverallProgress);
  const platformHours = numberValue(platformActivity && platformActivity.learningHours);
  $("#playing-title").textContent = platformActivity ? text(platformActivity.title) : "等待课程主页状态";
  $("#overall-progress").textContent = overallProgress !== null ? overallProgress + "%" : "--";
  $("#platform-progress").textContent = knownPlatformProgress ?
    (platformHours === null ? "" : platformHours + " 学时 · ") + platformValue + "%" : "等待课程主页回传";
  $("#current-time").textContent = knownPlayback ? duration(playing.currentTime) : "--:--";
  $("#duration").textContent = knownPlayback ? duration(playing.duration) : "--:--";
  $("#playback-bar").style.width = knownPlatformProgress ? platformValue + "%" : "0%";
  $("#playback-detail").textContent = knownPlatformProgress ?
    "面板以课程主页的学习进度作为学时判定；达到 100% 才会切换下一讲。" :
    "等待扩展从课程主页读取该讲的“学习进度”。";
  const connection = $("#extension-state");
  connection.textContent = course.extensionOnline ? "扩展已连接" : "等待扩展";
  connection.className = "connection-state " + (course.extensionOnline ? "online" : "");

  const stats = course.stats;
  $("#metric-total").textContent = stats.total;
  $("#metric-skipped").textContent = stats.skipped;
  $("#metric-watched").textContent = stats.watched;
  $("#metric-remaining").textContent = stats.remaining;
  $("#queue-detail").textContent = stats.total ?
    "已点击 " + stats.opened + " 项；其余按目录顺序处理。" :
    "扩展尚未从学习页同步目录。";
  $("#queue-summary").textContent = stats.total ? stats.total + " 项" : "";
  $("#queue-card").hidden = !stats.total;

  const list = $("#queue-list");
  list.innerHTML = "";
  if (!course.activities.length) {
    list.innerHTML = '<p class="empty-logs">等待浏览器扩展读取课程目录。</p>';
    return;
  }
  for (const item of course.activities) {
    const row = document.createElement("div");
    const itemState = lessonStatus(item);
    row.className = "queue-row";
    row.innerHTML = '<span class="queue-index"></span><span class="queue-name"></span><span class="lesson-status"></span>';
    row.querySelector(".queue-index").textContent = item.order;
    row.querySelector(".queue-name").textContent = text(item.title);
    const badge = row.querySelector(".lesson-status");
    badge.textContent = itemState[0];
    if (itemState[1]) badge.classList.add(itemState[1]);
    list.appendChild(row);
  }
}

function renderLogs() {
  $("#log-count").textContent = logs.length ? logs.length : "";
  const list = $("#logs-list");
  list.innerHTML = "";
  if (!logs.length) {
    list.innerHTML = '<p class="empty-logs">还没有运行日志。</p>';
    return;
  }
  for (const entry of logs) {
    const row = document.createElement("div");
    row.className = "log-row " + text(entry.level);
    row.innerHTML = '<span class="log-time"></span><span class="log-event"></span><span class="log-message"></span>';
    row.querySelector(".log-time").textContent = new Date(entry.at).toLocaleTimeString("zh-CN", { hour12: false });
    row.querySelector(".log-event").textContent = text(entry.event);
    row.querySelector(".log-message").textContent = text(entry.message);
    list.appendChild(row);
  }
}

function setConnected(ok) {
  $("#server-dot").classList.toggle("ok", ok);
  $("#server-state").textContent = ok ? "面板已连接" : "面板不可用";
}

async function refreshState() {
  try {
    state = await request("/api/state");
    setConnected(true);
    renderCourse();
  } catch (error) {
    setConnected(false);
    toast(error.message);
  }
}

async function refreshLogs() {
  try {
    const data = await request("/api/logs?limit=120");
    logs = data.logs || [];
    renderLogs();
  } catch (error) {
    toast(error.message);
  }
}

async function action(action) {
  const course = activeCourse();
  if (!course) return;
  if (action === "delete" && !confirm("移除当前任务和本地观察记录？")) return;
  try {
    if (action === "delete") await request("/api/courses/" + course.id, { method: "DELETE" });
    else await request("/api/courses/" + course.id + "/actions", {
      method: "POST",
      body: JSON.stringify({ action })
    });
    await Promise.all([refreshState(), refreshLogs()]);
  } catch (error) {
    toast(error.message);
  }
}

function requestLearningPageLaunch(course) {
  if (location.hostname !== "panel") {
    const tab = window.open(course.url, "learning-page");
    if (!tab) toast("浏览器拦截了学习页窗口，请点击“打开学习页”后再开始。");
    return;
  }
  let accepted = false;
  const acceptedHandler = () => { accepted = true; };
  window.addEventListener("learning-panel:launch-accepted", acceptedHandler, { once: true });
  window.dispatchEvent(new CustomEvent("learning-panel:launch", { detail: { courseUrl: course.url } }));
  setTimeout(() => {
    if (!accepted) toast("等待已加载扩展的浏览器打开学习页；本机可点击“打开学习页”继续。");
  }, 800);
}

function showScreen(next) {
  screen = next;
  for (const element of document.querySelectorAll(".screen")) {
    element.classList.toggle("active", element.id === next + "-screen");
  }
  for (const button of document.querySelectorAll(".nav-item")) {
    button.classList.toggle("active", button.dataset.screen === next);
  }
  $("#page-title").textContent = next === "logs" ? "运行日志" : "当前学习任务";
  if (next === "logs") refreshLogs();
}

$("#course-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  try {
    const values = Object.fromEntries(new FormData(event.currentTarget));
    requestLearningPageLaunch({ url: values.url });
    const created = await request("/api/courses", { method: "POST", body: JSON.stringify(values) });
    await request("/api/courses/" + created.course.id + "/actions", {
      method: "POST",
      body: JSON.stringify({ action: "run" })
    });
    event.currentTarget.reset();
    await Promise.all([refreshState(), refreshLogs()]);
  } catch (error) {
    toast(error.message);
  }
});
$("#course-edit-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const course = activeCourse();
  if (!course) return;
  try {
    await request("/api/courses/" + course.id, {
      method: "PUT",
      body: JSON.stringify(Object.fromEntries(new FormData(event.currentTarget)))
    });
    await Promise.all([refreshState(), refreshLogs()]);
  } catch (error) {
    toast(error.message);
  }
});
$("#run-queue").addEventListener("click", () => {
  const course = activeCourse();
  if (course) requestLearningPageLaunch(course);
  action("run");
});
$("#pause-queue").addEventListener("click", () => action("pause"));
$("#clear-progress").addEventListener("click", () => action("reset-local-progress"));
$("#remove-course").addEventListener("click", () => action("delete"));
$("#refresh").addEventListener("click", () => Promise.all([refreshState(), refreshLogs()]));
$("#refresh-logs").addEventListener("click", refreshLogs);
$("#clear-logs").addEventListener("click", async () => {
  if (!confirm("清空全部运行日志？")) return;
  await request("/api/logs", { method: "DELETE" });
  await refreshLogs();
});
for (const button of document.querySelectorAll(".nav-item")) {
  button.addEventListener("click", () => showScreen(button.dataset.screen));
}
refreshState();
refreshLogs();
setInterval(() => {
  refreshState();
  if (screen === "logs") refreshLogs();
}, 2500);
