const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");

const MAX_LOGS = 400;

function now() {
  return new Date().toISOString();
}

function cleanText(value, max = 240) {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

function validUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}

function adapterForUrl(value) {
  try {
    const host = new URL(value).hostname.toLowerCase();
    return host === "www.ahnyjy.cn" || host.endsWith(".ahnyjy.cn") ? "ahnyjy" : "generic";
  } catch {
    return "generic";
  }
}

function emptyPlayback() {
  return { key: null, title: null, currentTime: 0, duration: 0, percent: null, observedAt: null };
}

function platformPercent(value) {
  const percent = Number(value);
  if (!Number.isFinite(percent) || percent < 0 || percent > 100) return null;
  return Math.round(percent * 10) / 10;
}

function learningHours(value) {
  const hours = Number(value);
  if (!Number.isFinite(hours) || hours <= 0 || hours > 100) return null;
  return Math.round(hours * 100) / 100;
}

function emptyState() {
  return { version: 2, courses: [], agents: {}, logs: [], updatedAt: now() };
}

function makeCourse(input) {
  const url = cleanText(input.url, 2048);
  if (!validUrl(url)) throw new Error("请输入有效的 http(s) 学习网址。");
  const timestamp = now();
  return {
    id: randomUUID(),
    name: cleanText(input.name, 120) || new URL(url).host,
    url,
    selectors: {
      videoItem: cleanText(input.videoItemSelector, 300),
      title: cleanText(input.titleSelector, 300)
    },
    adapterId: adapterForUrl(url),
    loginState: "unknown",
    status: "idle",
    startRequested: false,
    launchRequested: false,
    createdAt: timestamp,
    updatedAt: timestamp,
    platformOverallProgress: null,
    currentPlayback: emptyPlayback(),
    activities: [],
    alerts: []
  };
}

function normalizeCourse(raw) {
  const fallback = makeCourse({ url: raw.url, name: raw.name });
  return {
    ...fallback,
    ...raw,
    adapterId: adapterForUrl(raw.url),
    startRequested: raw.startRequested === true,
    launchRequested: raw.launchRequested === true,
    selectors: { ...fallback.selectors, ...(raw.selectors || {}) },
    platformOverallProgress: platformPercent(raw.platformOverallProgress),
    currentPlayback: { ...emptyPlayback(), ...(raw.currentPlayback || {}) },
    activities: Array.isArray(raw.activities) ? raw.activities : [],
    alerts: Array.isArray(raw.alerts) ? raw.alerts : []
  };
}

function activitySummary(course) {
  const activities = course.activities || [];
  const watched = activities.filter((item) => item.completedAt).length;
  const skipped = activities.filter((item) => item.platformCompleted && !item.completedAt).length;
  const opened = activities.filter((item) => item.openedAt).length;
  return {
    total: activities.length,
    watched,
    skipped,
    opened,
    remaining: activities.filter((item) => !item.completedAt && !item.platformCompleted).length
  };
}

function publicCourse(course, agents) {
  const isOnline = Object.values(agents).some((agent) =>
    agent.courseId === course.id && Date.now() - Date.parse(agent.lastSeenAt) < 15000
  );
  return {
    ...course,
    extensionOnline: isOnline,
    stats: activitySummary(course)
  };
}

function quality(course) {
  const statusScore = { running: 5, paused: 4, "waiting-login": 3, idle: 2, blocked: 1, "needs-adapter": 1, finished: 1 }[course.status] || 0;
  return statusScore * 10000 +
    (course.loginState === "ready" ? 1000 : 0) +
    (course.activities || []).length * 10 +
    Date.parse(course.updatedAt || 0);
}

class Store {
  constructor(filePath) {
    this.filePath = filePath;
    this.state = emptyState();
  }

