<p align="center">
  <img src="assets/branding/dsh-banner-en.webp" alt="DSH Archive Manager" width="100%">
</p>

<div align="center">

  # DSH Archive Manager

  **Safely manage archived sessions in DeepSeek Harness**

  [简体中文](README.zh-CN.md) · [English](README.en.md) · [日本語](README.ja.md) · [Español](README.es.md) · [Français](README.fr.md) · [Deutsch](README.de.md) · [Русский](README.ru.md) · [Português](README.pt.md)

  [Changelog](CHANGELOG.md) · [Apache-2.0](LICENSE)

  [![License: Apache-2.0](https://img.shields.io/badge/License-Apache--2.0-blue.svg)](LICENSE)
  [![DSH Web Plugin](https://img.shields.io/badge/DSH%20Web-Plugin-0f766e.svg)](https://github.com/MichengAI/dsh-archive-manager)
  [![DSH supported through 0.2.3-alpha.4](https://img.shields.io/badge/DSH-up%20to%200.2.3--alpha.4-2563eb.svg)](#installation)
</div>

> **oh-my-dsh** · `@local/dsh-archive-manager` · Fork of [MichengAI/dsh-archive-manager v1.6.0](https://github.com/MichengAI/dsh-archive-manager/tree/c19d51dd420ab7a69b07ad0119cbc731aa6f0614) · [Apache-2.0](LICENSE)

## Fork to workspace

Right-click a session and choose **Fork to workspace…** to include its latest completed turn. To branch at a particular turn, use **Branch to workspace** under that reply. Pick a workspace or choose another folder, then select **Fork & open**. The child has a new ID and inherits the agent preset. The original stays in its workspace. A child can be moved again.

## Overview

Put inactive conversations away and find them again when needed, keeping everyday task lists tidy.

- **Dual entry points & wide workspace view**: Manage sessions from **Settings → Archived sessions**, or enable the primary sidebar icon to open a full centered panel in the main workspace.
- **Archive & restore**: Archive individual chats, all chats in a workspace, or cross-project batches, and restore or restore-and-open sessions seamlessly.
- **Full-text search & quick preview**: Search across conversation titles and message history together, combine project, favorites, and date-range filters with flexible sorting, and preview context in Markdown or highlighted source text without restoring.
- **Favorites & idle cleanup**: Star important conversations and filter with **Favorites only**; preview and archive idle chats by day threshold while automatically protecting running tasks, pending interactions, and starred chats, with instant batch undo.
- **Sidebar actions & cross-workspace move**: Right-click workspace or session rows in the sidebar to favorite, archive, move standard sessions between workspaces, or copy/open workspace folders.
- **Orphan subagent cleanup & permanent deletion**: Detect and clean up leftover subagents whose parent sessions were deleted externally, and permanently purge unwanted sessions and logs after confirmation.
- **Multilingual & reverse proxy ready**: Supports all 8 built-in DeepSeek Harness languages, follows light/dark themes, and works behind path-prefixed reverse proxies.

## Screenshots

### 1. Archive Management Panel

Search, favorite, preview, restore, and clean up in **Settings → Archived sessions → Archived**:

![Archived: shared search filters, favorites, and compact rows](assets/screenshots/archived-sessions.webp)

Switch to **Unarchived** for idle cleanup previews and project-level batch archiving:

![Unarchived: smart idle cleanup and project archiving](assets/screenshots/unarchived-sessions.webp)

### 2. Main Workspace Panel (Direct Sidebar Entry)

With the sidebar entry enabled, click the icon in the left navigation bar to open the full workspace view:

![Main Workspace Panel: dedicated sidebar entry centered view](assets/screenshots/main-view-panel.webp)

### 3. Sidebar Context & Move Menus

Right-click any workspace or session row in the sidebar for quick actions and cross-workspace session moving:

| Workspace Actions (Copy/Open Folder) | Move Session Across Workspaces |
| :---: | :---: |
| <img src="assets/screenshots/workspace-context-menu.webp" alt="Workspace Actions Menu" width="100%"> | <img src="assets/screenshots/session-move-menu.webp" alt="Move Session Menu" width="100%"> |

## Installation

Run from the root of oh-my-dsh. Remove the upstream package first if it is installed. Both versions register the same DSH entry.

```sh
dsh plugin --profile web remove @michengai/dsh-archive-manager
dsh plugin --profile web add "$PWD/plugins/dsh-archive-manager"
```

Starting with `1.6.0-oh.2`, the standalone fork plugin takes precedence while both are installed. Once the local Archive Manager is installed, remove the standalone bundle with `dsh plugin --profile web remove @local/fork-to-workspace` to switch to the integrated implementation. It uses the DSH gateway method `workspaceRegistry.forkSessionToWorkspace`. Only the standalone plugin registers `POST /fork-to-workspace/fork`.

## Plugin Configuration

Open **Sidebar → Plugins → `Archive Manager`** to configure:

- **Entry placement (`entryLocation`)**
  - **Both (`both`)**: Show the navigation icon in the left sidebar and keep **Settings → Archived sessions**.
  - **Sidebar only (`sidebar`)**: Show the icon in the left sidebar and hide the entry in Settings.
  - **Settings only (`settings`)** (Default): Keep the entry only under **Settings → Archived sessions**.
- **Sidebar favorite star (`sidebarFavoriteStar`)**
  - **Show all (`all`)** (Default): Show stars on sidebar session rows on hover and when favorited.
  - **Favorites only (`favorites`)**: Always show stars only on favorited sessions; hide hover stars on unstarred rows.
  - **Hide all (`none`)**: Hide favorite stars on sidebar rows (you can still favorite via the context menu and filter with **Favorites only**).

## Usage Guide

| Action | How to do it |
| --- | --- |
| **Archive sessions** | Choose **Archive session** from a sidebar session menu, or select sessions on **Unarchived** for batch archiving |
| **Archive workspace / group** | Choose **Archive workspace** in the sidebar workspace menu, or use the **…** menu on a project group in **Unarchived** (ignores search filters) |
| **Search & filter** | Search matches both titles and message bodies; combine **Favorites only**, sort order, project filter, and date range (calendar popover supports presets and keyboard navigation) |
| **Quick preview** | Click a match snippet or **More → Quick preview** to inspect context with highlights without restoring |
| **View or restore chats** | Click a title to read and continue chatting while keeping it archived; click restore or **More → Restore and open** to unarchive |
| **Favorite chats** | Click the star on any row or use the sidebar context menu, then filter with **Favorites only** in the view menu |
| **Clean up idle chats** | On **Unarchived**, set idle days (1–36,500), preview candidates, and confirm; use **Undo this archive** before closing or refreshing the page |
| **Move across workspaces** | Right-click a standard session in the sidebar and choose **Move to workspace** |
| **Clean up orphan subagents** | When leftover subagents from externally deleted parent sessions are detected, click clean up in the organizer area to reclaim disk space |
| **Rebuild missing list cache** | When sessions lack official list cache entries, click **Rebuild list cache** in the organizer area to read logs read-only and restore titles |
| **Permanent delete** | Select sessions and click **Delete** (or use the sidebar context menu) to permanently purge logs and caches after confirmation |
| **Copy session ID** | Choose **Copy session ID** from the **More** menu |

### Notes

- **Favorites & idle protection**: Favorites are stored by the host and persist across archiving and restoring. Idle cleanup automatically excludes favorites, the open session, running sessions, and pending interactions; starred chats can still be archived manually. There is no automatic background archiving.
- **Search scope**: Full-text search covers user and assistant messages and excludes tool outputs, attachments, reasoning, and system messages. There is no persistent full-text index, so narrowing by project, date, or favorites helps on large histories.
- **Content fallback for the host sidebar search**: The built-in sidebar search uses whole-token phrase matching without CJK segmentation or infix matching, so queries such as `侧边栏` or `side` can miss `自带的侧边栏` or `sidebar`. While enabled, this plugin supplements incomplete or disabled official sidebar search results with literal substring matches across up to the 200 most recently active unarchived standard sessions (excluding blank, subagent, and side sessions) within a short response time limit—older histories beyond that window or time limit are not scanned; it preserves the narrow-your-search indicator when results exceed the page limit and falls back silently to official results on failure.
- **Batch actions & undo**: Batch archive, restore, and delete continue past individual failures and let you retry failed items only. **Undo this archive** is available only while the current management page remains open. Permanent deletion cannot be undone.

## FAQ

### Why is the entry missing after installation?

Restart DSH Web and hard-refresh the browser (`Ctrl+Shift+R`), and confirm you installed into the active profile. If it still does not appear, run the command below to verify `ui-workspace-archive-manager` is present and that your profile's `cordis.patch.yml` is not disabling `workspace`, `session-projection-cache`, or `ui-workspace`:

```powershell
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$OutputEncoding = [System.Text.Encoding]::UTF8

dsh --profile web --dump-config
```

### How is archiving different from permanent deletion?

Archiving tucks a conversation away so you can restore it anytime. **Permanent deletion cannot be undone** and erases the session's logs, cache entries, and attachments (your project working directory is never deleted). Confirmation is always required.

## Install from source

```sh
cd plugins/dsh-archive-manager
pnpm install --frozen-lockfile
pnpm test
```

## License

Licensed under [Apache License 2.0](LICENSE).

[TideDra/dsh-fork-to-workspace](https://github.com/TideDra/dsh-fork-to-workspace) · [MIT](LICENSE.fork-to-workspace)
