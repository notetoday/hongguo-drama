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

- Node.js 20 或更高版本
- 可选：系统 `ffmpeg` / `ffprobe`，用于非标准 MP4 直链的缓存与转码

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

访问 `http://localhost:5173/admin`。首次启动会自动生成管理员密码并写入 `web/.data/admin-password`（权限 600），也可以显式指定：

```bash
ADMIN_PASSWORD='至少8位密码' npm run web
```

管理员后台支持查看服务器与任务状态、管理本地账号、清理缓存、取消转码任务，以及管理服务器共享的红果账号。管理员登录态默认有效 12 小时，可通过 `ADMIN_SESSION_TTL_MS` 调整。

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
