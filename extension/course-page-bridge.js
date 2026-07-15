(() => {
  const ATTR = "data-learning-panel-activity-id";
  const ONLINE_ATTR = "data-learning-panel-online-course-id";
  const ID_PATTERN = /^[A-Za-z0-9_-]{1,160}$/;

  function usable(value) {
    const id = String(value == null ? "" : value).trim();
    return ID_PATTERN.test(id) ? id : "";
  }

  function candidates(vm) {
    if (!vm) return [];
    return [
      vm.index,
      vm.$props && vm.$props.index,
      vm.$attrs && vm.$attrs.index,
      vm.item && vm.item.id,
      vm.$props && vm.$props.item && vm.$props.item.id,
      vm.$vnode && vm.$vnode.data && vm.$vnode.data.attrs && vm.$vnode.data.attrs.index
    ];
  }

  function onlineCourseCandidates(vm) {
    if (!vm) return [];
    return [
      vm.onlineCourseId,
      vm.course && vm.course.onlineCourseId,
      vm.$data && vm.$data.course && vm.$data.course.onlineCourseId,
      vm.$props && vm.$props.course && vm.$props.course.onlineCourseId
    ];
  }

  function collections(vm) {
    if (!vm) return [];
    return [
      vm.clazzCourseList,
      vm.clazzCourses,
      vm.$data && vm.$data.clazzCourseList,
      vm.$data && vm.$data.clazzCourses,
      vm.$props && vm.$props.clazzCourseList,
      vm.$props && vm.$props.clazzCourses
    ].filter(Array.isArray);
  }

  function parsedNodes(value) {
    if (typeof value !== "string") return value;
    try {
      return JSON.parse(value);
    } catch {
      return [];
    }
  }

  function containsActivity(value, activityId) {
    const nodes = parsedNodes(value);
    if (Array.isArray(nodes)) return nodes.some((node) => containsActivity(node, activityId));
    if (!nodes || typeof nodes !== "object") return false;
    if (String(nodes.id == null ? "" : nodes.id) === activityId) return true;
    return containsActivity(nodes.children, activityId);
  }

  function courseContainsActivity(course, activityId) {
    return containsActivity(course && course.activityNodes, activityId) ||
      containsActivity(course && course.treeData, activityId) ||
      containsActivity(course && course.course && course.course.activityNodes, activityId);
  }

  function courseOnlineCourseId(course) {
    return usable(course && (course.onlineCourseId || course.course && course.course.onlineCourseId));
  }

  function activityId(element) {
    let node = element;
    for (let nodeDepth = 0; node && nodeDepth < 4; nodeDepth += 1, node = node.parentElement) {
      let vm = node.__vue__;
      for (let vmDepth = 0; vm && vmDepth < 7; vmDepth += 1, vm = vm.$parent) {
        for (const value of candidates(vm)) {
          const id = usable(value);
          if (id) return id;
        }
      }
    }
    return "";
  }

  function onlineCourseId(element, activityId) {
    let node = element;
    for (let nodeDepth = 0; node && nodeDepth < 4; nodeDepth += 1, node = node.parentElement) {
      let vm = node.__vue__;
      for (let vmDepth = 0; vm && vmDepth < 7; vmDepth += 1, vm = vm.$parent) {
        for (const list of collections(vm)) {
          const course = list.find((item) => courseContainsActivity(item, activityId));
          const mapped = courseOnlineCourseId(course);
          if (mapped) return mapped;
        }
        for (const value of onlineCourseCandidates(vm)) {
          const id = usable(value);
          if (id) return id;
        }
      }
    }
    return "";
  }

  function annotate() {
    for (const block of document.querySelectorAll(".course-item")) {
      const lesson = block.querySelector(".el-menu-item, [role='menuitem']");
      if (!lesson) continue;
      const id = activityId(lesson);
      if (id) lesson.setAttribute(ATTR, id);
      const onlineId = id && onlineCourseId(lesson, id);
      if (onlineId) lesson.setAttribute(ONLINE_ATTR, onlineId);
      else lesson.removeAttribute(ONLINE_ATTR);
    }
  }

  const observer = new MutationObserver(annotate);
  observer.observe(document.documentElement, { childList: true, subtree: true });
  annotate();
  setInterval(annotate, 1000);
})();
