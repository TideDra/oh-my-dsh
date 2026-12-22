//! Adapted from TideDra/dsh-fork-to-workspace (MIT, see LICENSE.fork-to-workspace).
import { randomUUID } from "node:crypto";
import * as agentApi from "@deepseek-ai/dsh-agent";
import { errorCode, errorMessage } from "./contracts.js";
function latestBoundary(events) {
  let at = events.length - 1;
  while (at >= 0 && events[at].type !== "turn/end") --at;
  if (at < 0) return void 0;
  for (let i = at + 1; i < events.length; ++i) {
    const event = events[i];
    if (event.type === "turn/start" || event.type === "agent/inbox/spliced" || event.type === "user/message" && event.surfaceOp === "append") break;
    at = event.seq;
  }
  return at;
}
function forkTitle(source, at) {
  let title = source.projections?.values.title;
  for (let i = at; i >= 0; --i) {
    const event = source.events[i];
    if (event.type === "session/title" && event.data?.title?.trim()) {
      title = event.data.title;
      break;
    }
  }
  if (!title) return;
  const suffix = /\((\d+)\)$|（(\d+)）$/u.exec(title);
  if (!suffix) return title + " (1)";
  const next = BigInt(suffix[1] ?? suffix[2]) + 1n;
  return title.slice(0, suffix.index) + (suffix[1] ? `(${next})` : `\uFF08${next}\uFF09`);
}
async function createChild(ctx, source, input, id, cwd, at) {
  const agents = ctx.get("agents");
  const selection = ctx.get("agentDefaultModel")?.currentSelection();
  if (!agents || !selection) throw new Error("Agent services unavailable");
  const presets = ctx.get("agentPresets");
  const presetId = source.projections?.values.agentPreset ?? source.header.agentPreset;
  const agentPreset = presets ? (await presets.resolve(presetId)).id : presetId;
  const meta = { cwd, ...agentPreset === void 0 ? {} : { agentPreset } };
  const { provider, model } = selection;
  const options = {
    agentOptions: { provider, model },
    async setup(agentCtx) {
      agentApi.installModelSelection?.(agentCtx);
      if (agentPreset !== void 0) await presets?.mount(agentCtx, agentPreset);
    }
  };
  if (source.data?.fork && agents.createFromData) {
    const data = await source.data.fork(id, { at, meta });
    return agents.createFromData(data, { ...options, mode: "create" });
  }
  const endSeq = at + 1;
  const seed = source.events.slice(0, endSeq);
  seed.push({ type: "session/end-seed", seq: endSeq, time: source.events[at].time, data: { inherited: true } });
  return agents.create({
    ...options,
    sessionId: id,
    seed,
    inheritedEventCount: endSeq,
    meta: { ...meta, isSeeded: true },
    ...source.persistedEventCount === void 0 || source.persistedEventCount >= endSeq ? { parentSource: { sessionId: input.sessionId, endSeq } } : {}
  });
}
async function forkSessionToWorkspace(ctx, input) {
  const { sessionId, workspaceId, atSeq } = input;
  const workspace = ctx.get("workspaceRegistry")?.get(workspaceId);
  if (!workspace?.path?.trim()) return { ok: false, code: "workspace/not-found", message: "Workspace not found" };
  if (input.allowMigration === false && !ctx.get("sessions")?.get(sessionId)) {
    const stored = await ctx.get("sessionPersistence")?.stat(sessionId);
    if (stored?.formatStatus === "migration-required" && !ctx.get("sessions")?.get(sessionId)) {
      return { ok: false, code: "session/migration-required", message: "Open the source session to finish migration" };
    }
  }
  const query = ctx.get("sessionQuery");
  if (!query) throw new Error("Session query unavailable");
  let source;
  try {
    source = await query.observeSession(sessionId);
  } catch (error) {
    if (errorCode(error) === "SESSION_QUERY_SESSION_NOT_FOUND") {
      return { ok: false, code: "session/not-found", message: "Source session not found" };
    }
    throw error;
  }
  try {
    if (source.header.origin === "subagent" || (source.header.delegationDepth ?? 0) > 0) {
      return { ok: false, code: "session/subagent-owned", message: "Cannot fork a subagent session" };
    }
    if (source.header.origin === "side") return { ok: false, code: "session/side", message: "Cannot fork a side conversation" };
    const at = atSeq ?? latestBoundary(source.events);
    if (at === void 0 || source.events[at]?.seq !== at || atSeq !== void 0 && source.events[at].type !== "turn/end") {
      return { ok: false, code: "session/fork-unavailable", message: "No completed turn at this boundary" };
    }
    const id = `session-${randomUUID()}`;
    const { agent } = await createChild(ctx, source, input, id, workspace.path, at);
    try {
      await ctx.get("workingDirectory")?.set(agent, workspace.path);
      await workspace.attachSession(id);
    } catch (error) {
      return { ok: false, code: "session/workspace-attach-failed", sessionId: id, message: errorMessage(error) };
    }
    const title = forkTitle(source, at);
    if (title) {
      try {
        await ctx.get("sessionTitle")?.rename(agent.session, title);
      } catch {
      }
    }
    return { ok: true, sessionId: id, workspaceId, cwd: workspace.path };
  } finally {
    source[Symbol.dispose]();
  }
}
export {
  forkSessionToWorkspace
};
