const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { Store } = require("../src/store");

function tempStore() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "learning-panel-"));
  return new Store(path.join(directory, "state.json"));
}

test("a course tracks only natural video completion", () => {
  const store = tempStore();
  const course = store.addCourse({ url: "https://example.test/course/1", name: "测试课程" });
  store.commandCourse(course.id, "login-confirmed");
  store.commandCourse(course.id, "run");
  store.report("agent-1", {
    courseUrl: "https://example.test/course/1",
    event: "catalog",
    payload: { items: [
      { key: "one", title: "视频一", order: 1 },
      { key: "two", title: "视频二", order: 2 }
    ] }
  });
  store.report("agent-1", {
    courseUrl: "https://example.test/course/1",
    event: "playback-progress",
    payload: { key: "one", currentTime: 30, duration: 120 }
  });
  store.report("agent-1", {
    courseUrl: "https://example.test/course/1",
    event: "opened",
    payload: { key: "one" }
  });
  store.report("agent-1", {
    courseUrl: "https://example.test/course/1",
    event: "completed",
    payload: { key: "one", naturalEnded: false, wasPlaying: true }
  });
  let snapshot = store.snapshot().courses[0];
  assert.equal(snapshot.stats.opened, 1);
  assert.equal(snapshot.stats.watched, 0);
  assert.equal(snapshot.currentPlayback.percent, 25);
  store.report("agent-1", {
    courseUrl: "https://example.test/course/1",
    event: "completed",
    payload: { key: "one", naturalEnded: true, wasPlaying: true }
  });
  snapshot = store.snapshot().courses[0];
  assert.equal(snapshot.stats.watched, 0);
  store.report("agent-1", {
    courseUrl: "https://example.test/course/1",
    event: "catalog",
    payload: { items: [
      { key: "one", title: "视频一", order: 1, platformCompleted: true },
      { key: "two", title: "视频二", order: 2 }
    ] }
  });
  snapshot = store.snapshot().courses[0];
  assert.deepEqual(snapshot.stats, { total: 2, watched: 1, opened: 1, skipped: 0, remaining: 1 });
});

test("safety event blocks the course", () => {
  const store = tempStore();
  const course = store.addCourse({ url: "https://example.test/course/2" });
  store.report("agent-2", {
    courseUrl: "https://example.test/course/2",
    event: "safety-block",
    payload: { reason: "发现验证码" }
  });
  const saved = store.snapshot().courses[0];
  assert.equal(saved.status, "blocked");
  assert.equal(saved.alerts[0].message, "发现验证码");
});

test("explicit restart clears a handled safety alert but keeps its log", () => {
  const store = tempStore();
  const course = store.addCourse({ url: "https://example.test/course/restart" });
  store.commandCourse(course.id, "login-confirmed");
  store.report("agent-restart", {
    courseUrl: "https://example.test/course/restart",
    event: "safety-block",
    payload: { reason: "captcha handled" }
  });
  const resumed = store.commandCourse(course.id, "run");
  assert.equal(resumed.status, "running");
  assert.equal(resumed.alerts.length, 0);
  assert.ok(store.logs(20).some((entry) => entry.event === "safety-block"));
});

test("a visible 100 percent lesson is excluded from the click queue", () => {
  const store = tempStore();
  const course = store.addCourse({ url: "https://example.test/course/3" });
  store.report("agent-3", {
    courseUrl: "https://example.test/course/3",
    event: "catalog",
    payload: { items: [
      { key: "done", title: "视频一", order: 1, platformCompleted: true },
      { key: "todo", title: "视频二", order: 2 }
    ] }
  });
  const saved = store.snapshot().courses[0];
  assert.deepEqual(saved.stats, { total: 2, watched: 0, opened: 0, skipped: 1, remaining: 1 });
});

test("catalog keeps the stable activity identifier used to open the platform player", () => {
  const store = tempStore();
  const course = store.addCourse({ url: "https://example.test/course/activity-id" });
  store.report("agent-activity", {
    courseUrl: "https://example.test/course/activity-id",
    event: "catalog",
    payload: { items: [{ key: "one", title: "视频一", activityId: "688429", onlineCourseId: "12036", order: 1 }] }
  });
  assert.equal(store.snapshot().courses[0].activities[0].activityId, "688429");
  assert.equal(store.snapshot().courses[0].activities[0].onlineCourseId, "12036");
});

