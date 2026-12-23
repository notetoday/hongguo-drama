# 漫潮短剧 Web 版项目规则

## 项目范围（2026-12-14）

- 仓库只保留 Web 版本：`web/` 为前端与 Web 服务端，`src/native/` 为搜索、取源、播放解析等后端模块，`src/store.js` 为浏览器本地存储。
- Node.js 要求 22.5 或更高版本，SQLite 使用内置 `node:sqlite`，不要引入额外数据库依赖。
- 桌面 Electron、Android、NAS 下载服务、源码代理、发行工作流与历史文档已移除；不要重新引入这些平台代码，除非用户明确要求。
- 删除桌面端前的完整快照保留在分支 `backup/pre-web-only`，不要删除。
- 更早的上游同步快照保留在分支 `backup/pre-upstream-9.3`，不要删除。

## 上游同步

- 上游仓库：`https://github.com/jackotom/hongguo-drama-mac`（`jackotom/hongguo-drama` 指向同一仓库）。
- 项目使用两个版本号：根目录 `package.json`、`package-lock.json` 的版本号与上游保持同步；`web/package.json`、`web/package-lock.json` 的版本号是 Web 发布/更新版本，仅用于管理后台检查更新与在线升级。
- 标签版本号与上游保持同步一致；打标签时沿用上游的版本号与标签命名（如 `v9.3`），不得自行改号。
- 每次提交并推送前，必须将 `web/package.json` 与 `web/package-lock.json` 的版本号加 1（补丁号 +1），并随本次改动一并提交推送；同步上游版本时再更新根目录版本号。
- 管理后台通过远端 `web/package.json` 检查更新，并读取远端 `web/package-lock.json` 校验名称与版本一致（不一致返回 `UPDATE_SOURCE_INCONSISTENT`）；配置项为 `UPDATE_REPO`（默认 `notetoday/hongguo-drama`）、`UPDATE_BRANCH`（默认 `main`）、`UPDATE_REMOTE`（默认 `origin`）与可选 `UPDATE_TOKEN`（兼容 `GITHUB_UPDATE_TOKEN`、`GITHUB_TOKEN`），Token 仅在服务端使用。
- 在线升级同时支持 Git 部署与非 Git 部署：Git 部署要求位于 `UPDATE_BRANCH` 分支且工作区干净，执行 `git fetch`、校验远端根目录与 `web/` 的 `package.json`／`package-lock.json` 名称与版本一致、快进合并、合并后与构建后校验工作区文件（含文件 mode）与更新一致；非 Git 部署下载 `UPDATE_BRANCH` 的 GitHub 压缩包，解压并校验同样的四个清单文件后覆盖同步代码，保留 `web/.data`、`web/.cache`、`web/dist`、`node_modules`、`.env*` 等运行数据与本地配置；两种方式均执行根目录与 `web/` 的 `npm ci`、`npm run build:web` 后自动重启（`WEB_UPDATE_AUTO_RESTART=0` 可关闭自动重启）；重启优先采用无感交接：新进程以 `reusePort` 监听并写入就绪标记后，旧进程停止接收新连接、等待在途请求结束后退出，新进程启动失败时保留旧服务并记录重启失败；仅当旧进程不支持端口复用导致 `EADDRINUSE` 时回退为关闭后重启；升级前后写入审计日志。

## 运行与验证

- 安装：`npm install`、`npm run web:install`
- 构建：`npm run build:web`
- 启动：`npm run web`（默认 `http://localhost:5173`）
- 修改 Web 或相关后端模块后至少运行：
  - `npm run lint`
  - `npm test`
  - `npm run build:web`
- 移除功能或接口时同步清理相关死代码（状态、本地存储键、样式、路由、导出函数与测试），避免残留无用引用。

## 提交署名

- 所有提交与推送不得包含 AI 署名、`Co-authored-by` 或其他 AI 归属信息。
- 提交前确认 `prepare-commit-msg` 钩子或 `coauthor.*` 配置不会追加署名；如仍会追加，使用 `git commit --no-verify`。
- 历史提交中的 AI 署名不回填、不改写，除非用户明确要求重写并授权 force push。

## GitHub 推送文件历史统一

- 每次向 GitHub 推送时，先完成所有内容提交；随后对全部已跟踪文件做两次仅 mode 的提交：第一次反向切换 mode，第二次恢复原始 mode。
- 最终源码内容和 mode 必须与内容提交完全一致，再执行普通 `git push`，不使用 force。
- 禁止通过改文件内容、制造空内容差异或保留临时权限变化来实现统一；推送后回读远端分支 SHA 与最终提交范围。

## 品牌与播放约定

