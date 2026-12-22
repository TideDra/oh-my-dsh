<p align="center">
  <img src="docs/banner.svg" width="100%" alt="oh-my-dsh · DeepSeek Harness">
</p>

<div align="center">

**为 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 打造的插件集**

**简体中文** · [English](README.en.md)　／　[快速上手](#快速上手) · [插件目录](#插件目录) · [验证记录](#验证记录)

</div>

## 同一个问题，两套方案怎么试？

假设你在排查页面加载慢的问题。智能体给了两套优化方案，你想都试一遍，又不想把复现步骤和验收标准重新讲一遍。

1. **选模型，开始排查。** 新建会话时选 [Auto](plugins/dsh-auto-mode/README.zh.md)，它会从已安装的预设中匹配。发出第一条消息前切换模型，就能看到预设跟着变。
2. **划出疑点，单独追问。** 选中方案里的「首屏耗时」，在[侧边聊天](plugins/dsh-sidechat)里追问怎么测。把商定的测量方法带回主对话，保留一份共同的验收标准。
3. **从同一轮对话分头实现。** 用 [Git Worktrees](plugins/dsh-git-worktrees) 建第二个工作树。在确认验收标准的那轮回复末尾，点[归档管理器](plugins/dsh-archive-manager)提供的「分支到工作区」，选中新工作树。原会话试方案 A，新会话试方案 B。

分叉会继承截至所选轮次的对话。目标工作树里的文件由 Git 决定，原目录中未提交的改动不会随会话复制过去。

## 快速上手

先试一个插件就能体验划词追问。下面假设已安装 Git 和 DSH CLI，并且 `web` 配置中已有可用模型。在 Bash 或 Zsh 中运行以下命令。

```bash
git clone https://github.com/TideDra/oh-my-dsh.git
cd oh-my-dsh
dsh plugin --profile web add "$PWD/plugins/dsh-sidechat"
```

打开 DSH Web，在智能体回复里选中一句话，点「侧边提问」。收到回答后点「回流至主对话」，就能在主输入框上方预览即将带回的内容。

<details>
<summary><strong>让 GPT 和 Gemini 自动匹配预设</strong></summary>

在仓库根目录执行以下命令，把两个预设和 Auto 安装到同一份配置中。

```bash
dsh plugin --profile web add "$PWD/plugins/dsh-codex-mode"
dsh plugin --profile web add "$PWD/plugins/dsh-agy-mode"
dsh plugin --profile web add "$PWD/plugins/dsh-auto-mode"
```

新建会话并选择 **Auto**。如果目标预设未启用，默认回退到 Standard。模型访问权限由提供商提供，当前维护的 GPT 型号见 [Codex 说明](plugins/dsh-codex-mode/README.zh.md)。

</details>

## 插件目录

按需从 `plugins/` 选择插件。除 `dsh-openviking-enhance` 外，包名均为 `@local/<目录名>`。各插件的兼容版本、构建步骤和许可证见对应目录。

### 预设与工具

| 插件 | 用途 |
| --- | --- |
| [dsh-auto-mode](plugins/dsh-auto-mode) | 按模型选择预设。默认 Gemini → Antigravity、GPT → Codex，其余 → Standard。首轮开始后锁定。 |
| [dsh-codex-mode](plugins/dsh-codex-mode) | 使用 Codex 的工具编排和子代理协作。Ultra 默认关闭。 |
| [dsh-agy-mode](plugins/dsh-agy-mode) | 在 Antigravity 中切换 Auto 与 Plan，用 `/grill-me` 逐项澄清需求。 |
| [dsh-codex-compat](plugins/dsh-codex-compat) | 让 Codex 主会话调用 DSH 定时任务。 |
| [dsh-agy-compat](plugins/dsh-agy-compat) | 为 Antigravity 接入宿主搜索、MCP 提示、AgentTeams 和定时任务。 |
| [dsh-agy-progress](plugins/dsh-agy-progress) | 提醒 Antigravity 在长任务中主动汇报进度。 |
| [dsh-creator-command](plugins/dsh-creator-command) | 用 `/creator` 按需加载 Creator 技能和工具。 |

### 会话与工作区

| 插件 | 用途 |
| --- | --- |
| [dsh-sidechat](plugins/dsh-sidechat) | 划词追问，选择要带回主对话的回答。关闭侧聊前记得回流。 |
| [dsh-archive-manager](plugins/dsh-archive-manager) | 全文检索归档，移动会话，或从指定轮次分叉到其他工作区。 |
| [dsh-git-worktrees](plugins/dsh-git-worktrees) | 在 Web 界面管理 Git 工作树，让并行任务各有独立的文件目录。 |
| [dsh-temp-session-workspace](plugins/dsh-temp-session-workspace) | 为临时会话创建隔离目录，过期后自动清理。 |
| [session-title-all-prompts-config](plugins/session-title-all-prompts-config) | 用多轮用户输入生成标题，解除分叉会话的标题锁定。 |
| [fork-to-workspace](plugins/fork-to-workspace) | 旧版独立分叉插件。新安装请选归档管理器。 |

### 协作与集成

| 插件 | 用途 |
| --- | --- |
| [dsh-agent-teams-enhance](plugins/dsh-agent-teams-enhance) | 为 AgentTeams 成员单独指定预设并补齐协作工具。需先安装 `@nanmicoder/dsh-agent-teams`。 |
| [dsh-discord](plugins/dsh-discord) | 按工作区组织智能体私聊、群聊和 @ 提及。 |
| [dsh-copilot-live](plugins/dsh-copilot-live) | 复用 Copilot 登录，按账号同步模型、能力和价格。原生搜索取决于模型和接口。 |
| [dsh-openviking-enhance](plugins/dsh-openviking-enhance) | 在 OpenViking Studio 查看记忆召回、变更差异和健康诊断。 |
| [dsh-port-forward](plugins/dsh-port-forward) | 点击本地服务链接，按需授权 HTTP 与 WebSocket 转发，在侧栏预览页面。 |

### 性能与网络

| 插件 | 用途 |
| --- | --- |
| [dsh-session-history-cache](plugins/dsh-session-history-cache) | 在客户端缓存最近访问的会话，切回来时保留滚动位置和已加载的历史。 |
| [dsh-session-wire-slim](plugins/dsh-session-wire-slim) | 精简发往浏览器的回放数据和流式分片，保留磁盘上的完整日志。 |
| [dsh-http1-pool](plugins/dsh-http1-pool) | 让 Node.js 出站 fetch 使用独立的 HTTP/1.1 长连接池。 |

## 验证记录

- [Codex 请求对照](plugins/dsh-codex-mode/docs/wire-recheck-1.1.1.md)记录了工具声明、历史回放和复跑方法。
- [Antigravity 行为对照](plugins/dsh-agy-mode/docs/agy-1.5.30-logic.md)记录了工作流的决策过程，以及与参考 CLI 的差异。
