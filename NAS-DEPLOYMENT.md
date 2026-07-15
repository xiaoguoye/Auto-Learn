# Auto-Learn NAS 部署

本发布版由三个容器组成，均来自 Docker Hub，无需将源码复制到 NAS：

- `panel`：学习面板，默认暴露 `9097`；
- `browser`：带 noVNC 的 Chromium，默认暴露 `5800`；
- `browser-bootstrap`：在容器内恢复面板、学习页和当前未完成播放器。

面板状态保存到 `data/`，Chromium 的登录态保存到 `browser-config/`。它们是唯一需要持久化的目录；不要将其提交到 Git，也不要共享给他人。

## 部署

1. 在 NAS 建立一个目录，例如 `/volume1/docker/auto-learn`，并把发布版的 `compose.yaml` 与 `.env.example` 放入其中。
2. 复制 `.env.example` 为 `.env`，按 NAS 实际用户修改 `USER_ID`、`GROUP_ID`。默认镜像为 `varnish1898/auto-learn:latest` 与 `varnish1898/auto-learn:browser`。
3. 在该目录执行：

   ```sh
   docker compose pull
   docker compose up -d
   ```

4. 浏览器访问 `http://NAS_IP:5800`，进入容器 Chromium，在其中打开 `http://panel:9097`。从面板填写学习页并开始自动化。
5. 只在容器 Chromium 中手动登录、处理验证码、考试、问卷或其他需要本人确认的步骤。登录态会保存在 `browser-config/`。

升级时运行 `docker compose pull && docker compose up -d`。若希望固定版本，将 `.env` 中两个镜像分别改成同一个版本号，例如 `0.1.0` 与 `0.1.0-browser`。

## 运行边界

- 课程主页面显示 `100%` 后才会进入下一讲；不会伪造进度或调用平台私有写入接口。
- 浏览器会静音并尝试原生播放；面板只汇报真实页面进度和真实播放状态。
- NAS 或容器重启后，只恢复同一条未完成视频。平台登录态失效时，需要本人重新登录。
- 初次部署必须在容器 Chromium 中验证扩展加载、平台登录、音视频播放以及 DRM/Widevine 兼容性。若课程依赖 Linux Chromium 不支持的 DRM，不能承诺容器可替代桌面 Chrome。
- 调试端口不映射到 NAS 主机。请仅在内网或经 VPN、反向代理和访问控制使用面板与 noVNC，勿直接暴露至公网。
