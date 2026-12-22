import assert from "node:assert/strict";
import test from "node:test";
import { forkInputSchema } from "../src/fork-contract.js";
import { forkSessionToWorkspace } from "../src/fork-to-workspace.js";

const request = { sessionId: "source", workspaceId: "target", allowMigration: false };

function fixture() {
	const seen = { observed: 0, disposed: 0, attached: [] };
	const source = {
		header: { id: "source", cwd: "/original", agentPreset: "standard" },
		projections: { values: { agentPreset: "codex" } },
		events: [
			{ type: "workspace-root/change", data: { cwd: "/previous" } },
			{ type: "turn/start", data: { turn: 1 } },
			{ type: "session/title", data: { title: "Project（2）" } },
			{ type: "turn/end", data: { turn: 1 } },
			{ type: "turn/start", data: { turn: 2 } },
			{ type: "turn/end", data: { turn: 2 } },
			{ type: "session/title", data: { title: "Report" } },
			{ type: "agent/inbox/spliced" },
			{ type: "turn/start", data: { turn: 3 } },
		].map((event, seq) => ({ ...event, seq, time: 100 + seq })),
		data: {
			async fork(id, { at, meta }) {
				seen.at = at;
				return { header: { id, ...meta } };
			},
		},
		[Symbol.dispose]() { seen.disposed++; },
	};
	async function create({ header }, options) {
		await options.setup({ on: () => () => {} });
		seen.child = { id: header.id, header, cwd: "/previous" };
		return { agent: { id: header.id, session: seen.child } };
	}
	const workspace = { id: "target", path: "/target", async attachSession(id) { seen.attached.push(id); } };
	const services = {
		workspaceRegistry: { get: id => id === workspace.id ? workspace : undefined },
		sessions: { get: () => undefined },
		sessionPersistence: { stat: async () => ({ formatStatus: "current" }) },
		sessionQuery: { async observeSession(id) { assert.equal(id, source.header.id); seen.observed++; return source; } },
		agentDefaultModel: { currentSelection: () => ({ provider: "local", model: "test" }) },
		agentPresets: { resolve: async id => ({ id }), async mount(_, id) { seen.mounted = id; } },
		agents: {
			createFromData: create,
			create(options) {
				seen.legacy = options;
				return create({ header: { id: options.sessionId, ...options.meta } }, options);
			},
		},
		workingDirectory: {
			get: session => session.cwd,
			async set(agent, cwd) { agent.session.cwd = cwd; return cwd; },
		},
		sessionTitle: { rename(session, title) { session.title = title; } },
	};
	const run = overrides => forkSessionToWorkspace({ get: name => services[name] }, { ...request, ...overrides });
	return { source, services, seen, run };
}

test("fork input requires both IDs and a nonnegative safe integer when atSeq is provided", () => {
	for (const atSeq of [-1, 0.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1, "3", null, true]) {
		assert.throws(() => forkInputSchema.parse({ ...request, atSeq }));
	}
	for (const key of ["sessionId", "workspaceId"]) {
		assert.throws(() => forkInputSchema.parse({ ...request, [key]: "  " }));
	}
	assert.throws(() => forkInputSchema.parse({ ...request, allowMigration: "false" }));
	assert.equal(forkInputSchema.parse({ ...request, atSeq: 0 }).atSeq, 0);
});

test("sidebar fork includes completed-turn metadata, excludes queued input and switches the effective directory", async () => {
	const { run, source, seen } = fixture();
	const original = structuredClone(source.events);
	const result = await run();
	assert.equal(result.ok, true);
	assert.notEqual(result.sessionId, request.sessionId);
	assert.equal(result.workspaceId, request.workspaceId);
	assert.equal(result.cwd, "/target");
	assert.deepEqual(seen.attached, [result.sessionId]);
	assert.equal(seen.at, 6);
	assert.equal(seen.child.id, result.sessionId);
	assert.equal(seen.child.header.cwd, result.cwd);
	assert.equal(seen.child.cwd, result.cwd);
	assert.equal(seen.child.header.agentPreset, "codex");
	assert.equal(seen.mounted, "codex");
	assert.equal(seen.child.title, "Report (1)");
	assert.deepEqual(source.events, original);
	assert.equal(source.header.cwd, "/original");
	assert.equal(seen.disposed, 1);
});

test("turn action cuts at the chosen turn/end and increments the title in that prefix", async () => {
	const { run, seen } = fixture();
	assert.equal((await run({ atSeq: 3 })).ok, true);
	assert.equal(seen.at, 3);
	assert.equal(seen.child.title, "Project（3）");
	assert.equal(seen.disposed, 1);
});

test("legacy create receives the exact prefix, inherited marker and persisted parent range", async () => {
	const { run, source, seen, services } = fixture();
	delete source.data;
	delete services.agents.createFromData;
	source.persistedEventCount = source.events.length;
	const result = await run({ atSeq: 3 });
	assert.equal(result.ok, true);
	assert.deepEqual(seen.legacy.seed, [
		...source.events.slice(0, 4),
		{ type: "session/end-seed", seq: 4, time: source.events[3].time, data: { inherited: true } },
	]);
	assert.equal(seen.legacy.inheritedEventCount, 4);
	assert.deepEqual(seen.legacy.parentSource, { sessionId: "source", endSeq: 4 });
	assert.equal(seen.child.header.cwd, "/target");
	assert.deepEqual(seen.attached, [result.sessionId]);
	assert.equal(seen.disposed, 1);
});

test("failed workspace attachment identifies the published child and releases the source", async () => {
	const { run, services, seen } = fixture();
	services.workspaceRegistry.get(request.workspaceId).attachSession = async () => { throw new Error("workspace lost"); };
	const result = await run();
	assert.equal(result.ok, false);
	assert.equal(result.code, "session/workspace-attach-failed");
	assert.equal(result.sessionId, seen.child.id);
	assert.equal(seen.disposed, 1);
});

for (const [label, code, change, observed] of [
	["missing target", "workspace/not-found", f => { f.services.workspaceRegistry.get = () => undefined; }, 0],
	["missing source", "session/not-found", f => {
		f.services.sessionQuery.observeSession = async () => {
			throw Object.assign(new Error("source missing"), { code: "SESSION_QUERY_SESSION_NOT_FOUND" });
		};
	}, 0],
	["cold source requiring migration", "session/migration-required", f => {
		f.services.sessionPersistence.stat = async () => ({ formatStatus: "migration-required" });
	}, 0],
	["subagent", "session/subagent-owned", f => { f.source.header.origin = "subagent"; }, 1],
	["side conversation", "session/side", f => { f.source.header.origin = "side"; }, 1],
	["no completed turn", "session/fork-unavailable", f => { f.source.events.length = 3; }, 1],
	["cut inside a turn", "session/fork-unavailable", () => ({ atSeq: 2 }), 1],
	["missing cut", "session/fork-unavailable", () => ({ atSeq: 42 }), 1],
]) {
	test("rejected workspace fork releases any observation and creates no child: " + label, async () => {
		const f = fixture();
		const result = await f.run(change(f));
		assert.equal(result.ok, false);
		assert.equal(result.code, code);
		assert.equal(f.seen.observed, observed);
		assert.equal(f.seen.disposed, observed);
		assert.equal(f.seen.child, undefined);
		assert.deepEqual(f.seen.attached, []);
	});
}
