# AGY 1.5.30 验收记录

> 这是 2026 年 12 月 14 日的首轮记录。后续静态逆向、源码对应关系与修订后的回归见[实现核对报告](agy-1.5.30-source.md)。

验证日期为 2026 年 12 月 14 日。仓库基线为 `496d4aa`，10 题评测的最后一版运行包为 `94f5408`，`7947f7d` 补充分模型自动压缩，`abb0960` 修复并验证卸载恢复，包版本保持 `1.0.1`。参考安装包来自 [Google 官方版本清单](https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests/linux_amd64.json) 和 [1.5.30 Linux x64 存档](https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.30-6546581994995712/linux-x64/cli_linux_x64.tar.gz)。上游变化见 [1.5.27 至 1.5.30 的发布说明](https://antigravity.google/docs/changelog/#rel-cli-1.5.30)。

| 核对项 | 实测值 |
| --- | --- |
| CLI | Linux x64 `1.5.30`。对照旧版 `1.5.26` |
| 官方存档 SHA-512 | `de52a594377781005cf96e28736e15f9e198abec6c473a366ada3c96072798d37a6327c8af4e6297e9bada5f3a1419c686588d85d09ac59a38335525d99dc868` |
| CLI 可执行文件 SHA-256 | `54665b3dac7445b08a0c2807e6db12de03ff5872e3d3adb59f8a0a8b1ead9c78` |
| DSH、Node、Harbor | `0.2.3-alpha.4`、`26.13.1`、`0.22.0` |
| 10 题运行包文件清单 SHA-256 | `b119038c7fa00e8f4b45c52a14961c9ef152a88be1ba1ed7792b38c00e1e5fa3` |
| 当前源码打包清单 SHA-256 | `c4acd78f4f29c29f1b614a74672ba4da75d917b44e5bf1696b8f8e4195c53295` |

## 对齐范围

比较基于原生二进制和独立模拟服务的实际请求。Google CLI 使用 Gemini v1beta。DSH 保留自己的认证和传输，双端经本地网关转换为同一个 Chat Completions 请求格式后比较。协议外层、认证、连接及 HTTP 头不计入相等项。真实模型生成的回答会有差异，按题比较首轮，再在各自的会话内核对后续回放。

| 场景 | 实现与证据 |
| --- | --- |
| 主会话、模型切换 | [prompts.js](../src/prompts.js) 保持原生 XML 顺序及 `Nano Banana` 文案。Hydrogen、Neon、Argon、Carbon、Flash 的首轮与 `/plan`、`--mode plan` 对照见 [native-1530.mjs](../test/native-1530.mjs) |
| 工具与回放 | [wire-payload-diff.mjs](../test/wire-payload-diff.mjs) 对比 4 次完整请求、15 个工具、29 个结果、图片和唤醒消息。任务序号按会话步骤分配。不同模型间隔离思考内容，签名绑定原始回复，重复文本及冷恢复均有断言 |
| 异常 | 原生 `IMAGE_OTHER`、`IMAGE_RECITATION` 等策略错误与 `UNEXPECTED_TOOL_CALL`、长度限制、未知结束原因共享 4 次重试。未知结束原因重发原请求。普通空输出走独立恢复。失败尝试不会把截断的回答或工具调用带入下一次原始 Pi 请求 |
| 任务与工作流 | 迟到的 kill 返回原生成功文本，保持终态。后台预览保留末尾 1,000 个 UTF-8 字节，附截断行数。Python `agent().conversation_id` 只读，支持单次及多轮、失败后检查、超时取消和逐轮 Schema。脚本与同目录清单限普通文件、1 MiB。工作区和进程组清理由 [生命周期测试](../test/workflow-lifecycle.mjs) 与 [QA](../test/qa-verification-suite.mjs) 验证 |
| 子会话 | 对比 Research、Self、自定义子代理、图像子代理、三种模型档位和 Swarm。Worker 收到原生看板指令和 14 个工具，不会继承 `<subagents>`。协调者下一轮才增加 3 个看板工具 |
| 上下文压缩 | 原生压缩沿用会话模型与工具。Hydrogen、Argon 和 Flash 的摘要上限是 16,384，Neon 和 Carbon 为 32,768。默认阈值 512,000，按模型窗口和 DSH 预算限制。Web 回归覆盖两次手动压缩、恢复、自动压缩和过长末轮。DSH 校验摘要确实缩短、工具配对和上下文预算。模型输入只保留 AGY 的 `<CONTEXT_SUMMARY>` |
| 规则与 Skills | 目录规则按 frontmatter 激活，条件规则只发路径和描述。独立 `AGENTS.md` 与 `GEMINI.md` 保留原内容。全局声明支持主目录路径，工作区声明受根目录约束。已更新插件原有的 7 处内置资料 |

完整请求对照只替换临时目录、会话 UUID 和时间字段，保留 ID 的引用关系与后台任务序号。参数 JSON 按结构比较，数组有序。提供商的 `max_completion_tokens` 与 `max_tokens` 按相同数值比较，DSH 多出的 `store: false` 须确认为 false。测试单独检查原生动态值、协议字段缺失、工具结果、声明顺序及反例。

## 长会话探针

真实 CLI 在同一短工具回复下，模拟上游报告的输入 token 从 511,981 增至 511,982 时开始自动压缩。该值包含工具结果的计量差，五个模型均指向 512,000 的阈值。再用 510,000 与 520,000 两档分别对照两端，包含摘要请求和恢复后的首个请求。调整发生在 10 题运行包冻结后。独立检查实测任务的峰值和摘要调用数，避免把长会话结果归于题目得分。

## 隔离验收

最终源码在临时目录重新打包并解压，逐文件核对源码与内置资源。Web 试验直接安装解压的产物。以下计数来自独立测试入口，部分覆盖同一功能，不相加计算总数。

| 验证入口 | 结果 |
| --- | --- |
| `AGY_REQUIRE_NATIVE=1 npm test` | 单元、预设、QA 与 4 步回放通过。含 30 组原生对照和 8 组工作流或压缩测试，零跳过 |
| `npm run test:browser` | 切换、刷新、清单、问答、多选、双标签、取消、报错后排队和预设切换均通过 |
| `npm run test:live-web` | 解压后的包通过 9 次实际推理请求，两个独立会话 ID，随机标记正确回传 |
| `npm run test:smoke` | 文件编辑、命令结果及守护服务退出后 3 次 HTTP 访问通过 |
| `node eval/test-gemini-bridge.mjs` | 原生 transcript 和网关分别记录相同的 45,335 输入 tokens、1,981 输出 tokens |
| Compat 和 Progress 的 `node --test` | 9 组通过。兼容插件只更新了测试中已移除的工具查询接口 |
| `python3 eval/test_audit_paired.py` | 2 组反例和字段归一化测试通过 |

- [隔离入口](../test/isolated.mjs) 为各套件分配新的 HOME、DSH_HOME 和 XDG 目录，使用临时 Profile、空任务目录及回环端口。普通测试不访问日常 Web 会话。需要真实 CLI 时设置 `AGY_REQUIRE_NATIVE=1` 与 `AGY_BIN`。
- [Chromium 测试](../test/web-acceptance.mjs) 安装 AGY、Compat、Progress。点击切换、刷新、步骤清单、标题与用户气泡、原生多选及自由输入、双标签页回复、跳过、取消和请求失败后的排队追问、切回 Standard 均有断言。保留队列只消费一次，主动清空的消息不复活。
- [Web 预设测试](../test/verify-web-preset.mjs) 同时加载 Codex 和 Copilot Live，覆盖 Standard、Creator、PTC、Minimal、Codex、宿主工具以及新旧模型的签名隔离。兼容插件用真实 DSH 加载模拟 Exa 和 AgentTeams 工具，验证原生工具让位及 Schedule 和 Skills 合并。
- [在线测试](../test/copilot-web.mjs) 通过同仓库 `CopilotLiveAdapter` 和本地 4141 目录及推理端点运行，使用隔离测试身份。它在浏览器里提交随机答案，委派 Research 读取第二个随机值并由父会话复述，检查线程 ID、调用签名及每次流式结束。未读取日常 OAuth 登录。
- [Headless 实测](../test/e2e-hydrogen-smoke.mjs) 完成文件读写、命令验证、守护服务在 CLI 退出后三次响应及清理。[原生网关测试](../eval/test-gemini-bridge.mjs) 比较 PNG、实际工具操作与原生 transcript 的输入、输出 token。
- [真实任务报告](../eval/results/agy-1.5.30.md) 单列每个运行包、校验得分、执行耗时、重放和缓存，保留初次测量与后续复测。原始轨迹留在私有临时目录。

### 验收截图

两张截图来自测试身份下安装解压后的 npm 包。测试验证了用户标题、对话文本与实际下发的 Plan 指令分别显示正确。仓库不保存登录 URL 或真实对话。

[Plan 与实时清单](verification/agy-plan.png) · [DSH 原生问题输入区](verification/agy-question.png)

## 使用边界

1. 现有提供商仍负责自身的鉴权、流式恢复及思考签名。Copilot Live 继续采用其 CAPI 成对回放规则。纯 Pi Chat Completions 的 Gemini 工具轮按原生结果省略思考正文并保留签名。DSH 的内部适配接口在后续升级时需复测。
2. DSH 的访问策略、工作目录、持久化和压缩保留策略继续生效。显式配置 `AGY_CLI_AUTO_COMPACT_OVERRIDE` 时按活动模型容量计算，仍受宿主输出预算限制。终端专属主题、远程控制、ACP 和登录界面不属于预设。
3. 图片子代理验证的是提示词、模型与工具声明。未接入可用的 `generate_image` 后端时返回明确错误。没有验证实际图片生成。原生搜索和 DSH 或 Exa 的服务端结果不等价。Python 的 `call_tool` 是保留的 DSH 兼容入口，经 DSH 工具流水线执行。
4. 原生 `--json-schema` 需要 JSON 输出模式。Headless 设置 `AGY_JSON_SCHEMA` 时搭配 `--json`，从 `finish` 对应的 `tool_result.result` 读取 JSON。DSH 普通文本模式只输出助手正文，只有工具调用时可能为空。
5. 本轮没有发布、推送、合并主分支、安装到日常 Profile 或重启用户服务。老版本的逆向笔记、历史截图与 30 题报告仅作为历史记录保留。
