# 漫潮短剧 Web 版

抖音式竖屏在线播放漫潮短剧的 Web 应用。仓库现在只保留 Web 版本：`web/` 提供前端与服务端，`src/native/` 提供搜索、取源、播放地址解析等后端能力，`src/store.js` 提供本地持久化。

## 功能

- 竖屏沉浸播放、上下滑动切集
- 搜索短剧，支持分页、自动继续加载与空页跳过
- 按剧名族聚合多季合集，自动补齐同族续季
- 浏览、分类、播放记录与收藏
- 自定义播放源与多来源回退
- 账号 Cookie 登录态接入

## 环境要求

- Node.js 22.5 或更高版本（使用内置 `node:sqlite`）
- 必需：系统 `ffmpeg` / `ffprobe`，用于片源探测、解密封装与转码；可通过 `FFMPEG_PATH` / `FFPROBE_PATH` 指定可执行文件路径
- Linux 部署且以 root 运行时，服务启动后若检测到缺少 `ffmpeg` / `ffprobe`，会自动尝试通过系统包管理器（`apt-get`、`dnf`、`yum`、`apk`、`pacman`、`zypper`）安装；设置 `WEB_AUTO_INSTALL_FFMPEG=0` 可关闭自动安装

Debian / Ubuntu 手动安装 `ffmpeg` / `ffprobe`：

```bash
# 更新软件包索引并安装 ffmpeg（包含 ffprobe）
apt-get update && apt-get install -y ffmpeg
```

## 安装与运行

```bash
# 安装服务端依赖
npm install

# 安装前端依赖
npm run web:install

# 构建前端
npm run build:web

# 启动 Web 服务，默认 http://localhost:5173
npm run web
```

可通过环境变量覆盖监听地址与端口：

```bash
PORT=8080 HOST=0.0.0.0 npm run web
```

## 管理员后台

访问 `http://localhost:5173/admin`。首次部署时可直接在管理后台页面设置管理员账号名（3 至 24 位中文、字母、数字或下划线）和密码（8 至 128 位），分别保存到 `web/.data/admin-username` 与 `web/.data/admin-password`（权限 600）并自动登录。也可以启动前显式指定环境变量跳过初始化（管理员账号名默认 `admin`）：

```bash
ADMIN_USERNAME='admin' ADMIN_PASSWORD='至少8位密码' npm run web
```

普通用户注册用户名仅支持 3 至 24 位英文字母、数字或下划线，不支持中文，并禁止使用管理员账号名及管理员相关保留词（如 admin、administrator、root、system、official、support、管理员、官方、客服、系统、站长、版主、后台、超管等）及其忽略大小写、空格和符号的变体。登录后可在账号面板设置 1 至 24 位中文昵称（可留空恢复用户名）并上传头像。

管理员账号密码在前台通用：首次使用管理员账号登录前台时会自动创建并关联本地用户资料，可正常设置昵称、头像与同步观看记录；管理员账号名不能与已有前台用户重名。修改管理员账号名或密码后，会同时退出全部后台会话和该管理员的前台会话。

管理员后台包含以下功能：

- 概览：在线人数、账号与封禁统计、缓存与任务状态、服务器内存/负载、告警提示
- 账号：搜索、状态筛选、排序、分页、批量封禁/解封/踢下线/删除、CSV 导出、账号详情、重置密码、临时或永久封禁（带原因与到期时间）
- 缓存：搜索、模式筛选、排序、分页、命中与最近访问统计、批量删除、按模式/过期时间/全部清理；标题缺失时通过剧集接口回填剧名与集数并写回缓存元数据
- 任务：状态筛选、搜索（剧名、sid / vid 或错误信息）、分页、取消失败/排队任务、重试失败任务、清理已结束记录、错误码与日志；任务标题自动回填并展示对应剧名
- 红果账号：共享账号状态、扫码登录/重新扫码、进度同步开关、最近同步结果
- 审计日志：记录管理员登录、改密、账号操作、缓存/任务/红果操作、系统设置变更并支持搜索筛选
- 监控：在线人数、CPU、内存、磁盘、缓存趋势图与接口错误、任务计数、告警
- 系统设置：运行时调整缓存上限、最大并发任务、在线状态有效期、前台公告、注册开关与维护模式；可配置转码码率上限（2/3/4/6/8 Mbps）、CRF（18–28）与编码预设（ultrafast / veryfast / fast），仅作用于非 H.264 片源转码，修改后旧转码任务失效并按新参数生成新缓存；配置 GitHub 头像图床（仓库、分支、路径、CDN 与加密保存的 Token）；支持在线修改管理员密码与退出全部后台会话；支持检查更新与在线升级

管理员登录态默认有效 12 小时，可通过 `ADMIN_SESSION_TTL_MS` 调整；在线人数按前台心跳统计，离线超时可通过 `WEB_PRESENCE_TTL_MS` 调整。缓存上限、并发任务数、在线有效期、公告、注册开关、维护模式与转码参数可在后台“系统设置”中修改，`WEB_CACHE_MAX_BYTES`、`WEB_MAX_JOBS`、`WEB_PRESENCE_TTL_MS` 仅作为首次默认值。

