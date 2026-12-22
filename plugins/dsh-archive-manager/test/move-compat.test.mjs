import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { symbols } from "@deepseek-ai/cordis";
import { installSessionLifecycle, withReleasedSession } from "../src/session-lifecycle.js";
import { moveSessionToWorkspace } from "../src/session-move.js";

const id = "session-moving";

async function liveFixture(t, { failResume = false, failDispose = false } = {}) {
	const delivered = [];
	const warnings = [];
	// Cordis exposes emit as a mixin. The controller, not the caller's
	// traceable proxy, owns this context.
	const events = Object.create({
		emit(...args) {
			assert.equal(this, events);
			delivered.push(args);
		},
	});
	let agent;
	const agents = {
		get: () => agent,
		async resume() {
			agent = { id, session: { id } };
			return {
				agent,
				async dispose() {
					agent = undefined;
					await Promise.resolve();
					events.emit("api-session/removed", "other");
					events.emit("api-session/status", id, false);
					events.emit("api-session/removed", id);
					if (failDispose) throw new Error("dispose failed");
				},
			};
		},
	};
	t.after(installSessionLifecycle({ agents }));
	await agents.resume({ resumeSessionId: id });
	const sessionController = {
		[symbols.original]: { ctx: events },
		async resolveAgent(sessionId) {
			assert.equal(sessionId, id);
			assert.equal(Object.hasOwn(events, "emit"), false);
			if (failResume) return { error: new Error("resume failed") };
			const handle = await agents.resume({ resumeSessionId: id });
			events.emit("api-session/added", id);
			return handle;
		},
	};
	const ctx = { agents, sessionController, logger: { warn: text => warnings.push(text) } };
	return {
		events, delivered, warnings,
		move: (operation = async () => "ok") => withReleasedSession(ctx, id, operation),
	};
}

test("moving preserves retained sessions and leaves unrelated notifications and later deletions intact", async t => {
	const { events, delivered, move } = await liveFixture(t);
	assert.equal(await move(async () => {
		assert.equal(Object.hasOwn(events, "emit"), false);
		return "moved";
	}), "moved");
	assert.deepEqual(delivered, [
		["api-session/removed", "other"],
		["api-session/status", id, false],
		["api-session/added", id],
	]);
	assert.equal(await move(), "ok");
	events.emit("api-session/removed", id);
	assert.deepEqual(delivered.filter(([name, key]) => name === "api-session/removed" && key === id),
		[["api-session/removed", id]]);
});

for (const failDispose of [false, true]) {
	test("a restored session stays live after " + (failDispose ? "disposal" : "migration") + " fails", async t => {
		const { events, delivered, move } = await liveFixture(t, { failDispose });
		await assert.rejects(move(async () => { throw new Error("move failed"); }), failDispose ? /dispose failed/ : /move failed/);
		assert.equal(Object.hasOwn(events, "emit"), false);
		assert.deepEqual(delivered.filter(([, key]) => key === id), [
			["api-session/status", id, false],
			["api-session/added", id],
		]);
	});
}

test("a committed move with failed reattachment publishes the deferred removal once", async t => {
	const { delivered, move, warnings } = await liveFixture(t, { failResume: true });
	assert.equal(await move(), "ok");
	assert.match(warnings[0], /resume failed/);
	assert.deepEqual(delivered.filter(([, key]) => key === id), [
		["api-session/status", id, false],
		["api-session/removed", id],
	]);
});

test("a cold move advances the directory projection and rolls back a failed write before changing membership", async t => {
	const root = await mkdtemp(join(tmpdir(), "dsham-cold-"));
	t.after(() => rm(root, { recursive: true, force: true }));
	const workspace = name => ({
		id: name, path: join(root, name), sessionIds: [],
		async attachSession(key) { this.sessionIds.push(key); },
		async detachSession(key) { this.sessionIds = this.sessionIds.filter(item => item !== key); },
	});
	const a = workspace("a"), b = workspace("b");
	a.sessionIds.push(id);
	const header = { type: "session", id, cwd: a.path, version: 4 };
	const headers = new Map([[id, header]]);
	const pathFor = cwd => join(cwd, id, "session.v4.jsonl");
	const before = [header, { type: "workspace-root/change", seq: 0, data: { cwd: a.path } }];
	const original = before.map(row => JSON.stringify(row) + "\n").join("");
	await mkdir(dirname(pathFor(a.path)), { recursive: true });
	await writeFile(pathFor(a.path), original);
	let fail = true;
	const calls = [];
	const ctx = {
		workspaceRegistry: { headers, list: () => [a, b], readSessionHeader: async key => headers.get(key) },
		workingDirectory: { get: () => a.path },
		sessionPersistence: {
			locate: ({ cwd }) => ({ path: pathFor(cwd), kind: "file" }),
			async open(key, mode) {
				assert.equal(key, id);
				assert.equal(mode, "write");
				const file = pathFor(headers.get(id).cwd);
				const raw = await readFile(file, "utf8");
				const [header, ...events] = raw.trim().split("\n").map(JSON.parse);
				return {
					header,
					read: async () => ({ events }),
					async append([event]) {
						calls.push("append");
						assert.equal(event.seq, events.length);
						await writeFile(file, raw + JSON.stringify(event) + "\n");
					},
					async flush() { calls.push("flush"); if (fail) throw new Error("disk full"); },
					async close() { calls.push("close"); },
				};
			},
		},
	};
	await assert.rejects(moveSessionToWorkspace(ctx, id, b.id), /disk full/);
	assert.deepEqual(calls, ["append", "flush", "close"]);
	assert.equal(await readFile(pathFor(a.path), "utf8"), original);
	assert.equal(headers.get(id), header);
	assert.deepEqual(a.sessionIds, [id]);
	assert.deepEqual(b.sessionIds, []);
	fail = false;
	await moveSessionToWorkspace(ctx, id, b.id);
	await moveSessionToWorkspace(ctx, id, a.id);
	const rows = (await readFile(pathFor(a.path), "utf8")).trim().split("\n").map(JSON.parse);
	assert.deepEqual(rows.slice(0, 2), before);
	assert.deepEqual(rows.slice(2).map(({ type, seq, data }) => [type, seq, data.cwd]), [
		["workspace-root/change", 1, b.path],
		["workspace-root/change", 2, a.path],
	]);
});
