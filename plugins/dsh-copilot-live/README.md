# Copilot 实时模型

为 DeepSeek Harness `0.2.2-rc.1` 提供独立的 **github-copilot-live** 模型入口，实时同步当前 GitHub Copilot 账号的在线模型目录、能力参数与分档价格。

## 安装

前提：已安装 `@lujianjun19/dsh-llm-github-copilot`（或已有 `llm-pi-ai/github-copilot` OAuth 登录凭据）。

可直接从 GitHub 安装到你的 DSH profile（例如 `web`）：

```sh
dsh plugin --profile web add https://github.com/TideDra/dsh-copilot-live.git -w
```

或在克隆仓库后按本地目录安装：

```sh
dsh plugin --profile web add /path/to/dsh-copilot-live -w
```

## 使用

1. 保留现有 GitHub Copilot 登录插件并完成登录；本插件复用 `llm-pi-ai/github-copilot` 的凭据，不要求复制令牌。
2. 打开 **设置 → 模型 → 添加模型提供商 → 第三方模型提供商**，选择 **github-copilot-live**，点击卡片内的黑色按钮 **启用 Copilot 实时模型**，完成后关闭添加面板。
3. 在聊天输入区的原生模型选择器内，选择 **github-copilot-live → Gemini 4 Carbon** 或其他在线模型。

**v1.1.0 起安装只声明“可添加”的候选项，不自动激活模型入口、不读取 Copilot 凭据、不启动后台同步。** 只有手动保存提供商配置后才注册实时入口；在模型设置中使用原生“移除”按钮删除该行会注销入口并停止同步，但不退出 Copilot 登录。诊断与价格查询接口均不会替你添加提供商。

当前 DSH 0.2.2-rc.1 的原生编辑器只支持内置适配器 namespace，独立插件的原生“保存”按钮会呈灰色。本插件通过官方 `settings.models.provider-card` 插槽提供自己的黑色 **“启用 Copilot 实时模型”** 按钮，使用相同的 Settings 版本校验与路径保存接口；不要点击上方灰色“保存”。v1.1.2 补齐了 `remote` 父级与 `remote.settings` 子级依赖，解决真实 Cordis 抛出 `cannot get property "remote" without inject` 导致点击无反应的问题。运行时接口在插件激活期间绑定，点击入口完整处理异常、拒绝及 20 秒超时，并合并重复点击，不会无提示卡住。超时不表示已经提交的写入被撤销，请先刷新设置检查是否已添加，再决定是否重试。

官方插槽没有关闭父添加面板的回调，所以成功后可点原生“取消”关闭添加面板，它不会撤销插件已完成的保存。没有修改核心 UI、冒用其他适配器 namespace、隐藏原生 DOM 或模拟点击。

原有 `github-copilot`、默认模型、其他提供商与现有会话配置均不修改。

## 新模型能力验证

**启用实时提供商后，后台验证默认开启，会消耗 Copilot 额度。** 首次启动会检查已有模型的未知能力。之后每次成功刷新目录时处理新增、变更、到期或达到重试时间的项目，无需先选择模型。每个需要验证的模型通常发送 1 到 2 次合成请求，遇到明确的参数拒绝时最多 3 次。若只想同步目录，启用前将 `autoProbeCapabilities` 设为 `false`。未添加提供商时，价格预览和模型发现不会启动推理。

打开 **设置 → 模型 → github-copilot-live → 模型能力**，选择模型即可查看状态、来源和验证时间。点“刷新进度”获取当前结果。点“重新验证此模型”可绕过能力缓存和普通重试等待，仍遵守限流和并发限制。重验只检查在线目录与 pi 没有明确声明的项目。

插件逐项采用在线目录中明确的布尔值，其次采用已安装 pi 目录中模型 ID 和协议均匹配的声明，再读取本地有效的探测记录。缺失时保留未知。后台按模型串行验证，不阻塞正在进行的对话。新结果通过模型目录更新事件发布，后续请求可以直接使用，已经准备好的调用沿用原快照。

