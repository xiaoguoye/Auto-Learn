const DEFAULTS = {
  dashboardUrl: "http://127.0.0.1:9097",
  agentId: crypto.randomUUID()
};
let latestCourse = null;
let activeContext = null;
const ADAPTERS = {
  ahnyjy: {
    matches(url) {
      return url.origin === "https://www.ahnyjy.cn" && /^#\/course\/center\/detail\/[^/?#]+/.test(url.hash);
    },
    playerUrl(_url, activityId, onlineCourseId) {
      const selectId = String(activityId || "").trim();
      const onlineId = String(onlineCourseId || "").trim();
      if (!/^[A-Za-z0-9_-]{1,160}$/.test(selectId) || !/^[A-Za-z0-9_-]{1,160}$/.test(onlineId)) return null;
      return "https://ilearn.cfyedu.com/student/#/study/online/" + encodeURIComponent(onlineId) + "?selectId=" + encodeURIComponent(selectId);
    }
  }
};

function isPlayerUrl(value) {
  try {
    return new URL(value).host === "ilearn.cfyedu.com";
  } catch {
    return false;
  }
}

function samePlayerActivity(left, right) {
  try {
    const first = new URL(left);
    const second = new URL(right);
    if (first.origin !== second.origin || first.pathname !== second.pathname) return false;
    const firstRoute = first.hash.replace(/^#/, "");
    const secondRoute = second.hash.replace(/^#/, "");
    const firstQuery = firstRoute.indexOf("?");
    const secondQuery = secondRoute.indexOf("?");
    const firstPath = firstQuery < 0 ? firstRoute : firstRoute.slice(0, firstQuery);
    const secondPath = secondQuery < 0 ? secondRoute : secondRoute.slice(0, secondQuery);
    if (firstPath !== secondPath) return false;
    const firstParams = new URLSearchParams(firstQuery < 0 ? "" : firstRoute.slice(firstQuery + 1));
    const secondParams = new URLSearchParams(secondQuery < 0 ? "" : secondRoute.slice(secondQuery + 1));
    return firstParams.get("selectId") === secondParams.get("selectId");
  } catch {
    return false;
  }
}

function isDashboardUrl(value) {
  try {
    return /^http:\/\/(?:panel|127\.0\.0\.1|localhost):9097$/.test(new URL(value).origin);
  } catch {
    return false;
  }
}

function playerUrl(courseUrl, activityId, onlineCourseId) {
  try {
    const source = new URL(courseUrl);
    const adapter = Object.values(ADAPTERS).find((item) => item.matches(source));
    return adapter ? adapter.playerUrl(source, activityId, onlineCourseId) : null;
  } catch {
    return null;
  }
}

async function settings() {
  const stored = await chrome.storage.local.get(DEFAULTS);
  if (!stored.agentId) {
    stored.agentId = crypto.randomUUID();
    await chrome.storage.local.set({ agentId: stored.agentId });
  }
  return stored;
}

async function panel(path, body) {
  const config = await settings();
  const response = await fetch(config.dashboardUrl.replace(/\/$/, "") + path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ agentId: config.agentId, ...body })
  });
  if (!response.ok) throw new Error("面板接口响应失败：" + response.status);
  return response.json();
}

async function configureDashboardUrl(value) {
  let origin;
  try {
    origin = new URL(value).origin;
  } catch {
    return null;
  }
  if (!/^http:\/\/(?:panel|127\.0\.0\.1|localhost):9097$/.test(origin)) return null;
  await chrome.storage.local.set({ dashboardUrl: origin });
  return origin;
}

async function readActiveContext() {
  if (activeContext) return activeContext;
  const stored = await chrome.storage.local.get({ activeContext: null });
  activeContext = stored.activeContext;
  return activeContext;
}

async function heartbeat(courseUrl) {
  if (!courseUrl) return null;
  try {
    const result = await panel("/api/extension/heartbeat", {
      currentUrl: courseUrl,
      browser: navigator.userAgent
    });
    if (result.course) latestCourse = result.course;
    return result.course || null;
  } catch (error) {
    console.warn("[学习面板] 无法连接面板", error);
    return null;
  }
}

