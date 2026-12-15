// Bind the recovered Go decision points to the installed DSH sources and
// this plugin. This indexes executable AST nodes, not matches in comments.
// Host and plugin code are read as data. The anchor checks detect drift,
// while paired tests check the observable decisions.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync, readdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import { basename, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { resolveDshNodeModules, resolveDshPackageDir } from '../../test/resolve-dsh-root.mjs'

const root = resolve(fileURLToPath(new URL('../..', import.meta.url)))
const deps = resolveDshNodeModules()
const dsh = resolveDshPackageDir()
const load = createRequire(join(dsh, 'package.json'))
const { parse, version: parserVersion } = load('acorn')
const { fullAncestor } = load('acorn-walk')
const json = file => JSON.parse(readFileSync(file, 'utf8'))
const digest = data => createHash('sha256').update(data).digest('hex')
const native = json(join(root, 'docs/analysis/agy-1.5.30-logic.json'))
const pkg = name => join(deps, '@deepseek-ai', name)
const tools = join(pkg('dsh-tools'), 'lib')
const shared = readdirSync(tools).filter(file => /^shared-.*\.js$/.test(file))
assert.equal(shared.length, 1, 'locate the installed DSH tool pipeline')
const files = {
  loop: join(pkg('dsh-agent-loop'), 'lib/index.js'),
  tools: join(tools, shared[0]),
  session: join(pkg('dsh-session'), 'lib/index.js'),
  llm: join(pkg('dsh-llm'), 'lib/index.js'),
  adapter: join(pkg('dsh-llm-pi-ai'), 'lib/index.js'),
  chat: join(deps, '@earendil-works/pi-ai/dist/api/openai-completions.js'),
  pty: join(deps, 'node-pty/lib/unixTerminal.js'),
  subprocess: join(pkg('dsh-subprocess-local'), 'lib/index.js'),
  live: resolve(root, '../dsh-copilot-live/adapter.js'),
  liveReplay: resolve(root, '../dsh-copilot-live/gemini-signatures.js'),
}
const sources = {}
const cache = new Map()
function inspect(key) {
  if (cache.has(key)) return cache.get(key)
  const path = files[key] ?? join(root, 'src', key + '.js')
  const text = readFileSync(path, 'utf8')
  const comments = []
  const tree = parse(text, { ecmaVersion: 'latest', sourceType: 'module', locations: true, onComment: comments })
  const relative = path.startsWith(deps + '/') ? path.slice(deps.length + 1) :
    path.startsWith(root + '/') ? path.slice(root.length + 1) : '../dsh-copilot-live/' + basename(path)
  sources[key] = { file: relative, sha256: digest(text) }
  const nodes = []
  fullAncestor(tree, (node, _, ancestors) => {
    if (!/Statement$|Declaration$|Expression$|^MethodDefinition$/.test(node.type)) return
    if (node.type === 'BlockStatement') return
    const names = ancestors.flatMap(a => {
      if (a.type === 'MethodDefinition') return [a.key?.name]
      if (a.type === 'FunctionDeclaration' || a.type === 'FunctionExpression') return [a.id?.name]
      if (a.type === 'VariableDeclarator' && /FunctionExpression$/.test(a.init?.type)) return [a.id?.name]
      if (a.type === 'CallExpression' && a.callee?.property?.name === 'on' && a.arguments[0]?.type === 'Literal') {
        return [a.arguments[0].value]
      }
      return []
    }).filter(Boolean)
    nodes.push({ start: node.start, end: node.end, name: names.at(-1), kind: node.type,
      first: node.loc.start.line, last: node.loc.end.line })
  })
  const entry = { text, nodes, comments }
  cache.set(key, entry)
  return entry
}

function site([key, anchor]) {
  const { text, nodes, comments } = inspect(key)
  const start = text.indexOf(anchor)
  assert.ok(start >= 0 && start === text.lastIndexOf(anchor), `missing or ambiguous ${key} anchor ${anchor}`)
  assert.ok(!comments.some(c => c.start < start + anchor.length && c.end > start), 'anchor in a comment')
  const node = nodes.find(n => n.start <= start && n.end >= start + anchor.length)
  assert.ok(node, 'missing AST node for ' + anchor)
  return { source: key, line: text.slice(0, start).split('\n').length,
    enclosing: node.name ?? '(module)', node: node.kind, span: [node.first, node.last],
    node_sha256: digest(text.slice(node.start, node.end)) }
}

