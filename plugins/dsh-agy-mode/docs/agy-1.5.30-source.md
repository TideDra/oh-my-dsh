# AGY 1.5.30 实现核对与回归

2026 年 12 月 15 日在 Linux x64、Node 26.13.1 和 DSH 0.2.3-alpha.4 上验证。起点为已合入的 `2f75d49`。开发包仍为 `1.0.1`，以 Git 提交及运行包清单区分各轮。

本轮对 Go 编译产物做了静态逆向，并直接解析可执行文件中内嵌的 Python 工作流代码。Google 未公开完整 Go 源码。下面的结论只覆盖能够从二进制定位、从原生请求观察或从 DSH 回归中验证的路径。每项证据可以单独复核。

- [可复现的静态检查与命令](../tools/agy1530/README.md)
- [函数、地址、编译器行号、调用点、字段及指令快照](analysis/agy-1.5.30-source.json)
- [1.5.31 独立差分](analysis/agy-1.5.31-delta.json)
- [前一轮原生请求和环境基线](agy-1.5.30.md)

## 构建身份与方法

参考包取自 [1.5.30 官方归档](https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.30-6546581994995712/linux-x64/cli_linux_x64.tar.gz)。归档 SHA-512 与前一轮记录一致。解压后 ELF 的 SHA-256 为 `54665b3dac7445b08a0c2807e6db12de03ff5872e3d3adb59f8a0a8b1ead9c78`。核验工具在解析前检查哈希。

| 版本 | Go 构建 | PC 表函数数 | 选取的不同函数名 | 解码指令数 |
| --- | --- | ---: | ---: | ---: |
| 1.5.26 | go1.28-20261102-RC01 | 232,007 | 7,711 | 1,021,199 |
| **1.5.30** | **go1.28-20261207-RC00** | **249,145** | **8,968** | **1,230,008** |
| 1.5.31 | go1.28-20261211-RC00 | 252,448 | 9,525 | 1,317,181 |

1. 常规 ELF 符号已剥离。`metadata.py` 从 `.go.module` 和 `.rela.dyn` 解出 PIE 的实际 Go 代码基址 `0x94ac080`，校验 `.lrodata` 中 `0x1e211f0` 处的 Go PC 表，并解析 `_func`、文件索引、PC 到行号的增量、类型名和结构体字段。
2. `decode.py` 按所列 OneHarness、Jetski 包筛选，排除名称含 `[` 的泛型实例。按函数名比较时会归一化跳转和 RIP 位移。编译器改版也会改变指纹，相同指纹也不能排除被引用的全局值发生变化。统计用于挑选人工复核路径。
3. `contracts.py` 对 387 个重点函数留存入口、末地址、声明位置和机器码摘要。逐项检查 300 条直接调用关系、59 个关键指令位置、44 个带类型的结构体字段，并根据重定位表恢复 `resolveModelOutput` 的 9 项间接跳转表。Go 1.23.7 的 `debug/gosym` 独立验证函数范围和原始字节，复核 59 处行号以及 328 个直接调用点。
4. `core.Tool` 接口的 4 个方法按名称取槽位，检查接口类型、具体类型及其哈希。15 个主工具均能关联到具体实现，另有 `finish`、`generate_image` 和 3 个看板工具。二进制中存在两个 `search_web` 实现。哪些实现可用取决于运行时路由。
5. 15 份主工具声明中，77 个可见属性含嵌套属性均有对应 Go 字段和类型。检查了 32 个显式 `required` 标记、15 个枚举或长度约束和 4 个由函数直接返回的工具描述。62 个属性描述可与原始标签逐字核对。运行时添加的字段、动态文案和顺序仍由双端请求测试确认。
6. 工作流宿主 `runPythonWorkflow` 在 `0xc17d987` 读取 Go 字符串描述符 `0x11529780`，指向 `0x8cf82f3` 的 27,945 字节 Python 程序。对其做 AST 分析，核对 11 个公开函数或异常类的种类及函数签名。仓库只存摘要、位置、接口和 DSH 适配实现。原生 Python 程序 SHA-256 为 `61e1e0cc1f26919f7750d7e96b851e794550e40dece96d42f4a2e3b7dba9f210`。

