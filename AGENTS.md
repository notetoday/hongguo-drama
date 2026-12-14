# 漫潮短剧 Web 版项目规则

## 项目范围（2026-12-14）

- 仓库只保留 Web 版本：`web/` 为前端与 Web 服务端，`src/native/` 为搜索、取源、播放解析等后端模块，`src/store.js` 为本地持久化。
- 桌面 Electron、Android、NAS 下载服务、源码代理、发行工作流与历史文档已移除；不要重新引入这些平台代码，除非用户明确要求。
- 删除桌面端前的完整快照保留在分支 `backup/pre-web-only`，不要删除。
- 更早的上游同步快照保留在分支 `backup/pre-upstream-9.3`，不要删除。

## 运行与验证

- 安装：`npm install`、`npm run web:install`
- 构建：`npm run build:web`
- 启动：`npm run web`（默认 `http://localhost:5173`）
- 修改 Web 或相关后端模块后至少运行：
  - `npm run lint`
  - `npm test`
  - `npm run build:web`

## 提交署名

- 所有提交与推送不得包含 AI 署名、`Co-authored-by` 或其他 AI 归属信息。
- 提交前确认 `prepare-commit-msg` 钩子或 `coauthor.*` 配置不会追加署名；如仍会追加，使用 `git commit --no-verify`。
- 历史提交中的 AI 署名不回填、不改写，除非用户明确要求重写并授权 force push。

## GitHub 推送文件历史统一

- 每次向 GitHub 推送时，先完成所有内容提交；随后对全部已跟踪文件做两次仅 mode 的提交：第一次反向切换 mode，第二次恢复原始 mode。
- 最终源码内容和 mode 必须与内容提交完全一致，再执行普通 `git push`，不使用 force。
- 禁止通过改文件内容、制造空内容差异或保留临时权限变化来实现统一；推送后回读远端分支 SHA 与最终提交范围。

## 搜索与合集约定

- App 搜索第 2 页起必须携带上一页返回的 cursor。
- 搜索首页可能全是广告或搜索建议，服务端应跳过空页并返回实际页码。
- 合集续季使用剧名片段分页搜索，再按完整族名过滤，避免只搜完整剧名漏掉「第N季」。

## 来源边界

- 禁止接入黄果或其他色情内容来源。

## 对外回复方式

- 对外回复、Issue／PR 评论不得携带连接器提示或 AI 署名。
