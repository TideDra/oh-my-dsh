import { importDshPackage } from './dsh-deps.js'
import { markTreeClosing } from './collab-tools.js'

// Only the Codex overlay mounts this entry. Keep the stock driver's argument
// parsing, session adoption, result projection, flush and exit status.
export const name = 'codex-headless-runner'

// Same bound as codex-rs ThreadProcessor::shutdown_threads. The host still
// owns the process-level shutdown deadline if a provider doesn't cooperate.
const SHUTDOWN_MS = 10_000

async function shutdownTree(ctx, subagents, root) {
  markTreeClosing(root)
  let timer
  try {
    await Promise.race([
      subagents.drainDescendants([root]),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('timed out after 10s')), SHUTDOWN_MS)
      }),
    ])
  } catch (error) {
    ctx.logger.warn('Codex child shutdown: %s', error?.message ?? String(error))
  } finally {
    clearTimeout(timer)
  }
  return false
}

export async function apply(ctx) {
  const runner = await importDshPackage('@deepseek-ai/dsh-headless', ctx)
  // Embedders can omit headlessStartup to use agents without a one-shot run.
  ctx.inject(['headlessStartup'], (owner) => {
    const { task, sessionId, json } = owner.headlessStartup
    // Only the one-shot driver sees this service. The agent tree keeps using
    // the original manager. An explicit wait_agent runs before this boundary.
    const driver = owner.isolate('subagents')
    const closing = new WeakMap()
    driver.provide('subagents', {
      waitForTreeWork(root) {
        const subagents = owner.get('subagents')
        if (!subagents?.drainDescendants) return subagents?.waitForTreeWork(root) ?? false
        // A final session write may cause the runner to check the same root again.
        if (!closing.has(root)) closing.set(root, shutdownTree(owner, subagents, root))
        return closing.get(root)
      },
    })
    driver.plugin(runner, { task, sessionId, json })
  })
}
