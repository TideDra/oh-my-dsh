# @local/dsh-session-wire-slim

适用于 DeepSeek Harness (DSH) 的宿主端 Web 会话历史传输瘦身插件。

## 解决的问题

当单个轮次包含数百步工具调用并使用带加密推理签名的模型（如 GPT-6 / Copilot `replayState`）时，`session/follow` 与 `session/events` 首屏快照可能膨胀至 80～100 MB 以上（且密文高熵无法被 WebSocket deflate 压缩），在公网反代或 FRP 隧道下容易触发 WebSocket 心跳超时断连死循环，导致前端一直停留在「载入历史…」。

本插件仅在 Host 向前端返回 `session/follow`、`session/events`、`session/observeEvent` 与 `session/wait` 响应时对线上传输对象做纯函数浅拷贝瘦身（**完全不修改磁盘 `.jsonl.zstd` 日志，也不修改宿主内存中的 `Session` 上下文**）：

1. 剥离浏览器完全不渲染的 `replayState` 加密密文；
2. 将已落盘 `assistant/message` 的冗余 `data.stream` 分片精简为首 token 时间戳（TTFT）、可见文本标记、`usage` 与 `finish` 锚点，100% 保留轨迹面板耗时与用量指标的同时，将近百 MB 的首屏快照降至 1～2 MB（deflate 后约 300 KB）。
