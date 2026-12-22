import { record } from "./contracts.js";
function requireId(value) {
  if (typeof value !== "string" || !value.trim()) throw new TypeError("Missing session or workspace ID");
  return value.trim();
}
const forkInputSchema = {
  parse(input) {
    const { sessionId, workspaceId, atSeq, allowMigration } = record(input);
    if (atSeq !== void 0 && (typeof atSeq !== "number" || !Number.isSafeInteger(atSeq) || atSeq < 0)) {
      throw new TypeError("atSeq must be a non-negative safe integer");
    }
    if (allowMigration !== void 0 && typeof allowMigration !== "boolean") throw new TypeError("Invalid allowMigration");
    return {
      sessionId: requireId(sessionId),
      workspaceId: requireId(workspaceId),
      ...atSeq === void 0 ? {} : { atSeq },
      ...allowMigration === void 0 ? {} : { allowMigration }
    };
  }
};
const resultSchema = {
  parse(input) {
    const { ok, sessionId, workspaceId, cwd, code, message } = record(input);
    if (ok === true && typeof cwd === "string" && cwd) {
      return { ok, sessionId: requireId(sessionId), workspaceId: requireId(workspaceId), cwd };
    }
    if (ok === false && typeof code === "string" && typeof message === "string") {
      return { ok, code, message, ...sessionId === void 0 ? {} : { sessionId: requireId(sessionId) } };
    }
    throw new TypeError("Invalid workspace fork result");
  }
};
function forkInvocation() {
  const pkg = "@local/dsh-archive-manager";
  const method = "forkSessionToWorkspace";
  const codec = (name, schema) => ({
    mode: "strict",
    typeSymbol: `${pkg}/types#${name}`,
    create: () => schema,
    schema
  });
  return {
    id: `${pkg}#workspaceRegistry/${method}`,
    method,
    service: "workspaceRegistry",
    namespace: "workspaceRegistry",
    invocation: { kind: "direct" },
    parameters: [{ name: "input", wire: "input", source: "json", codec: codec("ForkInput", forkInputSchema) }],
    result: codec("ForkResult", resultSchema),
    sourceLocation: { file: `${pkg}/lib/workspace.js`, line: 1, column: 1 }
  };
}
export {
  forkInputSchema,
  forkInvocation
};
