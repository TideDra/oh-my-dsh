import { importDshPackage } from './dsh-deps.js'
import { getAgyMainToolSpecMap } from './schemas.js'
import { ensureAgySessionState } from './session-state.js'
import { validateToolArgs } from './tool-validation.js'

export const AGY_STEPS_RECORD_TYPE = 'plugin:agy-mode/steps'
export const AGY_STEP_STATUSES = Object.freeze([
  'pending',
  'in_progress',
  'done',
  'skipped',
  'failed',
])

const GENERIC_TEXT_OUTPUT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['text'],
  properties: {
    text: { type: 'string' },
  },
}

export function validateUpdateStepsArgs(rawArgs) {
  return validateToolArgs(getAgyMainToolSpecMap().get('update_steps').parameters, rawArgs)
}

/**
 * Register Antigravity `1.5.16`'s native `update_steps` tool + durable `agySteps` session projection
 * (`plugin:agy-mode/steps` ignorable plugin record -> Web `conversation.input.dock` live checklist).
 */
export async function registerAgyStepsTool(ctx, pluginConfig = {}, toolHost = null) {
  const [{ z }, { appendPluginRecord }] = await Promise.all([
    importDshPackage('zod', ctx),
    importDshPackage('@deepseek-ai/dsh-session-store', ctx),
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
        const normalizedSteps = rawArgs.steps.map((item) => ({
          title: item.title,
          status: item.status,
        }))

        const state = exec?.agent ? ensureAgySessionState(ctx, exec.agent, pluginConfig) : null
        if (state) {
          state.currentSteps = normalizedSteps
        }
        if (exec?.agent?.session) {
          appendPluginRecord(exec.agent.session, AGY_STEPS_RECORD_TYPE, { steps: normalizedSteps })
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
