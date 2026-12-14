const USER_REQUEST_BLOCK_RE = /<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/gu;
const HARNESS_WRAPPER_BLOCK_RE =
  /<(?:openviking-context(?:\s[^>]*)?|system-reminder|ADDITIONAL_METADATA|USER_SETTINGS_CHANGE)>[\s\S]*?<\/(?:openviking-context|system-reminder|ADDITIONAL_METADATA|USER_SETTINGS_CHANGE)>/gu;
const CODE_FENCE_RE = /^```(?:json)?\s*\r?\n?([\s\S]*?)\r?\n?```$/iu;

/**
 * Strip harness XML wrappers (e.g. AGY `<USER_REQUEST>`, `<ADDITIONAL_METADATA>`,
 * `<openviking-context>`) so the title model sees clean user queries.
 */
export function extractUserQueryText(rawText) {
  if (typeof rawText !== "string") return "";
  const requestMatches = [...rawText.matchAll(USER_REQUEST_BLOCK_RE)]
    .map((m) => m[1].trim())
    .filter((s) => s.length > 0);
  if (requestMatches.length > 0) {
    return requestMatches.join("\n");
  }
  const stripped = rawText.replace(HARNESS_WRAPPER_BLOCK_RE, "").trim();
  return stripped.length > 0 ? stripped : rawText.trim();
}

/**
 * Truncate a string to at most `maxBytes` UTF-8 bytes without splitting code points.
 */
function truncateUtf8(text, maxBytes) {
  if (maxBytes <= 0) return "";
  if (Buffer.byteLength(text, "utf8") <= maxBytes) return text;
  const ellipsis = "…";
  const ellipsisBytes = Buffer.byteLength(ellipsis, "utf8");
  const budget = maxBytes > ellipsisBytes ? maxBytes - ellipsisBytes : maxBytes;
  let used = 0;
  let out = "";
  for (const ch of text) {
    const b = Buffer.byteLength(ch, "utf8");
    if (used + b > budget) break;
    out += ch;
    used += b;
  }
  return maxBytes > ellipsisBytes ? `${out}${ellipsis}` : out;
}

/**
 * Frame recent user queries (and optional current title) as JSON.
 */
export function frameMessages(messages, currentTitle) {
  if (currentTitle !== undefined) {
    return `Decide whether to update the session title from this JSON object:\n${JSON.stringify({
      currentTitle,
      messages,
    })}`;
  }
  return `Generate the session title from this JSON array of human messages:\n${JSON.stringify(messages)}`;
}

/**
 * Select the latest `maxRecentMessages` user queries, strip harness wrappers,
 * and guarantee the framed payload fits within `maxInputBytes`.
 */
