const http = require("node:http");
const chromeDebugUrl = new URL(String(process.env.CHROME_DEBUG_URL || "http://browser:9222"));
const dashboardUrl = String(process.env.DASHBOARD_URL || "http://panel:9097/?bootstrap=1");
const dashboardOrigin = new URL(dashboardUrl).origin;
let startedBrowser = "";
let ensurePending = false;

function delay(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

async function browserIdentity() {
  const response = await debugRequest("/json/version");
  if (!response.ok) throw new Error("Chromium 调试接口响应：" + response.status);
  const info = JSON.parse(response.body);
  return String(info.webSocketDebuggerUrl || "");
}

async function openDashboard() {
  const response = await openTarget(dashboardUrl);
  if (!response.ok) throw new Error("无法打开内部面板：" + response.status);
}

async function openTarget(url) {
  return debugRequest("/json/new?" + encodeURIComponent(url), "PUT");
}

async function openTargets() {
  const response = await debugRequest("/json/list");
  if (!response.ok) throw new Error("无法读取 Chromium 标签：" + response.status);
  return JSON.parse(response.body);
}

function hasTarget(targets, expectedUrl) {
  return targets.some((target) => target && target.type === "page" && target.url === expectedUrl);
}

function pageTargetsForUrl(targets, expectedUrl) {
  return targets.filter((target) => target && target.type === "page" && target.url === expectedUrl);
}

function isPlayerTarget(target) {
  return target && target.type === "page" && /^https:\/\/ilearn\.cfyedu\.com\/student\//.test(target.url || "");
}

async function closeTarget(targetId) {
  if (!targetId) return { ok: false, status: 400 };
  return debugRequest("/json/close/" + encodeURIComponent(targetId), "PUT");
}

// Chromium can be asked to create the same target by the bootstrap watchdog
// and the extension at nearly the same instant.  Keeping both pages alive is
// harmful here: two player documents can report the same lesson and consume
// the viewing time in parallel.  Keep the first CDP target and close only
// exact duplicates, never a different learning page.
async function closeExactDuplicates(targets, expectedUrl) {
  const matches = pageTargetsForUrl(targets, expectedUrl);
  for (const target of matches.slice(1)) await closeTarget(target.id);
  return matches.length > 0;
}

function resumePlayerUrl(course, activity) {
  try {
    const courseUrl = new URL(course.url);
    const onlineCourseId = String(activity.onlineCourseId || "").trim();
    const activityId = String(activity.activityId || "").trim();
    if (courseUrl.origin !== "https://www.ahnyjy.cn" || !/^[A-Za-z0-9_-]{1,160}$/.test(onlineCourseId) || !/^[A-Za-z0-9_-]{1,160}$/.test(activityId)) return null;
    return "https://ilearn.cfyedu.com/student/#/study/online/" + encodeURIComponent(onlineCourseId) + "?selectId=" + encodeURIComponent(activityId);
  } catch {
    return null;
  }
}

async function resumeRunningCourse() {
  const response = await fetch(dashboardOrigin + "/api/state", { signal: AbortSignal.timeout(5000) });
  if (!response.ok) throw new Error("无法读取面板状态：" + response.status);
  const state = await response.json();
  const course = (state.courses || []).find((item) => item && item.status === "running" && item.url);
  if (!course) return null;
  const targets = await openTargets();
  let restored = false;

  // Old container sessions may contain duplicate dashboard or course tabs.
  // Remove only exact copies; a user-selected page for another course is left
  // intact.
  await closeExactDuplicates(targets, dashboardUrl);
  const hasCoursePage = await closeExactDuplicates(targets, course.url);
  if (!hasCoursePage) {
    const courseTarget = await openTarget(course.url);
    if (!courseTarget.ok) throw new Error("无法恢复学习页：" + courseTarget.status);
    restored = true;
  }
  const active = (course.activities || []).find((item) =>
    item.openedAt && !item.endedAt && !item.completedAt && !item.platformCompleted
  );
  const playerUrl = active && resumePlayerUrl(course, active);
  if (playerUrl) {
    // This container owns one active learning task.  Remove stale player tabs
    // from a previous lesson before restoring the exact current activity.
    const stale = targets.filter((target) => isPlayerTarget(target) && target.url !== playerUrl);
    for (const target of stale) await closeTarget(target.id);
    const hasPlayer = await closeExactDuplicates(targets, playerUrl);
    if (hasPlayer) return restored ? { courseUrl: course.url, playerResumed: false } : null;
    const playerTarget = await openTarget(playerUrl);
    if (!playerTarget.ok) throw new Error("无法恢复当前播放器：" + playerTarget.status);
    restored = true;
  }
  return restored ? { courseUrl: course.url, playerResumed: Boolean(playerUrl) } : null;
}

async function logResume(result) {
  if (!result) return;
  await fetch(dashboardOrigin + "/api/extension/report", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      agentId: "browser-bootstrap",
      courseUrl: result.courseUrl,
      event: "automation-log",
      payload: {
        level: "info",
        code: "browser-bootstrap-resumed",
        message: "容器启动守护已重新打开学习页和当前未完成播放器。"
      }
    })
  });
}

function debugRequest(path, method = "GET") {
  return new Promise((resolve, reject) => {
    const request = http.request({
      hostname: chromeDebugUrl.hostname,
      port: Number(chromeDebugUrl.port) || 80,
      path,
      method,
      // jlesage's internal proxy only accepts localhost as Host.  The proxy
      // itself remains reachable exclusively on the Docker network.
      headers: { Host: "localhost" },
      timeout: 5000
    }, (response) => {
      const chunks = [];
      response.on("data", (chunk) => chunks.push(chunk));
      response.on("end", () => resolve({ ok: response.statusCode >= 200 && response.statusCode < 300, status: response.statusCode, body: Buffer.concat(chunks).toString("utf8") }));
    });
    request.on("timeout", () => request.destroy(new Error("Chromium 调试接口超时")));
    request.on("error", reject);
    request.end();
  });
}

async function ensureDashboard() {
  if (ensurePending) return;
  ensurePending = true;
  try {
    const identity = await browserIdentity();
    if (!identity) return;
    if (identity !== startedBrowser) {
      // Give the unpacked extension time to register its content scripts before
      // this fresh dashboard document is created.
      await delay(1500);
      await openDashboard();
      await delay(500);
      startedBrowser = identity;
    }
    // Keep checking the already-running task.  This restores a course or
    // player tab that was closed after startup without changing queue state.
    const resumeResult = await resumeRunningCourse();
    await logResume(resumeResult);
    if (resumeResult) console.log("Chromium 守护已恢复当前学习页或播放器。");
  } catch (error) {
    console.log("等待 Chromium 调试接口：" + (error && error.message || error));
  } finally {
    ensurePending = false;
  }
}

ensureDashboard();
setInterval(ensureDashboard, 5000);