  load() {
    if (!fs.existsSync(this.filePath)) return this.state;
    try {
      const parsed = JSON.parse(fs.readFileSync(this.filePath, "utf8"));
      const courses = (Array.isArray(parsed.courses) ? parsed.courses : [])
        .filter((course) => course && validUrl(course.url))
        .map(normalizeCourse);
      const deduplicated = new Map();
      for (const course of courses) {
        const known = deduplicated.get(course.url);
        if (!known || quality(course) > quality(known)) deduplicated.set(course.url, course);
      }
      this.state = {
        version: 2,
        courses: [...deduplicated.values()],
        agents: parsed.agents && typeof parsed.agents === "object" ? parsed.agents : {},
        logs: Array.isArray(parsed.logs) ? parsed.logs.slice(0, MAX_LOGS) : [],
        updatedAt: parsed.updatedAt || now()
      };
      if (courses.length !== this.state.courses.length) {
        this.appendLog("info", "state-normalized", "已合并重复的学习任务。");
        this.save();
      }
    } catch (error) {
      throw new Error("无法读取本地状态文件：" + error.message);
    }
    return this.state;
  }

  save() {
    this.state.updatedAt = now();
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    const temporary = this.filePath + ".tmp";
    fs.writeFileSync(temporary, JSON.stringify(this.state, null, 2), "utf8");
    fs.renameSync(temporary, this.filePath);
  }

  appendLog(level, event, message, courseId = null, data = null) {
    const entry = {
      id: randomUUID(),
      at: now(),
      level: ["info", "success", "warning", "error"].includes(level) ? level : "info",
      event: cleanText(event, 80),
      message: cleanText(message, 400),
      courseId: cleanText(courseId, 100) || null,
      data: data && typeof data === "object" ? data : null
    };
    this.state.logs.unshift(entry);
    this.state.logs = this.state.logs.slice(0, MAX_LOGS);
    return entry;
  }

  snapshot() {
    return {
      version: this.state.version,
      updatedAt: this.state.updatedAt,
      courses: this.state.courses.map((course) => publicCourse(course, this.state.agents))
    };
  }

  logs(limit = 100) {
    return this.state.logs.slice(0, Math.min(Math.max(Number(limit) || 100, 1), MAX_LOGS));
  }

  clearLogs() {
    this.state.logs = [];
    this.save();
  }

  addCourse(input) {
    const url = cleanText(input.url, 2048);
    const existing = this.state.courses.find((course) => course.url === url);
    if (existing) {
      const name = cleanText(input.name, 120);
      if (name) existing.name = name;
      existing.updatedAt = now();
      this.appendLog("info", "course-reused", "学习网址已存在，已打开现有任务。", existing.id);
      this.save();
      return publicCourse(existing, this.state.agents);
    }
    const course = makeCourse(input);
    this.state.courses.unshift(course);
    this.appendLog("success", "course-added", "已添加学习任务。", course.id);
    this.save();
    return publicCourse(course, this.state.agents);
  }

  updateCourse(id, input) {
    const course = this.findCourse(id);
    if (!course) throw new Error("未找到该学习任务。");
    const url = cleanText(input.url, 2048);
    if (!validUrl(url)) throw new Error("请输入有效的 http(s) 学习网址。");
    const duplicate = this.state.courses.find((item) => item.id !== course.id && item.url === url);
    if (duplicate) throw new Error("该学习网址已存在于另一项任务中。");

    const urlChanged = course.url !== url;
    course.url = url;
    course.name = cleanText(input.name, 120) || new URL(url).host;
    course.adapterId = adapterForUrl(url);
    if (urlChanged) {
      course.loginState = "unknown";
      course.status = "idle";
      course.startRequested = false;
      course.launchRequested = false;
      course.platformOverallProgress = null;
      course.currentPlayback = emptyPlayback();
      course.activities = [];
      course.alerts = [];
      this.appendLog("info", "course-page-updated", "已更换学习页面，等待开始自动化。", course.id);
    } else {
      this.appendLog("info", "course-updated", "已保存学习页面设置。", course.id);
    }
    course.updatedAt = now();
    this.save();
    return publicCourse(course, this.state.agents);
  }

  findCourse(id) {
    return this.state.courses.find((course) => course.id === id);
  }

