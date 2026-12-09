// Reproduces @deepseek-ai/dsh-harness-dev-context prompt sections and runtime context
// in headless evaluation where @deepseek-ai/dsh-web-app (`webApp` service) is not mounted.

export const name = 'creator-dev-context';
export const inject = ['systemPrompt'];

const HARNESS_SOURCE = 'harness:source';
const WEB_SURFACE = 'app:web-surface';

const HARNESS_SOURCE_PROMPT =
  'The runtime context names the DeepSeek Harness implementation checkout. The checkout location and current working directory are separate values and may differ; never infer the working directory from the checkout path. Use pwd to determine the current working directory. Use this checkout only to inspect or extend DSH itself.';

const WEB_SURFACE_PROMPT =
  'You are interacting with the user through the DeepSeek Harness Web GUI whose URL the runtime context names. When the user refers to "this page", "this GUI", or "this app" without naming another target, they mean this GUI. The browser provides no implicit DOM, route, or screenshot context. The client-plugin HMR receiver is active, but client-plugin changes reload without a refresh only while `pnpm run dev:web` is also running from this same checkout to rebuild their bundles; verify that watcher before promising automatic updates. Every other change — the apps/web shell and plain packages — requires rebuilding the affected Web artifacts and verifying this existing URL after a page refresh. Starting another server does not update this GUI. The apps/web Vite entry builds the shell but is not a standalone application because only dsh web injects window.__DSH_BOOT__. Do not start a replacement server unless the user asks; if one is needed, use a managed background job and verify its exact URL.';

export function apply(ctx) {
  const sourceRoot = process.env.DSH_RUNTIME_ROOT ?? '/opt/dsh-runtime';
  ctx.systemPrompt.section({
    name: HARNESS_SOURCE,
    order: ctx.systemPrompt.getSectionOrder('HARNESS_SOURCE'),
    interpolate: false,
    text: HARNESS_SOURCE_PROMPT,
  });
  ctx.systemPrompt.context({
    name: HARNESS_SOURCE,
    order: ctx.systemPrompt.getContextOrder('HARNESS_SOURCE'),
    interpolate: false,
    text: `Current DeepSeek Harness implementation checkout: ${JSON.stringify(sourceRoot)}.`,
  });
  ctx.systemPrompt.section({
    name: WEB_SURFACE,
    order: ctx.systemPrompt.getSectionOrder('WEB_SURFACE'),
    interpolate: false,
    text: WEB_SURFACE_PROMPT,
  });
  ctx.systemPrompt.context({
    name: WEB_SURFACE,
    order: ctx.systemPrompt.getContextOrder('WEB_SURFACE'),
    interpolate: false,
    text: 'Current DeepSeek Harness Web GUI URL: "http://127.0.0.1:3080".',
  });
}
