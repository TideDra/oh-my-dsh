import { upgradeHostedSearchTransport } from './hosted-search-compat.js'

/** Host entry for the Codex Client UI and compatibility with retained presets. */
export const name = 'codex-mode-ui'

export function apply(ctx) {
  const upgrade = () => {
    if (upgradeHostedSearchTransport()) ctx.logger?.info('Codex hosted search transport upgraded for existing sessions.')
  }
  upgrade()
  // Existing sessions and newly created preset owners can use different module
  // generations. Check once before each model request, then leave it intact.
  ctx.on('llm/stream', (_request, next) => {
    upgrade()
    return next()
  }, { global: true })
}
