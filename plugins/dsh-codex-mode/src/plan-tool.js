import { importDshPackage } from './dsh-deps.js'

const PLAN_STATUSES = ['pending', 'in_progress', 'completed']

/**
 * Register the Codex CLI-aligned `update_plan` tool.
 *
 * Matches `codex-rs/core/src/tools/handlers/plan_spec.rs`:
 * - Enforces at most one `in_progress` step at a time.
 * - Appends a standard durable `todo/write` event to `exec.agent.session` when an agent is present,
 *   so Web GUI todo/progress views remain compatible without introducing custom session event types.
 * - Returns the compact 12-byte string `"Plan updated"` to minimize model context overhead.
 *
 * @param {import('@deepseek-ai/cordis').Context} ctx
 */
export async function registerUpdatePlanTool(ctx, regOptions = {}) {
  const { defineTool } = await importDshPackage('@deepseek-ai/dsh-tools', ctx)
  const collaborationMode = regOptions.collaborationMode ?? 'default'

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
      name: 'update_plan',
      description:
        'Updates the task plan.\nProvide an optional explanation and a list of plan items, each with a step and status.\nAt most one step can be in_progress at a time.\n',
      parameters: {
        explanation: {
          type: 'string',
          description: 'Optional explanation for this plan update.',
        },
        plan: {
          type: 'array',
          required: true,
          description: 'The list of steps',
          items: {
            type: 'object',
            additionalProperties: false,
            properties: {
              step: {
                type: 'string',
                required: true,
                description: 'Concise task step (5-7 words).',
              },
              status: {
                type: 'string',
                required: true,
                enum: [...PLAN_STATUSES],
                description: 'Step status: pending, in_progress, or completed.',
              },
            },
          },
        },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            ok: { type: 'boolean', required: true },
            steps: { type: 'integer', required: true },
          },
        },
        render: () => [{ type: 'text', text: 'Plan updated' }],
      },
      isConcurrencySafe: () => true,
      execute(args, exec) {
        if (collaborationMode === 'plan') {
          throw new Error('update_plan is a TODO/checklist tool and is not allowed in Plan mode')
        }
        if (!Array.isArray(args.plan)) {
          throw new Error('update_plan: `plan` must be an array of steps')
        }
        let inProgressCount = 0
        const normalized = []
        const seen = new Set()

        for (const item of args.plan) {
          const stepText = typeof item.step === 'string' ? item.step.trim() : ''
          if (stepText.length === 0) {
            throw new Error('update_plan: each step must be a non-empty string')
          }
          if (item.status === 'in_progress') {
            inProgressCount += 1
          }
          const uniqueStep = seen.has(stepText) ? `${stepText} (${normalized.length + 1})` : stepText
          seen.add(uniqueStep)
          normalized.push({
            content: uniqueStep,
            status: item.status,
          })
        }

        if (inProgressCount > 1) {
          throw new Error(`update_plan: at most one step can be in_progress at a time (got ${inProgressCount})`)
        }

        if (exec.agent !== undefined) {
          try {
            exec.agent.session.append('todo/write', { todos: normalized })
          } catch {
            // Non-fatal if session prohibits appends in synthetic unit invocations
          }
        }

        return Promise.resolve({
          ok: true,
          steps: normalized.length,
        })
      },
      isConcurrencySafe: () => true,
      presentCall(args) {
        return {
          card: 'generic',
          title: 'Update plan',
          kind: 'other',
          rawInput: args.plan,
        }
      },
    }),
    regOptions.when,
  )
}