早期探针运行时，CLI 更新器曾替换临时可执行文件。之后从校验过的原始归档重建 1.5.30，隔离并固定各版本，在一次性 CLI 主目录里刷新更新检查时间，重跑受影响的探针。评测容器以只读方式挂载指定二进制。跨版本报告分别记录版本和文件哈希。

## 从入口追到请求

| 入口与证据 | 核对结果 | 适配代码 |
| --- | --- | --- |
| `convertinputs.go:568`、`agentexecutor.go:1078`，函数 157917、157832 | 构造执行环境、序列化器和 Agent。`coreExecution.run` 进入 `core.Run` 或 `core.Resume`，恢复已有状态后从 `Machine.Step` 继续 | [index.js](../src/index.js)、[session-state.js](../src/session-state.js) |
| `default.go:262`、`request.go:375`，函数 107264、217342 | 处理配置、对齐工具调用与返回、合并通知、生成模型请求。直接调用与接口动态分派分开记录 | [wire-bridge.js](../src/wire-bridge.js)、[prompts.js](../src/prompts.js) |
| `response.go:18`、`run_stream.go:297`、`run.go:260` | 区分候选结束原因、传输失败、空回复及工具解析失败。相邻异常共用输出重试计数 | [envelopes.js](../src/envelopes.js) |
| `machine_tool.go:329,392`、`toolbox.go:139–189` | 主调用先验证。能否并发还取决于 `MaxParallelTools` 和相邻调用。原生默认 shell 连续 14 次实测串行，DSH 同样串行运行命令 | [tool-validation.js](../src/tool-validation.js)、[task-manager.js](../src/task-manager.js) |
| `context_summary.go:306,482,537,647`、`step_formatters.go:217–365` | 选择摘要模型、处理无效输出、收集最近请求、工件、子代理和后台任务，恢复模型上下文 | [compaction-hook.js](../src/compaction-hook.js)、[checkpoint-snapshots.js](../src/checkpoint-snapshots.js) |

### 结束原因与重试

`core.Machine.state` 指向 `core.LoopState`。`OutputRetryCount` 在 `+0x38`，`GenerateRetry` 在 `+0x40`，`LastStopReason` 在 `+0x50`。`RunInput.APIRetry` 和 `RunInput.OutputRetry` 也占用不同字段。`finishModelOutput` 调用 `resolveModelOutput` 后在 `0xaeef354` 增加输出重试计数。`0xaefdc29` 处的减法和后续递减计算下次剩余额度。

| Gemini 分支 | 原生实测 |
| --- | --- |
| `STOP`、`MISSING_THOUGHT_SIGNATURE`、带有效文本的 `FINISH_REASON_UNSPECIFIED` | 正常结束 |
| `MAX_TOKENS`、`CONTINUATION` | 传入缩短回复的反馈。上游的错误详情保留在首行 |
| `SAFETY`、`ESCALATION`、`MODEL_ARMOR`、`PUP_LIMITED_DISABLED` 等 | 同一类策略反馈 |
| `MALFORMED_FUNCTION_CALL`、`UNEXPECTED_TOOL_CALL` | 使用格式修正反馈 |
| `LANGUAGE`、`TOO_MANY_TOOL_CALLS`、`MALFORMED_RESPONSE`、未知停止原因等 | 重发原请求，模型历史不增加失败候选内容 |

以上拒绝分支共用 4 次重试额度。收到工具调用增量之后再遇到 `length`，已拒绝候选的工具不得执行、不得写入历史。测试先发两次被截断的写文件请求，再发一次完整调用，两端只创建最后一个文件。

普通空回复走独立的 posthook。`machine_hooks.go:359` 在 `0xaef4ec9` 清零先前拒绝次数。实测连续发送长度超限、空 STOP、再次长度超限，两次反馈都剩 3 次。原生的 `MaxConsecutiveEmptyOutputRetries` 为正时才检查上限。在本地合成流中，连续返回空正文，到 957 个请求时触发了探针的 125 秒超时，未测得原生终点。DSH 沿用已有的 120 次空回复保护上限。这个数不能作为原生常量引用。

### 文件、命令与任务

