# DSH Codex Mode 1.1.0 与 Codex CLI 0.177.4 的协议与执行审计

2026-12-14 · 结论：**未完全对齐**。当前版本能完成常见的 GPT-6 CodeMode 调用，但存在任务无法送达、合法脚本执行失败、模型能力声明错误等行为差异。不能以 Benchmark 分数、模板匹配或两种 DSH 入口相同来证明协议等价。

## 依据与边界

- 基准使用 [OpenAI rust-v0.177.4](https://github.com/openai/codex/tree/rust-v0.177.4/codex-rs) 和本机确认版本的原版 CLI。下文 Rust 路径相对 codex-rs，JS 路径相对本插件。源码归档 SHA-256 为 `d1e67f0f56911a1760bb3364e0e9b290cde570f2381974200a58d15c41656549`，CLI ELF 为 `3a06dba71debee8e224a2456767df20081b94478eae5341af05a8ba5f132885f`。
- DSH 0.2.3-alpha.4，Node 26.13.1。复用 test/wire-payload-diff.mjs 的本机 HTTP 服务和 headless 启动代码，另行启动原生 codex exec。每对共用临时 cwd、提示词 Hello high mode、同一回环端口和脚本化 SSE，原生配置来自 eval/codex-config.toml，关闭 WebSocket。默认 high、never、danger-full-access。workspace 场景改用 workspace-write 和 on-request/ask。原生使用 ephemeral，DSH 采用独立临时配置。工具结果由两个运行时实际生成。没有向模型服务提交这些样例。
- [逐场景证据](wire-audit-01774.json) 包括被审 JS 哈希、首轮基础提示词哈希、请求字段、工具清单与差异、第二次请求的相关历史。27 组、各 40 次请求，含 12 个目录可见型号。保存解析后的 JSON 摘要，不含认证值。比较忽略对象键序，保留数组顺序和文本空白。工具按名称展开后比较完整对象，未把 namespace、顺序或动态 ID 混入工具数量。已存在结构反例，足以否定原始字节一致。
- 这是本机自定义 Responses provider 对照。原生 exec、Web、headless 的交互状态、技能和插件装载条件可不同。本文不把所有环境差异归咎于插件，也不将模拟 SSE 推广为线上 Copilot 全链路结果。Web 另做隔离预设测试。没有实测真实断网重试、WebSocket 续传、长会话压缩、恢复、并发压力或全部多媒体格式。

## 1. 最先处理的行为差异

### 协作任务的加密载荷被拼入普通文本

当前 Web 会话中，三名子代理都报告收到不可读密文，追加任务也出现相同情况。这个现象发生在本次审计开始时，未纳入本机模拟的 27 组。之后已停止委派。未尝试解密。

原生 core/src/tools/router.rs:82,334 保留 encrypted_function_args，core/src/tools/handlers/multi_agents_v2.rs:55 区分明文与加密消息，core/src/agent/control/delivery.rs:26、protocol/src/protocol.rs:1063 将密文放入专用内容项。DSH src/collab-tools.js:2281 同样声明 encrypted，但 :324、:1390、:1636、:1809、:1901 将参数当作字符串插入 Payload。适配器没有恢复对应的内容项。实测症状与这条缺口相符，线上 provider 究竟在哪一步丢了字段尚未逐跳抓包。优先验证协议标记和不透明内容的透传，不能用本地解密替代。当前 test/wire-payload-diff.mjs:301 只模拟明文派发。

### CodeMode 的执行语义不同

原生 code-mode-runtime/src/runtime/mod.rs:188 和 runtime/module_loader.rs:18 创建 V8 isolate 并编译模块。DSH src/code-mode.js:1122 用 Node vm 的 async 函数包装源码。相同的 `export const answer = 42; text(answer)` 在原版输出 42，DSH 返回 SyntaxError。抛出 Error("sample") 时原版带 exec_main.mjs:1:7，DSH 样例丢失位置。语法和错误信息都会影响下一步。

### 面向用户的异步工具

原生 core/src/tools/handlers/send_message_to_user_async.rs:103–115 发出用户消息事件。src/collab-tools.js:736 校验后只返回 accepted，处理器没有等价的投递调用。异步提问在 :673 调用 askTimed(...,50)，忽略返回值并吞掉异常，服务缺失也返回 accepted。宿主超时可返回 pending，不能由 50 ms 推断提问已取消。原生 request_user_input_async.rs:110–143 生成消息事件。需要单独验证 UI 实际展示和回复入队，不能将 accepted 当作送达证明。

## 2. 各型号首轮对照

| 型号 | 原生 / DSH 工具数 | 完全相同的工具对象数 | 基础指令及主要差异 |
|---|---:|---:|---|
| gpt-6.3-astra | 12 / 12 | 8 | 基础文本精确一致，工具顺序一致 |
| gpt-6.2-astra、6.2-sol | 各 12 / 12 | 各 8 | 基础文本去首尾空白后一致 |
| gpt-6.1-sol、6.1-terra、6-astra、6-sol、6-luna | 各 11 / 10 | 各 6 | 去首尾空白后一致，DSH 缺 list_agent_models |
| gpt-5.6-sol、5.6-terra | 各 9 / 9 | 各 4 | 去首尾空白后一致，DSH 缺 list_agent_models、多 request_user_input |
| gpt-5.6-luna | 2 / 9 | 1 | 去首尾空白后一致，DSH 多六项协作和同步提问 |
| gpt-5.5 | 6 / 11 | 1 | DSH 多一条 checklist 指令，工具协议也不同 |

GPT-6.3 的四处工具对象差异中，三处仅是 spawn_agent、send_message、followup_task 的 required 数组顺序，校验语义相同。另一处是 exec 描述及内嵌工具。ALL_TOOLS 实际返回 9 / 5，原生多三个 MCP 资源工具和 message_user__request_user_input；这条结论限于独立 headless。11 个有 exec 的型号中，比较的 format（含 Lark 文法）均一致。list_agent_models 实调返回 12 / 8 个型号，DSH 默认常量缺四个旧型号，见 src/collab-tools.js:127、:1507 和 src/prompts.js:735。没有证据说明 checklist 差异是为评测刻意添加的。

## 3. 请求、模式与回放

- **Direct 路由。** core/src/client.rs:1293、:1406 按 use_responses_lite 选择工具承载和并行行为。src/responses-wire-adapter.js:658–713 默认统一转 additional_tools、追加 all_turns、缺省禁并行。GPT-5.5 实抓原生为顶层 tools、parallel_tool_calls=true、reasoning 只有 effort，DSH 为 input[0].additional_tools、false、另有 context。原生 apply_patch 为 custom，DSH 为 function。不能用统一开关同时匹配这两类模型。
- **请求身份。** GPT-6.3 high 两端都有 stream=true、store=false、tool_choice=auto、verbosity=low、all_turns、parallel_tool_calls=false。原生有 client_metadata、thread-id、x-codex-turn-metadata、Responses Lite 标头，本次 DSH 未发这些字段。原生按序列化工具内容生成 at ID（client.rs:1304），DSH 用 sessionKey（adapter:269），同会话换工具时生成规则不同。未测得缓存命中影响。
- **环境。** 原生 exec 实抓有 skills_instructions，DSH 本次多独立的 permissions instructions 和 collaboration_mode 项。workspace-write 下原生环境是结构化 XML 条目，DSH 用文字列出授权目录。最后一条用户消息 DSH 缺显式 type=message。详见 src/env-context.js:768 和 adapter:567。环境描述差异不能直接推断实际文件访问权限。
- **Ultra / Persistent。** 原生 protocol/src/openai_models/reasoning_effort.rs:12–37 按模型映射。GPT-6.3 实抓 Ultra → xhigh，Persistent → disabled。DSH 分别设置 DSH_REASONING_EFFORT=ultra、persistent，并保留 provider 的 high 选择，对应提示段出现但 wire 两次均为 high。src/env-context.js:401–434 与 adapter:681–698 分别负责提示和请求，后者未做该映射。尝试将 ultra 直接加为本机 pi-ai 配置键被 schema 拒绝，已排除该失败配置。独立 Ultra 开关可能是产品设计，和原生 effort 仍有差别。目录列出 persistent 不证明当前会话正在以此强度请求。
- **历史。** 模拟输入 custom_tool_call，id=ctc_123、namespace=functions、call_id=call_mock_1_0、input=text(42)。下一次请求原生保留全部字段，DSH 保留 call_id 和源码，缺 id 与 namespace。src/responses-wire-adapter.js:599–615 从 function_call 重建时不写 namespace，仅条件保留 ctc_ ID。原生输出分头部与正文两块，DSH 合成一块并增加换行（src/code-mode.js:1253）。普通 list_agent_models 回放 DSH 缺输出项 id。另两组中 commentary 消息内容与 phase 相同，合成 reasoning 的 opaque 字段保留，但仅原生显式带 content:null。
- **传输与异常恢复（源码）。** 原生 core/src/client.rs:2383、:2608、:2902 有 WS 增量输入、previous_response_id 和 HTTP 回退，core/src/responses_retry.rs:77 管理重试。DSH 的 adapter:855–901 只对匹配的 fetch POST 做变换，:1060–1107 有中止处理。未发现插件实现原版连接状态机；provider 自身可能有重试。不能把 HTTP 成功路径外推到 WS。

## 4. 工具及长会话

| 检查 | 结果 |
|---|---|
| exec_command / write_stdin | 嵌套 echo ok 两端返回 exit_code=0、output 同为 ok 加换行。原生 unified_exec/mod.rs:73、:212 和 process_manager.rs:754 初次等待上限 30 秒，DSH src/unified-exec.js:19、:880 为 300 秒。不是空轮询的上限。PTY 不可用时 DSH 可退到管道（:877、:920），未实测交互终端。 |
| apply_patch | 两次各自从不存在的 probe.txt 开始，均成功写入 ok 加换行。嵌套 text(await tools.apply_patch(...)) 原生为 {}，DSH 为带路径的成功字符串（src/code-mode.js:1463）。未覆盖全部模糊匹配及失败回滚。 |
| 截断 | seq 1 60，预算 12，双方都估算 43 tokens，截去 31；原生计 60 行，DSH 计 61。utils/output-truncation/src/lib.rs:68 使用 lines().count()，src/truncation.js:169 对结尾换行多计一行。 |
| 图片、时钟 | 1×1 PNG 经 view_image 和 image 返回的 data URL 一致，前置文本换行不同。clock__curr_time 格式一致。as_settled 均为函数，仅验证存在性。 |
| 压缩（源码） | protocol/src/openai_models.rs:587 取解析窗口的 90% 与配置上限的较小值；core/src/compact.rs:443–462 处理保留项及待处理消息，还有 compact_remote_v2.rs 分支。DSH 两份 patch 设置 0.95、13600、20000；宿主 dsh-compaction-basic/lib/index.js:161–163 取比例与扣除补全和余量后预算的较小值，:415 选近期尾部。src/compaction-hook.js:446–492 用普通 llm.stream 摘要，:566 起重插消息。20000 这个数字相同不能证明保留集合相同。 |

## 5. 验证质量与修复顺序

本次 node test/unit-test.mjs、node test/verify-web-preset.mjs 退出 0。node test/responses-wire-adapter.test.mjs:30 因缺少 eval/results/codex-01774-10/wire-captures/cancel-async-tasks.jsonl 报 ENOENT。没有宣称完整 npm test 通过。docs/verification-report.md 针对 0.164.0。test/wire-payload-diff.mjs:462 会 trimEnd，:491 固定断言 Luna 为 10 项，:1109 比较 Web 和 Headless。通过这些检查仍可能偏离原版。

1. 先恢复加密协作载荷和用户可见事件的端到端传递。验收应观察实际接收方的内容类型、投递与回复。
2. 从官方模型配置派生工具、Lite、effort 与并行策略。保留用户自己的模式开关，但明确与原版配置的对应关系。
3. 以原生条目保留调用 ID、命名空间、输出分块，再处理模块语法、补丁返回、截断和等待上限。
4. 用固定版本 CLI 动态生成双端基准，补齐长会话、恢复、断流、WS 和不同 provider 的覆盖。动态随机值可规范化，但必须检查字段存在性、引用关系、数组顺序和角色。
