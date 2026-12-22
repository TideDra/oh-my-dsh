import { record, type Schema } from "./contracts.js";

export interface ForkInput {
	sessionId: string;
	workspaceId: string;
	atSeq?: number;
	allowMigration?: boolean;
}

export type ForkResult =
	| { ok: true; sessionId: string; workspaceId: string; cwd: string }
	| { ok: false; code: string; message: string; sessionId?: string };

function requireId(value: unknown): string {
	if (typeof value !== "string" || !value.trim()) throw new TypeError("Missing session or workspace ID");
	return value.trim();
}

export const forkInputSchema: Schema<ForkInput> = {
	parse(input) {
		const { sessionId, workspaceId, atSeq, allowMigration } = record(input);
		if (atSeq !== undefined && (typeof atSeq !== "number" || !Number.isSafeInteger(atSeq) || atSeq < 0)) {
			throw new TypeError("atSeq must be a non-negative safe integer");
		}
		if (allowMigration !== undefined && typeof allowMigration !== "boolean") throw new TypeError("Invalid allowMigration");
		return {
			sessionId: requireId(sessionId), workspaceId: requireId(workspaceId),
			...(atSeq === undefined ? {} : { atSeq }),
			...(allowMigration === undefined ? {} : { allowMigration }),
		};
	},
};

const resultSchema: Schema<ForkResult> = {
	parse(input) {
		const { ok, sessionId, workspaceId, cwd, code, message } = record(input);
		if (ok === true && typeof cwd === "string" && cwd) {
			return { ok, sessionId: requireId(sessionId), workspaceId: requireId(workspaceId), cwd };
		}
		if (ok === false && typeof code === "string" && typeof message === "string") {
			return { ok, code, message, ...(sessionId === undefined ? {} : { sessionId: requireId(sessionId) }) };
		}
		throw new TypeError("Invalid workspace fork result");
	},
};

// Shared by the two faces of the archive manager's existing DSH gateway.
export function forkInvocation() {
	const pkg = "@local/dsh-archive-manager";
	const method = "forkSessionToWorkspace";
	const codec = (name: string, schema: Schema<unknown>) => ({
		mode: "strict", typeSymbol: `${pkg}/types#${name}`, create: () => schema, schema,
	});
	return {
		id: `${pkg}#workspaceRegistry/${method}`, method, service: "workspaceRegistry", namespace: "workspaceRegistry",
		invocation: { kind: "direct" },
		parameters: [{ name: "input", wire: "input", source: "json", codec: codec("ForkInput", forkInputSchema) }],
		result: codec("ForkResult", resultSchema),
		sourceLocation: { file: `${pkg}/lib/workspace.js`, line: 1, column: 1 },
	};
}