async function courseForUrl(sourceUrl, sender = null) {
  const context = await readActiveContext();
  const senderIsPlayerTab = Boolean(sender && sender.tab && isPlayerUrl(sender.tab.url || ""));
  const isActivePlayerTab = Boolean(context && sender && sender.tab &&
    ((Number.isInteger(context.playerTabId) && sender.tab.id === context.playerTabId) || senderIsPlayerTab));
  if (isActivePlayerTab && Number.isInteger(sender.frameId) &&
    (context.playerTabId !== sender.tab.id || context.playerFrameId !== sender.frameId)) {
    activeContext = { ...context, playerTabId: sender.tab.id, playerFrameId: sender.frameId, updatedAt: Date.now() };
    await chrome.storage.local.set({ activeContext });
  }
  if ((isPlayerUrl(sourceUrl) || isActivePlayerTab) && context && context.courseUrl) {
    return heartbeat(context.courseUrl);
  }
  return heartbeat(sourceUrl);
}

async function openActivity(courseUrl, activityKey, activityId, onlineCourseId) {
  const url = playerUrl(courseUrl, activityId, onlineCourseId);
  if (!url || !activityKey) throw new Error("无法构造课程播放器地址。");

  const existingPlayerTabId = activeContext && activeContext.courseUrl === courseUrl ? activeContext.playerTabId : null;

  activeContext = {
    courseUrl,
    activityKey,
    playerTabId: null,
    playerFrameId: null,
    updatedAt: Date.now()
  };
  await chrome.storage.local.set({ activeContext });

  let tab;
  if (Number.isInteger(existingPlayerTabId)) {
    try {
      tab = await chrome.tabs.update(existingPlayerTabId, { url, active: false });
    } catch {
      tab = null;
    }
  }
  if (!tab) tab = await chrome.tabs.create({ url, active: false });
  activeContext = { ...activeContext, playerTabId: tab.id, playerFrameId: 0, updatedAt: Date.now() };
  await chrome.storage.local.set({ activeContext });

  const result = await panel("/api/extension/report", {
    courseUrl,
    event: "opened",
    payload: { key: activityKey }
  });
  if (result.course) latestCourse = result.course;
  if (!result.course) throw new Error("面板未确认播放器已打开。");
  return result.course;
}

async function ensureActivity(courseUrl, activityKey, activityId, onlineCourseId) {
  const expectedUrl = playerUrl(courseUrl, activityId, onlineCourseId);
  if (!expectedUrl) throw new Error("无法构造当前课程播放器地址。");
  const context = await readActiveContext();
  let contextTab = null;
  if (context && context.courseUrl === courseUrl && context.activityKey === activityKey && Number.isInteger(context.playerTabId)) {
    try {
      const existing = await chrome.tabs.get(context.playerTabId);
      contextTab = existing;
      if (existing && samePlayerActivity(existing.url || "", expectedUrl)) {
        return { opened: false };
      }
    } catch {
      // The old Chromium process or tab is gone.  Reopen only this active
      // lesson; never advance the queue based on the missing tab.
    }
  }
  const tabs = await chrome.tabs.query({ url: "https://ilearn.cfyedu.com/*" });
  const matching = tabs.find((tab) => samePlayerActivity(tab.url || "", expectedUrl));
  if (matching && Number.isInteger(matching.id)) {
    activeContext = {
      courseUrl,
      activityKey,
      playerTabId: matching.id,
      playerFrameId: context && context.playerTabId === matching.id ? context.playerFrameId ?? 0 : 0,
      updatedAt: Date.now()
    };
    await chrome.storage.local.set({ activeContext });
    return { opened: false };
  }
  const reusable = contextTab || tabs.find((tab) => Number.isInteger(tab.id));
  if (reusable) {
    const updated = await chrome.tabs.update(reusable.id, { url: expectedUrl, active: false });
    activeContext = { courseUrl, activityKey, playerTabId: updated.id, playerFrameId: 0, updatedAt: Date.now() };
    await chrome.storage.local.set({ activeContext });
    return { opened: true };
  }
  const created = await chrome.tabs.create({ url: expectedUrl, active: false });
  activeContext = { courseUrl, activityKey, playerTabId: created.id, playerFrameId: 0, updatedAt: Date.now() };
  await chrome.storage.local.set({ activeContext });
  return { opened: true };
}

