import { importDshPackage } from './dsh-deps.js'

/**
 * Return `[sourcePath, destinationPath | null]` for a parsed patch hunk/operation,
 * matching `Hunk::paths(&self) -> (&Path, Option<&Path>)` in
 * `codex-rs/apply-patch/src/parser.rs` (`rust-v0.177.4`).
 *
 * - `add` / `delete` -> `[path, null]`
 * - `update` (with optional `moveTo` / `move_path`) -> `[path, destination ?? null]`
 *
 * @param {{ kind?: string, path: string, moveTo?: string, move_path?: string, destination?: string }} hunk
 * @returns {[string, string | null]}
 */
export function hunkPaths(hunk) {
  if (!hunk || typeof hunk.path !== 'string') {
    throw new TypeError('hunkPaths expects a hunk with a string `path`')
  }
  if (hunk.kind === 'update' || hunk.kind === 'UpdateFile' || hunk.kind === 'move') {
    const dest = hunk.moveTo ?? hunk.move_path ?? hunk.destination ?? null
    return [hunk.path, typeof dest === 'string' && dest.length > 0 ? dest : null]
  }
  return [hunk.path, null]
}

/**
 * Return the primary affected path for a hunk (move destination when renamed, otherwise source),
 * matching `Hunk::path(&self)` in `codex-rs/apply-patch/src/parser.rs` (`rust-v0.177.4`).
 *
 * @param {{ kind?: string, path: string, moveTo?: string, move_path?: string, destination?: string }} hunk
 * @returns {string}
 */
export function hunkDestinationPath(hunk) {
  const [source, destination] = hunkPaths(hunk)
  return destination ?? source
}

const MODE_RANK = {
  'read-only': 0,
  'workspace-write': 1,
  'danger-full-access': 2,
}

/**
 * Normalize Codex CLI `sandbox_permissions` spellings (`"use_default"`, `"require_escalated"`)
 * and DSH canonical modes (`"workspace-write"`, `"danger-full-access"`).
 *
 * Crucial behavior aligned with `codex-rs`:
 * - `"use_default"` or `undefined` means "use the session's standing policy without asking".
 * - Any requested mode whose rank is LESS THAN OR EQUAL TO `standingMode` (for example,
 *   a model trained with strict schemas filling `"workspace-write"` when the session already
 *   runs under `"danger-full-access"` or `"workspace-write"`) is already satisfied by the
 *   standing policy and returns `undefined` (no escalation required, ignoring any `justification`),
 *   instead of throwing `"not strictly wider"`.
 *
 * @param {string | undefined} raw
 * @param {string | undefined} standingMode
 * @returns {string | undefined}
 */
export function normalizeRequestedSandboxMode(raw, standingMode) {
  if (raw === undefined || raw === 'use_default') return undefined
  const target = raw === 'require_escalated' ? 'danger-full-access' : raw
  if (standingMode !== undefined) {
    const reqRank = MODE_RANK[target]
    const curRank = MODE_RANK[standingMode]
    if (reqRank !== undefined && curRank !== undefined && reqRank <= curRank) {
      return undefined
    }
  }
  return target
}

async function sessionResolveOptions(ctx, exec) {
  const cwd =
    exec.agent === undefined
      ? undefined
      : await ctx.workingDirectory.ensure(exec.agent, exec.signal)
  return {
    ...(cwd !== undefined ? { cwd } : {}),
    signal: exec.signal,
  }
}

function sourceIntent(ctx, exec, target, kind) {
  return kind === 'delete'
    ? ctx.waterfall('fs/delete-intent', target, exec, () => undefined)
    : ctx.waterfall('fs/edit-intent', target, exec, () => undefined)
}

function destinationIntent(ctx, exec, target) {
  return ctx.waterfall('fs/write-intent', target, exec, () => undefined)
}

function remediateFsError(FsError, error, displayPath) {
  if (!(error instanceof FsError)) return error
  if (error.code === 'FS_NOT_OBSERVED') {
    return new FsError(
      `cannot modify "${displayPath}": file has not been read — read the file, then retry`,
      error.code,
      { cause: error },
    )
  }
  if (error.code === 'FS_STALE_VERSION') {
    return new FsError(`${error.message} — re-read the file, then retry`, error.code, {
      cause: error,
    })
  }
  return error
}