- 对外显示统一使用「漫潮短剧」；内部来源标识仍保留 `hongguo`／红果，法律声明中的上游名称不回改。
- 下一集应在临近结束时预取，并记录「当前集 key → 下一集 key」的衔接关系；本集结束使用平滑滚动过渡，同时提前起播下一集，避免等待取源。
- 下一集已在列表但尚未取源时，应重新准备；跨季续集同样复用预取结果。
- 播放结束只允许自动衔接同一部剧的下一集或下一季；本剧最后一集播完后停留在当前画面并提示，不得自动滚动到推荐流中的其他剧。
- 播放器跨集使用双缓冲 `<video>`：主播放器负责出声播放，备用元素静音预加载下一集；切集时将备用元素与主播放器互换并直接起播，旧画面保留到滚动过渡结束后再释放，保持首次用户手势后的声音解锁状态，避免每集都需再次点击恢复声音。
- 首次播放开始后，切换下一集或跨集复用 `<video>` 时不得重新显示封面遮罩或 `poster`，也不得出现首帧占位或黑屏。
- 分享链接必须使用本站 origin 与 `sid`／`ep`／`title`／`cover`／`desc` 参数，由本站服务端注入 og／twitter meta 生成分享卡片；不得用红果官方短链或官方文案替换本站链接。官方分享链接只保留粘贴解析能力，不提供生成官方短链的接口。
- 流式转码必须输出可边转边播的分片 MP4，H.264 源直接复制视频流并降低 ffmpeg 进程优先级；备用 `<video>` 预加载就绪不再依赖首帧事件，流式地址卡顿时不得重新 `load()` 从头重播。
- 播放页不展示多季标签行，避免季数较多时平铺挤出屏幕；切换季通过「全X集／选集」弹层的合集标签完成，下一季预取与自动衔接逻辑仍需保留。
- 播放页打开选集或评论弹层不得暂停当前视频；从搜索页或目录页点击合集进入选集弹层时必须暂停底层信息流，避免后台自动播放不相关的剧。

## 搜索与合集约定

- App 搜索第 2 页起必须携带上一页返回的 cursor。
- 搜索首页可能全是广告或搜索建议，服务端应跳过空页并返回实际页码。
- 合集续季使用剧名片段分页搜索，再按完整族名过滤，避免只搜完整剧名漏掉「第N季」。
- 合集季列表必须补搜带「第」或「季」的查询并跨页收集，且不能因当前条目本身是第二季及以后、已与正片凑够两条就跳过补搜；从任意季进入都要返回完整季数。
- 前端合集弹层需先展示本地已有季并与接口返回季列表按 sid 合并，不能因接口只返回一季而覆盖本地完整列表；季列表缓存需有有效期且失败结果不长期缓存。
- 合集季列表需按完整族名共享缓存并提前预取，同一族不同季的缓存结果可互相复用；打开选集弹层应立即显示已加载的完整季列表，不得因重复请求或等待接口而先缺季再补全。

## 持久化与账号

- 本地账号、登录会话、系统设置、审计日志、运行指标与红果加密登录态统一持久化到 `web/.data/hongguo.db`（SQLite，WAL；`WEB_DB_PATH` 可覆盖，`WEB_DATA_DIR` 控制数据目录）。首次启动从旧 JSON／`account-session.bin` 导入并保留旧文件备份。
- 修改表结构时在 `src/native/sqlite-store.js` 的 `SCHEMA_MIGRATIONS` 追加新的 `PRAGMA user_version` 版本迁移（旧版本数据库启动时按版本顺序事务执行），并为迁移与读写补充 `node:test` 测试。
- 普通用户注册用户名只能是 3–24 位英文字母、数字或下划线，禁止中文；同时禁止实际管理员账号名及 admin、administrator、root、system、official、support、管理员、官方、客服、系统、站长、版主、后台、超管等保留词（忽略大小写、空格与符号变体）。既有中文用户名仍应允许登录。
- 登录后可设置 1–24 位中文昵称（允许中文、字母、数字、下划线、短横线，可留空恢复用户名）。

## 管理员后台与头像图床

- 前台不展示进入管理后台的入口，`/admin` 仅通过直接访问进入。
- 未配置管理员密码时，首次访问 `/admin` 在页面设置管理员账号名（3–24 位）和密码（8–128 位），分别写入 `web/.data/admin-username` 与 `web/.data/admin-password`（权限 600）并自动登录；也支持 `ADMIN_USERNAME`／`ADMIN_PASSWORD`（及对应 `*_FILE`）环境变量，文件优先于环境变量。
- 后台登录必须同时校验管理员账号名与密码，失败统一提示不泄露具体项；管理员账号密码在前台通用，首次前台登录自动创建并关联本地用户资料，管理员账号名不得与既有本地用户名冲突；修改账号名或密码后清除全部后台会话及对应管理员前台会话并记录审计日志。
- 头像通过 GitHub Contents API 存储，可在管理后台“系统设置 → 头像图床（GitHub）”配置仓库、分支、路径、CDN 与 Token，也支持环境变量 `GITHUB_AVATAR_TOKEN`（兼容 `GITHUB_TOKEN`）、`GITHUB_AVATAR_REPO`、可选 `GITHUB_AVATAR_BRANCH`／`GITHUB_AVATAR_PATH`／`GITHUB_AVATAR_CDN`；后台配置优先于环境变量，Token 加密保存于服务端（`web/.data/avatar-storage.key`）且不得暴露给前端或日志。
- 头像仅允许 PNG／JPEG／WebP／GIF，单张不超过 2MB，禁止 SVG；文件路径按账号与内容哈希生成不可变路径；未配置图床返回 `AVATAR_STORAGE_NOT_CONFIGURED`，默认直链要求仓库公开或配置 CDN。
- 后台缓存与任务列表在标题缺失时通过剧集接口回填「剧名 + 第N集」并写回缓存元数据，任务搜索支持剧名、sid / vid 与错误信息。
- 在线人数统计中，登录用户按账号 ID 去重（同一账号多端登录只计 1 人），游客按客户端 ID 计数；在线状态有效期默认 90 秒（`WEB_PRESENCE_TTL_MS` 可覆盖），退出登录、封禁、重置密码或删除账号时清除对应账号的在线标记。

## 对外回复方式

- 对外回复、Issue／PR 评论不得携带连接器提示或 AI 署名。