const rows = []
function map(label, ids, host, plugin, tests) {
  const go = ids.map(id => {
    const fn = native.functions[id]
    assert.ok(fn, 'missing native function ' + id)
    return { id, source: fn.source, pc: fn.entry, tests: fn.experiments }
  })
  const verification = tests.map(name => {
    const path = join(root, 'test', name + '.mjs')
    // Ensure a typo cannot silently point at an unrelated or missing test.
    assert.ok(readFileSync(path, 'utf8').length)
    return 'test/' + basename(path)
  })
  rows.push({ label, go, host: host.map(site), plugin: plugin.map(site), verification })
}

map('主循环与新输入', [100875, 100906, 100896, 100900], [
  ['loop', 'const stepEnd = await this.step(decision)'],
  ['loop', 'if (turnEnds && this.inbox.nextStep.length === 0) break'],
], [
  ['envelopes', "ctx.on('agent/pre-step'"],
  ['envelopes', "ctx.on('agent/turn-stopping'"],
], ['logic-parity', 'web-acceptance'])

map('原始停止原因与流结束', [217345, 107359, 100975, 100977, 100978], [
  ['chat', 'await options?.onProviderStreamEvent?.(chunk, model)'],
  ['adapter', 'case "length": return { kind: "max-tokens" }'],
], [
  ['wire-bridge', 'state.lastProviderFinishReason = String(choice.finish_reason)'],
  ['envelopes', "const generated = ['LANGUAGE', 'MALFORMED_RESPONSE', 'TOO_MANY_TOOL_CALLS']"],
], ['logic-contracts', 'native-1530', 'source-1530'])

map('输出重试与传输失败', [100886, 100888, 100876, 100952], [
  ['loop', 'const action = await this.dispatch.waterfall("agent/request-error"'],
  ['live', 'failure?.message === PROVIDER_FINISH_ERROR_MESSAGE'],
], [
  ['envelopes', 'return used >= maxOutputRetries ? { exhausted } : { text, source }'],
  ['envelopes', "if (failure.code === 'PROVIDER_FINISH_ERROR')"],
], ['logic-parity', 'logic-contracts', 'qa-verification-suite'])

map('截断结果和会话恢复', [100977, 100978, 100887], [
  ['llm', 'const kept = this.finish.kind === "max-tokens"'],
  ['loop', 'if (finish.kind === "max-tokens") return'],
  ['llm', 'if (this.adapters.get(source.provider)?.adapter === adapter)'],
], [
  ['session-state', "if (finish?.chunk.reason?.kind !== 'max-tokens')"],
  ['wire-bridge', "m.role !== 'assistant' || !state.truncatedReplies.has(m.id)"],
], ['source-1530', 'copilot-recovery', 'logic-contracts'])

map('空回复和带签名的思考内容', [151402, 151426, 100981, 107282], [
  ['adapter', 'if (message.content.length === 0) return'],
  ['chat', 'if (!hasContent && !assistantMsg.tool_calls)'],
], [
  ['wire-bridge', 'if (gemini) payload.messages = restoreGeminiThoughts'],
  ['envelopes', 'if (isEmptyModelOutput && terminal) state.outputRetryCount = 0'],
], ['logic-parity', 'source-1530'])

map('工具验证和未知工具', [101034, 101040, 101041, 101042, 100987], [
  ['tools', 'agent.session.append("tool/result"'],
  ['tools', '...result.error?.info ? { error: result.error.info }'],
], [
  ['tool-validation', 'const issues = validateToolArgs(definition.parameters, args)'],
  ['session-state', "if (error?.code === 'UNKNOWN_TOOL')"],
  ['wire-bridge', "if (kind === 'unknown' && message.isError"],
], ['logic-parity', 'logic-contracts', 'source-1530'])

map('批次派发和结果提交顺序', [100915, 100917, 100918, 100990, 100913], [
  ['tools', 'const mode = pipeline.executionMode(first.exec).kind'],
  ['tools', 'settlement.commit(call.block, result, callSeqs[committed])'],
  ['tools', 'concluded ||= outcome.concluded'],
  ['loop', 'return result.concluded ? { kind: "completed" } : null'],
], [
  ['envelopes', 'const firstToolIndex = state.transcript.peekNextStepIndex() + 1'],
  ['session-state', 'const planned = state.activeStepIndexes?.get(callId)'],
], ['logic-parity', 'terminal-source'])