function mapSandboxFsError(FsError, sandboxDeps, error, policy, displayPath) {
  if (
    policy !== undefined &&
    error instanceof FsError &&
    error.code === 'FS_SANDBOX_DENIED'
  ) {
    const mapped = new FsError(
      `${sandboxDeps.sandboxDenialMarker(policy.mode)}\n${sandboxDeps.escalationHintMarker('operation')}`,
      'FS_SANDBOX_DENIED',
      { cause: error },
    )
    return remediateFsError(FsError, mapped, displayPath)
  }
  return remediateFsError(FsError, error, displayPath)
}

function patchFailure(FsError, sandboxDeps, policy, error, path) {
  const mapped = mapSandboxFsError(FsError, sandboxDeps, error, policy, path)
  return {
    code: mapped.code,
    message: mapped.message,
  }
}

function computeHunkDiffs(structuredPatch, path, before, after) {
  const patch = structuredPatch('', '', before, after, undefined, undefined, { context: 3 })
  const diffs = []
  for (const hunk of patch.hunks) {
    const oldLines = []
    const newLines = []
    for (const line of hunk.lines) {
      if (line.startsWith('\\')) continue
      const text = line.slice(1)
      if (line.startsWith('-')) oldLines.push(text)
      else if (line.startsWith('+')) newLines.push(text)
      else {
        oldLines.push(text)
        newLines.push(text)
      }
    }
    diffs.push({
      path,
      oldText: oldLines.length > 0 ? oldLines.join('\n') : null,
      newText: newLines.join('\n'),
    })
  }
  return diffs
}

function isFileDiff(value) {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const { path, oldText, newText } = value
  return (
    typeof path === 'string' &&
    (oldText === null || typeof oldText === 'string') &&
    typeof newText === 'string'
  )
}

function diffsFromMeta(meta) {
  if (typeof meta !== 'object' || meta === null || Array.isArray(meta)) return undefined
  const diffs = meta.diffs
  if (!Array.isArray(diffs) || diffs.length === 0 || !diffs.every(isFileDiff)) return undefined
  return diffs
}

function stoppedFromMeta(meta) {
  return (
    typeof meta === 'object' && meta !== null && !Array.isArray(meta) && meta.stopped === true
  )
}

function patchStopped(value) {
  return value.cancelled || value.operations.some((op) => op.status !== 'completed')
}

function completedLines(operations) {
  return ['add', 'update', 'delete'].flatMap((kind) =>
    operations
      .filter(
        (op) => op.status === 'completed' && (op.kind === 'move' ? 'update' : op.kind) === kind,
      )
      .map(
        (op) =>
          `${kind === 'add' ? 'A' : kind === 'delete' ? 'D' : 'M'} ${op.destination ?? op.path}`,
      ),
  )
}

function renderPatch(value) {
  if (!patchStopped(value)) {
    return value.operations.length === 0
      ? 'Success. No operations in patch.'
      : ['Success. Updated the following files:', ...completedLines(value.operations)].join('\n')
  }
  const completed = value.operations.filter((op) => op.status === 'completed').length
  const lines = [`Patch stopped after ${completed} of ${value.operations.length} operations.`]
  if (completed > 0) lines.push('Completed:', ...completedLines(value.operations))
  for (const [status, title] of [
    ['failed', 'Failed:'],
    ['unknown', 'Outcome unknown:'],
    ['skipped', 'Not executed:'],
  ]) {
    const ops = value.operations.filter((op) => op.status === status)
    if (ops.length === 0) continue
    lines.push(title)
    for (const op of ops) {
      const label = `- operation ${op.index + 1} (${op.kind} ${op.path}`
      if (status === 'skipped') {
        lines.push(`${label})`)
        continue
      }
      const destination = op.destination === undefined ? '' : ` -> ${op.destination}`
      lines.push(`${label}${destination}, patch line ${op.patchLine}): ${op.message}`)
      if (status === 'failed' && op.kind === 'move' && op.changes?.length) {
        lines.push(`  destination ${op.destination} was written; source ${op.path} remains`)
      }
    }
  }
  return lines.join('\n')
}

