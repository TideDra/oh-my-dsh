//! Adapted from TideDra/dsh-fork-to-workspace (MIT, see LICENSE.fork-to-workspace).
import { randomUUID } from "node:crypto";
import type { Context } from "@deepseek-ai/cordis";
import * as agentApi from "@deepseek-ai/dsh-agent";
import { errorCode, errorMessage } from "./contracts.js";
import type { ForkInput, ForkResult } from "./fork-contract.js";

interface ForkEvent {
	type: string;
	seq: number;
	time: number;
	surfaceOp?: string;
	data?: { title?: string; inherited?: boolean };
}
interface Observation {
	header: { origin?: string; agentPreset?: string; delegationDepth?: number };
	projections?: { values: { agentPreset?: string; title?: string } };
	events: readonly ForkEvent[];
	persistedEventCount?: number;
	data?: { fork(id: string, options: { at: number; meta: ChildMeta }): Promise<unknown> };
	[Symbol.dispose](): void;
}
interface ChildMeta { cwd: string; agentPreset?: string }
interface AgentOptions { agentOptions: { provider: string; model: string }; setup(ctx: Context): Promise<void> }
interface Child { agent: { session: unknown } }
interface ForkServices {
	workspaceRegistry: { get(id: string): { id: string; path: string; attachSession(id: string): Promise<void> } | undefined };
	sessions: { get(id: string): unknown };
	sessionPersistence: { stat(id: string): Promise<{ formatStatus?: string } | undefined> };
	sessionQuery: { observeSession(id: string): Promise<Observation> };
	agentDefaultModel: { currentSelection(): AgentOptions["agentOptions"] };
	agentPresets: { resolve(id?: string): Promise<{ id: string }>; mount(ctx: Context, id: string): Promise<void> };
	agents: {
		createFromData?(data: unknown, options: AgentOptions & { mode: "create" }): Promise<Child>;
		create(options: AgentOptions & {
			sessionId: string; seed: ForkEvent[]; inheritedEventCount: number;
			parentSource?: { sessionId: string; endSeq: number }; meta: ChildMeta & { isSeeded: true };
		}): Promise<Child>;
	};
	sessionTitle: { rename(session: unknown, title: string): unknown };
	workingDirectory: { set(agent: Child["agent"], cwd: string): Promise<unknown> };
}
export interface ForkContext {
	get<K extends keyof ForkServices>(key: K): ForkServices[K] | undefined;
}

// Match SessionController's inclusive cut. The next queued prompt is not part of a completed turn.
function latestBoundary(events: readonly ForkEvent[]) {
	let at = events.length - 1;
	while (at >= 0 && events[at].type !== "turn/end") --at;
	if (at < 0) return undefined;
	for (let i = at + 1; i < events.length; ++i) {
		const event = events[i];
		if (event.type === "turn/start" || event.type === "agent/inbox/spliced" ||
			(event.type === "user/message" && event.surfaceOp === "append")) break;
		at = event.seq;
	}
	return at;
}

function forkTitle(source: Observation, at: number) {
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
	return title.slice(0, suffix.index) + (suffix[1] ? `(${next})` : `（${next}）`);
}

async function createChild(ctx: ForkContext, source: Observation, input: ForkInput, id: string, cwd: string, at: number) {
	const agents = ctx.get("agents");
	const selection = ctx.get("agentDefaultModel")?.currentSelection();
	if (!agents || !selection) throw new Error("Agent services unavailable");
	const presets = ctx.get("agentPresets");
	const presetId = source.projections?.values.agentPreset ?? source.header.agentPreset;
	const agentPreset = presets ? (await presets.resolve(presetId)).id : presetId;
	const meta = { cwd, ...(agentPreset === undefined ? {} : { agentPreset }) };
	const { provider, model } = selection;
	const options: AgentOptions = {
		agentOptions: { provider, model },
		async setup(agentCtx) {
			agentApi.installModelSelection?.(agentCtx);
			if (agentPreset !== undefined) await presets?.mount(agentCtx, agentPreset);
		},
	};
	if (source.data?.fork && agents.createFromData) {
		const data = await source.data.fork(id, { at, meta });
		return agents.createFromData(data, { ...options, mode: "create" });
	}
	// Older DSH releases accept an explicit seed instead of SessionData.
	const endSeq = at + 1;
	const seed = source.events.slice(0, endSeq);
	seed.push({ type: "session/end-seed", seq: endSeq, time: source.events[at].time, data: { inherited: true } });
	return agents.create({
		...options, sessionId: id, seed, inheritedEventCount: endSeq, meta: { ...meta, isSeeded: true },
		...(source.persistedEventCount === undefined || source.persistedEventCount >= endSeq
			? { parentSource: { sessionId: input.sessionId, endSeq } } : {}),
	});
}

export async function forkSessionToWorkspace(ctx: ForkContext, input: ForkInput): Promise<ForkResult> {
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
	let source: Observation;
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
		if (at === undefined || source.events[at]?.seq !== at ||
			(atSeq !== undefined && source.events[at].type !== "turn/end")) {
			return { ok: false, code: "session/fork-unavailable", message: "No completed turn at this boundary" };
		}
		const id = `session-${randomUUID()}`;
		const { agent } = await createChild(ctx, source, input, id, workspace.path, at);
		try {
			// A workspace-root/change in the inherited log overrides the new header.
			await ctx.get("workingDirectory")?.set(agent, workspace.path);
			await workspace.attachSession(id);
		} catch (error) {
			// Publication already happened. Return the ID so the UI can identify the child without retrying creation.
			return { ok: false, code: "session/workspace-attach-failed", sessionId: id, message: errorMessage(error) };
		}
		const title = forkTitle(source, at);
		if (title) {
			try { await ctx.get("sessionTitle")?.rename(agent.session, title); }
			catch { /* A failed title update does not invalidate the fork. */ }
		}
		return { ok: true, sessionId: id, workspaceId, cwd: workspace.path };
	} finally {
		source[Symbol.dispose]();
	}
}
