(() => {
  const HARD_STOP_PATTERN = /验证码|安全验证|人机验证|支付|确认完成学习|继续学习确认/i;
  const ASSESSMENT_PATTERN = /开始考试|提交试卷|试题|开始问卷|提交问卷/i;
  const attached = new WeakSet();
  const playPending = new WeakSet();
  const lastPlayAttempt = new WeakMap();
  const muteLogged = new WeakSet();
  const pauseLogged = new WeakSet();
  let noVideoReported = false;
  let lastProgressAt = 0;
  const PLAY_RETRY_MS = 4000;

  function report(event, payload, callback) {
    chrome.runtime.sendMessage({ type: "PANEL_REPORT", courseUrl: location.href, event, payload }, callback);
  }

  function log(level, code, message) {
    report("automation-log", { level, code, message });
  }

  function visible(element) {
    const rect = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    return rect.width > 0 && rect.height > 0 && style.display !== "none" && style.visibility !== "hidden";
  }

  function playButton() {
    return [...document.querySelectorAll("button, [role='button']")].find((element) => {
      if (!visible(element) || element.disabled) return false;
      const label = String(element.getAttribute("aria-label") || element.title || element.innerText || element.textContent || "").trim();
      return /^(play video|播放)/i.test(label);
    }) || null;
  }

  function replayButton() {
    return [...document.querySelectorAll("button, [role='button']")].find((element) => {
      if (!visible(element) || element.disabled) return false;
      const label = String(element.getAttribute("aria-label") || element.title || element.innerText || element.textContent || "").trim();
      return /^(重新播放|replay)(\s+video)?$/i.test(label);
    }) || null;
  }

  function safetyCheck() {
    const pageText = String(document.body && document.body.innerText || "").slice(0, 5000);
    const assessmentRoute = /(?:exam|test|paper|question|survey)/i.test(location.pathname + location.hash);
    const dialogText = [...document.querySelectorAll('[role="dialog"], .el-dialog, [class*="dialog"], [class*="modal"]')]
      .filter(visible)
      .map((element) => String(element.innerText || element.textContent || "").slice(0, 1200))
      .join(" ");
    if (HARD_STOP_PATTERN.test(pageText) || ASSESSMENT_PATTERN.test(assessmentRoute ? pageText : dialogText)) {
      report("safety-block", { reason: "播放器页出现需要人工处理的内容，已停止。" });
      return true;
    }
    return false;
  }

  function muteForAutoplay(video) {
    video.muted = true;
    video.defaultMuted = true;
  }

  function mediaElements(root = document, seen = new Set()) {
    if (!root || seen.has(root)) return [];
    seen.add(root);
    const videos = root.querySelectorAll ? [...root.querySelectorAll("video")] : [];
    if (!root.querySelectorAll) return videos;
    for (const element of root.querySelectorAll("*")) {
      if (element.shadowRoot) videos.push(...mediaElements(element.shadowRoot, seen));
    }
    return [...new Set(videos)];
  }

  function clickPlayFallback(video) {
    const button = playButton();
    if (!button) {
      playPending.delete(video);
      log("warning", "player-play-unavailable", "原生播放被拒绝，播放器按钮尚未渲染；保留当前讲等待重试。");
      return;
    }
    lastPlayAttempt.set(video, Date.now());
    playPending.delete(video);
    button.click();
    log("info", "player-play-clicked", "原生播放被拒绝，已回退点击播放器的播放按钮。");
    setTimeout(() => {
      if (video.paused && !video.ended) {
        log("warning", "player-click-needs-user", "播放按钮未触发实际播放，已保留当前讲，不会切换下一讲。");
      }
    }, 1500);
  }

  function playWhenAllowed(video) {
    if (playPending.has(video) || safetyCheck()) return;
    const attemptedAt = lastPlayAttempt.get(video) || 0;
    if (video.paused && !video.ended && Date.now() - attemptedAt < PLAY_RETRY_MS) return;
    playPending.add(video);
    chrome.runtime.sendMessage({ type: "PANEL_GET_COURSE", courseUrl: location.href }, (response) => {
      const course = response && response.course;
      if (!course) {
        playPending.delete(video);
        return;
      }
      if (course.status !== "running") {
        playPending.delete(video);
        if (!video.paused && !video.ended) {
          video.pause();
          if (!pauseLogged.has(video)) {
            pauseLogged.add(video);
            log("info", "player-paused-with-task", "学习任务已暂停，当前视频也已暂停。");
          }
        }
        return;
      }
      pauseLogged.delete(video);
      if (!video.paused || video.ended) {
        playPending.delete(video);
        return;
      }
      // Muted media is allowed to autoplay by Chromium.  A synthetic click is
      // not a trusted gesture, so use the media API first and only keep the
      // visible player control as a fallback for site-specific players.
      muteForAutoplay(video);
      // Some players dispatch `play` before their `paused` property settles.
      // Calling the visible control immediately afterwards can toggle a
      // successfully started video back to paused, so observe the event and
      // wait briefly before deciding whether a fallback click is warranted.
      lastPlayAttempt.set(video, Date.now());
      let started = false;
      const observeStart = () => { started = true; };
      video.addEventListener("play", observeStart, { once: true });
      const settlePlayAttempt = () => {
        setTimeout(() => {
          video.removeEventListener("play", observeStart);
          playPending.delete(video);
          // Some site players emit `play` and still reject the play() Promise.
          // The media's settled state is authoritative: never click the visible
          // control when playback has already started, because that toggles it
          // straight back to paused.
          if (video.paused || video.ended) {
            clickPlayFallback(video);
            return;
          }
          log("success", "player-native-play", started ?
            "已通过原生 video.play() 开始静音播放。" :
            "播放器已确认开始静音播放。");
        }, 350);
      };
      Promise.resolve(video.play()).then(settlePlayAttempt, settlePlayAttempt);
    });
  }

  function replayWithNativeControl() {
    if (safetyCheck()) return Promise.resolve({ ok: false, reason: "检测到需要人工处理的页面。" });
    const video = mediaElements().find((element) => element.ended) || null;
    const button = replayButton();
    if (!video) return Promise.resolve({ ok: false, reason: "未发现已结束的视频。" });
    if (!button) return Promise.resolve({ ok: false, reason: "未发现原生重新播放按钮。" });

    return new Promise((resolve) => {
      let settled = false;
      const finish = (result) => {
        if (settled) return;
        settled = true;
        video.removeEventListener("play", started);
        resolve(result);
      };
      const started = () => {
        report("retry", {}, (response) => {
          if (chrome.runtime.lastError || !response || !response.course) {
            log("warning", "player-replay-unconfirmed", "播放器已开始播放，但面板未确认重播状态；不会切换下一讲。");
            finish({ ok: false, reason: "面板未确认重播状态。" });
            return;
          }
          log("success", "player-replay-started", "已通过播放器原生“重新播放”按钮重新开始当前视频。");
          finish({ ok: true });
        });
      };
      video.addEventListener("play", started, { once: true });
      button.click();
      log("info", "player-replay-clicked", "已点击播放器原生“重新播放”按钮，等待实际开始播放。");
      setTimeout(() => {
        if (!settled) {
          log("warning", "player-replay-needs-user", "原生重新播放按钮未触发实际播放，保留当前讲等待人工处理。");
          finish({ ok: false, reason: "重新播放按钮未触发实际播放。" });
        }
      }, 3000);
    });
  }

  function watch(video) {
    if (attached.has(video)) {
      playWhenAllowed(video);
      return;
    }
    attached.add(video);
    muteForAutoplay(video);
    let wasPlaying = false;
    video.addEventListener("play", () => {
      wasPlaying = true;
      muteForAutoplay(video);
      if (!muteLogged.has(video)) {
        muteLogged.add(video);
        log("info", "player-muted", "播放器已在开始播放后自动静音。");
      }
    });
    video.addEventListener("loadedmetadata", () => playWhenAllowed(video));
    video.addEventListener("canplay", () => playWhenAllowed(video), { once: true });
    video.addEventListener("timeupdate", () => reportProgress(video));
    video.addEventListener("ended", () => {
      if (safetyCheck()) return;
      report("completed", {
        naturalEnded: true,
        wasPlaying: wasPlaying && video.duration > 0 && video.currentTime >= Math.max(0, video.duration - 1)
      });
    });
    playWhenAllowed(video);
  }

  function reportProgress(video) {
    const now = Date.now();
    if (now - lastProgressAt < 3000 || video.paused || video.ended ||
      !Number.isFinite(video.duration) || video.duration <= 0 ||
      !Number.isFinite(video.currentTime) || video.currentTime < 0) return;
    lastProgressAt = now;
    report("playback-progress", { currentTime: video.currentTime, duration: video.duration });
  }

  function scan() {
    if (safetyCheck()) return;
    const videos = mediaElements();
    videos.forEach(watch);
    // This script is injected into frames so it can reach third-party video
    // hosts.  A normal course page has no video by design, so only warn when
    // an ilearn player document or one of its child frames lacks media.
    const mayHostPlayer = location.hostname === "ilearn.cfyedu.com" || window.top !== window;
    if (!videos.length && mayHostPlayer && !noVideoReported && !document.querySelector("iframe")) {
      noVideoReported = true;
      log("warning", "native-video-missing", "播放器页未发现原生 video，无法可靠监听播放进度。");
    }
  }

  new MutationObserver(scan).observe(document.documentElement, { childList: true, subtree: true });
  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message.type !== "PANEL_REPLAY_ACTIVITY") return;
    replayWithNativeControl().then(sendResponse).catch((error) => sendResponse({ ok: false, reason: error.message }));
    return true;
  });
  scan();
  // Some courseware renders through a wrapper that exposes a native video but
  // does not reliably forward `timeupdate`.  Poll the same media element as a
  // fallback.  This observes the player's real clock; it does not seek or
  // fabricate platform progress.
  setInterval(() => {
    scan();
    mediaElements().forEach(reportProgress);
  }, 5000);
})();
