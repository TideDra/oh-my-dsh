import z from '@deepseek-ai/schemastery';

export const name = 'session-history-cache';
export const SETTINGS_NS = 'local-session-history-cache';

export const Config = z.object({
  enabled: z.boolean().default(true).volatile(),
  maxCachedSessions: z.natural().min(0).max(50).default(10).volatile(),
  cacheSubagents: z.boolean().default(true).volatile(),
});

export function apply(ctx) {
  ctx.inject(['settings'], settingsCtx => {
    settingsCtx.effect(() => settingsCtx.settings.configure({ auto: false }, ctx.fiber));
  });
}