const PATCH_OUTPUT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    phase: { type: 'string', const: 'commit', required: true },
    cancelled: { type: 'boolean', required: true },
    operations: {
      type: 'array',
      required: true,
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          index: { type: 'integer', required: true },
          kind: { type: 'string', enum: ['add', 'update', 'delete', 'move'], required: true },
          path: { type: 'string', required: true },
          destination: { type: 'string' },
          patchLine: { type: 'integer', required: true },
          status: {
            type: 'string',
            enum: ['completed', 'failed', 'unknown', 'skipped'],
            required: true,
          },
          code: { type: 'string' },
          message: { type: 'string' },
          hunkLine: { type: 'integer' },
          changes: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                path: { type: 'string', required: true },
                before: { required: true, oneOf: [{ type: 'string' }, { type: 'null' }] },
                after: { required: true, oneOf: [{ type: 'string' }, { type: 'null' }] },
              },
            },
          },
        },
      },
    },
    affectedPaths: { type: 'array', items: { type: 'string' }, required: true },
  },
}

/**
 * Register the Codex CLI-aligned `apply_patch` tool directly in `@local/dsh-codex-mode`.
 *
 * Uses DSH's exact `@deepseek-ai/dsh-fs-patch` V4A 4-stage fuzzy matcher, atomic preflight,
 * Web Diff Card metadata, and `ctx.fs` observation events, while fixing the strict-schema
 * `sandbox_permissions` mismatch (`"use_default"` / `"require_escalated"` + silent pass-through
 * when `requested <= standing.mode`).
 *
 * @param {import('@deepseek-ai/cordis').Context} ctx
 */
