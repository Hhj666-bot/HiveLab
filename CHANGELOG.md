# Changelog

## 0.2.0 · 2026-12-25

### 合作与子代理

- 新增独立的「合作」页面。选择总指挥和可调用的执行端后，总指挥可跨执行端拆分任务，为各子代理选择模型和思考程度，再汇总结果。合作话题与个人工位分开保存。
- 子代理工具扩展到 CLI、ACP 和 API 连接。每轮最多并行 4 个子代理，最多 1 个可写。
- 「任务管理」按当前对话展示可缩放的任务树，支持状态筛选、定位原消息、查看执行过程、停止任务和完成后追问。

### 工作区与外观

- 右侧工具栏整合文件预览、终端、只读 Git 面板、任务管理、浏览器和侧边对话。Git 可查看分支、改动、文件差异和最近提交。侧边对话可结合当前话题提问，不写入主对话。
- 新增页面壁纸「默认1」和「应用到所有界面」。首页不单设预置壁纸，可接收同步。右侧工具栏透明度可以单独调整。
- 人物卡语气字段上限提高至 6,000 字符，成员改名后会按当前团队名单称呼。

### 修复

- 修复 Claude 已取得新版模型目录，界面仍显示旧版的问题。支持动态模型列表的连接会在空闲时定期刷新。Claude 和 Codex 的本地目录变化会触发提前检查。刷新失败时保留已有选项并重试。
- 修复部分 ACP 连接已正常回复却仍显示登录状态未知的问题。
- 为 Git 项目的任务副本建立基线提交，修复检查点和撤销失败、全部文件显示为新增的问题。

### English summary

- Added a separate Collaborate workspace, cross-executor delegation, a task tree and follow-up conversations with finished subagents.
- Added a tabbed tool sidebar with read-only Git inspection and contextual side chat, wallpaper presets and background sync across pages.
- Raised the voice field limit to 6,000 characters and updated member references after renaming.
- Fixed stale model lists, unconfirmed sign-in status after successful ACP replies, and checkpoints and undo in Git project copies.

### Earlier changes

- Interface language switch (中文 / English).
- Subagents, plan mode, task lists and the context meter in the desk.
- `read_file` reads Excel, PowerPoint and PDF; `create_file` writes Excel and CSV.
- The tunnel reveal is the only built-in startup animation; custom videos still work.
- Built-in Claude, Codex and DS artwork taken from the portraits set.
- README restructured with screenshots and motion clips.

## 0.1.0

First version of HiveLab 合屋: team home, desks, lounge, project meeting room, roundtable, file workspace, plugins and skills, liquid-glass appearance.