map('结构化结果的校验、提交与唤醒', [151694, 151430, 156463, 156465], [
  ['tools', 'const concludesTurn = this.concludingExecutions.has(exec)'],
  ['tools', 'projected = tool.output.presentationMeta(exec.arguments, value)'],
], [
  ['finish', "ajv.removeKeyword('multipleOf')"],
  ['finish', 'exec.concludeTurn()'],
  ['envelopes', "if (kind && callMeta?.name === 'finish')"],
  ['wire-bridge', "if (kind === 'finish' && name === 'finish'"],
], ['logic-contracts', 'logic-parity', 'schema-parity', 'workflow-source'])

map('补充调用与停止钩子', [151412, 151427, 151431, 100897, 100899], [
  ['loop', 'await this.dispatch.serial("agent/turn-stopping"'],
], [
  ['envelopes', "(state.finishReminderCount ?? 0) < 3"],
  ['envelopes', 'state.wakeupWaiters.add(done)'],
], ['logic-parity', 'web-acceptance'])

map('工具调用配对和通知合并', [107264, 107276, 107329, 107330, 107277, 107278], [
  ['loop', 'const toolRecovery = new ToolCallRecovery()'],
  ['session', 'this.pendingCalls.delete(callId)'],
], [
  ['wire-bridge', 'calls.delete(message.toolCallId)'],
  ['wire-bridge', "message.source?.kind === 'agy-system-message'"],
], ['logic-parity', 'source-1530', 'terminal-source'])

map('同模型回放和跨模型隔离', [107379, 107380, 107400, 107282], [
  ['adapter', 'if (state.response.provider !== source.provider)'],
  ['liveReplay', 'const isSameModel = message.provider === model.provider'],
], [
  ['wire-bridge', 'const sameModel = message.provider === model.provider'],
  ['wire-bridge', "if (!sameModel && block.type === 'thinking')"],
], ['verify-web-preset', 'logic-contracts'])

map('后台完成、取消与清理', [107346, 107348, 100996, 157818], [
  ['loop', 'if (wakeRequested && this.inbox.hasPending) this.wakeDriver()'],
  ['tools', 'if (outcome.aborted)'],
], [
  ['task-manager', "priority: task.status === 'CANCELLED'"],
  ['workflow-swarm-tools', 'taskRecord.closing = release()'],
  ['session-state', 'if (task.closing) await task.closing'],
], ['logic-parity', 'web-acceptance', 'workflow-lifecycle'])

map('信号、退出码与任务状态', [99848, 99849, 151838, 151850], [
  ['tools', 'const result = await pipeline.complete(slot.exec, slot)'],
  ['pty', "_this.once('close', function ()"],
  ['subprocess', 'this.exitDisposable = terminal.onExit'],
], [
  ['task-manager', 'taskRecord.status = cancelled || isCancellationSignal(sig)'],
  ['task-manager', 'exitCode = resolveAgyCommandExitCode(code, sig)'],
  ['task-manager', 'finalizeProcessExit(ptyCode, ptySig)'],
], ['terminal-source', 'qa-verification-suite'])

map('完整输出与 UTF-8 预览', [151464, 151465, 151469, 43192, 43193, 43194], [
  ['tools', 'const detached = snapshotToolValue(tool.name, candidate)'],
], [
  ['truncation', 'const half = Math.floor(remainingBudget / 2)'],
  ['task-manager', 'const stepIndex = taskSeq'],
  ['workflow-swarm-tools', 'const tr = truncateAgyToolOutput(fullSync'],
], ['terminal-source', 'logic-parity', 'logic-contracts'])

map('工作流读取实时步骤', [156539, 156540, 156541, 156542], [
  ['loop', 'this.session.append("step/end"'],
  ['tools', 'message: createToolResultMessage({'],
], [
  ['transcript', 'for (const rec of newestSteps(this.fullPath))'],
  ['transcript', "const data = active ? task.trajectoryOutput : rec.content"],
  ['envelopes', "event.data.source?.kind === 'agy-system-message'"],
], ['workflow-source', 'logic-contracts'])

const result = {
  dsh: json(join(dsh, 'package.json')).version,
  parser: 'acorn@' + parserVersion,
  agy: native.sha256,
  sources, rows,
}
const check = process.argv[2]
if (check === '--check') {
  assert.deepEqual(result, json(join(root, 'docs/analysis/agy-1.5.30-host.json')))
  console.log(`${rows.length} mappings across ${cache.size} source files match DSH ${result.dsh}`)
} else {
  assert.equal(check, undefined, 'Use --check or redirect standard output')
  console.log(JSON.stringify(result, null, 2))
}
