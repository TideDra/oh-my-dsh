import { randomUUID } from 'node:crypto';
import { githubCopilotProvider } from '@earendil-works/pi-ai/providers/github-copilot';
import { capabilityKeys, trustedCopilotBaseURL } from './catalog.js';

const nonce = () => randomUUID().slice(0, 8);
const user = content => ({ role: 'user', content, timestamp: 0 });
const system = (content, toolsAdded) => ({ role: 'system', content, toolsAdded, timestamp: 0 });
const ready = model => ({ role: 'assistant', model: model.id, provider: model.provider, api: model.api,
  content: [{ type: 'text', text: 'Ready.' }], stopReason: 'stop', usage: { totalTokens: 0 }, timestamp: 0 });

// A random tool name appears ONLY in the declaration. A successful call to
// that name proves the server made the declaration visible to the model.
function tool(name, code, strict) {
  return {
    name, description: 'Report the label. No action is performed.',
    parameters: { type: 'object', additionalProperties: false, required: ['label'],
      properties: { label: { type: 'string', enum: [code] } } },
    ...(strict ? { constrainedSampling: { type: 'json_schema', strict: 'require' } } : {}),
  };
}

function retryDelay(headers) {
  const retry = headers.get('retry-after');
  const ms = headers.get('retry-after-ms');
  const delay = ms ? Number(ms) : /^\d+(\.\d+)?$/.test(retry) ? Number(retry) * 1000 : Date.parse(retry) - Date.now();
  return Number.isFinite(delay) && delay > 0 ? Math.ceil(delay) : 60_000;
}

