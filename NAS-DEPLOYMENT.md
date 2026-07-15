# 群晖 NAS 部署

只需要一个文件：[compose.yaml](compose.yaml)。它已按你的群晖环境写好：端口为 `9097` 和 `5800`、时区为 `Asia/Shanghai`、用户 ID 为 `1026:100`，不需要 `.env` 文件。

## 在群晖 Container Manager 部署

1. 在 NAS 新建目录：`/volume1/docker/auto-learn`。
2. 将 `compose.yaml` 放进该目录。
3. 打开 **Container Manager → 项目 → 新增**，项目名称填写 `auto-learn`，路径选择 `/volume1/docker/auto-learn`，来源选择「建立 docker-compose.yaml」，粘贴 `compose.yaml` 内容并启动。
4. 等待镜像下载完成后，访问 `http://NAS_IP:5800` 进入容器内 Chromium。
5. 在容器 Chromium 地址栏打开 `http://panel:9097`，填写学习页，然后点击开始自动化。
6. 首次使用时，在容器 Chromium 中自己完成登录、验证码、考试或问卷等必须人工确认的步骤。

`data/` 保存面板任务、进度和日志。Chromium 的登录态保存到 Docker 自动创建的 `browser-config` 命名卷，不再使用群晖共享目录挂载，避免共享目录 ACL 阻止浏览器写入。两者在升级或重启时都会保留，不要删除或分享。

## 更新

在 Container Manager 中停止项目后重新「构建」或使用 SSH 在项目目录执行：

```sh
docker compose pull
docker compose up -d
```

常用命令：

```sh
# 查看运行日志
docker compose logs -f

# 停止项目，但保留学习进度和登录态
docker compose down
```

## 说明

- `9097` 是 NAS 面板地址；`5800` 是容器 Chromium 的 noVNC 地址。
- 首次改用此版本时，容器 Chromium 会是新的浏览器配置，需要在 `http://NAS_IP:5800` 中重新登录学习平台一次。
- 课程主页显示 `100%` 才会切换下一讲；程序不伪造进度，也不调用平台私有接口写入学习记录。
- NAS 重启后会恢复同一条未完成视频；平台登录态失效时，需要在容器 Chromium 中重新登录。
- 若课程依赖 Linux Chromium 不支持的 DRM/Widevine，视频可能无法播放，首次部署必须实际测试。
