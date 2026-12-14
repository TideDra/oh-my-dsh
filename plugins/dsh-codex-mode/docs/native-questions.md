# Codex 异步询问

2026-12-14 在隔离的 DSH Web 0.2.3-alpha.4 中安装 1.1.1 开发版，使用 Chromium 和本机 Responses SSE 测试服务。下图来自中文界面的浏览器测试。

![原生询问卡片，第一项标为推荐，允许自由输入](native-question.png)

![提交后在聊天记录中显示的两组问答](native-reply.png)

## 交互与恢复

- `request_user_input_async` 沿用 Codex 的工具名、参数和 `{"accepted":true}` 即时返回值。DSH 记录工具结果后，插件在后台调用 `userQuestions.ask()`。原生 `QuestionComposer` 负责输入。多批提问按顺序展示。
- 用户提交后，插件调用 `agent.steer()`。下一次模型请求包含一条普通用户消息，按原顺序列出已答的题目及答案。原生 `QuestionReplyView` 在聊天记录中显示回答。全部跳过或关闭整组不会发送消息。
- 待答批次由当前会话记录恢复。浏览器断线时，DSH 网关保留问题，重连后重新展示。未提交的草稿可能在刷新时丢失。旧版悬浮卡片只能从浏览器本地判断是否已关闭，旧记录保留为聊天文本，不自动重新提问。
- `send_message_to_user_async` 使用聊天区的 Markdown 展示，不占用询问卡片。Headless 不发起 Web 询问。

## 复跑

`npm test` 覆盖隔离安装、会话冷恢复与释放、其他预设隔离、模型请求及 Headless 回收。安装 Playwright Core 和 Chromium 后，另行运行以下命令。若当前项目可解析 Playwright Core 且浏览器在默认位置，可省略对应的路径参数。

```bash
PLAYWRIGHT_CORE_PATH=/path/to/playwright-core/index.mjs \
CHROMIUM_PATH=/path/to/chromium \
npm run test:questions
```

浏览器测试覆盖默认推荐项、改选、多题、自由输入、通知与问题并存、刷新、多标签页、运行中答复、空闲后答复、跳过和关闭。可设置 `SCREENSHOT_DIR` 为已有目录保留截图。提交的测试默认使用英文，截图使用中文界面和等价中文题目。

本次 `npm test`、浏览器测试和中文复跑均通过。另用原版 codex-cli 0.177.4 与 DSH Headless 复跑 [79 组协议对照](../test/compare-responses.py)，包括 3 组单列的 Copilot 扩展。按现有归一化规则，未发现预期外差异。浏览器侧的用户答复由测试直接校验后续 HTTP 请求。本次未接入线上模型。