export function selectRecentMessages(messages, currentTitle, maxRecentMessages, maxInputBytes) {
  const recent = messages.slice(-maxRecentMessages).map((m) => ({
    seq: m.seq,
    text: extractUserQueryText(m.text),
  }));
  if (recent.length === 0) {
    return { items: [], input: frameMessages([], currentTitle) };
  }

  let items = recent;
  let input = frameMessages(items, currentTitle);
  if (Buffer.byteLength(input, "utf8") <= maxInputBytes) {
    return { items, input };
  }

  // Pass 1: cap overly long individual messages so all recent queries fit.
  const emptyOverhead = Buffer.byteLength(
    frameMessages(items.map((m) => ({ seq: m.seq, text: "" })), currentTitle),
    "utf8",
  );
  const availableForText = Math.max(0, maxInputBytes - emptyOverhead);
  if (availableForText > 0) {
    const perMessageCap = Math.max(64, Math.floor(availableForText / items.length));
    items = items.map((m) => ({
      seq: m.seq,
      text: truncateUtf8(m.text, perMessageCap),
    }));
    input = frameMessages(items, currentTitle);
    if (Buffer.byteLength(input, "utf8") <= maxInputBytes) {
      return { items, input };
    }
  }

  // Pass 2: drop oldest messages until within budget, always keeping the latest message.
  while (items.length > 1 && Buffer.byteLength(input, "utf8") > maxInputBytes) {
    items = items.slice(1);
    input = frameMessages(items, currentTitle);
  }

  // Pass 3: if even the single newest message exceeds maxInputBytes, binary-search truncate it.
  if (Buffer.byteLength(input, "utf8") > maxInputBytes && items.length === 1) {
    const only = items[0];
    let lo = 0;
    let hi = Buffer.byteLength(only.text, "utf8");
    let best = { items: [{ seq: only.seq, text: "" }], input: frameMessages([{ seq: only.seq, text: "" }], currentTitle) };
    while (lo <= hi) {
      const mid = Math.floor((lo + hi) / 2);
      const candidateItems = [{ seq: only.seq, text: truncateUtf8(only.text, mid) }];
      const candidateInput = frameMessages(candidateItems, currentTitle);
      if (Buffer.byteLength(candidateInput, "utf8") <= maxInputBytes) {
        best = { items: candidateItems, input: candidateInput };
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    return best;
  }

  return { items, input };
}

/**
 * System prompt for recent-messages title generation and update decision with strict JSON output.
 */
export function buildSystemPrompt(config, hasCurrentTitle) {
  if (!hasCurrentTitle) {
    return [
      "Create a concise title for an AI coding-assistant session from the supplied recent user messages (in chronological order, newest last).",
      'Return ONLY a valid JSON object matching this exact schema: {"title": "<string>"}',
      "Do not output any Markdown code fences, commentary, or extra keys.",
      "The title must be one line of plain natural-language text, with no quotes, prefix, Markdown, XML, code, or terminal control codes.",
      "Use the language of the messages.",
      `Aim for about ${config.targetWords} words in non-CJK languages or ${config.targetCjkCharacters} CJK characters.`,
      "If the messages give little to name, still return a short best-effort title, such as Greeting, instead of explaining.",
    ].join("\n");
  }

  return [
    "Maintain a concise title for an AI coding-assistant session from currentTitle and the supplied recent user messages (in chronological order, newest last).",
    'Return ONLY a valid JSON object matching this exact schema: {"shouldUpdate": <boolean>, "title": "<string>"}',
    "Do not output any Markdown code fences, commentary, or extra keys.",
    "Judge whether currentTitle still accurately describes the session's current main topic or task based on the recent messages.",
    'If currentTitle is still accurate (for example, follow-up questions, minor details, acknowledgements such as "thanks", or requests to continue within the same topic), set "shouldUpdate" to false and set "title" to currentTitle exactly unchanged.',
    "Do not reword, polish, shorten, or replace synonyms in an already accurate title. Keeping its exact wording takes priority over the target length.",
    'If the recent messages show that the main topic or task has shifted or materially expanded so that currentTitle is no longer accurate, set "shouldUpdate" to true and set "title" to the new concise title.',
    "The title must be one line of plain natural-language text, with no quotes, prefix, Markdown, XML, code, or terminal control codes.",
    "Use the language of the messages.",
    `When updating, aim for about ${config.targetWords} words in non-CJK languages or ${config.targetCjkCharacters} CJK characters.`,
  ].join("\n");
}

function parseStrictJsonObject(rawText) {
  const trimmed = rawText.trim();
  const fenced = CODE_FENCE_RE.exec(trimmed);
  const candidate = fenced ? fenced[1].trim() : trimmed;
  let parsed;
  try {
    parsed = JSON.parse(candidate);
  } catch (error) {
    throw new Error(`session-title-llm: title output must be valid JSON (${String(error)})`);
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("session-title-llm: title output must be a JSON object");
  }
  return parsed;
}

/**
 * Parse and strictly validate the JSON model response into a final title string.
 */
export function titleFromResponse(response, anchor, deps) {
  switch (response.finish.kind) {
    case "stop":
      break;
    case "tool-calls":
      throw new Error("session-title-llm: title output must contain text only");
    case "max-tokens":
      throw new Error("session-title-llm: title output reached maxOutputTokens");
    default:
      throw new Error(`session-title-llm: unexpected finish kind "${String(response.finish.kind)}"`);
  }
  if (response.blocks.some((block) => block.type === "tool-call")) {
    throw new Error("session-title-llm: title output must contain text only");
  }
  const raw = deps.extractTextContent(response.blocks, { separator: "\n" });
  const parsed = parseStrictJsonObject(raw);

  if (anchor !== undefined) {
    if (typeof parsed.shouldUpdate !== "boolean") {
      throw new Error('session-title-llm: JSON output must include boolean "shouldUpdate"');
    }
    if (typeof parsed.title !== "string") {
      throw new Error('session-title-llm: JSON output must include string "title"');
    }
    if (!parsed.shouldUpdate) {
      return anchor;
    }
  } else if (typeof parsed.title !== "string") {
    throw new Error('session-title-llm: JSON output must include string "title"');
  }

  const title = deps.normalizeSessionTitle(parsed.title, Number.MAX_SAFE_INTEGER);
  if (title.length === 0) {
    throw new Error("session-title-llm: title model produced an empty title");
  }
  return title;
}

const selectReasoningEffort = (model) => model.reasoning?.efforts?.[0]?.id;

function assertPositiveInt(fieldName, value) {
  if (!Number.isInteger(value) || value <= 0) {
    throw new Error(`session-title-recent-prompts-llm: ${fieldName} must be a positive integer`);
  }
  return value;
}

/**
 * Register the sliding-window recent-prompts session title provider.
 */
export function registerRecentTitleProvider(ctx, config, deps) {
  const {
    maxRecentMessages = 30,
    targetWords = 5,
    targetCjkCharacters = 10,
    maxInputBytes = 65536,
    maxOutputTokens = 4096,
    timeoutMs = 60000,
    provider,
    model,
  } = config ?? {};

  const execution = {
    maxInputBytes,
    maxOutputTokens,
    timeoutMs,
    ...(provider !== undefined && provider !== "" ? { provider } : {}),
    ...(model !== undefined && model !== "" ? { model } : {}),
  };

  const resolved = {
    ...deps.resolveSessionTitleLlmConfig(execution),
    maxRecentMessages: assertPositiveInt("maxRecentMessages", maxRecentMessages),
    targetWords: assertPositiveInt("targetWords", targetWords),
    targetCjkCharacters: assertPositiveInt("targetCjkCharacters", targetCjkCharacters),
  };

  const titleProvider = deps.brandString("session-title-recent-prompts-llm");

  ctx.sessionTitle.register({
    id: titleProvider,
    automatic: "all-prompts",
    async generate(request) {
      const anchor =
        request.currentTitle?.source.kind === "provider" ? request.currentTitle.title : undefined;
      const { items, input } = selectRecentMessages(
        request.messages,
        anchor,
        resolved.maxRecentMessages,
        resolved.maxInputBytes,
      );
      const messageSeqs = items.map((m) => m.seq);
      const response = await deps.executeSessionTitleLlm(ctx, resolved, request, titleProvider, {
        system: buildSystemPrompt(resolved, anchor !== undefined),
        input,
        messageSeqs,
        selectReasoningEffort,
      });
      return {
        title: titleFromResponse(response, anchor, deps),
        messageSeqs,
        model: response.model,
      };
    },
  });
}