  removeCourse(id) {
    const index = this.state.courses.findIndex((course) => course.id === id);
    if (index < 0) return false;
    const course = this.state.courses[index];
    this.state.courses.splice(index, 1);
    this.appendLog("warning", "course-removed", "已移除学习任务及其本地观察记录。", course.id);
    this.save();
    return true;
  }

  commandCourse(id, action) {
    const course = this.findCourse(id);
    if (!course) throw new Error("未找到该学习任务。");
    if (action === "login-confirmed") {
      course.loginState = "ready";
      if (["idle", "waiting-login"].includes(course.status)) course.status = "paused";
      course.startRequested = false;
      course.launchRequested = false;
      this.appendLog("success", "login-confirmed", "已确认在浏览器中完成登录。", course.id);
    } else if (action === "run") {
      // A previous login page can legitimately have raised a safety alert.
      // Once the user explicitly starts again, remove that handled alert while
      // keeping the immutable execution log for auditability.
      course.alerts = [];
      if (course.loginState !== "ready") {
        course.status = "waiting-login";
        course.startRequested = true;
        course.launchRequested = true;
        this.appendLog("warning", "login-required", "尚未检测到已登录的学习页。请在打开的学习页面完成登录，扩展读到目录后会自动开始。", course.id);
      } else {
        course.status = "running";
        course.startRequested = false;
        course.launchRequested = true;
        this.appendLog("success", "queue-started", "已启动后台学习队列。", course.id);
      }
    } else if (action === "pause") {
      course.status = "paused";
      course.startRequested = false;
      course.launchRequested = false;
      this.appendLog("warning", "queue-paused", "已暂停后台学习队列。", course.id);
    } else if (action === "reset-local-progress") {
      course.activities = [];
      course.alerts = [];
      course.currentPlayback = emptyPlayback();
      course.loginState = "unknown";
      course.startRequested = false;
      course.launchRequested = false;
      course.status = "idle";
      this.appendLog("warning", "local-progress-cleared", "已清除本工具的本地观察记录。", course.id);
    } else {
      throw new Error("不支持的操作。");
    }
    course.updatedAt = now();
    this.save();
    return publicCourse(course, this.state.agents);
  }

  courseForUrl(url) {
    if (!validUrl(url)) return undefined;
    const target = new URL(url);
    const exact = this.state.courses.find((course) => {
      const configured = new URL(course.url);
      if (configured.origin !== target.origin) return false;
      if (configured.href === target.href) return true;
      return configured.hash && target.hash.startsWith(configured.hash);
    });
    if (exact) return exact;
    const sameOrigin = this.state.courses.filter((course) => new URL(course.url).origin === target.origin);
    if (sameOrigin.length === 1 && (!target.hash || target.hash === "#/")) return sameOrigin[0];
    return undefined;
  }

  heartbeat(agentId, data) {
    const id = cleanText(agentId, 100);
    if (!id) throw new Error("扩展未提供 agentId。");
    const course = this.courseForUrl(data.currentUrl);
    this.state.agents[id] = {
      id,
      browser: cleanText(data.browser, 100),
      currentUrl: cleanText(data.currentUrl, 2048),
      courseId: course ? course.id : null,
      lastSeenAt: now()
    };
    this.save();
    return course ? publicCourse(course, this.state.agents) : null;
  }

  report(agentId, report) {
    const course = this.courseForUrl(report.courseUrl);
    if (!course) return null;
    const event = cleanText(report.event, 80);
    const payload = report.payload && typeof report.payload === "object" ? report.payload : {};
    let changed = false;

    if (event === "catalog") changed = this.mergeCatalog(course, payload.items, payload.overallProgress);
    if (event === "course-launch") changed = this.markCourseLaunched(course);
    if (event === "opened") changed = this.markOpened(course, payload);
    if (event === "completed") changed = this.markCompleted(course, payload);
    if (event === "retry") changed = this.retryActivity(course, payload);
    if (event === "playback-progress") changed = this.updatePlaybackProgress(course, payload);
    if (event === "queue-finished") changed = this.finishQueue(course);
    if (event === "safety-block") changed = this.blockCourse(course, payload.reason);
    if (event === "automation-log") {
      this.appendLog(payload.level || "info", payload.code || "extension", payload.message || "扩展报告了一条状态。", course.id);
      changed = true;
    }
    if (event === "observer-warning") {
      this.addAlert(course, payload.reason || "无法确定播放器或课程目录结构。");
      this.appendLog("warning", "observer-warning", payload.reason || "无法确定播放器或课程目录结构。", course.id);
      changed = true;
    }

    if (changed) {
      course.updatedAt = now();
      this.save();
    }
    return publicCourse(course, this.state.agents);
  }

