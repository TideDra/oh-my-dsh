import { isCopilotSearch, WEB_SEARCH_NAME } from './search-tool.js';

// pi-ai already normalized DSH's root tools and deferred additions into the
// system transcript. Remove only our own declaration before serialization.
// This also prevents a synthetic tool_search_output or additional_tools item
// from reintroducing it as a client-side function.
export function nativeSearchRequest(context, options = {}, observe) {
  let owned = false;
  let seen = false;
  const messages = context.messages.map(message => {
    if (message.role !== 'system') return message;
    let next = message;
    if (owned && message.toolsRemoved?.some(t => t.name === WEB_SEARCH_NAME)) {
      owned = false;
      next = { ...next, toolsRemoved: message.toolsRemoved.filter(t => t.name !== WEB_SEARCH_NAME) };
    }
    const declaration = message.toolsAdded?.find(t => t.name === WEB_SEARCH_NAME);
    if (declaration) {
      owned = isCopilotSearch(declaration);
      if (owned) {
        seen = true;
        next = { ...next, toolsAdded: message.toolsAdded.filter(t => !isCopilotSearch(t)) };
      }
    }
    return next;
  });
  if (!seen) return { context, options };
  const filtered = { ...context, messages };
  if (!owned) return { context: filtered, options };
  return { context: filtered, options: {
    ...options,
    async onPayload(original, model) {
      const payload = await options.onPayload?.(original, model) ?? original;
      const tools = payload.tools ?? [];
      if (tools.some(t => t.type === WEB_SEARCH_NAME)) return payload;
      return { ...payload, tools: [...tools, { type: WEB_SEARCH_NAME }] };
    },
    async onProviderStreamEvent(event, model) {
      await options.onProviderStreamEvent?.(event, model);
      if (!observe) return;
      // Never dispatch hosted actions through the local executor. Keep private
      // queries, page contents, URLs and opaque response IDs out of telemetry.
      const item = event.item;
      const status = event.type === 'response.output_item.done' && item?.type === 'web_search_call'
        ? { action: item.action?.type, status: item.status }
        : event.type === 'response.web_search_call.searching' ? { status: 'searching' }
        : event.type === 'response.output_text.annotation.added' && event.annotation?.type === 'url_citation'
          ? { status: 'citation' } : undefined;
      if (status) {
        try { observe({ sessionId: options.sessionId, model: model.id, ...status }); }
        catch { /* A progress listener must not abort inference. */ }
      }
    },
  } };
}