test("catalog preserves total and per-video learning progress reported by the course homepage", () => {
  const store = tempStore();
  const course = store.addCourse({ url: "https://example.test/course/progress" });
  store.report("agent-progress", {
    courseUrl: "https://example.test/course/progress",
    event: "catalog",
    payload: { overallProgress: 17, items: [{ key: "one", title: "视频一", order: 1, progress: 42.5, learningHours: 1.5 }] }
  });
  let snapshot = store.snapshot().courses[0];
  let saved = snapshot.activities[0];
  assert.equal(snapshot.platformOverallProgress, 17);
  assert.equal(saved.platformProgress, 42.5);
  assert.equal(saved.learningHours, 1.5);
  assert.equal(saved.platformCompleted, false);

  store.report("agent-progress", {
    courseUrl: "https://example.test/course/progress",
    event: "catalog",
    payload: { overallProgress: 18, items: [{ key: "one", title: "视频一", order: 1, progress: 100, learningHours: 1.5 }] }
  });
  snapshot = store.snapshot().courses[0];
  saved = snapshot.activities[0];
  assert.equal(snapshot.platformOverallProgress, 18);
  assert.equal(saved.platformProgress, 100);
  assert.equal(saved.platformCompleted, true);
});

test("start waits for login and begins automatically after the extension reads a catalog", () => {
  const store = tempStore();
  const course = store.addCourse({ url: "https://www.ahnyjy.cn/#/course/center/detail/30894" });
  let saved = store.commandCourse(course.id, "run");
  assert.equal(saved.status, "waiting-login");
  assert.equal(saved.loginState, "unknown");
  assert.equal(saved.launchRequested, true);

  saved = store.report("agent-login", {
    courseUrl: "https://www.ahnyjy.cn/#/course/center/detail/30894",
    event: "catalog",
    payload: { items: [{ key: "one", title: "视频一", order: 1 }] }
  });
  assert.equal(saved.status, "running");
  assert.equal(saved.loginState, "ready");
  assert.equal(saved.startRequested, false);
  assert.equal(saved.launchRequested, false);
});

test("changing the learning page clears the old queue and requires a fresh login", () => {
  const store = tempStore();
  const course = store.addCourse({ url: "https://example.test/course/old", name: "旧页面" });
  store.commandCourse(course.id, "login-confirmed");
  store.report("agent-update", {
    courseUrl: "https://example.test/course/old",
    event: "catalog",
    payload: { items: [{ key: "one", title: "视频一", order: 1 }] }
  });
  const saved = store.updateCourse(course.id, { url: "https://example.test/course/new", name: "新页面" });
  assert.equal(saved.name, "新页面");
  assert.equal(saved.url, "https://example.test/course/new");
  assert.equal(saved.status, "idle");
  assert.equal(saved.loginState, "unknown");
  assert.equal(saved.activities.length, 0);
});

test("duplicate course URLs are merged when state is loaded", () => {
  const store = tempStore();
  const first = store.addCourse({ url: "https://example.test/course/4", name: "旧任务" });
  store.commandCourse(first.id, "login-confirmed");
  store.commandCourse(first.id, "run");
  const second = store.addCourse({ url: "https://example.test/course/4", name: "新名字" });
  assert.equal(second.id, first.id);
  assert.equal(store.snapshot().courses.length, 1);
  assert.equal(store.snapshot().courses[0].name, "新名字");
});

test("extension automation events are written to the separate log feed", () => {
  const store = tempStore();
  const course = store.addCourse({ url: "https://example.test/course/5" });
  store.report("agent-5", {
    courseUrl: "https://example.test/course/5",
    event: "automation-log",
    payload: { level: "warning", code: "player-needs-user", message: "浏览器拒绝自动播放" }
  });
  assert.equal(store.logs(10).length, 2);
  assert.equal(store.logs(10)[0].event, "player-needs-user");
  assert.equal(store.logs(10)[0].level, "warning");
  assert.equal(store.logs(10)[0].courseId, course.id);
});

