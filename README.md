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
| [dsh-codex-compat](plugins/dsh-codex-compat) | 为 Codex 主会话接入定时任务，默认禁用 AgentTeams，使用原生 Ultra 协作。 |
| [dsh-agy-compat](plugins/dsh-agy-compat) | 为 Antigravity 接入宿主搜索、MCP 提示、AgentTeams 和定时任务。 |

## 会话与工作区

| 插件 | 用途 |
| --- | --- |
| [dsh-steering-interrupt](plugins/dsh-steering-interrupt) | 在待处理的插话气泡上手动中断当前工具调用，保留会话和已发送的消息。 |
| [dsh-archive-manager](plugins/dsh-archive-manager) | 全文检索归档，移动会话，或从指定轮次分叉到其他工作区。 |
| [dsh-git-worktrees](plugins/dsh-git-worktrees) | 在 Web 界面管理 Git 工作树，让并行任务各有独立的文件目录。 |
| [dsh-temp-session-workspace](plugins/dsh-temp-session-workspace) | 为临时会话创建隔离目录，过期后自动清理。 |
| [session-title-all-prompts-config](plugins/session-title-all-prompts-config) | 用多轮用户输入生成标题，解除分叉会话的标题锁定。 |

## 协作与集成

| 插件 | 用途 |
| --- | --- |
| [dsh-agent-teams-enhance](plugins/dsh-agent-teams-enhance) | 为 AgentTeams 成员单独指定预设并补齐协作工具。需先安装 `@nanmicoder/dsh-agent-teams`。 |
| [dsh-discord](plugins/dsh-discord) | 按工作区组织智能体私聊、群聊和 @ 提及。 |
| [dsh-copilot-live](plugins/dsh-copilot-live) | 复用 Copilot 登录，按账号同步模型、能力和价格。原生搜索取决于模型和接口。 |
| [dsh-port-forward](plugins/dsh-port-forward) | 点击本地服务链接，按需授权 HTTP 与 WebSocket 转发，在侧栏预览页面。 |

## 性能与网络

| 插件 | 用途 |
| --- | --- |
| [dsh-http1-pool](plugins/dsh-http1-pool) | 让 Node.js 出站 fetch 使用独立的 HTTP/1.1 长连接池。 |
