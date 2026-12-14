# Persistent 与子代理消息的隔离验证

2026-12-14，分支 `fix/codex-persistent-relay`，基线 263f8a3。[脱敏记录](persistent-relay-e2e.json) 中的 `previous_calls` 是该请求携带的历史调用，不能用它统计新调用次数。未指定 effort 时记录为 null。

## 真实 DSH Web 与 Copilot

每轮启动独立的 DSH 0.2.3-alpha.4 Web 进程，使用临时 DSH_HOME、空工作目录、独立浏览器上下文和随机本地端口。通过 Plugin Manager 安装工作树插件。沿用本机已有的 Copilot 登录，由单独的 Cordis 上下文提供真实 github-copilot-live 适配器。主会话从 Chromium 页面发送任务，第二个会话通过同一隔离宿主的 Session Controller 发送。未加载日常 Web 配置下的全部第三方插件。

最终轮 24 个 Responses 请求全部为 HTTP 200，页面没有抛出异常。验证了实际答复、消息类型和开关，不只检查 HTTP 状态。

| 步骤 | 观察结果 |
|---|---|
| GPT-6.3 Astra 点击 Persistent，再刷新页面 | 仍启用；发送 disabled、时间提醒与任务预算；17 + 29 得到 46 |
| 开启 Ultra | Persistent 同步退出，发送撤销指令与 xhigh |
| Astra 创建无历史 leaf，要求子代理用 send_message 回传 137 + 246 | 收到 MA-383，双向消息均由 input_text 和 encrypted_content 组成 |
| 另一个 GPT-6.1 Terra 会话也创建 leaf，计算 300 − 76 | 收到 T-224 |
| 两个会话并发向各自的 leaf 追加“上个结果加 41” | 分别收到 NEW-424、NEW-265 |
| 开启 Persistent，切至 GPT-6.1 Sol，使用全历史 Fork 计算 82 + 29 | 开关隐藏，命令拒绝开启；子代理没有继承过期 Ultra，收到 LEAF-111 |
| 切回 Astra，通过输入框执行 /persistent on、status、off | 默认关闭，三条命令依次显示 ON、ON、OFF；另一会话保持关闭 |

早期实测曾暴露无命名空间的密文、同名子代理冲突和旧模式继承。以上为修复后重跑的结果。浏览器刷新验证了会话投影，未模拟真实 Copilot 掉线或连续运行 24 小时。

## 仓库回归

在插件目录使用 Node 26、DSH 0.2.3-alpha.4、原生 Codex CLI 0.177.4。五项仓库测试（unit、Web、QA、wire payload、Responses adapter）分别退出 0。

```bash
npm test
python3 test/compare-responses.py /tmp/codex-relay-pairs --capture --out /tmp/codex-relay-result.json
```

第二条命令使用本地脚本化 SSE。CLI 的 goals 工具按 headless 预设的配置关闭。64 组按[既有规则](wire-recheck-1.1.1.md)与原版比较通过，包括显式加密、隐式加密、显式明文。另有 3 组故意省略 namespace：原版拒绝，DSH 按 Copilot 实际格式接收并投递。这三组仅验证兼容行为。两条命令均不复现上面的线上推理。