| 能力 | 证据 |
| --- | --- |
| 对话中追加系统消息 | 只在历史末尾的系统指令中提供随机标记，检查序列化位置和模型回答 |
| 增量工具 | 检查新增声明确实位于助手消息之后，并核对模型返回的随机工具名。工具仅用于验证，不执行 |
| 严格工具参数 | 检查实际声明的严格标志和随机枚举值，在冲突指令下检查参数是否符合约束。一次通过只能说明观察到了符合约束的结果 |
| 前缀缓存复用 | 比较连续两次请求的缓存用量。状态只反映本次观察，不能保证后续命中率或计费。零命中和缺少统计保留未知 |

验证使用 pi 的协议适配器，覆盖 Responses、Chat Completions 和 Anthropic Messages。请求不含会话内容、工作区文件或实际工具。明确的兼容性拒绝才会记录为不支持。超时、网络失败、限流与无法判定的回答都不会记成不支持。未获授权、被过滤或需要先确认条款的模型跳过验证。

结果存放在 `$DSH_HOME/cache/copilot-live/capabilities.sqlite`，默认位于 `~/.dsh/cache/copilot-live/`。按账号凭据指纹、认证端点、协议、API 版本、模型 ID、模型版本和验证逻辑版本隔离。缓存只记录散列键、能力、布尔值、验证时间、重试时间与短期租约，不保存原始凭据或模型收发内容。多个会话和进程共享结果，同一模型版本一次只由一个进程探测。缓存不可用时跳过付费验证，继续使用目录。退出登录、切换账号、模型下架或停用插件会取消相关任务。

## 联网搜索

启用实时提供商后，插件会向 DSH 注册 `web_search`。在对话里直接要求「联网查找 GitHub Changelog 的最新公告并附原文链接」即可。DSH 按当前预设和会话权限决定是否公开工具。若同一作用域已有同名搜索工具，插件会保留它。预设中更近的同名定义仍由该预设处理。

- **原生路径**。当实际使用 Responses 协议且目录未明确声明 `capabilities.supports.web_search: false` 时，GPT、Grok、MAI 等模型默认启用原生搜索。插件把自己在当前会话可见的工具声明转换成请求顶层的 `{"type":"web_search"}`。上游可执行 `search`、`open_page`、`find_in_page`。这些动作与回答共用一次推理请求，按整个工具控制可见性，不触发 DSH 逐次执行审批。组织策略或上游模型仍可能拒绝搜索，插件不会自动重放失败的推理请求。
- **普通工具路径**。其他模型调用 `web_search({"query":"..."})` 时，DSH 走本地工具执行流程。备用请求需要 `web_search_call.results` 以获取网页摘要，目前仅从支持原生搜索的 GPT 模型中选择。插件另外请求一次该模型，只发送查询和搜索指令，不转发原会话历史、附件或其他工具。结果包含摘要和去重后的来源。未成功完成搜索或缺少可用来源会报错。这次独立推理可能额外消耗 Copilot 额度，不计入主模型的 token 统计。
- **范围和隐私**。不要将敏感信息写入查询。通过 `tools.restrict` 禁用工具或设置 `webSearch: false` 可关闭本插件的搜索。原生模式保留模型回答中的链接。服务端事件 `copilot-live/web-search` 提供会话、模型、动作和状态，省略关键词和网页内容。没有单独的搜索进度面板。

## 实现

