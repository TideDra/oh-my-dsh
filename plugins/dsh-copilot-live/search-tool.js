export const WEB_SEARCH_NAME = 'web_search';

const description = 'Search the public web for current information using GitHub Copilot. Do not include secrets or private data in the query.';

// DSH projects only name, description and parameters. A scoped tool-web
// definition uses queries[] and must keep its own backend and dispatch.
export function isCopilotSearch(tool) {
  return tool.name === WEB_SEARCH_NAME && tool.description === description
    && tool.parameters?.properties?.query?.type === 'string';
}

// Register in the caller's scope; Cordis owns the registration's lifetime.
export function registerWebSearch(ctx, search) {
  return ctx.tools.register({
    name: WEB_SEARCH_NAME,
    description,
    environment: 'independent',
    parameters: {
      type: 'object',
      properties: { query: { type: 'string', description: 'A non-empty web search query.' } },
      required: ['query'],
      additionalProperties: false,
    },
    output: {
      schema: { type: 'string' },
      render: (_args, text) => [{ type: 'text', text }],
    },
    async execute(args, { signal }) {
      signal.throwIfAborted();
      if (typeof args?.query !== 'string' || !args.query.trim() || Object.keys(args).length !== 1) {
        throw new TypeError('web_search expects only a non-empty string query');
      }
      const text = await search(args.query.trim(), signal);
      signal.throwIfAborted();
      if (typeof text !== 'string' || !text.trim()) throw new Error('Copilot returned no search text');
      return text;
    },
  });
}