- `read_file.go:206,321,541,697,863` 确定参数校验顺序、非普通文件和超大文件的处理、64 KiB 扫描块、指定行范围和 UTF‑8 边界。插件按块读取，单页最多 800 行或 46,080 字节。起始行越界时钳制到末行。缺少末尾换行时，只在展示到文件末尾后附加标记。
- `edit_file.go:376,463,539` 与 `text_encoding.go:44–113` 对应并行编辑、重叠检测、纯 CRLF 与混合换行、UTF‑8 BOM 和 UTF‑16 字节序。缺少嵌套 `Replacement` 的调用会在写入前失败。追加内容与原有末行分隔。已有工件写入保留当次 DSH 的权限和版本检查。
- `file_edit_helpers.go:185` 检查工件所属会话。原生 `.metadata.json` 及摘要的路径清单均有对照。摘要排除内部日志、临时目录和元数据文件。
- `run_command.go:346` 把等待时间限制到 500–10,000 ms。`manage_task.go:445–477` 识别本地与完整任务 ID，并校验索引和会话。取消回执和低优先级的实际完成消息分开发送。退出时等待普通任务进程组回收。显式守护服务保留原有行为。
- `schedule.go:49–95,185,248,312,360` 与 `schedule_args.go:38–86` 对应一次性定时条件、冲突、Cron、迭代次数和唤醒。非精确定时使用 FNV‑1a 64 位哈希与纳秒窗口。长超时分段实现，取消和退出会撤销待触发句柄。
- 图片压缩默认值通过 `CompressConfigFromProto` 引用的 `0x118ce740` 静态表复核。依次为 5,242,880 字节、最长边 2,000、JPEG 品质 85、转码门槛 131,072 字节。尺寸上限为 32,768 和一亿像素。

### 工作流、子代理与 Swarm

工作流支持顶层 `await`、末表达式和末尾 `return`、原生脚本行号、重复等待同一个 promise、未等待调用检测、`phase`、`trajectory`、`tokens_used` 和 `with_budget`。时间用尽时取消对应 DSH 子会话，重用会话时按本轮新增数据计算用量。

内嵌 Python 第 379–384、464–475 行先记录会话 ID，再处理失败，成功返回时才解包结果用量。脚本捕获失败后重试，失败轮不会占用脚本结果预算。DSH 与提供商仍记录该次调用。原生独立探针和两端非零用量对照均验证了这一区别。

`manage_swarm.go:763,1199,1317,1430,1813,1891` 对应 worker 命名、分组任务、终止与模型选择。组内共享一条 brief，每个 worker 收到自己的分片或同质副本序号。切换后检查实际模型、推理强度和会话前缀。只有协调者可改标题。终止创建 helper 的 worker 后，helper 仍可继续工作。DSH 保留共享工作区直到最后一个使用者退出。并发添加相同名称时只能创建一个成员。

### 上下文压缩

- `context_window.go:234` 的 Gemini API 分支读取 `512K`。`ContextWindow.MaxTokenLimit` 在 `0xcefcdae` 将 K 解释为 1,000。结合原生实测，五个已验证的大窗口路由默认采用 512,000，DSH 继续限制实际预算。覆盖参数按整数或带 K、M、% 的有理数解析，缩放后再向下取整。
- 默认配置中的 16,384 只是一个构造路径。实测 Hydrogen、Argon、Flash 为 16,384，Neon、Carbon 为 32,768。模型测试覆盖阈值上下两侧。
- `generateContextSummary` 在第 591 行检查工具调用以及去掉空白后的文本。空白或带工具的摘要在原请求上添加一次反馈，最多生成 5 次。非空正文保持原始内容，包括已有标签、外部说明、换行和达到输出上限时的部分正文。所有尝试都失败时，DSH 保留已有上下文，防止以空摘要替换原文。
- 最近用户请求保留原始换行。按字节分配可用空间，先满足短请求，剩余字节优先给较新的长请求，截断遵守 UTF‑8 字符边界。

## 兼容范围及已知边界

1. 传输、认证、模型接入、存储、会话和权限由 DSH 管理。原生走 Gemini v1beta，插件走 DSH Provider。两端线上比较以工具和消息转换后的请求为准。测试保留角色、任务索引、工具顺序、调用 ID 引用、签名存在性和输出预算等检查。
2. Google 请求构造器在特定无签名工具历史上填充自己的占位值。DSH 向 Copilot 或其他上游回放时保留真实签名，不伪造提供商状态。空回复保护、连续无效摘要的失败处理和工作流 `call_tool` 入口是明确保留的宿主差异。
3. 可读媒体、搜索结果和图像生成取决于后端。真实验证包含 PNG 读取、转码、文件操作、推理及浏览器问答。没有实际调用图像生成后端。视频、文档解码、非 UTF 系编码、完整的原生会话数据库和所有可选实验配置仍无法由这些用例覆盖。
4. 日常 Web、其他预设和用户本地 AGY 安装不参与隔离测试。测试不修改全局模型选择器。开发提交没有推送或发布。

