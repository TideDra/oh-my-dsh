# @local/dsh-session-wire-slim

Host-side Web session wire slimming plugin for DeepSeek Harness (DSH).

## What It Solves

Long multi-hundred-step sessions using encrypted reasoning models (such as GPT-6 / Copilot `replayState`) can accumulate 80–100+ MB of non-compressible base64 `replayState` ciphertext and redundant raw SSE chunks inside `session/follow` and `session/events` snapshots, stalling WebSocket connections over reverse proxies or FRP tunnels.

`@local/dsh-session-wire-slim` intercepts outgoing Web RPC/stream responses (`session/follow`, `session/events`, `session/observeEvent`, `session/wait`) in memory without modifying persisted `.jsonl.zstd` logs or live Host `Session` objects:

1. Strips `replayState` from `assistant/message` (`data.message.source.replayState` and `data.stream` `finish` chunks) and live `assistant-stream` `finish` chunks (never rendered by the Web UI).
2. Compacts settled `assistant/message` `data.stream` arrays to exact TTFT, visible-text, `usage`, and `finish` anchors so Trajectory timing and token usage remain 100% accurate while shrinking ~95 MB snapshots down to ~1–2 MB (~300 KB deflated).