async function launchCourse(courseUrl) {
  let target;
  try {
    target = new URL(courseUrl);
    if (!/^https?:$/.test(target.protocol)) throw new Error("协议不支持。");
  } catch {
    throw new Error("学习页面地址无效。");
  }
  const tabs = await chrome.tabs.query({});
  const existing = tabs.find((tab) => tab.url === target.href);
  if (existing) await chrome.tabs.update(existing.id, { active: true });
  else await chrome.tabs.create({ url: target.href, active: true });
  await panel("/api/extension/report", {
    courseUrl: target.href,
    event: "course-launch",
    payload: {}
  });
  return { ok: true };
}

async function readDashboardState() {
  const config = await settings();
  const response = await fetch(config.dashboardUrl.replace(/\/$/, "") + "/api/state");
  if (!response.ok) throw new Error("无法读取面板状态：" + response.status);
  return response.json();
}

async function resumeRunningCourse(dashboardUrl) {
  const origin = await configureDashboardUrl(dashboardUrl);
  if (!origin) return { ok: false, reason: "面板地址无效" };
  const state = await readDashboardState();
  const course = (state.courses || []).find((item) => item && item.status === "running" && item.url);
  if (!course || course.extensionOnline) return { ok: true, resumed: false };

  // Chromium may restart without restoring background tabs.  Resume only a
  // task that was already running, then reopen its active lesson rather than
  // advancing the queue or relying on a stale tab id from the old process.
  await launchCourse(course.url);
  const active = (course.activities || []).find((item) =>
    item.openedAt && !item.endedAt && !item.completedAt && !item.platformCompleted && item.activityId
  );
  if (active) await ensureActivity(course.url, active.key, active.activityId, active.onlineCourseId);
  await panel("/api/extension/report", {
    courseUrl: course.url,
    event: "automation-log",
    payload: {
      level: "info",
      code: "browser-session-resumed",
      message: active ? "受控浏览器已恢复学习页和当前播放器。" : "受控浏览器已恢复学习页，等待课程目录继续处理。"
    }
  });
  return { ok: true, resumed: true };
}

async function replayActivity(courseUrl, activityKey) {
  const context = await readActiveContext();
  if (!context || context.courseUrl !== courseUrl || context.activityKey !== activityKey || !Number.isInteger(context.playerTabId)) {
    throw new Error("未找到当前课程对应的播放器标签。" );
  }
  const options = Number.isInteger(context.playerFrameId) ? { frameId: context.playerFrameId } : undefined;
  const response = await chrome.tabs.sendMessage(context.playerTabId, { type: "PANEL_REPLAY_ACTIVITY" }, options);
  if (!response || response.ok !== true) throw new Error(response && response.reason || "原生重新播放未启动。");
  return response;
}