export async function registerApplyPatchTool(ctx, regOptions = {}) {
  const [
    { defineTool },
    { FsError },
    { PatchParseError, applyHunks, parsePatch },
    { HarnessError },
    sandboxDeps,
    { structuredPatch },
  ] = await Promise.all([
    importDshPackage('@deepseek-ai/dsh-tools', ctx),
    importDshPackage('@deepseek-ai/dsh-fs', ctx),
    importDshPackage('@deepseek-ai/dsh-fs-patch', ctx),
    importDshPackage('@deepseek-ai/dsh-llm', ctx),
    importDshPackage('@deepseek-ai/dsh-sandbox', ctx),
    importDshPackage('diff', ctx),
  ])

  const {
    ESCALATION_TARGETS,
    approveEscalation,
    sandboxPermissionsDescription,
    validateEscalationArgs,
  } = sandboxDeps

  class PatchToolError extends HarnessError {}

  function rejection(code, message) {
    return code === 'PATCH_SYNTAX' || code === 'PATCH_SYMLINK_SOURCE'
      ? new PatchToolError(message, code)
      : new FsError(message, code)
  }

  function refusalError(first, ...rest) {
    const refusals = [first, ...rest]
    const lines = refusals.map(
      ({ operation, failure }) =>
        `- operation ${operation.index + 1} (${operation.kind} ${operation.path}, patch line ${operation.patchLine}): ${failure.message}`,
    )
    return rejection(
      first.failure.code,
      `Patch rejected before any change (${refusals.length} problems):\n${lines.join('\n')}`,
    )
  }

  async function resolvePatchSandboxPolicy(args, exec) {
    if (ctx.fs.sandboxMode === undefined) return undefined
    const policySvc = ctx.get('sandboxPolicy')
    if (policySvc === undefined) {
      throw new Error('apply_patch: the mounted filesystem confines but ctx.sandboxPolicy is missing')
    }
    const standing = policySvc.resolve({
      ...(exec.agent !== undefined ? { session: exec.agent.session } : {}),
    })

    const requestedMode = normalizeRequestedSandboxMode(args.sandbox_permissions, standing.mode)
    const justification =
      requestedMode === undefined &&
      (args.justification === undefined || args.justification.trim() === '')
        ? undefined
        : args.justification

    if (args.sandbox_permissions === undefined && justification !== undefined) {
      validateEscalationArgs(undefined, justification)
    }
    if (requestedMode === undefined) {
      return standing
    }
    validateEscalationArgs(requestedMode, justification)

    const approvedMode = await approveEscalation(
      {
        requestedMode,
        justification,
        effectiveMode: standing.mode,
        subject: 'operation',
      },
      {
        approver: ctx.get('approval'),
        agent: exec.agent,
        callId: exec.callId,
        toolName: 'apply_patch',
        signal: exec.signal,
      },
    )
    return {
      ...standing,
      mode: approvedMode,
    }
  }

  async function planPatch(exec, rawPatch, sandboxPolicy) {
    const parsed = parsePatch(rawPatch)
    const targets = new Map()
    const resolveTarget = async (path) => {
      const target = await ctx.fs.resolve(path, await sessionResolveOptions(ctx, exec))
      const prior = targets.get(target.targetKey)
      if (prior) return prior
      targets.set(target.targetKey, target)
      return target
    }
    const result = { operations: [], refusals: [] }
    for (const [index, operation] of parsed.entries()) {
      const [sourcePath, destinationPath] = hunkPaths(operation)
      const moveTo = destinationPath ?? undefined
      const record = {
        index,
        kind: moveTo === undefined ? operation.kind : 'move',
        path: sourcePath,
        patchLine: operation.lineNumber,
        ...(moveTo === undefined ? {} : { destination: moveTo }),
      }
      let failurePath = sourcePath
      try {
        const target = await resolveTarget(sourcePath)
        record.path = target.displayPath
        const base = { target, rawPath: sourcePath, record }
        switch (operation.kind) {
          case 'add':
            result.operations.push({ ...base, kind: 'add', content: operation.content })
            break
          case 'delete':
            result.operations.push({ ...base, kind: 'delete' })
            break
          case 'update':
            if (moveTo === undefined) {
              result.operations.push({ ...base, kind: 'update', hunks: operation.hunks })
            } else {
              failurePath = moveTo
              const destination = await resolveTarget(moveTo)
              record.destination = destination.displayPath
              result.operations.push({
                ...base,
                kind: 'move',
                destination,
                hunks: operation.hunks,
              })
            }
            break
        }
      } catch (error) {
        if (!(error instanceof FsError)) throw error
        result.refusals.push({
          operation: record,
          failure: patchFailure(FsError, sandboxDeps, sandboxPolicy, error, failurePath),
        })
      }
    }
    return result
  }

  async function preflightPatch(exec, policy, operations) {
    const states = new Map()
    const getState = async (target) => {
      const known = states.get(target.targetKey)
      if (known) return known
      const info = await ctx.fs.stat(target, exec.signal)
      const st = { exists: info !== undefined, info, touched: false }
      states.set(target.targetKey, st)
      return st
    }
    const assertRegular = (st, target) => {
      if (st.info !== undefined && st.info.type !== 'file') {
        throw new FsError(`cannot modify "${target.displayPath}": not a regular file`, 'FS_NOT_REGULAR_FILE')
      }
    }
    const checkSource = async (st, target, kind) => {
      const intent = st.touched
        ? undefined
        : await sourceIntent(ctx, exec, target, kind === 'delete' ? 'delete' : 'edit')
      if (!st.exists) {
        throw new FsError(`cannot ${kind} "${target.displayPath}": not found`, 'FS_NOT_FOUND')
      }
      assertRegular(st, target)
      if (intent !== undefined && intent.version !== st.info?.version) {
        throw new FsError(
          `cannot ${kind} "${target.displayPath}": file changed since it was read`,
          'FS_STALE_VERSION',
        )
      }
    }
    const checkDestination = async (st, target) => {
      const intent = st.touched ? undefined : await destinationIntent(ctx, exec, target)
      assertRegular(st, target)
      if (intent?.kind === 'createIfAbsent' && st.exists) {
        throw new FsError(
          `cannot overwrite existing "${target.displayPath}" without reading it first`,
          'FS_NOT_OBSERVED',
        )
      }
      if (
        intent?.kind === 'replaceIfVersion' &&
        (!st.exists || st.info?.version !== intent.version)
      ) {
        throw new FsError(
          `cannot write "${target.displayPath}": file changed since it was read`,
          'FS_STALE_VERSION',
        )
      }
    }
    const readContent = async (st, target) => {
      if (st.content === undefined) {
        const text = await ctx.fs.readText(target, exec.signal)
        if (text.includes('\0')) {
          throw new FsError(`cannot patch "${target.displayPath}": binary file`, 'FS_NOT_TEXT')
        }
        st.content = text.replace(/\r\n/g, '\n')
      }
      return st.content
    }
    const publish = (target, content) => {
      states.set(target.targetKey, {
        exists: content !== undefined,
        info: undefined,
        touched: true,
        ...(content === undefined ? {} : { content }),
      })
    }

    const refusals = []
    for (const operation of operations) {
      let failurePath = operation.target.displayPath
      try {
        if (
          operation.kind === 'move' &&
          operation.target.targetKey === operation.destination.targetKey
        ) {
          throw new FsError(`cannot move "${operation.target.displayPath}" to itself`, 'FS_SAME_TARGET')
        }
        if (operation.kind === 'delete' || operation.kind === 'move') {
          const linkStat = await ctx.fs.lstat(
            operation.rawPath,
            await sessionResolveOptions(ctx, exec),
          )
          if (linkStat?.type === 'symlink') {
            refusals.push({
              operation: operation.record,
              failure: {
                code: 'PATCH_SYMLINK_SOURCE',
                message: `cannot ${operation.kind} "${operation.target.displayPath}": path is a symbolic link — operate on its target path instead`,
              },
            })
            continue
          }
        }
        const st = await getState(operation.target)
        if (operation.kind === 'add') {
          await checkDestination(st, operation.target)
          publish(operation.target, operation.content)
        } else if (operation.kind === 'delete') {
          await checkSource(st, operation.target, 'delete')
          publish(operation.target, undefined)
        } else {
          await checkSource(st, operation.target, operation.kind === 'move' ? 'move' : 'edit')
          if (operation.kind === 'move') {
            failurePath = operation.destination.displayPath
            await checkDestination(await getState(operation.destination), operation.destination)
            failurePath = operation.target.displayPath
          }
          const applied = applyHunks(await readContent(st, operation.target), operation.hunks)
          if (!applied.ok) {
            const first = applied.failure.pattern.slice(0, 1).join('')
            const chars = Array.from(first)
            const preview = chars.length > 80 ? `${chars.slice(0, 80).join('')}…` : first
            refusals.push({
              operation: operation.record,
              failure: {
                code: 'FS_PATCH_MISMATCH',
                hunkLine: applied.failure.hunkLineNumber,
                message: `cannot patch "${operation.target.displayPath}": hunk at patch line ${applied.failure.hunkLineNumber} (${applied.failure.stage}) does not match — ${preview}`,
              },
            })
            continue
          }
          if (operation.kind === 'move') {
            publish(operation.destination, applied.after)
            publish(operation.target, undefined)
          } else {
            publish(operation.target, applied.after)
          }
        }
      } catch (error) {
        if (!(error instanceof FsError)) throw error
        refusals.push({
          operation: operation.record,
          failure: patchFailure(FsError, sandboxDeps, policy, error, failurePath),
        })
      }
    }
    return refusals
  }

  async function unchanged(before) {
    try {
      for (const entry of before) {
        if ((await ctx.fs.stat(entry.target))?.version !== entry.info?.version) return false
      }
      return true
    } catch (error) {
      if (!(error instanceof FsError)) throw error
      return false
    }
  }

  async function commitPatch(exec, policy, operations) {
    const outcomes = operations.map((op) => ({ status: 'skipped', operation: op.record }))
    let cancelled = false
    for (const [index, operation] of operations.entries()) {
      if (exec.signal.aborted) {
        cancelled = true
        break
      }
      let started = false
      let before = []
      let failurePath = operation.target.displayPath
      const target = operation.target
      const record = operation.record
      let outcome
      try {
        const targetsToStat =
          operation.kind === 'move' ? [operation.destination, target] : [target]
        before = await Promise.all(
          targetsToStat.map(async (t) => ({ target: t, info: await ctx.fs.stat(t, exec.signal) })),
        )
        switch (operation.kind) {
          case 'add': {
            const intent = await destinationIntent(ctx, exec, target)
            started = true
            const res = await ctx.fs.writeText(target, operation.content, intent, exec.signal, policy)
            ctx.emit('fs/observed', target, { kind: 'present', version: res.version }, exec)
            outcome = {
              status: 'completed',
              operation: record,
              changes: [{ path: ctx.fs.processPath(target), before: res.before, after: res.after }],
            }
            break
          }
          case 'update': {
            const intent = await sourceIntent(ctx, exec, target, 'edit')
            started = true
            const res = await ctx.fs.patchText(target, operation.hunks, intent, exec.signal, policy)
            ctx.emit('fs/observed', target, { kind: 'present', version: res.version }, exec)
            outcome = {
              status: 'completed',
              operation: record,
              changes: [{ path: ctx.fs.processPath(target), before: res.before, after: res.after }],
            }
            break
          }
          case 'delete': {
            const intent = await sourceIntent(ctx, exec, target, 'delete')
            started = true
            const res = await ctx.fs.deleteFile(target, intent, exec.signal, policy)
            ctx.emit('fs/observed', target, { kind: 'absent' }, exec)
            outcome = {
              status: 'completed',
              operation: record,
              changes: [{ path: ctx.fs.processPath(target), before: res.before, after: null }],
            }
            break
          }
          case 'move': {
            const expectedSource = await sourceIntent(ctx, exec, target, 'edit')
            failurePath = operation.destination.displayPath
            const expectedDestination = await destinationIntent(ctx, exec, operation.destination)
            started = true
            const res = await ctx.fs.moveFile(
              target,
              operation.destination,
              {
                hunks: operation.hunks,
                ...(expectedSource === undefined ? {} : { expectedSource }),
                ...(expectedDestination === undefined ? {} : { expectedDestination }),
              },
              exec.signal,
              policy,
            )
            const changes = [
              {
                path: ctx.fs.processPath(operation.destination),
                before: res.destination.before,
                after: res.destination.after,
              },
            ]
            ctx.emit(
              'fs/observed',
              operation.destination,
              { kind: 'present', version: res.destination.version },
              exec,
            )
            if (res.sourceDeleted) {
              ctx.emit('fs/observed', target, { kind: 'absent' }, exec)
              outcome = {
                status: 'completed',
                operation: record,
                changes: [
                  ...changes,
                  { path: ctx.fs.processPath(target), before: res.sourceBefore, after: null },
                ],
              }
            } else {
              outcome = {
                status: 'failed',
                operation: record,
                failure: patchFailure(
                  FsError,
                  sandboxDeps,
                  policy,
                  new FsError(res.sourceFailure.message, res.sourceFailure.code),
                  target.displayPath,
                ),
                changes,
              }
            }
            break
          }
        }
      } catch (error) {
        if (!(error instanceof FsError)) throw error
        const failure = patchFailure(FsError, sandboxDeps, policy, error, failurePath)
        outcome =
          started &&
          (error.code === 'FS_ABORTED' ||
            (error.code === 'FS_IO_ERROR' && !(await unchanged(before))))
            ? {
                status: 'unknown',
                operation: record,
                failure: {
                  ...failure,
                  message: `${failure.message} — re-read the affected files before retrying`,
                },
              }
            : {
                status: 'failed',
                operation: record,
                failure,
                changes: [],
              }
      }
      outcomes[index] = outcome
      if (outcome.status !== 'completed') {
        cancelled = exec.signal.aborted
        break
      }
    }
    return {
      phase: 'commit',
      outcomes,
      affectedPaths: [
        ...new Set(
          outcomes.flatMap((o) => ('changes' in o ? o.changes.map((c) => c.path) : [])),
        ),
      ],
      cancelled,
    }
  }

  function presentPatchCall(patch) {
    let operations
    try {
      operations = parsePatch(patch)
    } catch (error) {
      if (!(error instanceof PatchParseError)) throw error
      return undefined
    }
    const diffs = operations.flatMap((op) => {
      switch (op.kind) {
        case 'add':
          return [{ path: op.path, oldText: null, newText: op.content }]
        case 'delete':
          return []
        case 'update':
          return [
            {
              path: op.path,
              oldText: op.hunks.flatMap((h) => h.oldLines).join('\n') || null,
              newText: op.hunks.flatMap((h) => h.newLines).join('\n'),
            },
          ]
      }
    })
    const paths = new Set(
      operations.flatMap((op) => {
        const [source, destination] = hunkPaths(op)
        return destination !== null ? [source, destination] : [source]
      }),
    )
    return {
      card: 'diff',
      title: `Apply patch (${paths.size} ${paths.size === 1 ? 'file' : 'files'})`,
      diffs,
      locations: [...paths].map((path) => ({ path })),
    }
  }

  function presentPatchResult(result) {
    if (result.isError) return undefined
    const diffs = diffsFromMeta(result.meta)
    if (diffs === undefined) return undefined
    return {
      card: 'diff',
      title: stoppedFromMeta(result.meta) ? 'Apply patch (stopped)' : 'Apply patch',
      diffs,
    }
  }

  function patchPresentationMeta(value) {
    return {
      diffs: value.operations
        .flatMap((op) => {
          if (op.status !== 'completed' && op.status !== 'failed') return []
          return (op.changes ?? []).flatMap(({ path, before, after }) => {
            if (before === null) return []
            if (after === null) return [{ path, oldText: before, newText: '' }]
            return computeHunkDiffs(structuredPatch, path, before, after)
          })
        })
        .map(({ path, oldText, newText }) => ({ path, oldText, newText })),
      stopped: patchStopped(value),
    }
  }

  const hasConfiningFs = ctx.fs.sandboxMode !== undefined && ctx.get('sandboxPolicy') !== undefined
  const escalationFields = hasConfiningFs
    ? {
        sandbox_permissions: {
          type: 'string',
          enum: ['use_default', 'require_escalated', ...ESCALATION_TARGETS],
          description:
            `${sandboxPermissionsDescription('operation')} Leave omitted or set "use_default" unless a previous attempt failed with a sandbox denial.`,
        },
        justification: {
          type: 'string',
          description:
            'Required only when requesting wider sandbox_permissions: one concise sentence explaining why this file operation needs wider access.',
        },
      }
    : {}

  const registerTool = (def, predicate) => {
    if (regOptions.toolHost?.register) {
      regOptions.toolHost.register(def, predicate)
    } else if (predicate) {
      ctx.tools.register(def, { when: predicate })
    } else {
      ctx.tools.register(def)
    }
  }

  registerTool(
    defineTool({
      name: 'apply_patch',
      description:
        'The `apply_patch` tool can be used to edit files.',
      parameters: {
        input: {
          type: 'string',
          required: true,
          description:
            'Patch text starting with `*** Begin Patch` and ending with `*** End Patch`, using `*** Add File: <path>`, `*** Delete File: <path>`, or `*** Update File: <path>` (with optional `*** Move to: <path>` and `@@` context hunks).',
        },
        ...escalationFields,
      },
      output: {
        schema: PATCH_OUTPUT_SCHEMA,
        render: (_args, value) => [{ type: 'text', text: renderPatch(value) }],
        presentationMeta: (_args, value) => patchPresentationMeta(value),
      },
      async execute(args, exec) {
        const sandboxPolicy = await resolvePatchSandboxPolicy(args, exec)
        let plan
        try {
          plan = await planPatch(exec, args.input, sandboxPolicy)
        } catch (error) {
          if (!(error instanceof PatchParseError)) throw error
          throw rejection('PATCH_SYNTAX', error.message)
        }
        const refusals = [
          ...plan.refusals,
          ...(await preflightPatch(exec, sandboxPolicy, plan.operations)),
        ].sort((a, b) => a.operation.index - b.operation.index)

        if (refusals.length > 0) {
          throw refusalError(...refusals)
        }

        const report = await commitPatch(exec, sandboxPolicy, plan.operations)
        const [first, ...rest] = report.outcomes
        if (
          first?.status === 'failed' &&
          first.changes.length === 0 &&
          rest.every((o) => o.status === 'skipped')
        ) {
          throw refusalError(first)
        }

        return {
          phase: 'commit',
          cancelled: report.cancelled,
          affectedPaths: report.affectedPaths,
          operations: report.outcomes.map((o) => ({
            ...o.operation,
            status: o.status,
            ...('failure' in o ? o.failure : {}),
            ...('changes' in o ? { changes: o.changes } : {}),
          })),
        }
      },
      presentCall: (args) => presentPatchCall(args.input),
      presentResult: (_args, result) => presentPatchResult(result),
    }),
    regOptions.when,
  )
}