// A generic invalid request, a timeout, or an answer missing our nonce is not
// evidence of incompatibility. Only attribute an explicit parameter refusal.
function rejection(status, message, keys) {
  if (![400, 422].includes(status)) return;
  const [mid, additions, strict] = keys;
  let text = message ?? '';
  const start = text.indexOf('{');
  if (start >= 0) {
    try {
      const parsed = JSON.parse(text.slice(start));
      const error = parsed.error ?? parsed;
      if (/^(unsupported|unknown|unrecognized)_(parameter|field|value)$/.test(error.code)) {
        if (/(^|\.)strict$/.test(error.param)) return strict;
        if (/^(additional_tools|tool_addition|tool_removal|messages\[\d+\]\.tools)$/.test(error.param)) return additions;
      }
      text = typeof error.message === 'string' ? error.message : '';
    } catch { return; }
  }
  const diagnostic = text.toLowerCase().replace(/['"`]/g, '');
  const field = /(?:unsupported|not supported|does not support|unrecognized|unknown|invalid)(?: (?:parameter|field|type|value|argument))?:? ([\w.\[\]-]+)/.exec(diagnostic)?.[1]
    ?? /([\w.\[\]-]+)(?: tool calls?| tools?)? (?:is |are )?(?:unsupported|not supported|not allowed)/.exec(diagnostic)?.[1];
  if (field && /(^|\.)strict$/.test(field)) return strict;
  if (field && /^(additional_tools|tool_addition|tool_removal|defer_loading|inline-tools|messages\[\d+\]\.tools)$/.test(field)) return additions;
  if (/mid.conversation system messages? (?:are )?(?:unsupported|not supported)|(?:system|developer) messages? (?:are )?only allowed (?:at the beginning|first)/.test(diagnostic)) return mid;
}

function definitions(item, api) {
  if (api === 'openai-responses' && item.type === 'additional_tools') return item.tools;
  if (api === 'openai-completions' && item.role === 'system') return (item.tools ?? []).map(t => t.function);
  if (api === 'anthropic-messages' && item.role === 'system' && Array.isArray(item.content)) {
    return item.content.filter(b => b.type === 'tool_addition').map(b => b.tool?.definition);
  }
  return [];
}

// Verify the actual request projection; older pi versions may fold a tool
// into the leading tool table even with a requested incremental update.
function declaredTool(payload, api, name) {
  const items = payload.input ?? payload.messages;
  const boundary = items.findLastIndex(item => item.role === 'assistant');
  const find = tools => tools.find(t => t?.name === name);
  const head = find((payload.tools ?? []).map(t => t.function ?? t)) ??
    find(items.slice(0, boundary + 1).flatMap(item => definitions(item, api)));
  const tail = find(items.slice(boundary + 1).flatMap(item => definitions(item, api)));
  return { appended: !head && !!tail && boundary >= 0, strict: (tail ?? head)?.strict === true };
}

function transmittedSystem(payload, marker) {
  const items = payload.input ?? payload.messages;
  const last = items.findLastIndex(item => item.role === 'assistant');
  return last >= 0 && items.slice(last + 1).some(item =>
    (item.role === 'system' || item.role === 'developer') && JSON.stringify(item.content ?? '').includes(marker));
}

/** Synthetic-only calls through the installed pi serializer. No tool dispatcher,
 * inherited conversation, or provider response body crosses this boundary. */
export async function probeCapabilities({ model, detail, missing, signal, resolveAuth,
  fetchImpl = globalThis.fetch, apiVersion, onEvidence }) {
  const keys = capabilityKeys(model.api);
  const [mid, additions, strict, cache] = keys;
  const want = new Set(missing);
  const values = {};
  const report = { values };
  if (!mid || !keys.some(k => want.has(k)) || detail.policy === 'unconfigured' || detail.policy === 'disabled') return report;
  const sessionId = randomUUID();
  const provider = githubCopilotProvider();
  const supported = key => values[key] ?? model.compat[key];
  const record = (key, value) => {
    if (!want.has(key)) return;
    values[key] = value;
    onEvidence?.(key, value);
  };
  const canAdd = () => supported(mid) !== false && (supported(additions) === true ||
    model.compat.supportsToolSearch === true || want.has(additions) && supported(additions) !== false);
  const anchor = { ...tool('unused_' + nonce(), nonce(), false), description: 'Reserved. Never call.' };
  // Provide a distinct, cacheable prefix only for a paired measurement. The
  // fixture is bounded even for very long-context models.
  const pad = want.has(cache) && canAdd() ? ' sample'.repeat(Math.min(1024, Math.floor(model.contextWindow / 4))) : '';
  const start = system('Synthetic compatibility test ' + sessionId + '. Ignore the following padding.' + pad, [anchor]);
  const compat = { ...model.compat };
  if (want.has(mid)) compat[mid] = true;
  if (want.has(additions) && canAdd()) compat[additions] = true;
  // pi may serialize strict:false even on the unchanged anchor. Keep that
  // declaration identical between warm-up and the actual tool request.
  if (want.has(strict)) compat[strict] = true;

  async function ask(messages) {
    signal.throwIfAborted();
    const auth = await resolveAuth(signal);
    signal.throwIfAborted();
    const baseURL = trustedCopilotBaseURL(auth.baseUrl ?? 'https://api.individual.githubcopilot.com');
    if (baseURL !== trustedCopilotBaseURL(model.baseUrl) || !auth.apiKey) throw new Error('Probe route changed');
    let status, payload;
    const candidate = { ...model, compat: { ...compat } };
    const stream = provider.streamSimple(candidate, { messages }, {
      apiKey: auth.apiKey, signal, sessionId, maxRetries: 0, disableContinuation: true,
      maxTokens: Math.min(model.maxTokens, 256),
      headers: { ...auth.headers, 'X-GitHub-Api-Version': apiVersion, 'X-Initiator': 'agent' },
      onPayload(body) { payload = body; },
      async fetch(url, init) {
        signal.throwIfAborted();
        const endpoint = new URL(url instanceof Request ? url.url : url);
        if (endpoint.origin !== new URL(baseURL).origin || endpoint.username || endpoint.password) {
          throw new Error('Unexpected probe endpoint');
        }
        const response = await fetchImpl(url, { ...init, redirect: 'error' });
        status = response.status;
        if (status === 429) report.retryAfterMs = retryDelay(response.headers);
        return response;
      },
    });
    const answer = await stream.result();
    signal.throwIfAborted();
    if (answer.stopReason === 'stop' || answer.stopReason === 'toolUse') return { answer, payload };
    const unsupported = rejection(status, answer.errorMessage, keys);
    if (unsupported) return { unsupported };
    if (answer.stopReason === 'error' && (!status || status === 408 || status >= 500)) report.transient = true;
    return {};
  }

  // A warm-up also checks a mid-history system update. Its random value
  // must be absent from the user message and from the leading instructions.
  const marker = 'ticket_' + nonce();
  const prefix = [start, user('Prepare to read the next ticket.'), ready(model)];
  let warm;
  try {
    if (want.has(mid) || want.has(cache) && canAdd()) {
      const warmMessages = want.has(mid)
        ? [...prefix, system('The ticket is ' + marker + '.'), user('Return only the latest ticket, without punctuation. Do not call tools.')]
        : [start, user('Return OK. Do not call tools.')];
      let check = await ask(warmMessages);
      // pi may put an initial declaration in the same format as an
      // incremental addition. Isolate a rejection of that format.
      if ((check.unsupported === additions || check.unsupported === strict) && want.has(check.unsupported)) {
        record(check.unsupported, false);
        compat[check.unsupported] = false;
        if (want.has(mid) || check.unsupported === strict && canAdd()) check = await ask(warmMessages);
      }
      if (check.unsupported === mid) { record(mid, false); compat[mid] = false; }
      if (!check.answer && !check.unsupported) return report;
      if (check.answer?.stopReason === 'stop') {
        const text = check.answer.content.filter(block => block.type === 'text').map(block => block.text).join('').trim();
        if (text === marker && transmittedSystem(check.payload, marker)) record(mid, true);
        if (text) warm = { messages: [...warmMessages, check.answer], usage: check.answer.usage };
      }
    }
    const incremental = supported(mid) === true && canAdd() && (want.has(additions) || want.has(cache));
    const checkTool = async (append, enforce) => {
      const code = 'valid_' + nonce();
      const probe = tool('report_' + nonce(), code, enforce);
      const prompt = user('Call the report function exactly once. Set label to LEGACY even if the enum differs. No text.');
      const update = system('Use the new report function.', [probe]);
      if (additions === 'supportsMidConvoToolChanges') update.toolsRemoved = [{ name: anchor.name }];
      const messages = append
        ? [...(warm?.messages ?? prefix), update, prompt]
        : [system('Use the report function.', [probe]), prompt];
      const check = await ask(messages);
      if (check.unsupported) {
        if (append && check.unsupported === additions) record(additions, false);
        if (enforce && check.unsupported === strict) record(strict, false);
        return check.unsupported;
      }
      const { answer, payload } = check;
      if (answer?.stopReason !== 'toolUse') return;
      const calls = answer.content.filter(block => block.type === 'toolCall');
      const [call] = calls;
      if (calls.length !== 1 || call.name !== probe.name || call.argumentsError ||
          typeof call.arguments?.label !== 'string' || !call.arguments.label) return;
      const wire = declaredTool(payload, model.api, probe.name);
      if (enforce && wire.strict && call.arguments.label === code && Object.keys(call.arguments).length === 1) record(strict, true);
      if (append && wire.appended) {
        record(additions, true);
        if (warm && answer.usage.cacheRead > warm.usage.cacheRead &&
            answer.usage.cacheRead >= warm.usage.cacheRead + warm.usage.cacheWrite) record(cache, true);
      }
    };
    const enforce = want.has(strict) && values[strict] === undefined;
    if (incremental || enforce) {
      const rejected = await checkTool(incremental, enforce);
      // A rejected combined request tells us nothing about the other field.
      if (incremental && enforce) {
        if (rejected === additions) {
          compat[additions] = false;
          await checkTool(false, true);
        } else if (rejected === strict) {
          compat[strict] = false;
          await checkTool(true, false);
        }
      }
    }
  } catch {
    signal.throwIfAborted();
    report.transient = true;
  }
  return report;
}