test("queue cannot finish while a clicked lesson has not naturally ended", () => {
  const store = tempStore();
  const course = store.addCourse({ url: "https://example.test/course/6" });
  store.commandCourse(course.id, "login-confirmed");
  store.commandCourse(course.id, "run");
  store.report("agent-6", {
    courseUrl: "https://example.test/course/6",
    event: "catalog",
    payload: { items: [{ key: "one", title: "视频一", order: 1 }] }
  });
  store.report("agent-6", {
    courseUrl: "https://example.test/course/6",
    event: "opened",
    payload: { key: "one" }
  });
  store.report("agent-6", {
    courseUrl: "https://example.test/course/6",
    event: "queue-finished",
    payload: {}
  });
  assert.equal(store.snapshot().courses[0].status, "running");
});

test("a naturally ended lesson waits for page-level 100 percent before completion", () => {
  const store = tempStore();
  const course = store.addCourse({ url: "https://example.test/course/7" });
  store.commandCourse(course.id, "login-confirmed");
  store.commandCourse(course.id, "run");
  store.report("agent-7", {
    courseUrl: "https://example.test/course/7",
    event: "catalog",
    payload: { items: [{ key: "one", title: "视频一", order: 1, page: 2 }] }
  });
  store.report("agent-7", {
    courseUrl: "https://example.test/course/7",
    event: "opened",
    payload: { key: "one" }
  });
  store.report("agent-7", {
    courseUrl: "https://example.test/course/7",
    event: "completed",
    payload: { key: "one", naturalEnded: true, wasPlaying: true }
  });
  let saved = store.snapshot().courses[0];
  assert.equal(saved.activities[0].endedAt !== null, true);
  assert.equal(saved.activities[0].completedAt, null);
  store.report("agent-7", {
    courseUrl: "https://example.test/course/7",
    event: "catalog",
    payload: { items: [{ key: "one", title: "视频一", order: 1, page: 2, platformCompleted: true }] }
  });
  saved = store.snapshot().courses[0];
  assert.equal(saved.activities[0].completedAt !== null, true);
});

test("a lesson is replayed when it ended but the course page is still below 100 percent", () => {
  const store = tempStore();
  const course = store.addCourse({ url: "https://example.test/course/replay" });
  store.commandCourse(course.id, "login-confirmed");
  store.commandCourse(course.id, "run");
  store.report("agent-replay", {
    courseUrl: "https://example.test/course/replay",
    event: "catalog",
    payload: { items: [{ key: "one", title: "视频一", order: 1 }] }
  });
  store.report("agent-replay", {
    courseUrl: "https://example.test/course/replay",
    event: "opened",
    payload: { key: "one" }
  });
  store.report("agent-replay", {
    courseUrl: "https://example.test/course/replay",
    event: "completed",
    payload: { key: "one", naturalEnded: true, wasPlaying: true }
  });
  store.report("agent-replay", {
    courseUrl: "https://example.test/course/replay",
    event: "retry",
    payload: { key: "one" }
  });
  const item = store.snapshot().courses[0].activities[0];
  assert.equal(item.openedAt !== null, true);
  assert.equal(item.endedAt, null);
  assert.equal(item.completedAt, null);
  assert.equal(store.logs(10)[0].event, "lesson-replay");
});

test("catalog returns to an earlier video when the page reports it unfinished", () => {
  const store = tempStore();
  const course = store.addCourse({ url: "https://example.test/course/reconcile" });
  store.commandCourse(course.id, "login-confirmed");
  store.commandCourse(course.id, "run");
  store.report("agent-reconcile", {
    courseUrl: "https://example.test/course/reconcile",
    event: "catalog",
    payload: { items: [{ key: "second", title: "视频二", order: 2 }] }
  });
  store.report("agent-reconcile", {
    courseUrl: "https://example.test/course/reconcile",
    event: "opened",
    payload: { key: "second" }
  });
  store.report("agent-reconcile", {
    courseUrl: "https://example.test/course/reconcile",
    event: "catalog",
    payload: { items: [
      { key: "first", title: "视频一", order: 1, progress: 90 },
      { key: "second", title: "视频二", order: 2, progress: 0 }
    ] }
  });
  const saved = store.snapshot().courses[0];
  assert.equal(saved.activities.find((item) => item.key === "second").openedAt, null);
  assert.equal(saved.currentPlayback.key, null);
  assert.ok(store.logs(10).some((entry) => entry.event === "queue-order-corrected"));
});