- 通过当前账号原生 Copilot 认证解析真实 API 域名，并调用 `GET /models`，不使用本地目录决定成员资格。
- 每 5 分钟后台检查；模型列表/新请求读取时按 60 秒 TTL 更新；并发刷新合并为一次请求。手动强制刷新可绕过 TTL。
- 从在线目录同步协议、总上下文、输入/输出上限、图片数量/大小、视觉能力及推理档位；已知模型仅借用精确 ID 的原生传输兼容参数。
- 根据 `supported_endpoints` 为模型选择 Chat Completions、Responses 或 Anthropic Messages，保留原生 Copilot 鉴权、请求头和流式转换。
- 向 GPT 的 Responses 接口发送请求时省略 `temperature`，避免 DSH 自动审查传入的 `temperature: 0` 触发 HTTP 400。其他模型保留调用方设置的温度。
- 新模型的推理枚举完全取自在线能力；没有明确枚举时使用提供商默认，不凭模型名字虚构推理档位。
- 完整兼容 Copilot Chat Completions 模型的推理签名（按官方 CAPI 协议捕获并成对回传 `reasoning_opaque` + `reasoning_text`、兼容 `extra_content.google.thought_signature`、为 Gemini 与 Kimi K3+ 跨轮保留同模型有效思考签名以避免多轮工具调用断流，并对其他模型在已完结历史轮次剥离跨轮思考字段）；仅使用公开 provider hooks，不修改 DSH/pi-ai 文件或全局 fetch。
- 过滤禁用策略、隐藏模型（可配置）、非聊天、无工具调用或无流式能力的模型。`unconfigured` 策略标为“需确认条款”，不会擅自修改 GitHub 策略。
- 同一账号刷新失败时保留上次成功目录并显示 stale；切换账号或退出登录后清除原账号目录，防止错误继承可用性。
- 凭据只通过 DSH credential service 读取及原生刷新锁更新；状态、日志和测试产物不包含令牌。只把令牌发送至认证提供的 GitHub Copilot HTTPS 端点。

## 查看各模型价格（v1.2.1）

- 在 **设置 → 模型 → github-copilot-live** 卡片内查看 **Copilot 模型价格**。已添加的提供商默认展开；未添加时可以点“查看各模型价格”作只读预览，不会因此启用提供商。
- 仅列出当前可选的聊天模型（过滤策略禁用、选择器隐藏或不支持的模型），显示默认档和长上下文档的输入、输出、缓存读与缓存写价格。支持“刷新价格”、缓存时间及过期提示。
- 聊天模型选择器的候选菜单项徽标精简显示默认档输入/输出单价（如 `入 $2.00 / 出 $10.00`，省略 `/百万 tokens`）；通过官方 `conversation.input.model.label` 插槽，模型被选中后在输入框触发器与一级菜单当前值中隐藏价格徽标（模型政策警告仍保留显示）。

显示单位为 **USD 等值 / 每百万 tokens**。按官方实现，新 tiered `token_prices` 为每个 `batch_size` token 的 AI credits：乘 `1000000 / batch_size`，再除以 100 得美元。旧 flat 格式还必须先除以 `1e9`；高级请求倍率是另一种旧制计费，不冒充 token 单价。缺省批次按官方约定为 1M，显式无效批次不归一化；缺失/无效价格显示“—/未提供”，不是免费；极小非零价格不显示成零。

