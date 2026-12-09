# Google Antigravity (`agy 1.5.9` CLI & `google-antigravity` SDK) 逆向工程与 Wire-Level 协议全量规格书

> **撰写角色**：`agy-spec-writer`（Task `t1` — `reverse-engineer-agy`）  
> **目标基准版本**：Google Antigravity CLI **`agy 1.5.9`**（Linux x86_64 原生二进制，内部引擎 `google3/third_party/jetski` / `cortex`），同时对照参评历史版 `1.4.6` 及 Python SDK `google-antigravity` `0.1.9` / `0.1.23`  
> **隔离工作目录**：所有逆向二进制、静态解包资源、动态探针工作区及 MITM 抓包产物均严格收纳于 [`./.re-artifacts/`](../.re-artifacts/)  
> **下游工程用途**：为 Task `t3`（`harness-engineer` 开发 `@local/dsh-agy-mode`）与 Task `t4`（`qa-auditor` 执行 Wire-Level 对账审计）提供 **100% 零私货、逐字节可核验** 的权威规格契约。

---

## 目录

1. [逆向与抓包产物全景索引（`.re-artifacts/`）](#1-逆向与抓包产物全景索引re-artifacts)
2. [安装器解析、二进制技术栈与 `agy` CLI vs Python SDK 同源演进对比](#2-安装器解析二进制技术栈与-agy-cli-vs-python-sdk-同源演进对比)
3. [MITM Wire-Capture 抓包网关与 Gemini v1beta 通信协议契约](#3-mitm-wire-capture-抓包网关与-gemini-v1beta-通信协议契约)
4. [全量 System Prompt（`systemInstruction`）与用户/系统动态信封规范](#4-全量-system-promptsysteminstruction与用户系统动态信封规范)
5. [`agy 1.5.9` 全量 14 个工具 Schema（+ 结构化输出 `finish`）精确清点](#5-agy-159-全量-14-个工具-schema-结构化输出-finish精确清点)
6. [全量工具执行语义、`functionResponse` 逐字节契约、报错文案与输出截断算法](#6-全量工具执行语义functionresponse-逐字节契约报错文案与输出截断算法)
7. [规则系统（`GEMINI.md` / `AGENTS.md`）、Skills 渐进式披露与发现优先级](#7-规则系统geminimd--agentsmdskills-渐进式披露与发现优先级)
8. [内部状态机、上下文压缩（Compaction / Checkpointer）、子智能体与 `ThinkingConfig`](#8-内部状态机上下文压缩compaction--checkpointer子智能体与-thinkingconfig)
9. [`@local/dsh-agy-mode` 零私货 1:1 复刻验收核对清单（供 `t3` / `t4`）](#9-localdsh-agy-mode-零私货-11-复刻验收核对清单供-t3--t4)

---

## 1. 逆向与抓包产物全景索引（`.re-artifacts/`）

本轮静态解包与真机动态 MITM 抓包产出的全部一手指证均已落盘保存，开发与审计可直接按路径逐字节读取引用（切勿手抄改写提示词或 JSON Schema）：

| 类别 | 路径 | 说明 |
| :--- | :--- | :--- |
| **官方安装器与 CLI 二进制** | [`.re-artifacts/agy-cli/install.sh`](../.re-artifacts/agy-cli/install.sh)<br>[`.re-artifacts/agy-cli/linux_amd64.json`](../.re-artifacts/agy-cli/linux_amd64.json)<br>[`.re-artifacts/agy-cli/agy`](../.re-artifacts/agy-cli/agy) | 官方安装脚本、`1.5.9` 平台发布清单（含 GCS 下载源与 SHA-512）及 265.7 MB Linux x86_64 原生二进制 |
| **Python SDK Wheel 解包** | [`.re-artifacts/sdk/0.1.9/`](../.re-artifacts/sdk/0.1.9/)<br>[`.re-artifacts/sdk/0.1.23/`](../.re-artifacts/sdk/0.1.23/) | Harbor lockfile 锁定的 `0.1.9` 与最新 `0.1.23` wheel 源码及捆绑的 `google/antigravity/bin/localharness`（130.0 MB / 134.8 MB） |
| **原版逐字节提示词（6 份）** | [`.re-artifacts/extracted/prompts/agy_1.5.9_main_system_instruction.txt`](../.re-artifacts/extracted/prompts/agy_1.5.9_main_system_instruction.txt)<br>[`.re-artifacts/extracted/prompts/agy_1.5.9_with_rules_and_skills_system_instruction.txt`](../.re-artifacts/extracted/prompts/agy_1.5.9_with_rules_and_skills_system_instruction.txt)<br>[`.re-artifacts/extracted/prompts/agy_1.5.9_research_subagent_system_instruction.txt`](../.re-artifacts/extracted/prompts/agy_1.5.9_research_subagent_system_instruction.txt)<br>[`.re-artifacts/extracted/prompts/agy_1.5.9_compaction_summarizer_prompt.txt`](../.re-artifacts/extracted/prompts/agy_1.5.9_compaction_summarizer_prompt.txt)<br>[`.re-artifacts/extracted/prompts/agy_1.5.9_context_summary_injected_example.txt`](../.re-artifacts/extracted/prompts/agy_1.5.9_context_summary_injected_example.txt)<br>[`.re-artifacts/extracted/prompts/agy_1.5.9_plan_mode_user_envelope.txt`](../.re-artifacts/extracted/prompts/agy_1.5.9_plan_mode_user_envelope.txt) | 从真机 Wire 请求无损提取的主 Agent 系统提示词（基础版 & 含 Rules/自定义 Skill 版）、`research` 子智能体系统提示词、`/compact` 压缩摘要提示词、压缩后 `<CONTEXT_SUMMARY>` 注入样本、`/plan` 用户信封展开样本 |
| **原版工具 JSON Schema（5 份）** | [`.re-artifacts/extracted/schemas/agy_1.5.9_main_14_tools.json`](../.re-artifacts/extracted/schemas/agy_1.5.9_main_14_tools.json)<br>[`.re-artifacts/extracted/schemas/agy_1.5.9_research_subagent_tools.json`](../.re-artifacts/extracted/schemas/agy_1.5.9_research_subagent_tools.json)<br>[`.re-artifacts/extracted/schemas/agy_1.5.9_finish_tool_example.json`](../.re-artifacts/extracted/schemas/agy_1.5.9_finish_tool_example.json)<br>[`.re-artifacts/extracted/schemas/sdk_0.1.23_all_22_tools.json`](../.re-artifacts/extracted/schemas/sdk_0.1.23_all_22_tools.json)<br>[`.re-artifacts/extracted/schemas/sdk_0.1.9_default_18_tools.json`](../.re-artifacts/extracted/schemas/sdk_0.1.9_default_18_tools.json) | `agy 1.5.9` 主会话 14 工具精确 `functionDeclarations`、`research` 子智能体 6 工具、`--json-schema` 注入的 `finish` 工具，以及 SDK `0.1.23`（22 工具）/ `0.1.9`（18 工具）对照 Schema |
| **内嵌 Go `embed.FS` 模板与实验配置** | [`.re-artifacts/extracted/static_agy_1.5.9/go_embed/fs_220/`](../.re-artifacts/extracted/static_agy_1.5.9/go_embed/fs_220/)<br>[`.re-artifacts/extracted/agy_1.5.9_builtinfixtures_experiments.json`](../.re-artifacts/extracted/agy_1.5.9_builtinfixtures_experiments.json)<br>[`.re-artifacts/extracted/jetski-source-paths.txt`](../.re-artifacts/extracted/jetski-source-paths.txt) | 二进制静态解包的 `google3/third_party/jetski/prompt/template_provider/templates/**/*.tmpl` 原版 Go 模板、内置实验参数总表（如 `tool-output-max-bytes: 10240`、`rules-token-budget: 20000`、Checkpointer 策略）与 2,424 条内部 Go 源码模块路径 |
| **内置自定义文档与 Skills** | [`.re-artifacts/mitm/home/.gemini/antigravity-cli/builtin/`](../.re-artifacts/mitm/home/.gemini/antigravity-cli/builtin/) | `agy` 首次启动释放到 `~/.gemini/antigravity-cli/builtin/` 的官方内置 Skills（`agy-customizations`, `antigravity_guide`, `run-workflow`, `native_swarm`, `swarm_monitor` 等）及配套规则/配置手册 |
| **MITM 抓包代理与 61 份真机抓包** | [`.re-artifacts/mitm/mitm-capture-proxy.mjs`](../.re-artifacts/mitm/mitm-capture-proxy.mjs)<br>[`.re-artifacts/mitm/captures/`](../.re-artifacts/mitm/captures/)<br>[`.re-artifacts/extracted/wire_samples/agy_1.5.9_golden_wire_payloads.json`](../.re-artifacts/extracted/wire_samples/agy_1.5.9_golden_wire_payloads.json) | 覆盖 `p01`–`p21` 共 21 类探针场景的 61 个完整 HTTP 请求/SSE 响应原始 JSON 记录及 8 个代表性黄金 Wire 载荷 |

---

## 2. 安装器解析、二进制技术栈与 `agy` CLI vs Python SDK 同源演进对比

### 2.1 官方安装脚本与发布物结构

`https://antigravity.google/cli/install.sh` 的完整拉取链路如下：
1. **平台探测**：识别 `darwin` / `linux` / `android`（Termux Bionic）与 `amd64` / `arm64`，Linux 下检测 `/lib/libc.musl-*` 区分 `linux_amd64` 与 `linux_amd64_musl`。
2. **清单拉取**：请求 `https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests/linux_amd64.json`，当前最新返回：
   - `version`: `"1.5.9"`
   - `url`: `"https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.9-4515810895593472/linux-x64/cli_linux_x64.tar.gz"`
   - `sha512`: `"d01eb13ba7750eed18907f1ae8860864371e0ad9064415e8d033d22b4bd7b9b4e4c7f962058520b452d67db1c33163d9a889d55a7dffa159596ec6cd91a87b79"`
3. **校验与自配置**：验证 `sha512sum` 后从归档解压单文件 `antigravity` 写入 `~/.local/bin/agy`（或 `--dir` 指定目录），随后调用 `agy install` 初始化环境。

### 2.2 `agy 1.5.9` 二进制技术栈剖析

静态符号表、`go:embed` 清单、C++ `filetoc` 段与 HTTP `User-Agent` 联合证实了 `agy` 的内部架构：
- **主体语言与编译器**：Google 内部 Blaze/Google3 构建的 **Go 原生单文件可执行程序**（`go1.28-20261102-RC00 cl/1012564305 +298f53e483 X:fieldtrack,boringcrypto,simd,nogolistexportnewformat`），动态链接标准 `glibc`（`ELF 64-bit LSB pie executable, x86-64`，体积 `265,700,040` 字节），混编少量 C++/BoringCrypto 静态库（含 `cpp_filetoc` 时区数据与内置 Python 运行时支持 `run_workflow`）。
- **核心模块分层**（源自 `google3/third_party/jetski/` 共 2,424 个源码编译单元）：
  - `jetski/cli/*`：终端 TUI、Headless 打印模式（`cli/printmode`）、ACP 协议服务端（`cli/acp`）、插件管理（`cli/plugins`）、自动更新器（`cli/updater`）与 Swarm 看板（`cli/swarm`）。
  - `jetski/cortex/*`：跨产品共享的 **Agent 核心引擎**，包含 `cortex/core/systemprompt`、`cortex/core/tools/*`、`cortex/core/native_swarm`、`cortex/customizations`（Rules/Skills/Plugins/Hooks 发现器）、`cortex/handlers/ephemeral`、`cortex/policyguardian`（命令安全审查与 `exebox` 沙箱代理）以及 `cortex/chatconverters`（内部 Step Protobuf -> LLM Wire 消息转换器）。
  - **LLM SDK 层**：原生使用 **`google-genai-sdk/1.77.0` (Go)**，走 Gemini `v1beta` REST/SSE 接口。

### 2.3 `antigravity-cli` (`agy`) vs `google-antigravity` Python SDK 同源性与差异边界

结合 FrontierHarness v1.1 榜单核查（详见 [`docs/benchmark-and-dsh-mapping.md`](benchmark-and-dsh-mapping.md#L34-L52)）与两端抓包（`p01`–`p21` vs `p10_sdk_0_1_23` / `p17_sdk_0_1_9`），二者的精确关系如下：

| 维度 | **`agy 1.5.9` CLI（本项目 1:1 复刻唯一基准）** | `google-antigravity` Python SDK (`0.1.9` / `0.1.23`) |
| :--- | :--- | :--- |
| **榜单参评状态** | **FrontierHarness v1.1 正式参评对象**（榜单版 `1.4.6`，当前官方最新 `1.5.9`） | **未参评**（仅存在于 Harbor `antigravity_sdk.py` 适配器代码中） |
| **内核架构** | 单体 Go 二进制（`cli` + `cortex`） | Python Pydantic V2 声明式外壳，子进程拉起内置静态编译 Go 二进制 `google/antigravity/bin/localharness`（共享旧分支 `cortex`） |
| **工具集代际差异（极其关键！）** | **精简收敛的现代 14 工具集**：<br>1. 文件读写编辑统一为 **`read_file`**, **`write_file`**, **`edit_file`**；<br>2. **彻底移除了独立的 `list_dir` / `find_by_name` / `grep_search` / `multi_replace_file_content` / `read_url_content`**，目录枚举与全文搜索统一走 `run_command`（`rg`/`find`/`ls`）；<br>3. 后台任务查询/输入/终止统一收敛为单一 **`manage_task(Action)`**（取代早期独立 `command_status` / `send_command_input`）；<br>4. Skills 直接在 `<skills>` 系统提示词列出路径由 `read_file` 按需读取，无 `list_skills` / `lookup_skill` 工具；<br>5. 原生暴露 **`swarm`** 与 **`run_workflow`**。 | `0.1.9` 暴露旧版 **18 工具**（`view_file`, `write_to_file`, `replace_file_content`, `multi_replace_file_content`, `list_dir`, `find_by_name`, `grep_search`, `read_url_content`, `generate_image` 等，且 `generationConfig` 带旧式 `stopSequences: ["<\|user\|>", ...]` 与 `maxOutputTokens: 16384`）；<br>`0.1.23` 全开为 **22 工具**（默认 18 工具，新增 `list_skills`/`lookup_skill`/`lookup_skills`/`get_skill_resources` 与 `run_workflow`，移除 `multi_replace_file_content`），且 `RunCommandConfig.enable_daemons` 默认关闭。 |
| **`GEMINI_API_KEY` 能力** | `1.5.8+` 原生内置 `gemini-4-hydrogen-{low,medium,high,xhigh}`、`maxOutputTokens: 65536`、Headless `IsDaemon: true` 进程跨退出存活及跨轮 `thoughtSignature` 保持 | `0.1.23` `maxOutputTokens: 65535`，默认无 `IsDaemon` 参数，且无 CLI `<slash_commands>` / `swarm` 体系 |

> **核心复刻红线**：`@local/dsh-agy-mode` 必须 **100% 对标 `agy 1.5.9` CLI 的 14 工具契约与系统提示词**，严禁混入旧版 SDK 已淘汰的 `view_file`、`replace_file_content`、`multi_replace_file_content`、`grep_search`、`find_by_name`、`list_dir` 或独立 `command_status` / `send_command_input` 工具！

### 2.4 CLI Flags、环境变量、配置文件与本地状态目录树

1. **核心 CLI Flags（`agy --help`）**：
   - 运行与交互：`-p` / `--print` / `--prompt`（非交互单次执行，默认 `--print-timeout 0s` 无超时限制）、`-i` / `--prompt-interactive`、`-c` / `--continue`、`--conversation <id>`、`--input-format text|stream-json`、`--output-format text|json|stream-json`、`--json-schema <json|path>`。
   - 模型与推理：`--model <slug>`（如 `gemini-4-hydrogen` 或带档位后缀 `gemini-4-hydrogen-xhigh`）、`--effort low|medium|high|xhigh|max`。
   - 权限、沙箱与工作区：`--dangerously-skip-permissions`（自动批准全部工具调用）、`--mode accept-edits|auto|plan`（`1.5.7+` 默认 `auto`）、`--sandbox`、`--add-dir <dir>`（可重复追加工作区目录）、`--settings <json|path>`（单会话临时覆盖配置，不落盘）、`--disable-slash-commands`。
   - 子命令：`models`、`agent`/`agents`、`mcp`、`plugin`/`plugins`、`acp`、`remote-control`、`changelog`、`install`、`update`。

2. **关键环境变量**：
   - `GEMINI_API_KEY`：Gemini API 认证密钥（配合 `settings.json` 中 `"modelProvider": "gemini"`）。
   - `GOOGLE_GEMINI_BASE_URL`：自定义 Gemini HTTP 基地址（注意：`google-genai-sdk` Go 客户端会取 `scheme://host:port` 并固定拼接 `/v1beta/models/{model}:streamGenerateContent?alt=sse`）。
   - 其他内部环境开关：`AGY_ADC_AUTH`（GCP ADC 认证）、`AGY_LLM_GATEWAY_MODELS`（企业网关模型白名单）、`AGY_CLI_FORCE_OSC8`（强制终端超链接）。

3. **配置文件 `~/.gemini/antigravity-cli/settings.json`**（无 BOM 或带 UTF-8 BOM 均兼容）：
   ```json
   {
     "modelProvider": "gemini",
     "allowNonWorkspaceAccess": true,
     "agentMode": "auto",
     "experimental": {
       "skills": true
     },
     "customModelsConfig": {
       "customModels": {}
     }
   }
   ```

4. **应用数据目录（`<appDataDir>` = `~/.gemini/antigravity-cli`）运行时结构**：
   - `builtin/`：内置 `skills/` 与 `plugins/swarm/`。
   - `conversations/<conversation-id>.db`：SQLite 轨迹状态库（含 `trajectory_meta`、`steps`、`gen_metadata`、`executor_metadata`、`parent_references`、`trajectory_metadata_blob` 等表，存储 Protobuf 序列化的 Cortex Step）。
   - `brain/<conversation-id>/`：当前会话的 **Artifact Directory**，其中：
     - `<plan>.md` / `walkthrough.md` / `scratch/*`：模型主动创建的 Artifact 与临时脚本目录；
     - `.system_generated/logs/transcript.jsonl`（紧凑日志，单步字段超 `4096B` / 工具参数超 `2048B` 时截断并标记 `truncated_fields`）与 `transcript_full.jsonl`（无损全量日志）；
     - `.system_generated/steps/<step_index>/output.txt`：超长工具输出（`> 10,240 bytes`）的完整落盘文件；
     - `.system_generated/tasks/task-<N>.log`：后台 `run_command` / `schedule` 任务的实时输出日志。

---

## 3. MITM Wire-Capture 抓包网关与 Gemini v1beta 通信协议契约

### 3.1 本地抓包桥接架构与 21 组动态探针覆盖矩阵

利用 `GOOGLE_GEMINI_BASE_URL=http://127.0.0.1:14142` + `GEMINI_API_KEY=sk-1234`，我们编写了 [`.re-artifacts/mitm/mitm-capture-proxy.mjs`](../.re-artifacts/mitm/mitm-capture-proxy.mjs) 包装双向无损协议桥接网关 [`eval/gemini-bridge-proxy.mjs`](../eval/gemini-bridge-proxy.mjs)，将 `agy 1.5.9` 发出的每一个原始 HTTP 请求落盘至 `.re-artifacts/mitm/captures/<probe>/req_XXXX.json` 并实时桥接至本地 `http://127.0.0.1:4141/v1` 的 `gemini-4-hydrogen` 完成多轮真机闭环：

| 探针编号 | 抓包目录 | 覆盖验证的核心内部机制 |
| :--- | :--- | :--- |
| `p01_smoke` | `captures/p01_smoke/` | 首轮 `<USER_REQUEST>` / `<ADDITIONAL_METADATA>` / `<USER_SETTINGS_CHANGE>`、基础 `read_file` 与 `HIGH` 思考档位 |
| `p02_file_ops` | `captures/p02_file_ops/` | `read_file` 800 行与 46,080 字节双上限分页、`StartLine`/`EndLine`、不存在报错；`write_file` 防覆盖报错、自动建子目录、`Append: true`；`edit_file` 未命中报错与**多处匹配全量替换** |
| `p03` & `p07_docker_cmd_tasks` | `captures/p03_*`, `p07_*` | `run_command` 非零退出码、400KB 超长输出 10,240B 头尾截断落盘、`WaitMsBeforeAsync=500` 转后台交互进程、`manage_task` (`list` -> `send_input` -> `status` -> `kill`) 全生命周期 |
| `p04_rules_skills_image` | `captures/p04_*` | 根目录 `AGENTS.md` + `GEMINI.md` 注入、`.agents/skills/` 自定义 Skill 发现与 `SKILL.md` 读取、`read_file` 读取 PNG 图片返回 `inlineData` |
| `p06_subagent_wakeup` | `captures/p06_*` | `invoke_subagent(TypeName="research")` 独立会话启动、6 工具只读沙箱、`send_message` 回传父会话及 `<SYSTEM_MESSAGE>` 异步唤醒 |
| `p08_subdir_rules_and_xhigh` | `captures/p08_*` | `/plan` 斜杠命令 `<PLAN>` 模板展开、`--effort xhigh` -> `thinkingLevel: "XHIGH"`、`--json-schema` 注入第 15 工具 `finish` 及 `ArtifactMetadata` 写入 |
| `p09`, `p11`, `p12_slash_compact` | `captures/p09_*`, `p11_*`, `p12_*` | 多轮大文件读取与 `/compact` 触发的双阶段 Checkpointer 压缩请求（`maxOutputTokens: 16384` 无工具 `<summary>` 生成 -> `<CONTEXT_SUMMARY>` 历史替换） |
| `p13_async_wakeup_and_schedule` | `captures/p13_*` | 后台 `run_command` 完成自动唤醒通知 + `schedule(DurationSeconds)` 一次性定时器触发通知 |
| `p10` & `p17_sdk_*` | `captures/p10_*`, `p17_*` | `google-antigravity` SDK `0.1.9`（18 工具）与 `0.1.23`（默认 18 / 全开 22 工具）Wire 对照抓包 |
| `p16_gemini-*` | `captures/p16_*` | `gemini-4-carbon` 与 `gemini-3.8-flash` 模型路由及 `generationConfig` 对照 |
| `p18`, `p19`, `p20`, `p21` | `captures/p18_*`–`p21_*` | `define_subagent`、`manage_subagents`(`list`/`kill_all`)、`image-generator` 子智能体、`swarm`(`status`/`models`)、`ask_question`、`run_workflow`、空文件/目录/相对路径/参数冲突报错，以及 **`IsDaemon: true` vs `IsDaemon: false` 进程存活与唤醒差异** |

### 3.2 原始 HTTP 请求头与顶层 JSON Wire 结构

`agy 1.5.9` 对每次模型推理统一发起如下请求：
- **Method & Path**：`POST /v1beta/models/{model_base_name}:streamGenerateContent?alt=sse`（注意：即使 `--model gemini-4-hydrogen-xhigh`，URL 中的模型名也会被剥离档位后缀还原为 `gemini-4-hydrogen`，档位写入 `thinkingConfig.thinkingLevel`！）。
- **HTTP Headers**：
  ```http
  Content-Type: application/json
  X-Goog-Api-Key: <GEMINI_API_KEY>
  User-Agent: google-genai-sdk/1.77.0 gl-go/go1.28-20261102-RC00 cl/1012564305 +298f53e483 X:fieldtrack,boringcrypto,simd,nogolistexportnewformat
  X-Goog-Api-Client: google-genai-sdk/1.77.0 gl-go/go1.28-20261102-RC00 cl/1012564305 +298f53e483 X:fieldtrack,boringcrypto,simd,nogolistexportnewformat
  Accept-Encoding: gzip
  ```
- **Request JSON 顶层 4 字段**（普通推理轮次不发 `toolConfig`、不发 `temperature`/`topP`/`topK`/`stopSequences`）：
  ```json
  {
    "systemInstruction": {
      "parts": [{ "text": "<identity>\nYou are Antigravity..." }]
    },
    "contents": [
      { "role": "user", "parts": [{ "text": "<USER_REQUEST>\n...\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\n...\n</ADDITIONAL_METADATA>..." }] },
      { "role": "model", "parts": [
          { "text": "...", "thought": true },
          { "functionCall": { "id": "call_...", "name": "read_file", "args": { "Path": "/abs/path" } }, "thoughtSignature": "<base64>" }
        ]
      },
      { "role": "model", "parts": [
          { "functionResponse": { "id": "call_...", "name": "read_file", "response": { "output": "..." } } }
        ]
      }
    ],
    "tools": [
      { "functionDeclarations": [ /* 14 tools using parametersJsonSchema */ ] }
    ],
    "generationConfig": {
      "maxOutputTokens": 65536,
      "thinkingConfig": {
        "includeThoughts": true,
        "thinkingLevel": "XHIGH"
      }
    }
  }
  ```

### 3.3 三大关键底层 Wire 协议特性

1. **`functionResponse` 消息的外层 `role` 为 `"model"`**：在 `agy 1.5.9` 的 `cortex/chatconverters` 中，模型发起 `functionCall` 的 `Content` 与紧随其后承载并行 `functionResponse` 数组的 `Content` **外层 `role` 均为 `"model"`**（仅人类输入、`<SYSTEM_MESSAGE>` 唤醒通知、压缩提示与 `<CONTEXT_SUMMARY>` 的 `role` 为 `"user"`）。在 DSH 复刻中（目标端点为 OpenAI `/v1/chat/completions`），`pi-ai` 会标准地将工具结果序列化为 `role: "tool"` 消息，与 `gemini-bridge-proxy.mjs` 转发给 `localhost:4141/v1` 的载荷 **100% 同构**。
2. **思维链（`thought: true`）与加密签名（`thoughtSignature`）完整跨轮回传**：`agy 1.5.9` 将上一轮模型返回的所有 `{ "text": "...", "thought": true }` 部分以及附着在 `functionCall` / `text` Part 上的 `thoughtSignature` 原封不动保留在历史 `contents[]` 中回传（对应 DSH OpenAI 协议下的 `assistant.reasoning_text` + `assistant.reasoning_opaque`，严禁在未触发 Compaction 前丢弃历史思维链）。
3. **多模态工具返回（`functionResponse.parts[].inlineData`）**：当 `read_file` 读取图像等二进制媒体时，`functionResponse` 同时携带 `response: {"output": "Created At: ...\nCompleted At: ...\nShowing binary file of type image/png"}` 与同级 `parts: [{"inlineData": {"mimeType": "image/png", "data": "<base64>"}}]`。在 OpenAI `/v1/chat/completions`（`localhost:4141/v1`）上，必须把图片上提为紧跟 `role: "tool"` 之后的 `role: "user"` `image_url` 内容块（DSH `pi-ai` 在工具返回 `{type: "image"}` 时会自动完成这一完全一致的上提转换！）。

---

## 4. 全量 System Prompt（`systemInstruction`）与用户/系统动态信封规范

### 4.1 主 Agent `systemInstruction` 精确组装结构（零私货逐字节基准）

原版逐字节全文已保存于：
- 无工作区规则版：[`.re-artifacts/extracted/prompts/agy_1.5.9_main_system_instruction.txt`](../.re-artifacts/extracted/prompts/agy_1.5.9_main_system_instruction.txt)（200 行）
- 含工作区规则与自定义 Skill 版：[`.re-artifacts/extracted/prompts/agy_1.5.9_with_rules_and_skills_system_instruction.txt`](../.re-artifacts/extracted/prompts/agy_1.5.9_with_rules_and_skills_system_instruction.txt)（215 行）

对照解包出的 Go 原生模板（[`.re-artifacts/extracted/static_agy_1.5.9/go_embed/fs_220/google3/third_party/jetski/prompt/template_provider/templates/system_prompts/`](../.re-artifacts/extracted/static_agy_1.5.9/go_embed/fs_220/google3/third_party/jetski/prompt/template_provider/templates/system_prompts/)），`agy 1.5.9`（实验开关 `generic-system-prompt = true` 默认开启，且 CLI `-p` 模式 `.IsAutonomous = false`）的 `systemInstruction` 由以下 **10 个固定顺序顶层 XML 块**（存在规则文件时在第 9 与第 10 块之间插入 `<user_rules>`，共 11 块）以换行拼接而成，**块间无多余空行**：

1. **`<identity>...</identity>`**（静态）：
   ```xml
   <identity>
   You are Antigravity, a powerful agentic AI assistant designed by the Google Deepmind team.
   You are working with a USER to solve their task.
   The USER will send you requests, which you must always prioritize addressing. User requests are enclosed within <USER_REQUEST> tags.
   </identity>
   ```
2. **`<artifacts>...</artifacts>`**（静态模板，注意其中 `<appDataDir>/brain/<conversation-id>` 为字面占位符字符串，**不被替换**为具体路径！具体路径仅在末尾 `<user_information>` 给出）：定义 Artifact 何时使用、GitHub Alerts、受支持的 6 类 Mermaid 图、`file:///abs/path#L123-L145` 链接格式、`carousel` 轮播语法以及 `<appDataDir>/brain/<conversation-id>/scratch/` 临时脚本规范。
3. **`<conversation_transcript>...</conversation_transcript>`**（静态）：说明 `<appDataDir>/brain/<conversation-id>/.system_generated/logs/transcript.jsonl` 与 `transcript_full.jsonl` 的 JSONL 字段格式及 `truncated_fields` 按行回查规则。
4. **`<guidelines>...</guidelines>`**（静态，2 条铁律）：严禁绕过权限/沙箱/网络边界或修改测试/宿主基础设施；严禁使用任何脚本/工具破解或绕过 CAPTCHA / 反爬验证。
5. **`<communication_style>...</communication_style>`**（静态，4 条）：简洁回复、GitHub 风格 Markdown、意图不明先澄清、所有引用文件必须生成 `[basename](file:///abs/path#L10-L20)` 链接。
6. **`<slash_commands>...</slash_commands>`**（静态）：列出可向用户推荐的 7 个 UI 斜杠命令（`/goal`, `/compact`, `/schedule`, `/browser`, `/plan`, `/grill-me`, `/learn`）。
7. **`<messaging>...</messaging>`**（静态）：声明自动接收消息与 **Reactive Wakeup (No Polling Needed)**（启动异步工作后无需循环轮询，可继续其他工作或直接不调工具结束当前回合等待系统唤醒）。
8. **`<subagents>...</subagents>`**（动态列出可用子智能体）：说明 `invoke_subagent` / `define_subagent` / `send_message` 用法（严禁用 `send_message` 对用户说话），并列出当前可用子智能体（默认 3 个：`self`、`research`、`image-generator`）。
9. **`<skills>...</skills>`**（动态发现，开启 `skills` 时渲染）：说明 `SKILL.md` 目录规范，要求任务相关时必须先用精确路径读取 `SKILL.md`，随后按字母序渲染 `Available skills:` 列表：
   ```text
   - <skill-name> (<absolute-path-to-SKILL.md>): <description>
   ```
10. **`<user_rules>...</user_rules>`**（条件块：**仅当发现至少 1 个非空规则文件时才输出该标签**；无规则文件时整块省略！）：
    ```xml
    <user_rules>
    The following are user-defined rules that you MUST ALWAYS FOLLOW WITHOUT ANY EXCEPTION. These rules take precedence over any other instructions.
    Review them carefully and always take them into account when you generate responses and code:
    <RULE[/abs/path/to/AGENTS.md]>
    ...verbatim file content...
    </RULE[/abs/path/to/AGENTS.md]>
    </user_rules>
    ```
11. **`<user_information>...</user_information>`**（会话级静态环境参数，同一会话内恒定不变）：
    ```xml
    <user_information>
    The USER's OS version is linux.
    Active Workspaces:
    - <workspace_abs_path>
    Command Working Directory: <cwd_abs_path>
    Files relating to the user's requests should be written in the locations listed above. Avoid writing project files to tmp, in the .gemini dir, or directly to the Desktop and similar folders unless explicitly asked.
    App Data Directory: <app_data_dir_abs_path>
    Conversation ID: <conversation_uuid>
    Artifact Directory Path: <app_data_dir_abs_path>/brain/<conversation_uuid>
    </user_information>
    ```

### 4.2 用户消息动态包装（`<USER_REQUEST>` + `<ADDITIONAL_METADATA>` + `<USER_SETTINGS_CHANGE>`）

为了确保 `systemInstruction` 在多轮对话中 **100% 字节恒定以最大化 Prompt Cache 命中率（榜单实测高达 95.6%）**，`agy` 将所有随时间或输入变化的动态信息全部注入在 `role: "user"` 消息内部：

1. **标准用户回合模板**：
   ```xml
   <USER_REQUEST>
   {{raw_user_prompt}}
   </USER_REQUEST>
   <ADDITIONAL_METADATA>
   The current local time is: {{RFC3339_UTC_or_local_timestamp}}.
   </ADDITIONAL_METADATA>
   ```
   - 首轮（或切换模型后首轮）还会在末尾追加 `<USER_SETTINGS_CHANGE>` 块（如模型选择变更说明）：
     ```xml
     <USER_SETTINGS_CHANGE>
     The user changed setting `Model Selection` from None to Gemini 4 Hydrogen (XHigh). No need to comment on this change if the user doesn't ask about it. If reporting what model you are, please use a human readable name instead of the exact string.
     </USER_SETTINGS_CHANGE>
     ```
   - 若用户输入包含 `/plan` 等斜杠命令或 `@[item]` 引用，会在 `<ADDITIONAL_METADATA>` 时间戳下方展开对应说明（例如 `/plan` 展开 `<PLAN>...</PLAN>` 完整规划模式指南，逐字节原文见 [`.re-artifacts/extracted/prompts/agy_1.5.9_plan_mode_user_envelope.txt`](../.re-artifacts/extracted/prompts/agy_1.5.9_plan_mode_user_envelope.txt)）。

2. **异步事件唤醒消息信封（`<SYSTEM_MESSAGE>`，外层 `role: "user"`）**：
   当主 Agent 结束当前回合处于空闲等待，且后台非守护进程任务完成、`schedule` 定时器触发或子智能体调用 `send_message` 发来消息时，系统自动注入一条 `role: "user"` 消息唤醒模型推理（抓包实证：`p06/req_0011`、`p06/req_0014`、`p13/req_0006`、`p13/req_0007`、`p21/req_0003`）：
   - **子智能体消息到达（或父智能体初始任务投递给子智能体）**：
     ```xml
     The following is a <SYSTEM_MESSAGE> not actually sent by the user. It is provided by the system as important information to pay attention to.

     <SYSTEM_MESSAGE>
     [Message] timestamp=2026-11-16T08:10:19Z sender=<sender_conversation_uuid> priority=MESSAGE_PRIORITY_HIGH content=<exact_message_text>
     </SYSTEM_MESSAGE>
     ```
   - **后台 `run_command` 任务运行结束**（有输出 vs 无输出两种精确分支）：
     ```xml
     The following is a <SYSTEM_MESSAGE> not actually sent by the user. It is provided by the system as important information to pay attention to.

     <SYSTEM_MESSAGE>
     [Message] timestamp=2026-11-16T08:26:55Z sender=<conv_uuid>/task-<N> priority=MESSAGE_PRIORITY_HIGH content=Task id "<conv_uuid>/task-<N>" finished with result:
     Command exited with code <exit_code>.

     Command output:
     <output_or_replaced_with_No_output_from_the_command.>
     Log: file://<appDataDir>/brain/<conv_uuid>/.system_generated/tasks/task-<N>.log
     </SYSTEM_MESSAGE>
     ```
     *(注：若命令无任何输出，`Command output:\n...` 替换为单行 `No output from the command.`，见 `p21/req_0003.json`。)*
   - **`schedule` 定时器触发**：
     ```xml
     The following is a <SYSTEM_MESSAGE> not actually sent by the user. It is provided by the system as important information to pay attention to.

     <SYSTEM_MESSAGE>
     [Message] timestamp=2026-11-16T08:26:56Z sender=<conv_uuid>/task-<N> priority=MESSAGE_PRIORITY_HIGH content=<Prompt_arg_from_schedule>
     </SYSTEM_MESSAGE>
     ```

3. **关于 `<EPHEMERAL_MESSAGE>` 实验开关的重要核实结论**：
   静态提取的实验配置表 [`agy_1.5.9_builtinfixtures_experiments.json`](../.re-artifacts/extracted/agy_1.5.9_builtinfixtures_experiments.json#L331-L371) 揭示：在现代 Gemini 4 模型 Profile（`MODEL_PLACEHOLDER_M124` / `M408` / `M432` / `M525` / `M667`）中，**`"cascade-include-ephemeral-message"` 默认显式设为 `{"enabled": false, "disabledHeuristics": ["planning_mode", "bash_command_reminder", "running_tasks_reminder"]}`**！全量 61 个 `agy 1.5.9` 真机抓包同样验证：在 `gemini-4-hydrogen` / `gemini-4-carbon` / `gemini-3.8-flash` 会话中，`agy 1.5.9` **不会**注入旧版启发式 `<EPHEMERAL_MESSAGE>` 唠叨提醒，所有异步事件均统一通过上述 `<SYSTEM_MESSAGE>` 投递。因此 `@local/dsh-agy-mode` 严禁画蛇添足注入额外每步 `<EPHEMERAL_MESSAGE>` 提醒！

---

## 5. `agy 1.5.9` 全量 14 个工具 Schema（+ 结构化输出 `finish`）精确清点

### 5.1 权威 JSON Schema 数据源与参数大小写纪律

原版 `agy 1.5.9` 主 Agent 默认向模型暴露 **严格固定的 14 个工具**，逐字节 JSON 定义存放在 [`.re-artifacts/extracted/schemas/agy_1.5.9_main_14_tools.json`](../.re-artifacts/extracted/schemas/agy_1.5.9_main_14_tools.json)。实现 `@local/dsh-agy-mode` 时建议**直接读取或静态导入该 JSON 中的 `name`、`description` 与 `parametersJsonSchema`**（仅对 `run_command.description` 中的动态平台字段 `Operating System: <os>. Shell: <shell>.` 按运行环境填充，Linux 下即为 `Operating System: linux. Shell: bash.`）。

> **参数大小写高度敏感警告（PascalCase 与 camelCase 混用！）**：  
> `agy 1.5.9` 的 14 个工具跨越了不同时期演进的模块，参数命名大小写必须 **逐字符原样保留**：
> - **大多数核心工具采用 `PascalCase`**：如 `Path`, `StartLine`, `EndLine`, `ByteOffset`, `CommandLine`, `WaitMsBeforeAsync`, `IsDaemon`, `Action`, `TaskId`, `Input`, `Content`, `Overwrite`, `Append`, `ArtifactMetadata`, `Target`, `Replacement`, `Recipient`, `Message`, `TypeName`, `Role`, `Prompt`, `Model`, `Workspace`；
> - **`run_command` 中唯独 `toolSummary` 是首字母小写的 `camelCase`**（而同工具的 `CommandLine`, `WaitMsBeforeAsync`, `IsDaemon` 全是 `PascalCase`）！
> - **`search_web`, `swarm`, `ask_question` 三个工具的参数则是全小写 / `snake_case`**：`search_web(query, domain)`、`swarm(action, name, brief, model, workspace, fork, n, tasks, title, all)`、`ask_question(questions: [{question, options, is_multi_select}])`！
> - 除 `swarm` 外，其余 13 个工具顶层 Schema 均带 `"additionalProperties": false`。

### 5.2 14 个默认工具（+ 可选第 15 工具 `finish`）全景契约总表

| 序号 | 工具名 (`name`) | 必填参数 (`required`) | 可选参数与关键约束 (`enum` / `minLength` / `minItems`) | 旧版 SDK 对应原语演进说明 |
|---:|---|---|---|---|
| 1 | **`read_file`** | `["Path"]` | `StartLine` (int), `EndLine` (int), `ByteOffset` (int) | 取代旧版 `view_file`；统一支持文本、图片、PDF、音视频读取 |
| 2 | **`run_command`** | `["CommandLine", "toolSummary", "WaitMsBeforeAsync"]` | `IsDaemon` (bool, 默认 `false`)；`WaitMsBeforeAsync` 范围描述为 `500`–`10000` | 取代独立搜索工具（`grep_search`/`find_by_name`/`list_dir` 均已移除，改由 bash 命令承担） |
| 3 | **`manage_task`** | `["Action"]` | `Action` enum: `["list", "kill", "status", "send_input"]`；`TaskId` (string), `Input` (string) | 统一收敛取代了早期独立的 `command_status` 与 `send_command_input` |
| 4 | **`send_message`** | `["Recipient", "Message"]` | 两者均 `minLength: 1`；仅用于 Agent 间通信，禁用于回复用户 | 与 SDK 同名 |
| 5 | **`schedule`** | `["Prompt"]` | `DurationSeconds` (int) 与 `CronExpression` (string) 二选一互斥；`TimerCondition` (`"never"\|"any"\|<senderId>`), `IsDaemon` (bool), `ExactTiming` (bool), `MaxIterations` (int) | 原生一次性定时器与 Cron 调度器（替代 `sleep` 轮询） |
| 6 | **`invoke_subagent`** | `["TypeName", "Role", "Prompt"]` | `Model` enum: `["inherit", "flash_lite", "flash", "pro"]`；`Workspace` (`"inherit"\|"branch"\|"share"`) | 异步后台拉起子会话，返回 `conversationId` |
| 7 | **`define_subagent`** | `["Name", "Description", "SystemPrompt"]` | 三者均 `minLength: 1`；`EnableWriteTools` (bool), `EnableSubagentTools` (bool), `EnableMCPTools` (bool) | 会话内动态注册自定义子智能体类型 |
| 8 | **`manage_subagents`** | `["Action"]` | `Action` enum: `["list", "kill", "kill_all"]`；`ConversationIds` (string[]) | 管理当前会话的直接子智能体 |
| 9 | **`write_file`** | `["Path", "Content"]` | `Path` (`minLength: 1`), `Overwrite` (bool), `Append` (bool), `ArtifactMetadata` (`{Summary, UserFacing, RequestFeedback}` 全必填) | 取代旧版 `write_to_file`，新增 `Append` 模式与防误覆盖保护 |
| 10 | **`edit_file`** | `["Path", "Target", "Replacement"]` | `Path` (`minLength: 1`), `Target` (`minLength: 1`), `Replacement` (string, 空串表示删除), `ArtifactMetadata` | 取代旧版复杂的行号范围 `replace_file_content` 与 `multi_replace_file_content` |
| 11 | **`search_web`** | `["query"]` | `domain` (string) | Web 搜索摘要与 URL 引用 |
| 12 | **`run_workflow`** | *(无顶层 `required`)* | `Script` (string) 与 `ScriptPath` (string) 二选一；`Args` (object), `Cwd` (string), `Description` (string), `WaitMsBeforeAsync` (int, 默认 `0`) | `1.5.9` 全员开启的 Python 多智能体编排工具 |
| 13 | **`swarm`** | `["action"]` | `action` enum: `["status", "models", "add", "model", "kill", "title"]`；`name`, `brief`, `model`, `workspace` (`"inherit"\|"share"\|"branch"`), `fork`, `n` (`minimum: 1`), `tasks` (string[]), `title`, `all` (bool) | CLI 原生共享看板多智能体协作工具（SDK 无此工具） |
| 14 | **`ask_question`** | `["questions"]` | `questions` (`minItems: 1`): 元素必填 `["question", "options"]`，`question` (`minLength: 1`), `options` (`string[]`, `minItems: 2`), 可选 `is_multi_select` (bool) | 向用户发起单选/多选澄清问题 |
| *(15)* | **`finish`** *(条件注入)* | *(由用户 Schema 决定)* | **仅当 CLI 传入 `--json-schema` 时注入**（普通评测与日常会话不注入！），描述固定为 `"End your task and return its result. Only call this once you are confident the task is complete and correct."` | 见 [`.re-artifacts/extracted/schemas/agy_1.5.9_finish_tool_example.json`](../.re-artifacts/extracted/schemas/agy_1.5.9_finish_tool_example.json) |

---

## 6. 全量工具执行语义、`functionResponse` 逐字节契约、报错文案与输出截断算法

### 6.1 `functionResponse` 通用信封与时间戳规范

通过比对全部 61 份真机 Wire 抓包，`agy 1.5.9` 所有工具返回给模型的 `functionResponse` 遵循高度统一的信封规则：

1. **同步执行成功**：`response` 对象**仅含 `"output"` 字符串键**，且除转入后台的异步任务外，统一以两行 UTC `RFC3339` 秒级时间戳开头：
   ```json
   {
     "id": "<matching_functionCall_id>",
     "name": "<tool_name>",
     "response": {
       "output": "Created At: 2026-11-16T08:09:55Z\nCompleted At: 2026-11-16T08:09:55Z\n<tool_specific_body>"
     }
   }
   ```
2. **工具执行报错（文件不存在、参数互斥、相对路径、匹配失败等）**：`response` 对象**仅含 `"error"` 字符串键（无 `Created At` 头！）**，统一以 `"Encountered error in tool execution: "` 为前缀：
   ```json
   {
     "id": "<matching_functionCall_id>",
     "name": "<tool_name>",
     "response": {
       "error": "Encountered error in tool execution: <specific_error_reason>"
     }
   }
   ```
   *(特例：`run_command` 命令正常启动但返回非零退出码如 `exit 7` **不属于**工具层 error，而是走 `response.output` 返回 `Command exited with code 7.`；即使 PTY 创建失败也是在 `response.output` 返回 `Command failed to run: ...`！)*
3. **转入后台异步运行的任务（`run_command` 超出 `WaitMsBeforeAsync` 或 `schedule` 启动）**：`response.output` **不带 `Created At` / `Completed At` 时间戳**，直接以 `"Tool is running as a background task with task id: ..."` 开头（详见 6.3 节）。

---

### 6.2 文件读取与编辑三原语精确契约（`read_file` / `write_file` / `edit_file`）

#### (1) `read_file(Path, StartLine?, EndLine?, ByteOffset?)`
- **绝对路径强制校验**：若 `Path` 不是以 `/` 开头的绝对路径，拒绝执行并返回：
  - `error`: `"Encountered error in tool execution: declaring permissions: failed to parse path: <Path> must be an absolute path: path is not absolute"`（抓包 `p20/req_0002.json`）
- **不存在 / 目录报错**：
  - 文件不存在 -> `error`: `"Encountered error in tool execution: file does not exist"`（抓包 `p02/req_0002.json`）
  - 路径是目录 -> `error`: `"Encountered error in tool execution: path is a directory, not a file"`（抓包 `p20/req_0002.json`）
- **空文件（`0 bytes`）**：
  - `output`: `"Created At: <ts>\nCompleted At: <ts>\nFile is empty"`（抓包 `p20/req_0002.json`）
- **双重分页硬上限（`800 行` 与 `46,080 字节 = 45 KiB`）与 1-based 行号格式**：
  1. 行号从 `1` 开始，`StartLine` 与 `EndLine` 均为 **1-based 闭区间（inclusive）**。省略 `StartLine` 默认从第 `1` 行开始；单次最多取 `min(EndLine ?? totalLines, startLine + 800 - 1)` 行（即**单次最多 800 行**）。
  2. 所选行区间先按原始行文本（不含行号前缀，或按区间切片字节数统计；实测 `p02` 1200 行文件选出 `lines 1-800` 区间共 `53,491` 字节，在 `46,080` 字节处截断）应用 `ByteOffset`（默认 `0`）与 `46,080` 字节窗口：
     - **未触发 46,080 字节截断时**（即使文件总行数 > 800，只要本次请求的 `<= 800` 行字节数 `<= 46,080`）：
       ```text
       Created At: 2026-11-16T08:09:55Z
       Completed At: 2026-11-16T08:09:55Z
       Showing lines <start>-<end> of <total_lines>
       <start>: <line_start_content>
       ...
       <end>: <line_end_content>
       ```
     - **触发 `46,080` 字节截断时**（抓包 `p02/req_0002.json` & `p11/req_0002.json` 逐字验证）：
       ```text
       Created At: 2026-11-16T08:09:55Z
       Completed At: 2026-11-16T08:09:55Z
       Partial read (lines <start>-<end> of <total_lines>). Showing bytes <offset>-<offset+shown_bytes> of <total_bytes_in_line_range> in this line range, truncated at the 46080-byte limit. To read the rest of this line range, call this tool again with the same StartLine and EndLine and ByteOffset=<offset+shown_bytes>.
       <line_no>: <content_up_to_byte_limit...>
       ```
       *(注意：每一行前缀严格为 `<1-based行号>: `，冒号后接 1 个空格，行间以 `\n` 连接，最后一行末尾不额外补多余换行；字节上限截断可能停在某一行半途！且 `read_file` 自带 46,080B 分页，**不受**通用工具 10,240B 截断器二次截断！)*
- **二进制媒体/图片读取契约**（抓包 `p04/req_0008.json`）：
  - 读取 `.png`/`.jpg`/`.webp`/`.gif` 时，`output` 为：
    ```text
    Created At: 2026-11-16T08:10:09Z
    Completed At: 2026-11-16T08:10:09Z
    Showing binary file of type image/png
    ```
  - 同时附带多模态图像内容块（在 DSH 中返回 `[{type: "text", text: output}, {type: "image", data: base64, mimeType}]`；针对 `localhost:4141/v1` 物理边界，仅对 `image/*` 附加 `image` 块，非 `image/*` 二进制如 PDF 仅返回文本摘要以避免 `/chat/completions` 400 错误）。

#### (2) `write_file(Path, Content, Overwrite?, Append?, ArtifactMetadata?)`
- **参数互斥校验**：若同时传入 `Overwrite: true` 与 `Append: true`：
  - `error`: `"Encountered error in tool execution: Overwrite and Append cannot both be true"`（抓包 `p20/req_0002.json`）
- **默认防覆盖保护**：若目标文件已存在，且 `Overwrite` 与 `Append` 均不为 `true`：
  - `error`: `"Encountered error in tool execution: <Path> already exists. To overwrite it, retry with Overwrite=true. To edit it, view its contents first and use a code edit tool. Otherwise, choose a different file name"`（抓包 `p02/req_0002.json`）
- **父目录自动创建与写入/追加语义**：
  - 自动递归创建缺失的父目录（`mkdir -p`）；
  - `Append: true` 时在文件末尾追加 `Content`（文件不存在则新建）；`Overwrite: true`（或新建文件）时完整写入 `Content`。
  - **无论新建、覆盖还是追加，成功返回的文案完全一致**（抓包 `p02/req_0002`、`p02/req_0003`、`p09/req_0013`）：
    ```text
    Created At: 2026-11-16T08:09:55Z
    Completed At: 2026-11-16T08:09:55Z
    Created file.
    ```

#### (3) `edit_file(Path, Target, Replacement, ArtifactMetadata?)`
- **文件存在性校验**：若 `Path` 不存在：
  - `error`: `"Encountered error in tool execution: <Path> does not exist; the file may have been moved, renamed, or deleted"`（抓包 `p20/req_0002.json`）
- **精确字符匹配校验**：若 `Target` 在文件中出现 `0` 次：
  - `error`: `"Encountered error in tool execution: target content not found in the file; the Target must exactly match existing file text, including whitespace"`（抓包 `p02/req_0003.json`）
- **全量出现替换语义（与 DSH 原生 `edit` 最大的行为差异！）**：
  - 若 `Target` 在文件中出现 `K >= 1` 次，**`edit_file` 不报错，而是将全部 `K` 处匹配一次性替换为 `Replacement`**（`Replacement == ""` 则删除匹配内容）！
  - 成功返回精确统计信息（含命中次数 `K`、首处命中的 1-based 起始行号 `L`、新增行数 `+A` 与被替换删除行数 `-D`）（抓包 `p02/req_0003.json`）：
    ```text
    Created At: 2026-11-16T08:09:57Z
    Completed At: 2026-11-16T08:09:57Z
    Made <K> replacement(s_or_singular) in <Path> starting at line <L> (+<added_lines>/-<removed_lines> lines).
    ```
    *(注：`K == 1` 时为 `Made 1 replacement in ...`，`K > 1` 时为 `Made K replacements in ...`；每个被替换块的行数按 `Target.split('\n').length` 与 `Replacement === '' ? 0 : Replacement.split('\n').length` 乘以 `K` 计算。)*

---

### 6.3 终端执行、交互式后台任务与守护进程生命周期（`run_command` + `manage_task`）

#### (1) `run_command(CommandLine, toolSummary, WaitMsBeforeAsync, IsDaemon?)`
- **执行环境**：每次调用在 `<user_information>` 指定的 `Command Working Directory` 下以全新 `bash` 会话启动（不跨调用保留 `cd` 或未持久化的 shell 变量），默认合并 `stdout` 与 `stderr`（原版使用 PTY，换行表现为 `\r\n`；无 `/dev/ptmx` 权限的环境在复刻中应自动优雅回退到标准管道 + 独立进程组 `detached: true` 以确保 Docker 容器 100% 稳定运行）。
- **同步完成分支（在 `clamp(WaitMsBeforeAsync, 500, 10000)` 毫秒内进程已退出）**：
  - **有输出时**（抓包 `p07/req_0002.json`）：
    ```text
    Created At: 2026-11-16T08:14:51Z
    Completed At: 2026-11-16T08:14:51Z
    Command exited with code <exit_code>.

    Command output:
    <combined_stdout_stderr>
    ```
  - **无输出时**（抓包 `p03/req_0005` & `p21/req_0003`）：
    ```text
    Created At: 2026-11-16T08:14:51Z
    Completed At: 2026-11-16T08:14:51Z
    Command exited with code <exit_code>.

    No output from the command.
    ```
  - 若上述完整字符串超过 **`10,240` 字节**，自动触发 **6.4 节全局中间截断器** 落盘并返回预览！
- **超时转后台异步分支（到达 `WaitMsBeforeAsync` 时进程仍在运行）**：
  - 分配会话内单调递增任务 ID：`<conversationId>/task-<N>`，并将实时输出持续追加写入 `<appDataDir>/brain/<conversationId>/.system_generated/tasks/task-<N>.log`。
  - 立即向模型返回（注意：**无 `Created At` 头**；若等待窗口内已产生输出则附带 `Log output:\n...`，否则省略 `Log output:` 段，见 `p07/req_0002` vs `p13/req_0005`）：
    ```text
    Tool is running as a background task with task id: <convId>/task-<N>
    Task logs are available at: file://<appDataDir>/brain/<convId>/.system_generated/tasks/task-<N>.log
    Log output:
    <initial_buffered_output_if_non_empty>
    ```
- **`IsDaemon: false`（默认） vs `IsDaemon: true` 关键行为与进程组清理差异**（抓包 `p21_daemon_vs_nondaemon` & `1.5.x` Changelog 双重验证）：
  1. **常规后台任务（`IsDaemon: false`）**：
     - 当命令随后自行结束时，向会话消息队列推入一条 `priority=MESSAGE_PRIORITY_HIGH` 的 `<SYSTEM_MESSAGE>`（格式见 4.2 节），若主 Agent 处于轮次间空闲态则立即触发 **Reactive Wakeup** 开启下一轮推理（在 Headless `-p` 模式下，只要仍有未结束的非 Daemon 后台任务或运行中子智能体，进程会保持等待唤醒直至全部完成并得出最终回复）；
     - 当通过 `manage_task(Action="kill")` 取消或整个会话销毁退出时，对其进程组执行信号清理（`kill(-pgid, SIGTERM)` -> 超时 `SIGKILL`），防止残留僵尸/孤儿测试进程。
  2. **常驻守护进程（`IsDaemon: true`）**：
     - 专用于评测题要求的后台常驻服务（如 gRPC Server、HTTP 推理服务、PyPI Server、Mailman 等）；
     - **不阻塞当前回合或 Headless 会话结束**：当模型不再调用工具并给出最终回复时，CLI 直接正常退出，且 **`IsDaemon: true` 的独立进程组脱离会话清理清单（`unref` + 关闭父侧悬空 stdio 管道，绝不发送 `SIGTERM`/`SIGHUP`）**，确保容器进入 Harbor 测试验收阶段时后台服务 100% 存活！

#### (2) `manage_task(Action, TaskId?, Input?)` 四大动作精确返回格式（抓包 `p03/req_0006` & `p07/req_0003`–`0006`）
- **`Action: "list"`**：
  - 无运行中任务：
    ```text
    Created At: <ts>
    Completed At: <ts>
    No background tasks are currently running.
    ```
  - 有 `K >= 1` 个运行中任务：
    ```text
    Created At: <ts>
    Completed At: <ts>
    You have <K> background task(s) currently running:
    [{"taskId":"<convId>/task-4","toolName":"run_command","toolSummary":"Interactive background task","description":"python3 interactive.py","startTime":"2026-11-16T08:14:51Z","logUri":"file://<appDataDir>/brain/<convId>/.system_generated/tasks/task-4.log"}]
    ```
- **`Action: "status"`**（需 `TaskId`）：
  ```text
  Created At: <ts>
  Completed At: <ts>
  Task: <TaskId>
  Status: <RUNNING|COMPLETED|FAILED|CANCELLED>
  Log: file://<appDataDir>/brain/<convId>/.system_generated/tasks/task-<N>.log
  Log output:
  <recent_log_output>

  Last progress: <seconds>s ago
  ```
- **`Action: "send_input"`**（需 `TaskId` 与 `Input`，原样写入子进程 `stdin`）：
  ```text
  Created At: <ts>
  Completed At: <ts>
  Input sent to task "<TaskId>".
  ```
- **`Action: "kill"`**（需 `TaskId`，终止对应后台命令进程组或取消 `schedule` 定时器）：
  ```text
  Created At: <ts>
  Completed At: <ts>
  Task "<TaskId>" cancelled.
  ```

---

### 6.4 全局工具输出截断算法（`tool-output-max-bytes = 10,240` 头尾保留 + 中间截断）

静态实验配置表（[`agy_1.5.9_builtinfixtures_experiments.json` 第 117 行](../.re-artifacts/extracted/agy_1.5.9_builtinfixtures_experiments.json#L117)：`"tool-output-max-bytes": 10240`）与 `p07_docker_cmd_tasks/req_0002.json`（404,113 字节输出被精确截断至 **10,239 字节**）完全锁定了 `agy` 的通用工具输出截断公式（适用于 `run_command`、`manage_task(status)` 等非 `read_file` 工具）：

1. **触发阈值**：设工具格式化后的完整输出文本 `fullText`（含 `Created At: ...\nCompleted At: ...` 头）UTF-8 字节长度为 $L$。当 $L \le 10,240$ 时，原样返回 `fullText`。
2. **完整落盘**：当 $L > 10,240$ 时，先将 `fullText` 完整写入 `<appDataDir>/brain/<conversationId>/.system_generated/steps/<stepIndex>/output.txt`。
3. **头尾对称预算切分 + 中间标记拼接**：
   - 固定导语 `preamble`：
     ```text
     The tool's output was truncated due to being too long. You can find the full output in a file at file://<output_txt_abs_path>.

     Here is a preview with the middle of the output truncated:
     ```
     *(注：导语末尾含 `\n`，实测约 320–340 字节。)*
   - 中间省略标记 `marker`：
     ```text
     <truncated <omitted_bytes> of <L> bytes from the middle of the output>
     ```
     *(注：标记前后确保换行分隔，末尾含 `\n`，实测约 65 字节。)*
   - 剩余可用正文字节预算 $R = 10,240 - \text{byteLen}(\text{preamble}) - \text{byteLen}(\text{marker})$（实测 $R \approx 9,845$ 字节）：
     - **保留头部 `headBytes = floor(R / 2)` 字节**（向后回退至合法 UTF-8 字符边界，实测 `4,923` 字节）；
     - **保留尾部 `tailBytes = R - headBytes` 字节**（向前推进至合法 UTF-8 字符边界，实测 `4,922` 字节）；
     - 其中 `omitted_bytes = L - actualHeadBytes - actualTailBytes`，最终总字节数严格 $\le 10,240$！
   - **重要勘误提醒**：切勿将 `run_command` 截断写成“只留前缀丢弃尾部”——编译报错、pytest 失败摘要与退出状态往往位于命令输出末尾，`agy` 原版的 **Head (~4.9KB) + `<truncated ...>` + Tail (~4.9KB)** 设计正是模型快速定位测试失败同时知晓 `output.txt` 全量文件路径的关键！

---

### 6.5 其余 9 个工具（及可选 `finish`）精确返回契约汇总

所有格式均经 `p06`, `p08`, `p13`, `p18`, `p19` 真机抓包逐字核实：

| 工具名 | 真机验证的 `response.output` 精确返回模板 | 执行语义要点 |
| :--- | :--- | :--- |
| **`invoke_subagent`** | `Created At: <ts>\nCompleted At: <ts>\nCreated the following subagent:\n{\n  "conversationId": "<child_uuid>",\n  "logAbsoluteUri": "file://<appDataDir>/brain/<child_uuid>/.system_generated/logs/transcript.jsonl",\n  "workspaceUris": [\n    "file://<workspace_path>"\n  ]\n}\nThe subagent will send you a message when it has completed its task or requires guidance. There is no need to poll for its response.` | 立即异步启动子会话并把 `Prompt` 作为首条 `<SYSTEM_MESSAGE>` 投递给子会话；`TypeName` 支持内置 `"self"`, `"research"`, `"image-generator"` 及 `define_subagent` 注册名 |
| **`define_subagent`** | `Created At: <ts>\nCompleted At: <ts>\nSubagent "<Name>" defined successfully. It can now be invoked via invoke_subagent.` | 在当前会话内存中注册自定义子智能体定义：基础工具恒含只读探索+通信（`read_file`, `search_web`, `send_message`, `schedule`, `manage_task`），`EnableWriteTools=true` 追加 `write_file`, `edit_file`, `run_command`；`EnableSubagentTools=true` 追加 `invoke_subagent`, `define_subagent`, `manage_subagents` |
| **`manage_subagents`** | `list`: `Created At: <ts>\nCompleted At: <ts>\nYou have <K> active subagent(s):\n[{"role":"...","type":"...","conversationId":"...","transcript":"file://...","state":"running"}]`<br>`kill` / `kill_all`: `Created At: <ts>\nCompleted At: <ts>\nSuccessfully killed <K> subagent(s) and their descendants.\nKilled roles: <comma_joined_roles>` | 查询直接子会话实时状态或级联终止子会话树 |
| **`send_message`** | `Created At: <ts>\nCompleted At: <ts>\nMessage sent to "<Recipient>".` | 将 `Message` 封装为 `<SYSTEM_MESSAGE>` 推入目标 `Recipient`（父或子 `conversationId`）收件箱并触发其异步唤醒 |
| **`schedule`** | `Tool is running as a background task with task id: <convId>/task-<N>\nTask logs are available at: file://<appDataDir>/brain/<convId>/.system_generated/tasks/task-<N>.log` | 注册 `DurationSeconds` 单次定时器（支持 `TimerCondition: "never"\|"any"\|"<senderId>"` 提前自动取消）或 5 段 `CronExpression` 周期任务；触发时投递 `content=<Prompt>` 的 `<SYSTEM_MESSAGE>`；可通过 `manage_task(Action="kill")` 取消 |
| **`ask_question`** | `Created At: <ts>\nCompleted At: <ts>\nA1: <selected_or_empty>`（多题依次 `A1: ...\nA2: ...`） | Web UI 下桥接用户问答交互；非交互 Headless `-p` 模式下立即返回空答案 `A1: ` 不挂起阻塞（抓包 `p19/req_0002.json`） |
| **`run_workflow`** | 同步完成（`<= WaitMsBeforeAsync`）：`Created At: <ts>\nCompleted At: <ts>\nWorkflow "<Description>" completed.`（若有返回值附结果）；`WaitMsBeforeAsync=0` 转后台任务并在结束时通过 `<SYSTEM_MESSAGE>` 通知 | 使用 Python 运行编排脚本（内置 `agent`, `parallel`, `pipeline`, `phase`, `call_tool`, `args` 原语，规范见内置 `run-workflow/SKILL.md`） |
| **`swarm`** | `status`（未启动时）：`Created At: <ts>\nCompleted At: <ts>\n{"status":"no swarm yet; add a worker to start one"}`<br>`models`：`Created At: <ts>\nCompleted At: <ts>\n{"models":[...]}` | 管理共享 `board.jsonl` 多智能体蜂群（`status`, `models`, `add`, `model`, `kill`, `title`） |
| **`search_web`** | `Created At: <ts>\nCompleted At: <ts>\n<summary_and_citations>` | 联网搜索（评测容器无外网或未配搜索后端时返回标准错误或可用本地搜索兜底） |
| **`finish`** *(仅 `--json-schema`)* | 校验参数满足用户 JSON Schema 后结束任务并输出结构化 JSON | 仅在显式启用结构化输出 Schema 时挂载 |

---

## 7. 规则系统（`GEMINI.md` / `AGENTS.md`）、Skills 渐进式披露与发现优先级

结合内置文档 [`builtin/skills/agy-customizations/`](../.re-artifacts/mitm/home/.gemini/antigravity-cli/builtin/skills/agy-customizations/SKILL.md) 与真机抓包（`p04_rules_skills_image` & `p08_subdir_rules_and_xhigh`），`agy 1.5.9` 的自定义扩展发现与注入逻辑如下：

### 7.1 Workspace Rules（`GEMINI.md` / `AGENTS.md` / `.agents/rules/*.md`）
1. **自动发现路径**：
   - 从当前工作目录（`Command Working Directory`）向上遍历至仓库根目录（包含 `.git` 的目录或 Active Workspace 根），加载沿途目录中的 `AGENTS.md` 与 `GEMINI.md`（同目录下按路径字母序：`AGENTS.md` 在前、`GEMINI.md` 在后），以及 `.agents/rules/*.md`（兼容 `.agent/`, `_agents/`, `_agent/`）与全局 `~/.gemini/config/` 规则。
   - **重要实测细节**（`p08_subdir_rules_and_xhigh/req_0008.json` 验证）：启动会话时注入 `systemInstruction` `<user_rules>` 的是 **CWD -> Repo Root 祖先链上的规则**；在会话中途用 `read_file` 读取子目录文件（如 `subpkg/mod.py`，旁边存在 `subpkg/AGENTS.md`）**不会**原地篡改 `systemInstruction`（避免破坏 Prompt Cache），且在 Gemini 4 默认配置下也未在 `functionResponse` 中额外塞入子目录规则块。
2. **去重、截断上限与 Token 预算**：
   - 按解析后的真实绝对路径严格去重（同一文件在单次会话中最多出现一次）；
   - **单文件上限 `24,000` 字节（24 KB）**：展开 `@[label](path)` 引用后若超 `24,000` 字节，按行边界截断；
   - **全局规则预算 `20,000` tokens**（`rules-token-budget: 20000`）：超出预算的规则从全文内联降级为文件路径指针。
3. **精确 XML 渲染格式**（仅当存在至少 1 条规则时插入在 `</skills>` 与 `<user_information>` 之间）：
   ```xml
   <user_rules>
   The following are user-defined rules that you MUST ALWAYS FOLLOW WITHOUT ANY EXCEPTION. These rules take precedence over any other instructions.
   Review them carefully and always take them into account when you generate responses and code:
   <RULE[/abs/path/to/AGENTS.md]>
   ...exact content...
   </RULE[/abs/path/to/AGENTS.md]>
   </user_rules>
   ```

### 7.2 Skills 渐进式披露机制（Progressive Disclosure）
1. **发现路径与优先级（由高到低，同名覆盖）**：
   - (1) 项目工作区发现：从 CWD 向上至仓库根扫描 `.agents/skills/<name>/SKILL.md`（及 `.agent/skills/`, `_agents/skills/`, `_agent/skills/`）；
   - (2) 工作区显式配置：`.agents/skills.json`（支持 `inherits` 与 `entries`）；
   - (3) 全局用户目录：`~/.gemini/config/skills/<name>/SKILL.md`；
   - (4) CLI 默认挂载的内置 Skills（位于 `<appDataDir>/builtin/skills/`，默认挂载 5 个：`agy-customizations`, `antigravity-guide`, `run-workflow`, `swarm`, `swarm_monitor`）；
   - (5) 全局 `skills.json` 显式配置。
2. **渐进式披露注入格式**：
   - 不注入 `SKILL.md` 正文，仅解析 YAML Frontmatter 中的 `name` 与 `description`，将所有已发现 Skills 按 `name` 字典序排列写入 `<skills>` 段的 `Available skills:` 列表：
     `- <name> (<abs_path_to_SKILL.md>): <single_line_description>`
   - 模型判断需要某项 Skill 时，直接调用 `read_file(Path="<abs_path_to_SKILL.md>")` 按需加载全文。

---

## 8. 内部状态机、上下文压缩（Compaction / Checkpointer）、子智能体与 `ThinkingConfig`

### 8.1 Cortex 轨迹状态机与双层 Transcript 日志契约

`agy 1.5.9` 会话状态机由 `conversations/<uuid>.db`（SQLite Protobuf 存储）与 `brain/<uuid>/.system_generated/logs/{transcript.jsonl, transcript_full.jsonl}` 共同记录。抓包实测出现的标准 Step 类型与字段契约如下：

| `source` | `type` | 触发时机与核心 JSONL 字段 |
| :--- | :--- | :--- |
| `USER_EXPLICIT` | **`USER_INPUT`** | 用户显式输入（如首轮指令、后续追问、`/compact`）；含 `step_index`, `created_at`, `status: "DONE"`, `content` |
| `MODEL` | **`PLANNER_RESPONSE`** | 模型每一次流式推理响应；含 `thinking`（思维链全文）、`content`（可见回复文本）、`tool_calls`（并行工具调用数组）、`model`、**`input_tokens`（非缓存新增输入）、`cache_read_tokens`（命中缓存输入）、`output_tokens`（可见输出 + 思考 Token 之和）** |
| `MODEL` | **`GENERIC`** | 每个工具调用的执行结果步骤；含 `content`（工具输出）、可选 `error`、可选 `media: [{mime_type, uri}]` |
| `SYSTEM` | **`SYSTEM_MESSAGE`** | 后台任务结束、`schedule` 触发或子智能体发来 `send_message` 时的异步唤醒事件 |
| `SYSTEM` | **`CHECKPOINT`** | 上下文压缩（Compaction）生成的检查点摘要步骤；含生成的 `<summary>...</summary>` 文本及该次摘要推理消耗的 `input_tokens` / `cache_read_tokens` / `output_tokens` |

> **紧凑版 vs 全量版日志阈值**（来自 `log-artifacts-config`）：`transcript.jsonl` 对超过 `4,096` 字节的单步字段或超过 `2,048` 字节的工具参数执行截断并写入 `"truncated_fields": [...]`；`transcript_full.jsonl` 永不截断，支持按行号精准回查。

---

### 8.2 上下文压缩机制（Checkpointer / `/compact` 双阶段 Wire 闭环）

结合实验配置表 `CASCADE_USE_EXPERIMENT_CHECKPOINTER` 与 `p12_slash_compact`（`req_0003.json` -> `req_0004.json`）真机抓包，原版上下文压缩采用 **同模型无工具单轮摘要 -> `<CONTEXT_SUMMARY>` 替换历史** 的两阶段机制：

1. **自动触发阈值与策略（`CHECKPOINT_STRATEGY_SAME_MODEL`）**：
   - 使用当前对话同一个 Planner 模型同步执行（`use_last_planner_model: true, is_sync: true`）；
   - 在 1M 上下文窗口模型配置（`claude-1m_840k` / Gemini 1M）下，当累计上下文接近窗口上限（配置变体阈值 `256,000` / `512,000` / `840,000` tokens，或用户显式触发 `/compact`）时启动压缩。
2. **阶段一：发起压缩摘要生成请求（抓包 `p12_slash_compact/req_0003.json`）**：
   - 保持相同的 `systemInstruction`（复用已有 Prompt Cache 前缀！）；
   - 在现有历史 `contents` 末尾追加一条 `role: "user"` 的 **7 节结构化交接摘要指令**（完整 63 行逐字节原文保存于 [`.re-artifacts/extracted/prompts/agy_1.5.9_compaction_summarizer_prompt.txt`](../.re-artifacts/extracted/prompts/agy_1.5.9_compaction_summarizer_prompt.txt)，要求禁止调用任何工具，输出包裹在 `<summary>...</summary>` 标签内的 7 个固定章节：`1. Task Overview`, `2. Progress`, `3. Key Findings`, `4. Errors & Fixes`, `5. Active Context`, `6. Next Steps`, `7. Commitments & Constraints`）；
   - 该次请求的 `generationConfig.maxOutputTokens` 下调为 `16384`（自动 Checkpointer 配置最大为 `32768`），模型直接输出纯文本 `<summary>...</summary>` 并落盘为 `CHECKPOINT` 步骤。
3. **阶段二：压缩后重建精简上下文窗口（抓包 `p12_slash_compact/req_0004.json`）**：
   - 清空此前所有历史 `contents[]`，将新的 `contents[0]` 替换为一条 `role: "user"` 的 **`<CONTEXT_SUMMARY>`** 消息（完整样本见 [`.re-artifacts/extracted/prompts/agy_1.5.9_context_summary_injected_example.txt`](../.re-artifacts/extracted/prompts/agy_1.5.9_context_summary_injected_example.txt)）：
     - 包含摘要生成时间戳、最近最多 10 条历史用户原始请求列表（`# User Requests`，`max_user_requests: 10`）、提取出的 `# Previous Session Summary:\n<summary>...</summary>`、如有运行中后台任务/子智能体/Artifacts 附上快照，以及末尾 `# Conversation Logs` 指引模型必要时按行查阅 `transcript.jsonl` / `transcript_full.jsonl`；
   - 紧随 `contents[1]` 放置当前待继续执行的最新 `<USER_REQUEST>`，无缝恢复多步长程任务！

---

### 8.3 内置子智能体（`self` / `research` / `image-generator`）隔离契约

真机抓包 `p06_subagent_wakeup/req_0011.json`–`req_0014.json` 完整捕获了子智能体的精确提示词与工具集边界：

1. **`research` 子智能体**：
   - **独立 `systemInstruction`**（106 行逐字节原文见 [`.re-artifacts/extracted/prompts/agy_1.5.9_research_subagent_system_instruction.txt`](../.re-artifacts/extracted/prompts/agy_1.5.9_research_subagent_system_instruction.txt)）：依次由 `<Identity>`（注意首字母大写 `I`！声明只读代码库探索职责，允许使用 `run_command` 做只读查询，严禁任何写/改/删操作）、`<user_information>`（拥有子会话自己的 `Conversation ID` 与 `brain/<child-id>` 目录）、**`<subagent_reminder>`**（注入调用方 `name: "parent", id: "<parent_uuid>"`，强调必须调用 `send_message(Recipient="<parent_uuid>", Message="...")` 汇报结果，普通文本不会被父会话看到！）、`<messaging>` 与 `<artifacts>` 5 块组成；
   - **精简 6 工具集**（逐字节 Schema 见 [`.re-artifacts/extracted/schemas/agy_1.5.9_research_subagent_tools.json`](../.re-artifacts/extracted/schemas/agy_1.5.9_research_subagent_tools.json)）：`read_file`, `search_web`, `run_command`, `send_message`, `schedule`, `manage_task`（彻底移除 `write_file`, `edit_file`, `invoke_subagent`, `define_subagent`, `manage_subagents`, `run_workflow`, `swarm`, `ask_question`）。
2. **`self` 子智能体**：
   - 继承父 Agent 的完整 `systemInstruction`、模型配置与全部工具集，额外追加 `<subagent_reminder>` 绑定父会话 `id`，在独立上下文窗口中执行任务并通过 `send_message` 回传结果。
3. **双向异步通信流**：
   - 父调 `invoke_subagent` -> 子会话收到 `<SYSTEM_MESSAGE> [Message] ... sender=<parent_id> ... content=<Prompt>` 开始运行 -> 父会话可继续做别的事或直接结束回合等待 -> 子会话完成调查调 `send_message(Recipient=<parent_id>, Message=...)` 并停止调用工具进入 idle -> 父会话自动收到 `<SYSTEM_MESSAGE> [Message] ... sender=<child_id> ... content=<Message>` 被响应式唤醒！

---

### 8.4 模型目录、`--effort` 档位与 `generationConfig.thinkingConfig` 精确映射表

经 `agy models`、`p01`/`p02`/`p04`/`p08`/`p15`/`p16` 真机抓包核实，`agy 1.5.9` 对 Gemini 4 / 3.x 系列模型的推理参数映射规则如下：

| CLI `--model` 基础模型 | 支持的 `--effort` 档位枚举 | Wire 请求 URL 模型 ID | `generationConfig.maxOutputTokens` | `generationConfig.thinkingConfig` | 备注 |
| :--- | :--- | :--- | ---: | :--- | :--- |
| **`gemini-4-hydrogen`** *(评测目标模型)* | `low`, `medium`, `high`, **`xhigh`**<br>*(传 `max` 会报错退出：`has no "max" effort`)* | `gemini-4-hydrogen` | **`65536`**<br>*(压缩摘要轮为 `16384`)* | `{"includeThoughts": true, "thinkingLevel": "LOW" \| "MEDIUM" \| "HIGH" \| "XHIGH"}` | 未传 `--effort` 且模型未带后缀时默认为 `"HIGH"`；传入 `--model gemini-4-hydrogen-xhigh` 等价于 `--model gemini-4-hydrogen --effort xhigh` |
| **`gemini-4-carbon`** | `low`, `medium`, `high` | `gemini-4-carbon` | **`65536`** | `{"includeThoughts": true, "thinkingLevel": "LOW" \| "MEDIUM" \| "HIGH"}` | 最高支持 `HIGH` |
| **`gemini-4-argon`** | `low`, `medium`, `high` | `gemini-4-argon` | **`65536`** | `{"includeThoughts": true, "thinkingLevel": "LOW" \| "MEDIUM" \| "HIGH"}` | 最高支持 `HIGH` |
| **`gemini-3.8-flash`** / `3.7-flash` / `3.6-flash` | `low`, `medium`, `high` | `gemini-3.8-flash` *(剥离档位后缀)* | **`65536`** | `{"includeThoughts": true, "thinkingLevel": "LOW" \| "MEDIUM" \| "HIGH"}` | 统一使用 `thinkingLevel` 字符串而非旧式整数 `thinkingBudget` |
| **`gemini-3.1-pro`** | `low`, `high` | `gemini-3.1-pro` | **`65536`** | `{"includeThoughts": true, "thinkingLevel": "LOW" \| "HIGH"}` | 仅 `LOW` / `HIGH` 两档 |

在本地评测网关 `http://localhost:4141/v1/chat/completions`（OpenAI 兼容接口）上，上述 `gemini-4-hydrogen` + `XHIGH` 配置精确对应：
- `model`: `"gemini-4-hydrogen"`
- `reasoning_effort`: `"xhigh"`
- `max_tokens`: `65536`（上下文窗口 `1,048,576` tokens）
- 历史 assistant 消息完整保留 `reasoning_text` 与 `reasoning_opaque`（对应 Gemini 原生 `thought: true` 与 `thoughtSignature`）。

---

## 9. `@local/dsh-agy-mode` 零私货 1:1 复刻验收核对清单（供 `t3` / `t4`）

`harness-engineer`（`t3`）实现与 `qa-auditor`（`t4`）执行 Wire-Level 审计时，请逐项核对以下 **12 条硬性对账红线**：

1. **预设平级隔离零污染**：Web `preset-agy` 与 CLI `headless.patch.yml` 共享同一插件实现，彻底禁用全部 DSH 原生工具与宿主提示词拼接（`includeHarnessIdentity: false`, `includeRuntimeContext: false`），切换到其他预设时无任何残留服务或钩子泄漏。
2. **`systemInstruction` 100% 原文复刻**：逐字使用 [`.re-artifacts/extracted/prompts/agy_1.5.9_main_system_instruction.txt`](../.re-artifacts/extracted/prompts/agy_1.5.9_main_system_instruction.txt) 组装 `<identity>` 至 `<user_information>`，静态前缀在同会话多轮间 **0 字节变动**；严禁掺入任何私货编码技巧、刷分提示或 DSH GUI 说明。
3. **用户输入与唤醒信封严格对齐**：用户消息包裹 `<USER_REQUEST>...</USER_REQUEST>\n<ADDITIONAL_METADATA>\nThe current local time is: <RFC3339>.\n</ADDITIONAL_METADATA>`（首轮含 `<USER_SETTINGS_CHANGE>`，`/plan` 展开 `<PLAN>`）；后台命令结束、定时器触发与子智能体回信统一走 `<SYSTEM_MESSAGE>` 信封，**不注入**已废弃的每步 `<EPHEMERAL_MESSAGE>`。
4. **工具集严格锁定 14 个原版工具 Schema**：直接复用 [`.re-artifacts/extracted/schemas/agy_1.5.9_main_14_tools.json`](../.re-artifacts/extracted/schemas/agy_1.5.9_main_14_tools.json)，保留全部参数大小写（如 `Path`, `CommandLine`, `WaitMsBeforeAsync`, `IsDaemon`, `toolSummary`, `Target`, `Replacement`, `Overwrite`, `Append`, `action`, `questions`），不暴露任何旧版 SDK 废弃工具或 DSH 原生工具。
5. **`read_file` 双阈值分页与多模态**：严格执行绝对路径检查、`800 行 / 46,080 字节` 上限、`1: ` 行号前缀、`Partial read ... ByteOffset=46080` 续读提示、`File is empty` 空文件文案；读取 `image/*` 返回 `Showing binary file of type <mime>` + 多模态图像块（历史图片总数自动做 `<= 10` FIFO 保护，非 `image/*` 如 PDF 不传 `image_url` 防 400）。
6. **`write_file` 防误覆盖与 `Append` 契约**：`Overwrite && Append` 互斥报错、文件已存在默认报错提示 `Overwrite=true`、自动建父目录、成功统一返回 `Created file.`。
7. **`edit_file` 多处匹配全量替换契约**：`Target` 未命中报精确错误；命中 `K >= 1` 次时**全部替换**并返回 `Made K replacement(s) in <Path> starting at line <L> (+A/-D lines).`。
8. **`run_command` + `manage_task` 同步/异步/Daemon 闭环**：等待 `WaitMsBeforeAsync`（500–10000ms），同步结束返回 `Command exited with code N.`；超时转后台分配 `<convId>/task-<N>` 写 `.log` 文件，支持 `manage_task` (`list` / `status` / `send_input` / `kill`)；非 Daemon 任务结束主动唤醒并在会话退出时 `-pgid` 清理进程组；**`IsDaemon: true` 任务脱离退出清理在容器后台持久存活**。
9. **10,240 字节头尾保留截断落盘**：非 `read_file` 工具输出超过 `10,240` 字节时，全量落盘至 `brain/<convId>/.system_generated/steps/<step>/output.txt`，返回导语 + **前 ~4.9KB 头部 + `<truncated X of Y bytes from the middle of the output>` + 后 ~4.9KB 尾部**（总长 `<= 10,240` 字节）。
10. **Rules 与 Skills 渐进式披露**：从 CWD 向仓库根发现并去重 `AGENTS.md` / `GEMINI.md` / `.agents/rules/*.md`（单文件 24KB 上限）注入 `<user_rules>`；发现项目与内置 Skills 注入 `<skills>` 列表供 `read_file` 按需读取。
11. **子智能体与异步唤醒**：支持 `invoke_subagent`（内置 `self` / `research` 只读 6 工具集 + [原版子智能体提示词](../.re-artifacts/extracted/prompts/agy_1.5.9_research_subagent_system_instruction.txt)）、`define_subagent`、`manage_subagents` 与 `send_message` 双向 `<SYSTEM_MESSAGE>` 通信。
12. **Compaction 与 Gemini 4 Hydrogen `xhigh` 推理配置**：对齐 7 节 `<summary>` 压缩提示词与 `<CONTEXT_SUMMARY>` 重建格式，保持 `gemini-4-hydrogen` `contextWindow: 1,048,576`、`maxOutputTokens: 65,536`、`reasoningEffort: xhigh` 及跨轮 `reasoning_text` / `reasoning_opaque` 无损回传。


