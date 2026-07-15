(() => {
  const HARD_STOP_PATTERN = /验证码|安全验证|人机验证|支付|确认完成学习|继续学习确认/i;
  const ASSESSMENT_PATTERN = /开始考试|提交试卷|试题|开始问卷|提交问卷/i;
  const scan = {
    pages: new Map(),
    fingerprint: "",
    clickPending: "",
    waitingLogKey: "",
    retryPendingKey: "",
    replayCooldowns: new Map(),
    refreshTimer: null
  };

  function compact(value, limit = 400) {
    return String(value || "").replace(/\s+/g, " ").trim().slice(0, limit);
  }

  function visible(element) {
    const rect = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    return rect.width > 0 && rect.height > 0 && style.display !== "none" && style.visibility !== "hidden";
  }

  function report(event, payload, callback) {
    chrome.runtime.sendMessage({ type: "PANEL_REPORT", courseUrl: location.href, event, payload }, callback);
  }

  function log(level, code, message) {
    report("automation-log", { level, code, message });
  }

  function safetyCheck() {
    const pageText = compact(document.body && document.body.innerText, 5000);
    const assessmentRoute = /(?:exam|test|paper|question|survey)/i.test(location.pathname + location.hash);
    const dialogText = [...document.querySelectorAll('[role="dialog"], .el-dialog, [class*="dialog"], [class*="modal"]')]
      .filter(visible)
      .map((element) => compact(element.innerText || element.textContent, 1200))
      .join(" ");
    // Course cards can contain labels such as “需考试” or “开始考试”.  Those
    // labels are not an exam in progress.  Stop only for hard safety markers,
    // an actual assessment route, or a visible assessment dialog.
    if (HARD_STOP_PATTERN.test(pageText) || ASSESSMENT_PATTERN.test(assessmentRoute ? pageText : dialogText)) {
      report("safety-block", { reason: "检测到验证码、需要作答的考试/问卷、支付或确认学习页面，已停止后台操作。" });
      return true;
    }
    return false;
  }

  function primaryPager() {
    return [...document.querySelectorAll(".el-pagination")].find((pager) => {
      const pages = pager.querySelectorAll(".el-pager .number").length;
      const input = pager.querySelector(".el-pagination__jump input[max]");
      return pages >= 2 && input && Number(input.max) >= pages;
    }) || null;
  }

  function pageNumbers(pager) {
    if (!pager) return [1];
    const numbers = [...pager.querySelectorAll(".el-pager .number")]
      .map((element) => Number(compact(element.textContent, 10)))
      .filter((value) => Number.isInteger(value) && value > 0);
    return [...new Set(numbers)].sort((a, b) => a - b);
  }

  function currentPage(pager) {
    if (!pager) return 1;
    const active = pager.querySelector(".el-pager .number.active");
    return Number(compact(active && active.textContent, 10)) || 1;
  }

  function switchPage(pager, page) {
    if (!pager || currentPage(pager) === page) return false;
    const target = [...pager.querySelectorAll(".el-pager .number")]
      .find((element) => Number(compact(element.textContent, 10)) === page);
    if (!target || !visible(target)) return false;
    target.click();
    return true;
  }

  function percentFrom(element) {
    if (!element) return null;
    const raw = compact(element.getAttribute("aria-valuenow") || element.innerText || element.textContent, 24);
    const match = raw.match(/(\d{1,3}(?:\.\d+)?)\s*%?/);
    const value = match ? Number(match[1]) : NaN;
    return Number.isFinite(value) && value >= 0 && value <= 100 ? value : null;
  }

  function overallProgress() {
    const bar = [...document.querySelectorAll("[role='progressbar']")]
      .find((element) => !element.closest(".course-item"));
    return percentFrom(bar);
  }

  function courseItemsOnPage(page) {
    return [...document.querySelectorAll(".course-item")].map((block, localIndex) => {
      const lesson = block.querySelector(".el-menu-item, [role='menuitem']");
      if (!lesson || !visible(lesson)) return null;
      const title = compact(lesson.innerText || lesson.textContent);
      const heading = compact((block.querySelector("p") || block).innerText || block.textContent, 180);
      const progressText = compact(block.innerText || block.textContent, 900);
      const progress = percentFrom(block.querySelector("[role='progressbar']"));
      const hoursMatch = progressText.match(/学时\s*[：:]?\s*(\d+(?:\.\d+)?)/);
      const learningHours = hoursMatch ? Number(hoursMatch[1]) : null;
      const activityId = compact(lesson.getAttribute("data-learning-panel-activity-id") || lesson.getAttribute("index"), 160);
      if (!title) return null;
      return {
        element: lesson,
        // The activity id remains stable even if the page changes a course
        // heading or pagination order while the task is running.
        key: activityId ? "ahnyjy:activity:" + activityId : "ahnyjy:" + heading + "::" + title,
        title,
        activityId,
        onlineCourseId: compact(lesson.getAttribute("data-learning-panel-online-course-id"), 160),
        page,
        localIndex,
        progress,
        learningHours,
        platformCompleted: progress === 100,
        source: "ahnyjy-course-item"
      };
    }).filter(Boolean);
  }

  function flattenPages() {
    const items = [...scan.pages.values()].flat().sort((a, b) => a.page - b.page || a.localIndex - b.localIndex);
    return items.map((item, index) => ({ ...item, order: index + 1 }));
  }

  function activityFor(course, key) {
    return (course.activities || []).find((activity) => activity.key === key);
  }

  function activeActivity(course) {
    return (course.activities || []).find((activity) =>
      activity.openedAt && !activity.completedAt && !activity.platformCompleted
    );
  }

  function clickLesson(course, item) {
    if (scan.clickPending || !item.element || !item.element.isConnected || !visible(item.element)) return;
    if (!item.activityId) {
      log("warning", "activity-id-missing", "未识别到第 " + item.order + " 讲的活动标识，未打开播放器。");
      return;
    }
    if (!item.onlineCourseId) {
      log("warning", "online-course-id-missing", "尚未识别第 " + item.order + " 讲对应的在线课程标识，等待目录数据完成后再打开。");
      return;
    }
    scan.clickPending = item.key;
    chrome.runtime.sendMessage({
      type: "PANEL_OPEN_ACTIVITY",
      courseUrl: location.href,
      activityKey: item.key,
      activityId: item.activityId,
      onlineCourseId: item.onlineCourseId
    }, (response) => {
      const updated = response && response.course;
      if (chrome.runtime.lastError || !response || response.ok !== true || !updated || updated.status !== "running") {
        scan.clickPending = "";
        log("warning", "lesson-open-failed", "未能打开第 " + item.order + " 讲的播放器，未继续下一讲。");
        return;
      }
      log("info", "lesson-opened", "已打开第 " + item.order + " 讲的独立播放器，等待自然播放。");
      setTimeout(() => { scan.clickPending = ""; }, 2000);
    });
  }

  function runQueue(course, items, pager) {
    if (!course || course.status !== "running" || safetyCheck()) return;
    const active = activeActivity(course);
    if (active) {
      if (active.endedAt) {
        if (scan.retryPendingKey === active.key) return;
        if ((scan.replayCooldowns.get(active.key) || 0) > Date.now()) return;
        scan.retryPendingKey = active.key;
        chrome.runtime.sendMessage({
          type: "PANEL_REPLAY_ACTIVITY",
          courseUrl: location.href,
          activityKey: active.key
        }, (response) => {
          scan.retryPendingKey = "";
          if (chrome.runtime.lastError || !response || response.ok !== true) {
            scan.replayCooldowns.set(active.key, Date.now() + 30000);
            log("warning", "player-replay-failed", "未能通过播放器原生重新播放当前视频，未切换下一讲。");
          } else {
            scan.replayCooldowns.delete(active.key);
          }
        });
      }
      // The Docker browser-bootstrap service owns player-tab recovery.  This
      // page only preserves the active queue entry while the player reports
      // its real clock, avoiding duplicate player tabs and stale responses.
      return;
    }
    scan.waitingLogKey = "";
    scan.retryPendingKey = "";
    scan.replayCooldowns.clear();
    const next = items.find((item) => {
      const stored = activityFor(course, item.key);
      return !item.platformCompleted && !(stored && stored.completedAt);
    });
    if (!next) {
      report("queue-finished", {});
      return;
    }
    if (currentPage(pager) !== next.page) {
      switchPage(pager, next.page);
      return;
    }
    clickLesson(course, next);
  }

  function sync(course) {
    const pager = primaryPager();
    const pages = pageNumbers(pager);
    const page = currentPage(pager);
    scan.pages.set(page, courseItemsOnPage(page));
    const missing = pages.find((number) => !scan.pages.has(number));
    if (missing) {
      switchPage(pager, missing);
      return;
    }
    const items = flattenPages();
    const overall = overallProgress();
    const fingerprint = JSON.stringify({ overall, items: items.map(({ key, activityId, onlineCourseId, page, progress, learningHours, platformCompleted }) => ({ key, activityId, onlineCourseId, page, progress, learningHours, platformCompleted })) });
    const execute = (latestCourse) => runQueue(latestCourse || course, items, pager);
    if (fingerprint !== scan.fingerprint) {
      scan.fingerprint = fingerprint;
      report("catalog", {
        // Keep the homepage's visible 学习进度 field in the report.  The panel
        // must display the platform's recorded percentage, not player time.
        overallProgress: overall,
        items: items.map(({ element, localIndex, ...item }) => item)
      }, (response) => execute(response && response.course));
    } else {
      execute(course);
    }
  }

  function refresh() {
    chrome.runtime.sendMessage({ type: "PANEL_GET_COURSE", courseUrl: location.href }, (response) => {
      const course = response && response.course;
      if (!course || safetyCheck()) return;
      sync(course);
    });
  }

  function invalidateAndRefresh() {
    scan.pages.clear();
    scan.fingerprint = "";
    scan.waitingLogKey = "";
    scan.retryPendingKey = "";
    scan.replayCooldowns.clear();
    refresh();
  }

  function scheduleRefresh() {
    clearTimeout(scan.refreshTimer);
    scan.refreshTimer = setTimeout(refresh, 350);
  }

  chrome.runtime.onMessage.addListener((message) => {
    if (message.type === "PANEL_RESCAN") invalidateAndRefresh();
  });
  new MutationObserver(scheduleRefresh).observe(document.documentElement, { childList: true, subtree: true });
  refresh();
  setInterval(refresh, 5000);
})();