[GitHub 官方模型价格表](https://docs.github.com/en/copilot/reference/copilot-billing/models-and-pricing)与[AI credits 说明](https://docs.github.com/en/copilot/concepts/billing-and-usage/individuals/billing)确认 **1 AI credit = $0.01 USD**。原始编码、字段别名和批次归一化依据[官方 VS Code 实现](https://github.com/microsoft/vscode/blob/b37ee54558593263e8e1a61bd4c102ad82dceefd/extensions/copilot/src/extension/conversation/common/languageModelAccess.ts)。模型费率来自账号在线 API，不硬编码文档促销价格。

**标价不是最终账单。** 套餐额度、缓存、促销、上下文档位及折扣仍会影响计费；API 返回值与官方网页可能不同，插件不会偷偷按网页覆盖接口数据，也不推测差异必然由旧版本 header 引起。保留服务器版本/计费提示，并提供官方参考链接。`context_max`/`max_prompt_tokens` 是该价格档的输入上界，不覆盖模型总上下文，也不做未经证实的分段累进费用估算。

## 配置

插件的所有字段均在 Cordis Config schema 中声明，可通过 DSH 插件配置编辑。

| 字段 | 默认值 | 含义 |
| --- | --- | --- |
| `providers` | `{}` | 用户手动添加的配置；仅 `github-copilot-live` 子项存在时激活入口；此字段可通过原生 Settings 实时保存 |
| `refreshIntervalSeconds` | 300 | 添加后的后台检查间隔 |
| `cacheTtlSeconds` | 60 | 目录缓存 TTL |
| `autoProbeCapabilities` | true | 自动探测未知能力并允许手动重验。关闭后仅使用在线目录和 pi 声明 |
| `capabilityTtlSeconds` | 2592000 | 探测结果逐项缓存 30 天 |
| `capabilityRetrySeconds` | 86400 | 结果不确定时默认等一天再尝试。网络故障至少等一个目录刷新周期，限流还遵守上游等待时间 |
| `capabilityProbeTimeoutMs` | 90000 | 单个模型的整组探测时限，单位为毫秒 |
| `requestTimeoutMs` | 20000 | 目录请求超时 |
| `streamIdleTimeoutMs` | 300000 | 推理流空闲超时 |
| `apiVersion` | `2026-06-01` | Copilot API 版本 |
| `webSearch` | true | 仅在已添加实时提供商的情况下注册 Copilot 网页搜索 |
| `webSearchFallbackModel` | 空字符串 | 用于普通工具调用的 GPT 模型 ID。留空时按目录默认档输入单价、输出单价和 ID 排序，忽略未确认策略的模型。指定 ID 不可用时直接报错 |
| `webSearchFallbackMaxCalls` | 3 | 每次普通工具搜索的上游动作上限，允许初查、补查和打开来源 |
| `includeHiddenModels` | false | 包含 API 标为选择器隐藏的聊天模型；仍过滤明确禁用/不兼容模型 |
| `fallbackContextWindow` | 128000 | 未提供容量且无精确本地元数据时的保守回退 |
| `fallbackMaxTokens` | 8192 | 未提供输出上限且无精确本地元数据时的保守回退 |

回退值会在诊断状态中明确标注，不能当作服务器已确认的能力。Copilot 订阅、额度、组织策略和模型条款由 GitHub 控制，目录出现模型不等于付费推理已成功。

## 诊断与测试

诊断接口由 DSH Connection 认证保护。`GET /api/copilot-live/status` 返回 `capabilityProbes` 队列状态和各模型的 `capabilities`，可加 `?model=<模型ID>` 查看 DSH 最终解析的参数。`POST /api/copilot-live/refresh` 刷新目录，仍然使用有效的能力缓存。`POST /api/copilot-live/recheck?model=<模型ID>` 需携带 `X-Copilot-Live-Recheck: 1` 请求头，HTTP 202 表示请求已受理。接口不会更改 GitHub 模型政策。

本地开发测试使用当前 DSH 安装已有的库，不修改 profile 包管理文件：

```sh
DSH_RUNTIME_ROOT=/absolute/path/to/dsh-install npm test
DSH_RUNTIME_ROOT=/absolute/path/to/dsh-install npm run probe
# 在隔离端口验证未登录、访客和所有者权限，读取实时目录
DSH_RUNTIME_ROOT=/absolute/path/to/dsh-install node --import ./scripts/runtime-loader.mjs --test scripts/search-host.mjs
# 需要已登录的账号。实际执行原生搜索和普通工具搜索，会使用 Copilot 额度
DSH_RUNTIME_ROOT=/absolute/path/to/dsh-install node --import ./scripts/runtime-loader.mjs scripts/search-live.mjs
# 如目录中有 nativeWebSearch 为 false 的模型，设置 COPILOT_CLIENT_MODEL 后可测试普通工具路径
COPILOT_CLIENT_MODEL="${COPILOT_CLIENT_MODEL:?请指定普通工具模型}" DSH_RUNTIME_ROOT=/absolute/path/to/dsh-install node --import ./scripts/runtime-loader.mjs scripts/search-client.mjs
```

`probe` 只保存官方模型元数据到开发产物目录，凭据不会进入产物。测试/探测脚本不包含在发行包内。

安装通过 DSH 插件管理器选择本目录；关闭或卸载本插件只移除实时入口，原有提供商和登录记录保持不变。源码和原创同步图标均采用 MIT 许可证。