  mergeCatalog(course, items, overallProgress) {
    if (!Array.isArray(items)) return false;
    const oldFingerprint = JSON.stringify(course.activities);
    const reportedOverallProgress = platformPercent(overallProgress);
    const overallChanged = reportedOverallProgress !== null && reportedOverallProgress !== course.platformOverallProgress;
    if (reportedOverallProgress !== null) course.platformOverallProgress = reportedOverallProgress;
    const existing = new Map(course.activities.map((item) => [item.key, item]));
    const existingByActivityId = new Map(course.activities
      .filter((item) => cleanText(item.activityId, 160))
      .map((item) => [cleanText(item.activityId, 160), item]));
    const next = items.slice(0, 1000).map((item, index) => {
      const key = cleanText(item && item.key, 300);
      if (!key) return null;
      const activityId = cleanText(item && item.activityId, 160);
      const old = existing.get(key) || existingByActivityId.get(activityId) || {};
      const reportedProgress = platformPercent(item && item.progress);
      const completedOnPage = item && item.platformCompleted === true || reportedProgress === 100 || old.platformCompleted === true;
      return {
        key,
        title: cleanText(item && item.title, 300) || old.title || "未命名视频",
        activityId: activityId || old.activityId || null,
        onlineCourseId: cleanText(item && item.onlineCourseId, 160) || old.onlineCourseId || null,
        order: Number.isFinite(Number(item.order)) ? Number(item.order) : index + 1,
        page: Number.isFinite(Number(item && item.page)) ? Number(item.page) : old.page || 1,
        source: cleanText(item && item.source, 80) || old.source || "dom",
        // This is the percentage shown by the course homepage, not an estimate
        // derived from the local player's clock.  It is the authoritative value
        // used both for the dashboard and for deciding whether to skip a lesson.
        platformProgress: reportedProgress === null ?
          (completedOnPage ? 100 : platformPercent(old.platformProgress)) : reportedProgress,
        learningHours: learningHours(item && item.learningHours) || learningHours(old.learningHours),
        platformCompleted: completedOnPage,
        openedAt: old.openedAt || null,
        endedAt: old.endedAt || null,
        completedAt: old.completedAt || null
      };
    }).filter(Boolean).sort((a, b) => a.order - b.order);
    if (!next.length) return false;
    const active = next.find((item) => item.openedAt && !item.completedAt && !item.platformCompleted);
    const earlierIncomplete = active && next.find((item) =>
      item.order < active.order && !item.completedAt && !item.platformCompleted
    );
    if (active && earlierIncomplete) {
      active.openedAt = null;
      active.endedAt = null;
      if (course.currentPlayback && course.currentPlayback.key === active.key) course.currentPlayback = emptyPlayback();
      this.appendLog("warning", "queue-order-corrected", "课程主页显示更靠前的视频尚未完成，已返回第 " + earlierIncomplete.order + " 讲：" + earlierIncomplete.title, course.id);
    }
    course.activities = next;
    const changed = oldFingerprint !== JSON.stringify(next);
    const loginDetected = course.loginState !== "ready";
    const shouldStart = course.status === "waiting-login" && course.startRequested;
    const launchCleared = course.launchRequested === true;
    if (launchCleared) course.launchRequested = false;
    if (loginDetected) {
      course.loginState = "ready";
      this.appendLog("success", "login-detected", "扩展已读取到学习目录，已确认登录状态。", course.id);
    }
    if (shouldStart) {
      course.status = "running";
      course.startRequested = false;
      this.appendLog("success", "queue-started", "登录已检测到，后台学习队列已自动开始。", course.id);
    }
    const verified = next.filter((item) => item.platformCompleted && item.endedAt && !item.completedAt);
    for (const item of verified) {
      item.completedAt = now();
    }
    if (changed || overallChanged || loginDetected || shouldStart || launchCleared || verified.length) {
      const summary = activitySummary(course);
      this.appendLog("info", "catalog-synced", "目录已同步：共 " + summary.total + " 讲，页面已完成 " + summary.skipped + " 讲。", course.id);
      for (const item of verified) {
        this.appendLog("success", "lesson-verified", "页面已确认 100%：" + item.title, course.id);
      }
    }
    return changed || overallChanged || loginDetected || shouldStart || launchCleared || verified.length > 0;
  }

