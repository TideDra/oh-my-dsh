import { importDshPackage } from './dsh-deps.js'
import { getAgyMainToolSpecMap } from './schemas.js'
import { ensureAgySessionState } from './session-state.js'
import {
  formatAgyToolValidationErrorWire,
} from './truncation.js'

export const AGY_STEPS_RECORD_TYPE = 'plugin:agy-mode/steps'
export const AGY_STEP_STATUSES = Object.freeze([
  'pending',
  'in_progress',
  'done',
  'skipped',
  'failed',
])
const AGY_STEP_STATUS_SET = new Set(AGY_STEP_STATUSES)

const GENERIC_TEXT_OUTPUT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['text'],
  properties: {
    text: { type: 'string' },
  },
}

function jsonSchemaTypeLabel(val) {
  if (val === null) return 'null'
  if (Array.isArray(val)) return 'array'
  const t = typeof val
  if (t === 'number') return Number.isInteger(val) ? 'integer' : 'number'
  return t
}

/**
 * Validate `update_steps` arguments against `agy 1.5.16`'s exact JSON Schema
 * (`steps`: array of at most 12 `{ title: string, status: enum }` objects, no additional properties).
 */
export function validateUpdateStepsArgs(rawArgs) {
  if (!rawArgs || typeof rawArgs !== 'object' || Array.isArray(rawArgs)) {
    return [`at '': got ${jsonSchemaTypeLabel(rawArgs)}, want object`]
  }
  const issues = []
  for (const k of Object.keys(rawArgs)) {
    if (k !== 'steps') {
      issues.push(`at '': additional properties '${k}' not allowed`)
    }
  }
  if (!('steps' in rawArgs)) {
    issues.push("at '': missing properties: 'steps'")
    return issues
  }
  const steps = rawArgs.steps
  if (!Array.isArray(steps)) {
    issues.push(`at '/steps': got ${jsonSchemaTypeLabel(steps)}, want array`)
    return issues
  }
  if (steps.length > 12) {
    issues.push(`at '/steps': maxItems: got ${steps.length}, want 12`)
  }

  const ALLOWED_ITEM_KEYS = new Set(['title', 'status'])
  for (const [i, item] of steps.entries()) {
    const ptr = `/steps/${i}`
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      issues.push(`at '${ptr}': got ${jsonSchemaTypeLabel(item)}, want object`)
      continue
    }
    const extraKeys = Object.keys(item).filter((k) => !ALLOWED_ITEM_KEYS.has(k))
    if (extraKeys.length > 0) {
      issues.push(
        `at '${ptr}': additional properties ${extraKeys.map((k) => `'${k}'`).join(', ')} not allowed`,
      )
    }
    const missing = ['title', 'status'].filter((reqKey) => !(reqKey in item))
    if (missing.length > 0) {
      issues.push(`at '${ptr}': missing properties: ${missing.map((k) => `'${k}'`).join(', ')}`)
    }
    if ('title' in item && typeof item.title !== 'string') {
      issues.push(`at '${ptr}/title': got ${jsonSchemaTypeLabel(item.title)}, want string`)
    }
    if ('status' in item) {
      if (typeof item.status !== 'string') {
        issues.push(`at '${ptr}/status': got ${jsonSchemaTypeLabel(item.status)}, want string`)
      } else if (!AGY_STEP_STATUS_SET.has(item.status)) {
        issues.push(
          `at '${ptr}/status': value must be one of ${AGY_STEP_STATUSES.map((s) => `'${s}'`).join(', ')}`,
        )
      }
    }
  }
  return issues
}

function isToolAdmittedForSession(ctx, stepCtx, toolName, pluginConfig) {
  const state = stepCtx?.agent ? ensureAgySessionState(ctx, stepCtx.agent, pluginConfig) : null
  if (!state || !state.allowedToolsSet) return true
  return state.allowedToolsSet.has(toolName)
}

/**
 * Register Antigravity `1.5.16`'s native `update_steps` tool + durable `agySteps` session projection
 * (`plugin:agy-mode/steps` ignorable plugin record -> Web `conversation.input.dock` live checklist).
 */
export async function registerAgyStepsTool(ctx, pluginConfig = {}, toolHost = null) {
  const [{ z }, { appendPluginRecord }] = await Promise.all([
    importDshPackage('zod', ctx),
    importDshPackage('@deepseek-ai/dsh-session', ctx),
  ])

  const stepItemSchema = z.object({
    title: z.string(),
    status: z.enum(['pending', 'in_progress', 'done', 'skipped', 'failed']),
  })
  const stepsStateSchema = z.array(stepItemSchema).nullable()

  const projectionSpec = {
    key: 'agySteps',
    stateVersion: 1,
    stateSchema: stepsStateSchema,
    init: () => null,
    apply(state, event) {
      if (event.type === AGY_STEPS_RECORD_TYPE && Array.isArray(event.data?.steps)) {
        return event.data.steps
      }
      if (event.type === 'turn/start') {
        return null
      }
      return state
    },
    wire: {
      viewSchema: stepsStateSchema,
      summary: false,
      view(state) {
        return state
      },
    },
  }

  const existingProjections = ctx.get('sessionProjections')
  if (existingProjections) {
    await existingProjections.register(projectionSpec)
  } else {
    ctx.inject(['sessionProjections'], async (projCtx) => {
      await projCtx.sessionProjections.register(projectionSpec)
    })
  }

  const specMap = getAgyMainToolSpecMap()
  const updateStepsSpec = specMap.get('update_steps')

  const registerTool = (def, predicate) => {
    if (toolHost?.register) {
      toolHost.register(def, predicate)
    } else {
      ctx.tools.register(def)
    }
  }

  registerTool(
    {
      name: 'update_steps',
      description: updateStepsSpec.description,
      parameters: updateStepsSpec.parameters,
      output: {
        schema: GENERIC_TEXT_OUTPUT_SCHEMA,
        render: (_args, val) => [{ type: 'text', text: val.text }],
      },
      isConcurrencySafe: () => true,
      async execute(rawArgs, exec) {
        const createdAt = Date.now()
        const issues = validateUpdateStepsArgs(rawArgs)
        if (issues.length > 0) {
          return { text: formatAgyToolValidationErrorWire(issues) }
        }

        const normalizedSteps = rawArgs.steps.map((item) => ({
          title: item.title,
          status: item.status,
        }))

        const state = exec?.agent ? ensureAgySessionState(ctx, exec.agent, pluginConfig) : null
        if (state) {
          state.currentSteps = normalizedSteps
        }
        if (exec?.agent?.session && typeof appendPluginRecord === 'function') {
          try {
            appendPluginRecord(exec.agent.session, AGY_STEPS_RECORD_TYPE, {
              steps: normalizedSteps,
            })
          } catch {
            // Detached/synthetic test session fallback: in-memory `state.currentSteps` still tracks steps.
          }
        }

        return { text: 'OK' }
      },
    },
    (agent, state) => {
      const st = state ?? (agent ? ensureAgySessionState(ctx, agent, pluginConfig) : null)
      if (!st || !st.allowedToolsSet) return true
      return st.allowedToolsSet.has('update_steps')
    },
  )
}
