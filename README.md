# Auto-Learn

Auto-Learn 是一个自托管学习进度面板与 Chromium 扩展组合。它读取课程主页面实际显示的总学习进度和逐视频学习进度，并在已登录、已授权的学习环境中按页面顺序处理未达到 `100%` 的视频。

当前已验证的站点适配器为 `ahnyjy / ilearn`。学习页可从面板填写；新增平台需要为其实现独立的目录、播放器地址和进度读取规则，不能把现有规则套用到其他站点。

## 功能

- 可填写学习页，未登录时提示本人在 Chromium 中完成登录；
- 自动扫描课程目录的全部分页，跳过主页已显示 `100%` 的视频；
- 显示主页的总学习百分比及每个视频的学习进度；
- 视频开始后自动静音，单独保留运行日志模块；
- 只把原生 HTML5 视频的自然结束作为“已播完”事件，并在课程主页确认 `100%` 后才切换下一讲；
- Docker 版本把面板、浏览器和启动守护分开运行，电脑浏览器关闭不影响 NAS 内的任务。

## Docker 部署

发布镜像：

```text
varnish1898/auto-learn:latest
varnish1898/auto-learn:browser
```

下载 [compose.yaml](compose.yaml) 和 [.env.example](.env.example)，复制 `.env.example` 为 `.env` 后运行：

```sh
docker compose pull
docker compose up -d
```

面板默认地址为 `http://NAS_IP:9097`，容器 Chromium 的 noVNC 地址为 `http://NAS_IP:5800`。在容器浏览器内打开 `http://panel:9097`，填写学习页并开始任务。完整说明见 [NAS-DEPLOYMENT.md](NAS-DEPLOYMENT.md)。

## 本地开发

```powershell
node --check src/server.js
node --check src/browser-bootstrap.js
node --check extension/background.js
node --check extension/course-content.js
node --check extension/player-content.js
node --test
```

本机面板可通过 `start-panel.cmd` 启动。修改扩展后，在 Chrome 扩展管理页重新加载扩展并刷新课程主页。

## 安全边界

- 不保存账号、密码、Cookie、Token、验证码或二次验证信息；
- 检测到验证码、考试、问卷、支付、提交试卷或确认学习页面时停止自动操作并写入日志；
- 不调用平台私有接口写入学习进度，不伪造学习时长或完成状态；
- 初次 NAS 部署必须实际验证扩展、登录和媒体播放，尤其是可能的 DRM/Widevine 限制。

## 发布标签

`latest` / `browser` 跟随最新稳定版；同一版本的固定标签为 `0.1.0` / `0.1.0-browser`。固定部署时应同时使用同一版本号的一对镜像。
