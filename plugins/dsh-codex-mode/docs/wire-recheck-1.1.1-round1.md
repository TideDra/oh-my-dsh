# Codex Mode 1.1.1 开发第一轮实测记录

2026-12-14，工作树 fix/codex-wire-61-63，基于 da3aab3 的未提交版本。**未达到完整 Wire 对齐**。[逐项证据和代码指纹](wire-recheck-1.1.1-round1.json) 中数组顺序为原版、DSH。

## 范围

原生 codex exec 0.177.4 与 DSH 0.2.3-alpha.4 headless 都访问同一回环 HTTP 服务。每组共享临时工作目录、输入、脚本化 SSE 响应及目标模型，原生使用 eval/codex-config.toml 的本地 provider 配置，DSH 使用工作树的 headless.patch.yml 和独立临时配置。除 workspace 场景外均为隔离目录下的 never + danger-full-access。无线上推理。场景所用密文为带 encrypted_function_args 标记的合成占位数据。未测真实密钥解密或 Copilot 端到端可用性。

GPT-6.1 Sol、GPT-6.1 Terra 各 19 组，GPT-6.3 Astra 20 组（额外 Persistent）。共 58 组，原生 109 次请求、DSH 112 次。另有提示清除、浏览器、WS 专项，均不计入 58 组。

## 结果

| 比较范围 | 结果 |
|---|---|
| 首轮基础指令文本、工具命名空间完整 JSON、reasoning 对象 | 三项分别 58/58 一致。6.1 各 11 个工具，6.3 有 12 个 |
| 完整首轮 input | 0/58 一致，即使规范化 ID 尾部、耗时、时钟与 chunk_id |
| 第二次请求的工具调用及输出尾部 | 45 组两次请求中 40 组规范化后一致。phase 和 reason 同时比较前一条历史项。单请求和跨代理场景未放入该分母 |
| 加密派发 | 3/3 子请求的 agent_message.content 一致。原版有 amsg_ ID，DSH 缺失。三次都是原版 3 个请求、DSH 4 个，DSH 末次输入为 FINAL_ANSWER 的 user 消息 |
| 仓库测试 | unit-test、verify-web-preset、qa-verification-suite、wire-payload-diff、responses-wire-adapter.test 均退出 0 |

比较基于解析后的 JSON，保留数组顺序，忽略对象键序。证据文件中的 body 和 tools 哈希基于按键排序、无多余空白的 UTF-8 JSON，base 基于原始文本。replay_equal 只表示所选尾部相同，不表示整个会话相同。规范化仅用于 input_equal 与 replay_equal，保留 ID 前缀和字段有无。

- 原版首轮将 skills、permissions 和 deferred tools 合在一条 developer 消息内。该 DSH 配置单列权限和 collaboration_mode。技能环境可能不同。DSH 还缺少 root_turn_id 和 x-codex-installation-id。Persistent 的 effort 均为 disabled，但预算指令顺序不同，DSH 缺末尾 current_time_reminder。
- 5 组尾部差异包括三组 list_agent_models（原版 12 个型号，DSH 按用户范围保留 3 个），以及两组主动调用 6.1 未声明的 send_message_to_user_async（两端均拒绝，错误文本不同）。其余包括模块导出、错误位置、补丁、截断、图片、工具发现和异步提问。
- Chromium 使用真实 client.js、React 和 DSH 捕获的投影，在模拟插槽中验证显示、关闭、重新加载和 standard 隐藏。关闭仅保存在组件状态，重新挂载同一投影会再次显示。提问选项为文字。另一个 DSH 会话发送普通用户消息后，投影变为 null。未跑完整 Web 页面端到端操作。
- 本地 WebSocket 服务接收两帧。首帧含 additional_tools，续帧保留传入的 previous_response_id，仅发送 custom_tool_call_output。卸载恢复 WebSocket 构造器。该专项直接驱动插件流钩子，没有比较原生连接重试和掉线恢复。
- 压缩覆盖仓库本地两次压缩与待投递消息保留场景，未与原版长上下文或远程压缩逐项对照。