  markCourseLaunched(course) {
    if (!course.launchRequested) return false;
    course.launchRequested = false;
    this.appendLog("info", "course-launch", "已请求受控浏览器打开学习页面。", course.id);
    return true;
  }

  findActivity(course, key) {
    return course.activities.find((item) => item.key === cleanText(key, 300));
  }

  markOpened(course, payload) {
    const item = this.findActivity(course, payload.key);
    const active = course.activities.find((activity) => activity.openedAt && !activity.completedAt && !activity.platformCompleted);
    if (!item || item.openedAt || active) return false;
    item.openedAt = now();
    this.appendLog("info", "lesson-opened", "已点击第 " + item.order + " 讲：" + item.title, course.id);
    return true;
  }

  markCompleted(course, payload) {
    if (payload.naturalEnded !== true || payload.wasPlaying !== true) return false;
    const item = this.findActivity(course, payload.key);
    if (!item || item.completedAt || item.endedAt) return false;
    item.endedAt = now();
    this.appendLog("info", "lesson-ended", "视频自然播放结束，正在等待课程页显示 100%：" + item.title, course.id);
    return true;
  }

  retryActivity(course, payload) {
    const item = this.findActivity(course, payload.key);
    if (!item || !item.endedAt || item.platformCompleted || item.completedAt) return false;
    item.endedAt = null;
    // Keep the lesson marked as active.  The player itself has restarted via
    // its native control, so clearing openedAt would make the course page open
    // a second player tab for the same lesson.
    this.appendLog("warning", "lesson-replay", "课程页尚未显示 100%，播放器已通过原生重新播放重启：" + item.title, course.id);
    return true;
  }

  finishQueue(course) {
    if (course.status !== "running" || !course.activities.length ||
      !course.activities.every((activity) => activity.completedAt || activity.platformCompleted)) return false;
    course.status = "finished";
    this.appendLog("success", "queue-finished", "当前目录没有待处理视频。", course.id);
    return true;
  }

  updatePlaybackProgress(course, payload) {
    const item = this.findActivity(course, payload.key);
    const currentTime = Number(payload.currentTime);
    const duration = Number(payload.duration);
    if (!item || !Number.isFinite(currentTime) || currentTime < 0 || !Number.isFinite(duration) || duration <= 0) return false;
    const next = {
      key: item.key,
      title: item.title,
      currentTime: Math.min(currentTime, duration),
      duration,
      percent: Math.round((Math.min(currentTime, duration) / duration) * 1000) / 10,
      observedAt: now()
    };
    const previous = course.currentPlayback || emptyPlayback();
    const changed = previous.key !== next.key || Math.abs((previous.currentTime || 0) - next.currentTime) >= 3;
    course.currentPlayback = next;
    return changed;
  }

  addAlert(course, reason) {
    const text = cleanText(reason, 300);
    if (!text || course.alerts[0] && course.alerts[0].message === text) return;
    course.alerts.unshift({ message: text, at: now() });
    course.alerts = course.alerts.slice(0, 10);
  }

  blockCourse(course, reason) {
    course.status = "blocked";
    this.addAlert(course, reason || "检测到需要人工处理的页面，已停止后台操作。");
    this.appendLog("error", "safety-block", reason || "检测到需要人工处理的页面，已停止后台操作。", course.id);
    return true;
  }
}

module.exports = { Store, activitySummary, makeCourse };