## 独立的 1.5.31 观察

[官方 1.5.31 存档](https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.31-6688508300099584/linux-x64/cli_linux_x64.tar.gz) 的 SHA-512 为 `b9ac5518d117a83a2e785a9d8e82f923a3b90fc2babf412fce90d374d82627a1b40e3b54896420e70b2cb2ecbdd92ba83f14b1400ca543d377da1ade3437bb9b`。两版在同一个模拟任务上分别捕获 7 和 11 个 Gemini 请求。15 个主工具名称、顺序及参数 Schema 保持一致，`swarm` 描述和系统中的 `antigravity-guide` 条目改变。8 个内置资料路径发生变化，已排除生成的校验和与清单。

1.5.31 的 `modelTargetNames` 和 `numberedCopyNames` 处理分组目标。实际给同组两个 worker 先按组名切换，再以 `all` 切换，两者都从 Hydrogen XHigh 转到 Flash Medium，再转到 Argon High。1.5.30 对这两个名称都返回找不到成员。1.5.31 还新增 `splitCompleteUTF8Bytes`、`buildResultWithCwd` 和 `subagentForkBoundaryStepIndex`。这些变化保留在版本差分中。本轮主测试与交付仍以 1.5.30 为准。

## 验收入口与结果

[逐题评测及脱敏请求审计](../eval/results/agy-1.5.30-source.md)使用重新采样的原生基线和两次独立冻结的 DSH 运行包。三组均为 9/10，同一项预测结果断言未通过。第二轮 DSH 与原生在共同通过的九题上耗时比几何平均为 1.0424。完整数据及基线差异见该报告。

最后影响运行行为的修订为 `2bba0a9`。重跑时使用 `AGY_REQUIRE_NATIVE=1`，所有测试在独立仓库、临时 HOME、DSH_HOME 和 XDG 目录中完成。Web 使用临时 Profile、浏览器上下文和独立端口。每项结果按自己的测试入口计数。

| 验收入口 | 结果 |
| --- | --- |
| `npm test` 的 7 个 Node 测试组 | 82/82 通过，0 跳过，分别为 30、8、20、6、7、9、2 项 |
| 同一入口的独立检查 | 单元、Web 预设隔离、生命周期、工具与消息对照全部通过，含 15 个主工具、29 条结果和 4 步完整请求 |
| `npm run test:pty` | 3/3 通过，断网 Docker、真实 PTY、串行调度、取消和低优先级完成消息 |
| Compat / Progress | 9/9 通过，使用独立挂载的兼容插件 |
| `test_contracts.py` | 6/6 通过，含错误构建、错误分支、字段偏移、调用目标和参数篡改的反例 |
| `eval/test_audit_paired.py` | 6/6 通过，含双端比较归一化和混合停止额度反例 |
| `npm run test:live-web` | 解包后的插件通过真实 Copilot Live 适配器与本地模型服务的 10 次请求，含 2 个会话、Plan、原生问答、子代理回传、取消与排队 |
| `npm run test:smoke` | 实际文件读写、命令验证和守护服务在 CLI 退出后连续 3 次响应均通过 |
| `node eval/test-gemini-bridge.mjs` | 原生 CLI 与网关均记录 45,191 输入 tokens、2,073 输出 tokens |

处理过一项与时间有关的测试失败。`@every 1s` 按整秒计算下次触发时间，第一次通知可能早到并合并在最后一个工具结果中。通过 8 个起始时刻的双端测试复现后，分别用两秒周期和阻塞到首次通知后的工具步骤，固定晚到与早到的条件。两条路径分别比对完整请求、事件顺序与去重。两个 Cron 场景和空 STOP 场景又连续通过三轮。

在插件目录运行 `node tools/agy1530/explorer.mjs /tmp/agy-implementation-map.html` 可以生成自包含的离线索引。选择工具可查看方法入口、Go 字段和约束，选择函数可追踪调用关系、源位置和机器码摘要。