async function report(message, sender) {
  const sourceUrl = message.courseUrl || sender.tab && sender.tab.url || "";
  const player = isPlayerUrl(sourceUrl);
  const payload = { ...(message.payload || {}) };

  if (message.event === "opened") {
    const previous = await readActiveContext();
    activeContext = {
      courseUrl: sourceUrl,
      activityKey: payload.key || "",
      playerTabId: sender.tab && Number.isInteger(sender.tab.id) ? sender.tab.id : previous && previous.playerTabId || null,
      playerFrameId: 0,
      updatedAt: Date.now()
    };
    await chrome.storage.local.set({ activeContext });
  }
  const candidateContext = await readActiveContext();
  // The actual media may be hosted in a cross-origin iframe.  Match that
  // frame to the active player tab by tab ID, rather than trusting its URL.
  // This keeps the broad frame observer inert on every other browser tab.
  const senderIsPlayerTab = Boolean(sender.tab && isPlayerUrl(sender.tab.url || ""));
  const activePlayerFrame = Boolean(candidateContext && sender.tab &&
    ((Number.isInteger(candidateContext.playerTabId) && sender.tab.id === candidateContext.playerTabId) || senderIsPlayerTab));
  const context = player || activePlayerFrame ? candidateContext : null;
  if (activePlayerFrame && context && Number.isInteger(sender.frameId) &&
    (context.playerTabId !== sender.tab.id || context.playerFrameId !== sender.frameId)) {
    activeContext = { ...context, playerTabId: sender.tab.id, playerFrameId: sender.frameId, updatedAt: Date.now() };
    await chrome.storage.local.set({ activeContext });
  }
  const courseUrl = context ? context.courseUrl : sourceUrl;
  if (context && ["completed", "playback-progress", "retry"].includes(message.event)) {
    payload.key = context.activityKey;
  }

  try {
    const result = await panel("/api/extension/report", {
      courseUrl,
      event: message.event,
      payload
    });
    if (result.course) latestCourse = result.course;
    if (message.event === "completed") {
      chrome.tabs.query({ url: "https://www.ahnyjy.cn/*" }, (tabs) => {
        for (const tab of tabs) chrome.tabs.sendMessage(tab.id, { type: "PANEL_RESCAN" }).catch(() => {});
      });
    }
    return result.course || null;
  } catch (error) {
    console.warn("[学习面板] 无法回传观察结果", error);
    return null;
  }
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.type === "PANEL_REPORT") {
    report(message, sender).then((course) => sendResponse({ course })).catch(() => sendResponse({ course: null }));
    return true;
  }
  if (message.type === "PANEL_GET_COURSE") {
    courseForUrl(message.courseUrl || sender.tab && sender.tab.url, sender)
      .then((course) => sendResponse({ course: course || latestCourse }))
      .catch(() => sendResponse({ course: latestCourse }));
    return true;
  }
  if (message.type === "PANEL_OPEN_ACTIVITY") {
    openActivity(message.courseUrl || sender.tab && sender.tab.url || "", message.activityKey, message.activityId, message.onlineCourseId)
      .then((course) => sendResponse({ ok: true, course }))
      .catch((error) => {
        console.warn("[学习面板] 无法打开课程播放器", error);
        sendResponse({ ok: false, course: null });
      });
    return true;
  }
  if (message.type === "PANEL_ENSURE_ACTIVITY") {
    ensureActivity(message.courseUrl || sender.tab && sender.tab.url || "", message.activityKey, message.activityId, message.onlineCourseId)
      .then((result) => sendResponse({ ok: true, ...result }))
      .catch((error) => {
        console.warn("[学习面板] 无法恢复当前课程播放器", error);
        sendResponse({ ok: false, course: null, opened: false, reason: error.message });
      });
    return true;
  }
  if (message.type === "PANEL_REPLAY_ACTIVITY") {
    replayActivity(message.courseUrl || sender.tab && sender.tab.url || "", message.activityKey)
      .then((result) => sendResponse({ ok: true, ...result }))
      .catch((error) => {
        console.warn("[学习面板] 无法通过原生控件重新播放", error);
        sendResponse({ ok: false, reason: error.message });
      });
    return true;
  }
  if (message.type === "PANEL_LAUNCH_COURSE") {
    configureDashboardUrl(message.dashboardUrl).finally(() => {
      launchCourse(message.courseUrl)
        .then((result) => sendResponse(result))
        .catch((error) => {
          console.warn("[学习面板] 无法打开学习页面", error);
          sendResponse({ ok: false, reason: error.message });
        });
    });
    return true;
  }
  if (message.type === "PANEL_DASHBOARD_READY") {
    resumeRunningCourse(message.dashboardUrl || "")
      .then((result) => sendResponse(result))
      .catch((error) => {
        console.warn("[学习面板] 无法恢复受控浏览器会话", error);
        sendResponse({ ok: false, reason: error.message });
      });
    return true;
  }
  if (message.type === "PANEL_CONFIGURE") {
    configureDashboardUrl(message.dashboardUrl || DEFAULTS.dashboardUrl).then((origin) => sendResponse({ ok: Boolean(origin) }));
    return true;
  }
});

// Restored Chromium tabs can be displayed from session cache without running
// their content scripts again.  Resume from the persisted dashboard setting at
// browser startup so a running task does not depend on a panel-page reload.
chrome.runtime.onStartup.addListener(() => {
  settings()
    .then((config) => resumeRunningCourse(config.dashboardUrl))
    .catch((error) => console.warn("[学习面板] 启动时无法恢复受控浏览器会话", error));
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (changeInfo.status !== "complete" || !tab.url) return;
  if (isDashboardUrl(tab.url)) {
    resumeRunningCourse(tab.url)
      .catch((error) => console.warn("[学习面板] 面板标签加载后无法恢复任务", error));
    return;
  }
  if (isPlayerUrl(tab.url)) return;
  heartbeat(tab.url);
});
