<p align="center">
  <img src="assets/branding/dsh-banner.webp" alt="DSH Archive Manager" width="100%">
</p>

<div align="center">

# DSH Archive Manager

  **在 DeepSeek Harness 中安全管理已归档会话**

  [简体中文](README.zh-CN.md) · [English](README.en.md) · [日本語](README.ja.md) · [Español](README.es.md) · [Français](README.fr.md) · [Deutsch](README.de.md) · [Русский](README.ru.md) · [Português](README.pt.md)

  [更新日志](CHANGELOG.zh-CN.md) · [Apache-2.0](LICENSE)

  [![许可证：Apache-2.0](https://img.shields.io/badge/许可证-Apache--2.0-blue.svg)](LICENSE)
  [![DSH Web Plugin](https://img.shields.io/badge/DSH%20Web-Plugin-0f766e.svg)](https://github.com/MichengAI/dsh-archive-manager)
  [![DSH 支持至 0.2.3-alpha.4](https://img.shields.io/badge/DSH-%E6%94%AF%E6%8C%81%E8%87%B3%200.2.3--alpha.4-2563eb.svg)](#安装)
</div>

> **oh-my-dsh 本地维护版** `@local/dsh-archive-manager`，基于 [MichengAI/dsh-archive-manager v1.6.0](https://github.com/MichengAI/dsh-archive-manager/tree/c19d51dd420ab7a69b07ad0119cbc731aa6f0614)，沿用 [Apache-2.0](LICENSE) 许可。

跨工作区移动空闲会话后，可在原标签页继续发送消息。已打开的其他标签页会同步工作目录，未发送的草稿会保留。本分支在 DSH Web `0.2.3-alpha.4` 上验证。

## 分叉到工作区

- 在侧栏右键普通会话，选择「分叉到工作区…」，继承到最近一轮已完成的对话。
- 在某轮回复末尾选择「分支到工作区」，只继承到这一轮。之后的消息留在原会话中。
- 选择已登记的工作区，或点「选择其他文件夹…」添加工作区，再点「分叉并打开」。新会话有独立 ID，沿用源会话预设，标题编号递增。原会话保留在原工作区。
- 已移动过的会话也能分叉。新分支会同步实际工作目录，可以继续发消息或再次移动。

## 功能概览

把暂时不用的会话收起来，需要时再找回，让日常任务列表更清爽。

- **双入口与宽屏视图**：可在「设置 → 归档会话」管理，也可开启左侧主导航栏图标，在主工作区展开居中大面板。
- **归档与恢复**：支持单条会话归档、整工作区一键归档、跨项目批量归档，以及单条或批量恢复并直接打开。
- **全文检索与快速预览**：统一支持标题与历史消息正文搜索，支持按项目、收藏与日期范围组合筛选并切换排序；无需恢复即可快速预览上下文（支持 Markdown 排版与原文高亮切换）。
- **收藏与闲置会话整理**：支持星标收藏与「只看收藏」筛选；可按闲置天数预览并批量归档不活跃会话，自动保护运行中、等待交互与已收藏的会话，并支持撤回本次批量归档。
- **侧栏快捷菜单与跨工作区移动**：直接在侧栏工作区或会话行右键唤起操作菜单，支持收藏、归档、将普通会话移动到其他工作区，以及复制或打开工作区目录。
- **孤儿子代理清理与永久删除**：自动检测母会话已删除的残留子代理并一键清理；支持二次确认后永久删除不再需要的会话与日志。
- **多语言与反向代理适配**：完整支持 DeepSeek Harness 官方 8 门内置语言，跟随系统浅色/深色主题，并支持带路径前缀的反向代理部署。

## 界面预览

### 1. 归档管理面板

在「设置 → 归档会话 → 已归档」检索、筛选、收藏、快速预览、恢复或清理会话：

![已归档会话：统一检索筛选、收藏与紧凑列表](assets/screenshots/archived-sessions.webp)

切换到「未归档」，按闲置天数预览整理建议，或按项目批量归档：

![未归档会话：智能闲置整理与项目批量归档](assets/screenshots/unarchived-sessions.webp)

### 2. 主工作区大面板（侧边栏直达）

开启侧边栏入口后，点击左侧主导航即可在主工作区展开完整大面板：

![主工作区大面板：侧边栏独立入口居中视图](assets/screenshots/main-view-panel.webp)

### 3. 侧边栏右键与跨工作区移动菜单

在侧边栏工作区行或会话行右键，即可唤起快捷操作菜单与跨工作区移动子菜单：

| 工作区快捷菜单（复制/打开目录） | 会话跨工作区移动 |
| :---: | :---: |
| <img src="assets/screenshots/workspace-context-menu.webp" alt="工作区操作菜单" width="100%"> | <img src="assets/screenshots/session-move-menu.webp" alt="会话移动菜单" width="100%"> |

## 安装

在 oh-my-dsh 根目录执行。两个版本共用 `ui-workspace-archive-manager` 入口。若当前 profile 装有上游包，先移除它。

```sh
dsh plugin --profile web remove @michengai/dsh-archive-manager
dsh plugin --profile web add "$PWD/plugins/dsh-archive-manager"
```

自 `1.6.0-oh.2` 起，分叉功能已集成。若还安装了独立版，两个入口会优先交给独立版处理。切换到整合版时，确认本地包已安装后执行 `dsh plugin --profile web remove @local/fork-to-workspace`。整合版通过 DSH 的 `workspaceRegistry.forkSessionToWorkspace` 调用宿主，不注册独立版的 `POST /fork-to-workspace/fork` 路由。

安装后重新加载 DSH Web 和浏览器标签页。旧页面若已经显示“会话不可用”，刷新一次即可重新建立会话连接。

## 插件配置

打开 **主界面侧边栏「插件」→ 点击 `Archive Manager` 详情页**，可调整以下选项：

- **入口展示位置 (`entryLocation`)**
  - **两边显示 (`both`)**：在左侧主导航栏和「设置 → 归档会话」同时显示入口。
  - **仅侧边栏 (`sidebar`)**：仅在左侧主导航栏显示图标，隐藏设置页入口。
  - **仅设置 (`settings`)**（默认）：仅在「设置 → 归档会话」中显示。
- **侧栏收藏星标 (`sidebarFavoriteStar`)**
  - **全部显示 (`all`)**（默认）：在侧栏会话行悬停或已收藏时显示星标。
  - **仅已收藏 (`favorites`)**：仅在已收藏的会话行常驻显示星标，未收藏会话悬停时不显示。
  - **完全隐藏 (`none`)**：隐藏侧栏会话行上的星标，仍可通过右键菜单收藏并配合「只看收藏」筛选。

## 使用指南

| 操作 | 说明 |
| --- | --- |
| **归档会话** | 在侧栏会话菜单选择「归档会话」，或在「未归档」页勾选后批量归档 |
| **归档工作区 / 项目** | 在侧栏工作区菜单选择「归档工作区」，或在「未归档」页点击分组右侧「…」归档整组（不受搜索筛选影响） |
| **搜索与筛选** | 搜索框默认同时检索标题与消息正文，可组合「只看收藏」、排序方式、项目与日期范围筛选（日期选择器支持键盘方向键与预设） |
| **快速预览** | 点击搜索命中片段或「更多 → 快速预览」，无需恢复即可查看上下文与关键词高亮 |
| **查看或恢复对话** | 点击会话标题可在归档状态下查看并继续对话；点击恢复图标或「更多 → 恢复打开」可将对话移回工作区 |
| **收藏会话** | 点击会话行右侧星标或使用侧栏右键菜单收藏，再通过视图菜单「只看收藏」筛选 |
| **整理闲置会话** | 在「未归档」页设定闲置天数（1～36500）并预览候选，确认后批量归档；关闭或刷新页面前可点击「撤回本次归档」 |
| **跨工作区移动** | 在侧栏会话右键菜单选择「移动到工作区」，将普通会话迁移到其他已登记工作区 |
| **清理孤儿子代理** | 若检测到母会话已删除的无主子代理，整理区域会显示空间占用并支持一键清理 |
| **重建缺失列表缓存** | 若检测到部分会话缺少官方列表缓存，整理区域会按需显示「重建列表缓存」卡片，点击即可只读日志修复标题等列表信息 |
| **永久删除** | 勾选会话后点击「删除」（或使用侧栏右键菜单），二次确认后彻底清除日志与缓存 |
| **复制会话 ID** | 在「更多」菜单选择「复制会话 ID」 |

### 注意事项

- **收藏与闲置保护**：收藏状态保存在宿主数据中，归档或恢复不会丢失。闲置整理会自动排除已收藏、当前打开、正在运行及等待交互的会话；已收藏会话仍可手动归档。没有定时后台自动归档。
- **搜索范围**：正文搜索包含用户与助手消息文本，不包含工具输出、附件、推理或系统消息。插件不建立持久化全文索引，会话较多时建议先按项目、日期或收藏缩小范围。
- **官方侧栏搜索的正文补充**：宿主自带的侧栏搜索框使用整词短语匹配且不对中文分词，因此搜「侧边栏」时可能漏掉正文里的「自带的侧边栏」或英文词内子串。插件启用后会在官方结果不足一页（或未开启官方全文索引）时，按最近活跃顺序自动补充检索最近 200 个未归档普通会话的正文字面命中（排除空白、子智能体和旁路会话）；检索受短时响应上限约束（超出会话或超时可能只覆盖较近对话，不会提示“未扫完”），超出单页上限时保留「缩小搜索范围」提示，失败时静默保留官方结果。
- **批量操作与撤回**：批量归档、恢复或删除如遇单项失败会跳过继续并支持只重试失败项；「撤回本次归档」仅在当前管理页面未关闭或刷新前有效；永久删除无法撤回。

## 常见问题

### 安装后找不到入口？

先重启 DSH Web 并硬刷新浏览器（`Ctrl+Shift+R`），确认安装到了当前使用的 profile。若仍未显示，可执行以下命令检查配置中是否包含 `ui-workspace-archive-manager`，且未在 profile 的 `cordis.patch.yml` 中禁用官方 `workspace`、`session-projection-cache` 或 `ui-workspace`：

```powershell
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$OutputEncoding = [System.Text.Encoding]::UTF8

dsh --profile web --dump-config
```

### 归档和永久删除有什么区别？

归档只是把会话收起来，随时可以恢复。**永久删除无法撤销**，会彻底清除该会话的日志、缓存与附件（不会删除你的项目工作目录），删除前需要再次确认。

## 从源码安装

```sh
cd plugins/dsh-archive-manager
pnpm install --frozen-lockfile
pnpm test
```

修改 `src/` 后运行 `pnpm test`，它会执行类型检查、重新生成 `lib/` 并运行插件测试。请连同生成的 `lib/` 一起保存，确保本地安装可直接加载。

### 移动会话的兼容性

DSH 释放会话时会通过 `api-session/removed` 通知所有页面。收到通知的页面会禁用已打开的输入框，并断开共享投影。移动只需临时释放写入句柄，所以本分支在释放期间暂缓该 ID 的通知。原 ID 成功重挂或回滚后恢复时丢弃通知，重挂失败时补发。宿主的 `session/disposed` 仍照常执行。

跨目录移动时，插件在工作区登记前用宿主写入句柄追加 `workspace-root/change`，让连续移动也产生新的事件序号。写入失败时恢复原文件。与 DSH 原生切换工作目录一致，事件选择目标本地环境。升级 DSH 时需复查 `SessionController` 的事件转发和写入句柄契约。

### 浏览器回归

在插件目录设置 `DSH_DIR` 为已安装的 `@deepseek-ai/dsh` 包目录，`CHROMIUM_PATH` 为 Chromium 可执行文件。若本地无法直接导入 `playwright-core`，将 `PLAYWRIGHT_CORE_PATH` 指向它的 `index.mjs`。执行 `node test/e2e/move-web.mjs` 测试 Standard 模式，执行 `CODEX_BUNDLE=../dsh-codex-mode node test/e2e/move-web.mjs` 测试本仓库的 Codex 模式。脚本使用临时 profile、独立端口和模拟模型，验证两个标签页中的连续移动、草稿、侧栏与指定轮次分叉、目录选择、续聊、刷新与删除。

## 许可证

本项目沿用 [Apache License 2.0](LICENSE)。分叉功能改编自 [TideDra/dsh-fork-to-workspace](https://github.com/TideDra/dsh-fork-to-workspace)，保留其 [MIT 许可](LICENSE.fork-to-workspace)。