账号、登录会话、系统设置、审计日志、运行指标与红果加密登录态统一持久化到 SQLite 数据库 `web/.data/hongguo.db`（可用 `WEB_DB_PATH` 覆盖，WAL 模式）。首次启动会自动导入旧的 `accounts.json`、`settings.json`、`admin-audit.json`、`admin-metrics.json` 与 `account-session.bin`，旧文件保留作备份；管理员账号文件 `web/.data/admin-username`、管理员密码文件 `web/.data/admin-password` 与加密密钥 `web/.data/account-session.key`、`web/.data/avatar-storage.key` 仍单独保存。

## GitHub 头像图床

头像上传使用 GitHub 仓库作为图床存储，服务端通过 GitHub Contents API 写入独立文件，支持 PNG、JPEG、WebP、GIF，单张最大 2MB。可登录管理后台在“系统设置 → 头像图床（GitHub）”中配置仓库、分支、存放路径、CDN 前缀与 Token；Token 使用 `web/.data/avatar-storage.key` 加密保存于 SQLite 系统设置中，仅服务端使用且不会回显到前端。也可在启动前通过环境变量提供默认配置：

```bash
GITHUB_AVATAR_TOKEN='具有仓库 contents 写入权限的 GitHub Token'
GITHUB_AVATAR_REPO='owner/repo'
GITHUB_AVATAR_BRANCH='main'
GITHUB_AVATAR_PATH='avatars'
GITHUB_AVATAR_CDN='https://cdn.example.com/images'
npm run web
```

后台保存的配置优先于环境变量，至少需要 Token 与 `owner/repo` 格式的仓库；Token 也兼容 `GITHUB_TOKEN`；`GITHUB_AVATAR_BRANCH` 默认 `main`，`GITHUB_AVATAR_PATH` 默认 `avatars`，`GITHUB_AVATAR_CDN` 可选（用于替换默认的 `https://raw.githubusercontent.com/...` 访问前缀）。默认直链要求仓库为公开仓库；若使用私有仓库，请配置可访问的 CDN 前缀。未配置时头像上传接口返回 `AVATAR_STORAGE_NOT_CONFIGURED`，不影响注册、登录与昵称功能。

## 在线检查更新与升级

管理后台“系统设置”中的“版本更新”会通过 GitHub Contents API 读取更新源分支的 `web/package.json` 版本号，并读取 `web/package-lock.json` 校验名称与版本一致，然后与当前 Web 版本比较；文件不一致时检查更新返回 `UPDATE_SOURCE_INCONSISTENT`。项目使用两个版本号：根目录 `package.json`（及 `package-lock.json`）的版本号与上游保持同步（如 `9.5.0`），`web/package.json`（及 `web/package-lock.json`）的版本号是当前 Web 发布版本，专门用于检查更新与在线升级。发布新的 Web 版本时，只需更新 `web/package.json` 与 `web/package-lock.json` 的版本号，提交并推送到更新源分支，管理后台即可检查到新版本；同步上游版本时再更新根目录版本号。

可通过环境变量调整更新源与行为：

```bash
UPDATE_REPO='owner/repo'
UPDATE_BRANCH='main'
UPDATE_REMOTE='origin'
UPDATE_TOKEN='可选的 GitHub Token（兼容 GITHUB_UPDATE_TOKEN、GITHUB_TOKEN）'
npm run web
```

`UPDATE_REPO` 默认 `notetoday/hongguo-drama`，`UPDATE_BRANCH` 默认 `main`，`UPDATE_REMOTE` 默认 `origin`。`UPDATE_TOKEN` 仅在服务端使用，不会返回给前端。在线升级要求当前部署是 Git 仓库、位于 `UPDATE_BRANCH` 指定分支、工作区干净且具备拉取远端代码的权限；升级流程依次执行 `git fetch`、校验远端 `web/package.json` 版本号、校验远端根目录与 `web/` 的 `package.json` 和 `package-lock.json` 名称与版本一致、`git merge --ff-only`、校验合并后工作区文件状态、根目录与 `web/` 的 `npm ci`、`npm run build:web`、校验构建后工作区文件状态，完成后自动重启服务（合并后或构建后文件一致性校验失败返回 `UPDATE_WORKTREE_INCONSISTENT`）（设置 `WEB_UPDATE_AUTO_RESTART=0` 可改为提示手动重启）。非 Git 部署或工作区存在未提交改动时，后台会提示改为手动升级。

如果服务暴露到公网，请务必使用强密码，并在反向代理层增加额外的访问控制。

前端开发模式：

```bash
cd web
npm run dev
```

## 验证

```bash
npm run lint
npm test
npm run build:web
```

## 目录

```text
web/            前端页面、Vite 配置与 Web 服务端
src/native/     搜索、取源、播放解析等后端模块
src/store.js    本地持久化
scripts/        代码卫生检查
```

## 说明

- 官网搜索接口不可用时会自动回退到 App 搜索。
- 合集续季通过剧名片段分页搜索并按完整族名过滤，避免漏季。
- 请仅将本项目用于个人学习与已获授权的内容访问。

## 许可

见 `LICENSE`、`NOTICE` 与 `THIRD-PARTY-NOTICES.md`。
