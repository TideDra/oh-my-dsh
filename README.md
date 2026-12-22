<p align="center">
  <img src="docs/banner.svg" width="100%" alt="oh-my-dsh · DeepSeek Harness">
</p>

<div align="center">

**为 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 打造的插件集**

**简体中文** · [English](README.en.md)

</div>

## 预设与工具

| 插件 | 用途 |
| --- | --- |
| [dsh-auto-mode](plugins/dsh-auto-mode) | 按模型选择预设。默认 Gemini → Antigravity、GPT → Codex，其余 → Standard。首轮开始后锁定。 |
| [dsh-codex-mode](plugins/dsh-codex-mode) | 使用 Codex 的工具编排和子代理协作。Ultra 默认关闭。 |
| [dsh-agy-mode](plugins/dsh-agy-mode) | 在 Antigravity 中切换 Auto 与 Plan，用 `/grill-me` 逐项澄清需求。 |
| [dsh-codex-compat](plugins/dsh-codex-compat) | 让 Codex 主会话调用 DSH 定时任务。 |
| [dsh-agy-compat](plugins/dsh-agy-compat) | 为 Antigravity 接入宿主搜索、MCP 提示、AgentTeams 和定时任务。 |
| [dsh-agy-progress](plugins/dsh-agy-progress) | 提醒 Antigravity 在长任务中主动汇报进度。 |
| [dsh-creator-command](plugins/dsh-creator-command) | 用 `/creator` 按需加载 Creator 技能和工具。 |

## 会话与工作区

| 插件 | 用途 |
| --- | --- |
| [dsh-sidechat](plugins/dsh-sidechat) | 划词追问，选择要带回主对话的回答。关闭侧聊前记得回流。 |
| [dsh-archive-manager](plugins/dsh-archive-manager) | 全文检索归档，移动会话，或从指定轮次分叉到其他工作区。 |
| [dsh-git-worktrees](plugins/dsh-git-worktrees) | 在 Web 界面管理 Git 工作树，让并行任务各有独立的文件目录。 |
| [dsh-temp-session-workspace](plugins/dsh-temp-session-workspace) | 为临时会话创建隔离目录，过期后自动清理。 |
| [session-title-all-prompts-config](plugins/session-title-all-prompts-config) | 用多轮用户输入生成标题，解除分叉会话的标题锁定。 |
| [fork-to-workspace](plugins/fork-to-workspace) | 旧版独立分叉插件。新安装请选归档管理器。 |

## 协作与集成

| 插件 | 用途 |
| --- | --- |
| [dsh-agent-teams-enhance](plugins/dsh-agent-teams-enhance) | 为 AgentTeams 成员单独指定预设并补齐协作工具。需先安装 `@nanmicoder/dsh-agent-teams`。 |
| [dsh-discord](plugins/dsh-discord) | 按工作区组织智能体私聊、群聊和 @ 提及。 |
| [dsh-copilot-live](plugins/dsh-copilot-live) | 复用 Copilot 登录，按账号同步模型、能力和价格。原生搜索取决于模型和接口。 |
| [dsh-openviking-enhance](plugins/dsh-openviking-enhance) | 在 OpenViking Studio 查看记忆召回、变更差异和健康诊断。 |
| [dsh-port-forward](plugins/dsh-port-forward) | 点击本地服务链接，按需授权 HTTP 与 WebSocket 转发，在侧栏预览页面。 |

## 性能与网络

| 插件 | 用途 |
| --- | --- |
| [dsh-session-history-cache](plugins/dsh-session-history-cache) | 在客户端缓存最近访问的会话，切回来时保留滚动位置和已加载的历史。 |
| [dsh-session-wire-slim](plugins/dsh-session-wire-slim) | 精简发往浏览器的回放数据和流式分片，保留磁盘上的完整日志。 |
| [dsh-http1-pool](plugins/dsh-http1-pool) | 让 Node.js 出站 fetch 使用独立的 HTTP/1.1 长连接池。 |
