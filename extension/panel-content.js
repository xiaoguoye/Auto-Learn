(() => {
  chrome.runtime.sendMessage({
    type: "PANEL_DASHBOARD_READY",
    dashboardUrl: location.origin
  });

  window.addEventListener("learning-panel:launch", (event) => {
    const courseUrl = event && event.detail && event.detail.courseUrl;
    try {
      const target = new URL(courseUrl);
      if (!/^https?:$/.test(target.protocol)) return;
    } catch {
      return;
    }
    chrome.runtime.sendMessage({
      type: "PANEL_LAUNCH_COURSE",
      courseUrl,
      dashboardUrl: location.origin
    }, (response) => {
      if (chrome.runtime.lastError || !response || response.ok !== true) return;
      window.dispatchEvent(new CustomEvent("learning-panel:launch-accepted"));
    });
  });
})();
