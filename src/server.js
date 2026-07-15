const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const { Store } = require("./store");

const root = path.resolve(__dirname, "..");
const publicDir = path.join(root, "public");
const dataFile = process.env.LEARNING_PANEL_DATA_FILE || path.join(root, "data", "state.json");
const port = Number(process.env.PORT || 9097);
const store = new Store(dataFile);
store.load();

const mime = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml"
};

function send(response, status, body, headers = {}) {
  response.writeHead(status, {
    "Cache-Control": "no-store",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "Content-Type",
    "Access-Control-Allow-Methods": "GET,POST,DELETE,OPTIONS",
    ...headers
  });
  response.end(body);
}

function json(response, status, value) {
  send(response, status, JSON.stringify(value), { "Content-Type": "application/json; charset=utf-8" });
}

function error(response, status, message) {
  json(response, status, { error: message });
}

async function readJson(request) {
  const chunks = [];
  let length = 0;
  for await (const chunk of request) {
    length += chunk.length;
    if (length > 1024 * 1024) throw new Error("请求体过大。");
    chunks.push(chunk);
  }
  if (!chunks.length) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new Error("请求不是有效 JSON。");
  }
}

function staticFile(response, pathname) {
  const requested = pathname === "/" ? "/index.html" : pathname;
  const filePath = path.resolve(publicDir, "." + requested);
  if (!filePath.startsWith(publicDir + path.sep) || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
    return false;
  }
  send(response, 200, fs.readFileSync(filePath), { "Content-Type": mime[path.extname(filePath)] || "application/octet-stream" });
  return true;
}

async function route(request, response) {
  if (request.method === "OPTIONS") return send(response, 204, "");
  const url = new URL(request.url, "http://" + (request.headers.host || "localhost"));
  const pathname = url.pathname;

  if (request.method === "GET" && pathname === "/api/health") {
    return json(response, 200, { ok: true, now: new Date().toISOString() });
  }
  if (request.method === "GET" && pathname === "/api/state") {
    return json(response, 200, store.snapshot());
  }
  if (request.method === "GET" && pathname === "/api/logs") {
    return json(response, 200, { logs: store.logs(url.searchParams.get("limit")) });
  }
  if (request.method === "DELETE" && pathname === "/api/logs") {
    store.clearLogs();
    return json(response, 200, { ok: true });
  }
  if (request.method === "POST" && pathname === "/api/courses") {
    const course = store.addCourse(await readJson(request));
    return json(response, 201, { course });
  }

  const courseAction = pathname.match(/^\/api\/courses\/([^/]+)\/actions$/);
  if (request.method === "POST" && courseAction) {
    const body = await readJson(request);
    const course = store.commandCourse(courseAction[1], body.action);
    return json(response, 200, { course });
  }
  const courseDelete = pathname.match(/^\/api\/courses\/([^/]+)$/);
  if (request.method === "PUT" && courseDelete) {
    const course = store.updateCourse(courseDelete[1], await readJson(request));
    return json(response, 200, { course });
  }
  if (request.method === "DELETE" && courseDelete) {
    if (!store.removeCourse(courseDelete[1])) return error(response, 404, "未找到该学习任务。");
    return json(response, 200, { ok: true });
  }
  if (request.method === "POST" && pathname === "/api/extension/heartbeat") {
    const body = await readJson(request);
    const course = store.heartbeat(body.agentId, body);
    return json(response, 200, { course });
  }
  if (request.method === "POST" && pathname === "/api/extension/report") {
    const body = await readJson(request);
    const course = store.report(body.agentId, body);
    return json(response, 200, { course });
  }
  if (request.method === "GET" && !pathname.startsWith("/api/")) {
    if (staticFile(response, pathname)) return;
  }
  return error(response, 404, "未找到资源。");
}

const server = http.createServer((request, response) => {
  route(request, response).catch((cause) => {
    console.error(cause);
    error(response, 400, cause.message || "请求处理失败。");
  });
});

server.listen(port, "0.0.0.0", () => {
  console.log("学习面板已启动：http://127.0.0.1:" + port);
  console.log("本地状态文件：" + dataFile);
});
