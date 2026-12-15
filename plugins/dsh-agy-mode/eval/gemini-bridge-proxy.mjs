#!/usr/bin/env node
/**
 * Lossless Bidirectional Gemini v1beta <-> OpenAI `/v1/chat/completions` Streaming Gateway
 * (`eval/gemini-bridge-proxy.mjs`)
 *
 * Allows Google's closed-source Antigravity CLI (`agy`) and `google-antigravity` SDK
 * (which speak native Google Gemini REST/SSE `v1beta/models/{model}:streamGenerateContent`
 * and `:generateContent` via `GOOGLE_GEMINI_BASE_URL`) to run against an OpenAI-compatible
 * `/v1/chat/completions` endpoint such as `http://localhost:4141/v1` (`gemini-4-hydrogen`).
 *
 * Supported capabilities:
 *   1. `systemInstruction` -> OpenAI `role: "system"` message
 *   2. `tools[].functionDeclarations` -> OpenAI `tools` (preserve JsonSchema and convert legacy Gemini Schema:
 *      uppercase types `OBJECT`/`STRING`/etc., `nullable`, `anyOf`/`oneOf`, `propertyOrdering` strip)
 *   3. `toolConfig.functionCallingConfig` (`AUTO` / `NONE` / `ANY` + `allowedFunctionNames`) -> `tool_choice`
 *   4. `generationConfig`:
 *      - `thinkingConfig` (`thinkingLevel`: MINIMAL/LOW/MEDIUM/HIGH/XHIGH/EXTRA_HIGH, or `thinkingBudget`)
 *        + effort-suffixed model slugs (`gemini-4-hydrogen-xhigh`) -> OpenAI `reasoning_effort`
 *      - `maxOutputTokens`, `temperature`, `topP`, `stopSequences`, `responseMimeType` / `responseSchema`
 *   5. Multi-turn `contents` conversion:
 *      - `thought: true` parts -> assistant `reasoning_text`
 *      - `thoughtSignature` (base64-encoded UTF-8 `reasoning_opaque`) -> assistant `reasoning_opaque`
 *      - Parallel `functionCall` parts -> assistant `tool_calls` with deterministic ID correlation
 *      - `functionResponse` parts (note: `agy` sends `role: "model"` or `role: "user"` on `functionResponse`
 *        turns!) + nested `functionResponse.parts[].inlineData` -> OpenAI `role: "tool"` text messages
 *        plus hoisted `role: "user"` `image_url` message (matching `pi-ai`, because OpenAI `/chat/completions`
 *        gateways silently drop `image_url` blocks placed inside `role: "tool"`)
 *      - Multimodal `inlineData` (`image/*` -> `image_url` data URI; `application/pdf` & binary fallback;
 *        automatic oldest-first image pruning if prompt images exceed `MAX_PROMPT_IMAGES = 10`)
 *   6. Real-time SSE streaming (`:streamGenerateContent?alt=sse`) & sync JSON (`:generateContent`):
 *      - `delta.reasoning_text` -> Gemini `{ text, thought: true }`
 *      - `delta.content` -> Gemini `{ text }`
 *      - `delta.tool_calls` + `delta.reasoning_opaque` -> Gemini `{ functionCall: { id, name, args }, thoughtSignature }`
 *      - `usage` (`prompt_tokens`, `cached_tokens`, `completion_tokens`, `reasoning_tokens`) ->
 *        exact `usageMetadata` (`promptTokenCount`, `cachedContentTokenCount`,
 *        `candidatesTokenCount = completion - reasoning`, `thoughtsTokenCount = reasoning`, `totalTokenCount`)
 *   7. Per-trial metrics & optional Wire MITM JSONL capture (`?key=<trialId>__<apiKey>` API key tag,
 *      `x-eval-trial-id` header, or `/trial/<id>` path prefix).
 */

import http from 'node:http';
import https from 'node:https';
import fs from 'node:fs';
import path from 'node:path';
import { URL } from 'node:url';

const SUPPORTED_IMAGE_MIMES = new Set([
  'image/png',
  'image/jpeg',
  'image/jpg',
  'image/webp',
  'image/gif',
  'image/heic',
  'image/heif',
]);

const EFFORT_SUFFIX_RE = /^(.*)-(minimal|low|medium|high|xhigh|extra_high|max)$/i;

/**
 * Normalize a Gemini model slug (which in `agy` may be `models/gemini-4-hydrogen-xhigh`)
 * into `{ upstreamModel, inferredEffort }`.
 */
export function normalizeModelAndEffort(rawModel, generationConfig) {
  let slug = String(rawModel || 'gemini-4-hydrogen').trim();
  if (slug.startsWith('models/')) slug = slug.slice('models/'.length);
  if (slug.includes('/models/')) slug = slug.split('/models/').pop();

  let inferredEffort = null;
  const suffixMatch = slug.match(EFFORT_SUFFIX_RE);
  if (suffixMatch) {
    slug = suffixMatch[1];
    inferredEffort = suffixMatch[2].toLowerCase();
  }

  const thinkingCfg =
    generationConfig?.thinkingConfig || generationConfig?.thinking_config || null;
  let explicitLevel =
    thinkingCfg?.thinkingLevel ?? thinkingCfg?.thinking_level ?? null;

  if (typeof explicitLevel === 'string' && explicitLevel.trim()) {
    explicitLevel = explicitLevel.trim().toLowerCase();
    if (explicitLevel.startsWith('thinking_level_')) {
      explicitLevel = explicitLevel.slice('thinking_level_'.length);
    }
  } else {
    explicitLevel = null;
  }

  let effort = explicitLevel || inferredEffort || null;
  if (!effort && thinkingCfg) {
    const budget =
      thinkingCfg.thinkingBudget ?? thinkingCfg.thinking_budget ?? null;
    if (typeof budget === 'number') {
      if (budget <= 0) effort = null;
      else if (budget <= 1024) effort = 'low';
      else if (budget <= 8192) effort = 'medium';
      else if (budget <= 24576) effort = 'high';
      else effort = 'xhigh';
    }
  }

  if (effort === 'minimal') effort = 'low';
  if (effort === 'extra_high' || effort === 'max') effort = 'xhigh';
  if (effort === 'unspecified' || effort === 'none' || effort === 'off') {
    effort = null;
  }

  // Clamp xhigh -> high for models that only support up to high (e.g., carbon/argon/flash)
  if (
    effort === 'xhigh' &&
    (slug.includes('carbon') || slug.includes('argon') || slug.includes('flash'))
  ) {
    effort = 'high';
  }

  return {
    upstreamModel: slug,
    reasoningEffort: effort,
  };
}

/**
 * Recursively convert Gemini OpenAPI 3.0 `Schema` (uppercase `OBJECT`, `nullable`, `propertyOrdering`)
 * into clean JSON Schema Draft-07 accepted by OpenAI `/v1/chat/completions`.
 */
export function convertGeminiSchemaToJsonSchema(schema) {
  if (!schema || typeof schema !== 'object') return schema;
  if (Array.isArray(schema)) {
    return schema.map((item) => convertGeminiSchemaToJsonSchema(item));
  }

  const out = {};
  const rawType = typeof schema.type === 'string' ? schema.type.toLowerCase() : null;
  const isNullable = schema.nullable === true;

  for (const [k, v] of Object.entries(schema)) {
    if (
      k === '$schema' ||
      k === 'type' ||
      k === 'nullable' ||
      k === 'propertyOrdering' ||
      k === 'property_ordering' ||
      k === 'example'
    ) {
      continue;
    }
    if (k === 'properties' && v && typeof v === 'object' && !Array.isArray(v)) {
      const props = {};
      for (const [pk, pv] of Object.entries(v)) {
        props[pk] = convertGeminiSchemaToJsonSchema(pv);
      }
      out.properties = props;
    } else if (k === 'items') {
      out.items = convertGeminiSchemaToJsonSchema(v);
    } else if ((k === 'anyOf' || k === 'oneOf' || k === 'allOf') && Array.isArray(v)) {
      out[k] = v.map((sub) => convertGeminiSchemaToJsonSchema(sub));
    } else if (k === 'additionalProperties' && v && typeof v === 'object') {
      out.additionalProperties = convertGeminiSchemaToJsonSchema(v);
    } else if ((k === 'minItems' || k === 'maxItems' || k === 'minLength' || k === 'maxLength') && typeof v === 'string') {
      const n = Number(v);
      if (!Number.isNaN(n)) out[k] = n;
    } else {
      out[k] = v;
    }
  }

  if (rawType && rawType !== 'type_unspecified') {
    if (isNullable) {
      out.type = [rawType, 'null'];
    } else {
      out.type = rawType;
    }
  } else if (isNullable && Array.isArray(out.anyOf)) {
    const hasNull = out.anyOf.some((s) => s && s.type === 'null');
    if (!hasNull) out.anyOf = [...out.anyOf, { type: 'null' }];
  }

  if (!out.type && out.properties && !out.anyOf && !out.oneOf) {
    out.type = isNullable ? ['object', 'null'] : 'object';
  }

  return out;
}

// Gemini's *JsonSchema fields already carry JSON Schema. Normalizing
// them as OpenAPI drops array-valued types and can narrow a subschema
// that uses properties without asserting an object type.
function projectJsonSchema(schema) {
  if (!schema || typeof schema !== 'object' || Array.isArray(schema)) return schema;
  const copy = { ...schema };
  delete copy.$schema;
  return copy;
}

function encodeOpaqueSignature(opaqueStr) {
  if (!opaqueStr || typeof opaqueStr !== 'string') return undefined;
  return Buffer.from(opaqueStr, 'utf8').toString('base64');
}

function decodeOpaqueSignature(b64Sig) {
  if (!b64Sig || typeof b64Sig !== 'string') return undefined;
  try {
    return Buffer.from(b64Sig, 'base64').toString('utf8');
  } catch {
    return undefined;
  }
}

function extractInlinePart(inlineData) {
  const mimeRaw = String(
    inlineData.mimeType || inlineData.mime_type || 'application/octet-stream'
  )
    .trim()
    .toLowerCase();
  const mime = mimeRaw === 'image/jpg' ? 'image/jpeg' : mimeRaw;
  const data = String(inlineData.data || '').replace(/\s+/g, '');

  if (SUPPORTED_IMAGE_MIMES.has(mime) && data) {
    return {
      type: 'image_url',
      image_url: {
        url: `data:${mime};base64,${data}`,
      },
    };
  }

  // Fallback for non-image inlineData (e.g. application/pdf or text/*, which /chat/completions
  // rejects under image_url on GitHub Copilot endpoints): extract readable text when possible.
  let preview = `[Attached binary inlineData: mimeType=${mime}, base64Length=${data.length}]`;
  try {
    const buf = Buffer.from(data, 'base64');
    if (mime.startsWith('text/') || mime === 'application/json' || mime === 'application/xml') {
      preview = buf.toString('utf8');
    } else if (mime === 'application/pdf') {
      // Extract ASCII text literals from simple uncompressed PDF streams if present
      const latin = buf.toString('latin1');
      const printable = latin.replace(/[^\x20-\x7E\n\r\t]/g, ' ').replace(/\s{3,}/g, ' ').trim();
      preview = `[Attached PDF inlineData (${buf.length} bytes)]: ${printable.slice(0, 8000)}`;
    }
  } catch {
    // keep fallback description
  }
  return {
    type: 'text',
    text: preview,
  };
}

function serializeFunctionResponsePayload(respVal) {
  if (respVal === undefined || respVal === null) return '';
  if (typeof respVal === 'string') return respVal;
  if (typeof respVal === 'object' && !Array.isArray(respVal)) {
    const keys = Object.keys(respVal);
    if (keys.length === 1 && keys[0] === 'output' && typeof respVal.output === 'string') {
      return respVal.output;
    }
  }
  return JSON.stringify(respVal);
}

/**
 * Enforce the upstream vision cap (`max_prompt_images = 10` on `gemini-4-hydrogen`)
 * by replacing the oldest `image_url` parts with a concise placeholder when > maxImages.
 */
function capPromptImages(messages, maxImages = 10) {
  if (!maxImages || maxImages <= 0) return messages;
  const refs = [];
  for (let mi = 0; mi < messages.length; mi++) {
    const c = messages[mi].content;
    if (Array.isArray(c)) {
      for (let pi = 0; pi < c.length; pi++) {
        if (c[pi] && c[pi].type === 'image_url') {
          refs.push([mi, pi]);
        }
      }
    }
  }
  if (refs.length <= maxImages) return messages;
  const toEvict = refs.length - maxImages;
  for (let i = 0; i < toEvict; i++) {
    const [mi, pi] = refs[i];
    messages[mi].content[pi] = {
      type: 'text',
      text: '[Earlier inline image omitted from prompt history to stay within the 10-image model limit]',
    };
  }
  return messages;
}

/**
 * Translate a Gemini `GenerateContentRequest` JSON payload into an OpenAI
 * `/v1/chat/completions` request payload.
 */
export function convertGeminiRequestToOpenAI(
  geminiBody,
  rawModelFromPath,
  options = {}
) {
  const maxPromptImages = options.maxPromptImages ?? 10;
  const genCfg =
    geminiBody?.generationConfig || geminiBody?.generation_config || {};
  const { upstreamModel, reasoningEffort } = normalizeModelAndEffort(
    rawModelFromPath || geminiBody?.model,
    genCfg
  );

  const messages = [];

  // 1. systemInstruction -> system message
  const sysInst =
    geminiBody?.systemInstruction || geminiBody?.system_instruction || null;
  if (sysInst) {
    const sysParts = Array.isArray(sysInst.parts)
      ? sysInst.parts
      : typeof sysInst === 'string'
        ? [{ text: sysInst }]
        : [];
    const sysTexts = sysParts
      .map((p) => (typeof p?.text === 'string' ? p.text : ''))
      .filter((t) => t.length > 0);
    if (sysTexts.length > 0) {
      messages.push({
        role: 'system',
        content: sysTexts.join('\n\n'),
      });
    }
  }

  // 2. contents -> user / assistant / tool messages
  // Maintain FIFO queues of unmatched tool_call IDs by function name in case a caller
  // omits `functionCall.id` / `functionResponse.id`.
  const pendingCallIdsByName = new Map();
  let syntheticCallSeq = 0;

  const pushPendingId = (fnName, id) => {
    const key = fnName || 'unknown';
    if (!pendingCallIdsByName.has(key)) pendingCallIdsByName.set(key, []);
    pendingCallIdsByName.get(key).push(id);
  };

  const popPendingId = (fnName) => {
    const key = fnName || 'unknown';
    const q = pendingCallIdsByName.get(key);
    if (q && q.length > 0) return q.shift();
    // Fallback: pop any earliest pending call ID across all names
    for (const arr of pendingCallIdsByName.values()) {
      if (arr.length > 0) return arr.shift();
    }
    return `call_fallback_${++syntheticCallSeq}`;
  };

  const removeSpecificPendingId = (id) => {
    for (const arr of pendingCallIdsByName.values()) {
      const idx = arr.indexOf(id);
      if (idx !== -1) {
        arr.splice(idx, 1);
        return;
      }
    }
  };

  const contents = Array.isArray(geminiBody?.contents) ? geminiBody.contents : [];

  for (const contentObj of contents) {
    if (!contentObj || typeof contentObj !== 'object') continue;
    const rawRole = String(contentObj.role || 'user').toLowerCase();
    const parts = Array.isArray(contentObj.parts) ? contentObj.parts : [];
    if (parts.length === 0) continue;

    // Partition parts: remember `agy` sends `functionResponse` inside `role: "model"`!
    const hasFuncResp = parts.some((p) => p && (p.functionResponse || p.function_response));
    const hasFuncCall = parts.some((p) => p && (p.functionCall || p.function_call));

    if (hasFuncResp && !hasFuncCall) {
      const trailingUserParts = [];
      const hoistedToolImages = [];
      for (const part of parts) {
        if (!part || typeof part !== 'object') continue;
        const fr = part.functionResponse || part.function_response;
        if (fr) {
          const fnName = String(fr.name || 'unknown');
          let callId = fr.id ? String(fr.id) : null;
          if (callId) {
            removeSpecificPendingId(callId);
          } else {
            callId = popPendingId(fnName);
          }

          const respText = serializeFunctionResponsePayload(fr.response);
          const nestedParts = Array.isArray(fr.parts) ? fr.parts : [];
          const extraTextSnippets = [];
          let hasAttachedImage = false;
          for (const np of nestedParts) {
            if (!np || typeof np !== 'object') continue;
            const inl = np.inlineData || np.inline_data;
            if (inl) {
              const converted = extractInlinePart(inl);
              if (converted.type === 'image_url') {
                hasAttachedImage = true;
                hoistedToolImages.push(converted);
              } else if (converted.type === 'text' && converted.text) {
                extraTextSnippets.push(converted.text);
              }
            } else if (typeof np.text === 'string' && np.text) {
              extraTextSnippets.push(np.text);
            }
          }

          const combinedText = [respText, ...extraTextSnippets]
            .filter((s) => s && s.length > 0)
            .join('\n');
          messages.push({
            role: 'tool',
            tool_call_id: callId,
            content:
              combinedText ||
              (hasAttachedImage ? '(see attached image)' : '(no tool output)'),
          });
        } else if (part.inlineData || part.inline_data) {
          trailingUserParts.push(
            extractInlinePart(part.inlineData || part.inline_data)
          );
        } else if (typeof part.text === 'string' && part.text.length > 0 && !part.thought) {
          trailingUserParts.push({ type: 'text', text: part.text });
        }
      }
      if (hoistedToolImages.length > 0 || trailingUserParts.length > 0) {
        const userParts = [];
        if (hoistedToolImages.length > 0) {
          userParts.push({
            type: 'text',
            text: 'Attached image(s) from tool result:',
          });
          userParts.push(...hoistedToolImages);
        }
        userParts.push(...trailingUserParts);
        messages.push({
          role: 'user',
          content:
            userParts.length === 1 && userParts[0].type === 'text'
              ? userParts[0].text
              : userParts,
        });
      }
      continue;
    }

    if (rawRole === 'model' || rawRole === 'assistant' || hasFuncCall) {
      const thoughtTexts = [];
      const normalTexts = [];
      const toolCalls = [];
      let opaqueSig = undefined;

      for (const part of parts) {
        if (!part || typeof part !== 'object') continue;
        const rawSig = part.thoughtSignature || part.thought_signature;
        if (rawSig && !opaqueSig) {
          opaqueSig = decodeOpaqueSignature(rawSig);
        }

        const fc = part.functionCall || part.function_call;
        if (fc) {
          const fnName = String(fc.name || 'unknown');
          const callId = fc.id
            ? String(fc.id)
            : `call_${++syntheticCallSeq}_${fnName}`;
          pushPendingId(fnName, callId);
          const argsObj =
            fc.args !== undefined && fc.args !== null ? fc.args : {};
          const argsJson =
            typeof argsObj === 'string' ? argsObj : JSON.stringify(argsObj);
          toolCalls.push({
            id: callId,
            type: 'function',
            function: {
              name: fnName,
              arguments: argsJson,
            },
          });
        } else if (part.thought === true) {
          if (typeof part.text === 'string' && part.text.length > 0) {
            thoughtTexts.push(part.text);
          }
        } else if (typeof part.text === 'string' && part.text.length > 0) {
          normalTexts.push(part.text);
        }
      }

      const assistantMsg = {
        role: 'assistant',
        content: normalTexts.length > 0 ? normalTexts.join('') : null,
      };
      if (thoughtTexts.length > 0) {
        assistantMsg.reasoning_text = thoughtTexts.join('');
      }
      if (opaqueSig) {
        assistantMsg.reasoning_opaque = opaqueSig;
      }
      if (toolCalls.length > 0) {
        assistantMsg.tool_calls = toolCalls;
      }
      messages.push(assistantMsg);
      continue;
    }

    // Otherwise: user message
    const userBlocks = [];
    for (const part of parts) {
      if (!part || typeof part !== 'object') continue;
      const inl = part.inlineData || part.inline_data;
      if (inl) {
        userBlocks.push(extractInlinePart(inl));
      } else if (part.fileData || part.file_data) {
        const fd = part.fileData || part.file_data;
        const uri = fd.fileUri || fd.file_uri || '';
        const mime = fd.mimeType || fd.mime_type || '';
        userBlocks.push({
          type: 'text',
          text: `[File reference: uri=${uri}, mimeType=${mime}]`,
        });
      } else if (typeof part.text === 'string' && part.text.length > 0) {
        userBlocks.push({ type: 'text', text: part.text });
      }
    }

    if (userBlocks.length > 0) {
      const onlyText = userBlocks.every((b) => b.type === 'text');
      messages.push({
        role: 'user',
        content: onlyText
          ? userBlocks.map((b) => b.text).join('\n')
          : userBlocks,
      });
    }
  }

  capPromptImages(messages, maxPromptImages);

  // 3. Tools & FunctionDeclarations
  const openAITools = [];
  const rawTools = Array.isArray(geminiBody?.tools) ? geminiBody.tools : [];
  for (const t of rawTools) {
    const decls = t?.functionDeclarations || t?.function_declarations || [];
    for (const fd of decls) {
      if (!fd || !fd.name) continue;
      const jsonSchema = fd.parametersJsonSchema ?? fd.parameters_json_schema;
      const parameters = jsonSchema != null ? projectJsonSchema(jsonSchema)
        : fd.parameters ? convertGeminiSchemaToJsonSchema(fd.parameters) : { type: 'object', properties: {} };
      if (jsonSchema == null && !parameters.type && !parameters.anyOf && !parameters.oneOf) {
        parameters.type = 'object';
      }
      openAITools.push({
        type: 'function',
        function: {
          name: fd.name,
          description: fd.description || '',
          parameters,
        },
      });
    }
  }

  // 4. toolConfig -> tool_choice
  let toolChoice = undefined;
  const fnCallCfg =
    geminiBody?.toolConfig?.functionCallingConfig ||
    geminiBody?.tool_config?.function_calling_config ||
    null;
  if (fnCallCfg && openAITools.length > 0) {
    const mode = String(fnCallCfg.mode || '').toUpperCase();
    const allowed =
      fnCallCfg.allowedFunctionNames || fnCallCfg.allowed_function_names || [];
    if (mode === 'NONE') {
      toolChoice = 'none';
    } else if (mode === 'ANY' || mode === 'VALIDATED') {
      if (Array.isArray(allowed) && allowed.length === 1) {
        toolChoice = {
          type: 'function',
          function: { name: allowed[0] },
        };
      } else {
        toolChoice = 'required';
        if (Array.isArray(allowed) && allowed.length > 1) {
          const allowSet = new Set(allowed);
          const filtered = openAITools.filter((ot) =>
            allowSet.has(ot.function.name)
          );
          if (filtered.length > 0) {
            openAITools.length = 0;
            openAITools.push(...filtered);
          }
        }
      }
    } else if (mode === 'AUTO') {
      toolChoice = 'auto';
    }
  }

  // 5. Assemble OpenAI payload
  const openAIBody = {
    model: upstreamModel,
    messages,
  };

  if (openAITools.length > 0) {
    openAIBody.tools = openAITools;
  }
  if (toolChoice !== undefined) {
    openAIBody.tool_choice = toolChoice;
  }
  if (reasoningEffort) {
    openAIBody.reasoning_effort = reasoningEffort;
  }

  const maxOut = genCfg.maxOutputTokens ?? genCfg.max_output_tokens;
  if (typeof maxOut === 'number' && maxOut > 0) {
    openAIBody.max_tokens = Math.min(maxOut, 65536);
  }
  if (typeof genCfg.temperature === 'number') {
    openAIBody.temperature = genCfg.temperature;
  }
  if (typeof (genCfg.topP ?? genCfg.top_p) === 'number') {
    openAIBody.top_p = genCfg.topP ?? genCfg.top_p;
  }
  const stopSeqs = genCfg.stopSequences ?? genCfg.stop_sequences;
  if (Array.isArray(stopSeqs) && stopSeqs.length > 0) {
    openAIBody.stop = stopSeqs;
  }

  const respMime = genCfg.responseMimeType ?? genCfg.response_mime_type;
  const jsonSchema = genCfg.responseJsonSchema ?? genCfg.response_json_schema;
  const respSchema = jsonSchema ?? genCfg.responseSchema ?? genCfg.response_schema;
  if (respMime === 'application/json') {
    if (respSchema != null) {
      openAIBody.response_format = {
        type: 'json_schema',
        json_schema: {
          name: 'response_schema',
          schema: jsonSchema != null ? projectJsonSchema(respSchema) : convertGeminiSchemaToJsonSchema(respSchema),
        },
      };
    } else {
      openAIBody.response_format = { type: 'json_object' };
    }
  }

  return openAIBody;
}

export function mapFinishReasonToGemini(reason) {
  switch (reason) {
    case 'stop':
    case 'tool_calls':
    case 'function_call':
      return 'STOP';
    case 'length':
    case 'max_tokens':
      return 'MAX_TOKENS';
    case 'content_filter':
      return 'SAFETY';
    default:
      return String(reason || 'STOP').toUpperCase();
  }
}

export function convertOpenAIUsageToGemini(usage) {
  if (!usage || typeof usage !== 'object') return undefined;
  const promptTokens = Number(usage.prompt_tokens || 0);
  const completionTokens = Number(usage.completion_tokens || 0);
  const totalTokens = Number(
    usage.total_tokens || promptTokens + completionTokens
  );
  if (!promptTokens && !completionTokens && !totalTokens) return undefined;

  const cachedTokens = Number(
    usage.prompt_tokens_details?.cached_tokens ?? usage.cached_tokens ?? 0
  );
  const reasoningTokens = Number(
    usage.completion_tokens_details?.reasoning_tokens ??
      usage.reasoning_tokens ??
      0
  );
  // Crucial invariant verified against `agy 1.5.9`:
  // `agy` records `output_tokens = candidatesTokenCount + thoughtsTokenCount`!
  // OpenAI `completion_tokens` already includes `reasoning_tokens`, so subtract to avoid double-counting.
  const candidatesTokens = Math.max(0, completionTokens - reasoningTokens);

  const meta = {
    promptTokenCount: promptTokens,
    candidatesTokenCount: candidatesTokens,
    totalTokenCount: totalTokens,
  };
  if (cachedTokens > 0) {
    meta.cachedContentTokenCount = cachedTokens;
  }
  if (reasoningTokens > 0) {
    meta.thoughtsTokenCount = reasoningTokens;
  }
  return meta;
}

function safeParseToolArgs(rawArgs) {
  if (rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs)) {
    return rawArgs;
  }
  const str = String(rawArgs || '').trim();
  if (!str) return {};
  try {
    const parsed = JSON.parse(str);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? parsed
      : { value: parsed };
  } catch {
    return { _raw: str };
  }
}

/**
 * Convert a non-streaming OpenAI ChatCompletion response into a Gemini `GenerateContentResponse`.
 */
export function convertOpenAINonStreamToGemini(openAIResp) {
  const choice = openAIResp?.choices?.[0] || {};
  const msg = choice.message || {};
  const parts = [];
  const encodedSig = encodeOpaqueSignature(msg.reasoning_opaque);
  let attachedSig = false;

  if (typeof msg.reasoning_text === 'string' && msg.reasoning_text.length > 0) {
    parts.push({
      text: msg.reasoning_text,
      thought: true,
    });
  }

  if (typeof msg.content === 'string' && msg.content.length > 0) {
    const textPart = { text: msg.content };
    if (encodedSig && (!Array.isArray(msg.tool_calls) || msg.tool_calls.length === 0)) {
      textPart.thoughtSignature = encodedSig;
      attachedSig = true;
    }
    parts.push(textPart);
  }

  if (Array.isArray(msg.tool_calls)) {
    msg.tool_calls.forEach((tc, idx) => {
      const fcPart = {
        functionCall: {
          id: tc.id || `call_${idx}`,
          name: tc.function?.name || 'unknown',
          args: safeParseToolArgs(tc.function?.arguments),
        },
      };
      if (encodedSig && !attachedSig) {
        fcPart.thoughtSignature = encodedSig;
        attachedSig = true;
      }
      parts.push(fcPart);
    });
  }

  if (parts.length === 0) {
    const emptyPart = { text: '' };
    if (encodedSig && !attachedSig) emptyPart.thoughtSignature = encodedSig;
    parts.push(emptyPart);
  }

  const out = {
    candidates: [
      {
        content: {
          role: 'model',
          parts,
        },
        finishReason: mapFinishReasonToGemini(choice.finish_reason),
        index: 0,
      },
    ],
    modelVersion: openAIResp?.model || 'gemini-4-hydrogen',
  };

  if (openAIResp?.id) {
    out.responseId = openAIResp.id;
  }
  const usageMeta = convertOpenAIUsageToGemini(openAIResp?.usage);
  if (usageMeta) {
    out.usageMetadata = usageMeta;
  }
  return out;
}

function parseGeminiActionPath(pathname) {
  // Optional per-trial prefix: `/trial/<trialId>/v1beta/models/...`
  let trialIdFromPath = null;
  let rest = pathname;
  const trialMatch = rest.match(/^\/trial\/([^/]+)(\/.*)$/);
  if (trialMatch) {
    trialIdFromPath = decodeURIComponent(trialMatch[1]);
    rest = trialMatch[2];
  }

  // Match `/v1beta/models/<model>:<action>` or `/v1/models/<model>:<action>` or `/models/<model>:<action>`
  const actionMatch = rest.match(
    /^(?:\/v1beta1?|\/v1)?\/(?:projects\/[^/]+\/locations\/[^/]+\/(?:publishers\/[^/]+\/)?)?models\/([^/:]+):([a-zA-Z0-9_]+)$/
  );
  if (actionMatch) {
    return {
      trialIdFromPath,
      kind: 'action',
      model: decodeURIComponent(actionMatch[1]),
      action: actionMatch[2],
    };
  }

  if (/^(?:\/v1beta1?|\/v1)?\/models\/?$/.test(rest)) {
    return { trialIdFromPath, kind: 'list_models' };
  }

  return { trialIdFromPath, kind: 'other', rest };
}

function requestUpstream(targetUrl, method, headers, bodyStr, agent) {
  return new Promise((resolve, reject) => {
    const u = new URL(targetUrl);
    const lib = u.protocol === 'https:' ? https : http;
    const req = lib.request(
      {
        agent,
        protocol: u.protocol,
        hostname: u.hostname,
        port: u.port || (u.protocol === 'https:' ? 443 : 80),
        path: u.pathname + u.search,
        method,
        headers,
      },
      (res) => resolve(res)
    );
    req.on('error', reject);
    if (bodyStr !== undefined && bodyStr !== null) {
      req.write(bodyStr);
    }
    req.end();
  });
}

function readStreamBody(stream) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    stream.on('data', (c) => chunks.push(c));
    stream.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    stream.on('error', reject);
  });
}

function mapHttpStatusToGrpcStatus(code) {
  if (code === 400) return 'INVALID_ARGUMENT';
  if (code === 401) return 'UNAUTHENTICATED';
  if (code === 403) return 'PERMISSION_DENIED';
  if (code === 404) return 'NOT_FOUND';
  if (code === 429) return 'RESOURCE_EXHAUSTED';
  if (code >= 500) return 'INTERNAL';
  return 'UNKNOWN';
}

function formatGeminiError(statusCode, rawBody) {
  let msg = rawBody || `Upstream HTTP ${statusCode}`;
  try {
    const parsed = JSON.parse(rawBody);
    if (parsed?.error?.message) {
      msg = parsed.error.message;
    }
  } catch {
    // leave raw
  }
  return {
    error: {
      code: statusCode,
      message: msg,
      status: mapHttpStatusToGrpcStatus(statusCode),
    },
  };
}

/**
 * Create an HTTP server instance for the Gemini <-> OpenAI bridge gateway.
 */
export function createGeminiBridgeServer(config = {}) {
  const upstreamBaseUrl = String(
    config.upstreamBaseUrl ||
      process.env.GEMINI_BRIDGE_UPSTREAM_URL ||
      'http://127.0.0.1:4141/v1'
  ).replace(/\/+$/, '');
  const defaultApiKey =
    config.defaultApiKey || process.env.GEMINI_BRIDGE_API_KEY || 'sk-1234';
  const captureDir =
    config.captureDir || process.env.GEMINI_BRIDGE_CAPTURE_DIR || null;
  const maxPromptImages = Number(
    config.maxPromptImages ?? process.env.GEMINI_BRIDGE_MAX_IMAGES ?? 10
  );

  if (captureDir) {
    fs.mkdirSync(captureDir, { recursive: true });
  }

  const maxSockets = Number(process.env.BRIDGE_MAX_SOCKETS || 0);
  const Agent = upstreamBaseUrl.startsWith('https:') ? https.Agent : http.Agent;
  const agent = maxSockets > 0 ? new Agent({keepAlive: true, maxSockets}) : undefined;
  let reqSeq = 0;
  const stats = {
    started_at: new Date().toISOString(),
    upstream_base_url: upstreamBaseUrl,
    total_requests: 0,
    total_errors: 0,
    total_prompt_tokens: 0,
    total_cached_tokens: 0,
    total_candidates_tokens: 0,
    total_thoughts_tokens: 0,
    total_output_tokens: 0,
    by_trial: {},
  };

  function recordUsage(trialId, model, usageMeta) {
    if (!usageMeta) return;
    const p = usageMeta.promptTokenCount || 0;
    const c = usageMeta.cachedContentTokenCount || 0;
    const cand = usageMeta.candidatesTokenCount || 0;
    const th = usageMeta.thoughtsTokenCount || 0;
    const out = cand + th;

    stats.total_prompt_tokens += p;
    stats.total_cached_tokens += c;
    stats.total_candidates_tokens += cand;
    stats.total_thoughts_tokens += th;
    stats.total_output_tokens += out;

    const key = trialId || '_default';
    if (!stats.by_trial[key]) {
      stats.by_trial[key] = {
        requests: 0,
        model,
        prompt_tokens: 0,
        cached_tokens: 0,
        candidates_tokens: 0,
        thoughts_tokens: 0,
        output_tokens: 0,
      };
    }
    const t = stats.by_trial[key];
    t.requests += 1;
    t.model = model || t.model;
    t.prompt_tokens += p;
    t.cached_tokens += c;
    t.candidates_tokens += cand;
    t.thoughts_tokens += th;
    t.output_tokens += out;
  }

  const server = http.createServer(async (req, res) => {
    const reqId = ++reqSeq;
    const reqUrl = new URL(req.url || '/', 'http://localhost');

    if (req.method === 'GET' && reqUrl.pathname === '/healthz') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, upstream: upstreamBaseUrl }));
      return;
    }

    if (req.method === 'GET' && reqUrl.pathname === '/__bridge_stats') {
      const trialFilter = reqUrl.searchParams.get('trial');
      res.writeHead(200, { 'Content-Type': 'application/json' });
      if (trialFilter) {
        res.end(
          JSON.stringify(
            stats.by_trial[trialFilter] || {
              requests: 0,
              prompt_tokens: 0,
              cached_tokens: 0,
              candidates_tokens: 0,
              thoughts_tokens: 0,
              output_tokens: 0,
            }
          )
        );
      } else {
        res.end(JSON.stringify(stats, null, 2));
      }
      return;
    }

    const parsedPath = parseGeminiActionPath(reqUrl.pathname);
    const trialId =
      parsedPath.trialIdFromPath ||
      req.headers['x-eval-trial-id'] ||
      reqUrl.searchParams.get('trial_id') ||
      null;

    if (req.method === 'GET' && parsedPath.kind === 'list_models') {
      const catalog = {
        models: [
          'gemini-4-hydrogen',
          'gemini-4-hydrogen-xhigh',
          'gemini-4-hydrogen-high',
          'gemini-4-hydrogen-medium',
          'gemini-4-hydrogen-low',
          'gemini-4-carbon',
          'gemini-4-argon',
          'gemini-3.8-flash',
        ].map((id) => ({
          name: `models/${id}`,
          displayName: id,
          supportedGenerationMethods: [
            'generateContent',
            'streamGenerateContent',
            'countTokens',
          ],
          inputTokenLimit: 1048576,
          outputTokenLimit: 65536,
        })),
      };
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(catalog));
      return;
    }

    if (req.method !== 'POST' || parsedPath.kind !== 'action') {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify(
          formatGeminiError(
            404,
            `Unsupported Gemini bridge route: ${req.method} ${reqUrl.pathname}`
          )
        )
      );
      return;
    }

    let rawBody = '';
    try {
      rawBody = await readStreamBody(req);
    } catch (err) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(formatGeminiError(400, String(err))));
      return;
    }

    let geminiBody = {};
    try {
      geminiBody = rawBody ? JSON.parse(rawBody) : {};
    } catch (err) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify(formatGeminiError(400, `Invalid JSON body: ${err.message}`))
      );
      return;
    }

    // Lightweight local countTokens support in case SDK or CLI calls `:countTokens`
    if (parsedPath.action === 'countTokens') {
      const approxChars = rawBody.length;
      const approxTokens = Math.max(1, Math.ceil(approxChars / 4));
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ totalTokens: approxTokens }));
      return;
    }

    if (
      parsedPath.action !== 'streamGenerateContent' &&
      parsedPath.action !== 'generateContent'
    ) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify(
          formatGeminiError(400, `Unsupported model action: ${parsedPath.action}`)
        )
      );
      return;
    }

    stats.total_requests += 1;

    // Extract API key from `x-goog-api-key`, `?key=`, or `Authorization: Bearer ...`
    // Supports `trial=<trialId>__<realApiKey>` encoding so `google-genai-sdk` (which strips
    // URL path prefixes on `GOOGLE_GEMINI_BASE_URL`!) still tags every request with its exact trialId!
    const rawIncomingKey = String(
      req.headers['x-goog-api-key'] ||
        reqUrl.searchParams.get('key') ||
        (typeof req.headers.authorization === 'string' &&
        req.headers.authorization.toLowerCase().startsWith('bearer ')
          ? req.headers.authorization.slice(7).trim()
          : '') ||
        defaultApiKey
    );
    let incomingKey = rawIncomingKey;
    let trialIdFromKey = null;
    if (rawIncomingKey.startsWith('trial=')) {
      const sep = rawIncomingKey.lastIndexOf('__');
      if (sep > 6) {
        trialIdFromKey = rawIncomingKey.slice(6, sep);
        incomingKey = rawIncomingKey.slice(sep + 2) || defaultApiKey;
      }
    }
    const effectiveTrialId = trialId || trialIdFromKey;

    const isStreamAction = parsedPath.action === 'streamGenerateContent';
    const wantsSse =
      isStreamAction &&
      (reqUrl.searchParams.get('alt') === 'sse' ||
        String(req.headers.accept || '').includes('text/event-stream') ||
        true);

    const openAIBody = convertGeminiRequestToOpenAI(
      geminiBody,
      parsedPath.model,
      { maxPromptImages }
    );
    openAIBody.stream = isStreamAction;
    if (isStreamAction) {
      openAIBody.stream_options = { include_usage: true };
    }

    const upstreamPayloadStr = JSON.stringify(openAIBody);
    const upstreamChatUrl = `${upstreamBaseUrl}/chat/completions`;

    let upstreamRes;
    try {
      upstreamRes = await requestUpstream(
        upstreamChatUrl,
        'POST',
        {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${incomingKey}`,
          Accept: isStreamAction ? 'text/event-stream' : 'application/json',
        },
        upstreamPayloadStr, agent
      );
    } catch (err) {
      stats.total_errors += 1;
      res.writeHead(502, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify(
          formatGeminiError(
            502,
            `Failed to connect to upstream ${upstreamChatUrl}: ${err.message}`
          )
        )
      );
      return;
    }

    if ((upstreamRes.statusCode || 500) >= 400) {
      stats.total_errors += 1;
      const errBody = await readStreamBody(upstreamRes);
      const code = upstreamRes.statusCode || 500;
      if (captureDir) {
        fs.appendFileSync(
          path.join(captureDir, 'bridge-captures.jsonl'),
          JSON.stringify({
            reqId,
            ts: new Date().toISOString(),
            trialId: effectiveTrialId,
            path: reqUrl.pathname,
            geminiRequest: geminiBody,
            openAIRequest: openAIBody,
            errorStatus: code,
            errorBody: errBody,
          }) + '\n'
        );
      }
      res.writeHead(code, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(formatGeminiError(code, errBody)));
      return;
    }

    // Non-streaming `:generateContent`
    if (!isStreamAction) {
      const respBodyStr = await readStreamBody(upstreamRes);
      let openAIJson;
      try {
        openAIJson = JSON.parse(respBodyStr);
      } catch (err) {
        stats.total_errors += 1;
        res.writeHead(502, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify(
            formatGeminiError(502, `Invalid JSON from upstream: ${err.message}`)
          )
        );
        return;
      }
      const geminiResp = convertOpenAINonStreamToGemini(openAIJson);
      recordUsage(effectiveTrialId, openAIBody.model, geminiResp.usageMetadata);

      if (captureDir) {
        fs.appendFileSync(
          path.join(captureDir, 'bridge-captures.jsonl'),
          JSON.stringify({
            reqId,
            ts: new Date().toISOString(),
            trialId: effectiveTrialId,
            path: reqUrl.pathname,
            headers: { "content-type": req.headers["content-type"] },
            geminiRequest: geminiBody,
            openAIRequest: openAIBody,
            geminiResponse: geminiResp,
          }) + '\n'
        );
      }

      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(geminiResp));
      return;
    }

    // Streaming `:streamGenerateContent`
    res.writeHead(200, {
      'Content-Type': wantsSse
        ? 'text/event-stream; charset=utf-8'
        : 'application/json; charset=utf-8',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });

    const emittedGeminiChunks = [];
    let streamError = false;
    const writeGeminiChunk = (chunkObj) => {
      emittedGeminiChunks.push(chunkObj);
      res.write(`data: ${JSON.stringify(chunkObj)}\r\n\r\n`);
    };

    const toolCallsAcc = new Map();
    let opaqueAcc = '';
    let latestUsage = null;
    let finishReason = null;
    let finishMessage;
    let responseId = null;
    let modelVersion = openAIBody.model;
    let flushedFinal = false;
    let emittedAnyPart = false;

    const flushPendingAndFinish = (reasonStr) => {
      if (flushedFinal) return;
      flushedFinal = true;

      const finalParts = [];
      const encodedSig = encodeOpaqueSignature(opaqueAcc);
      let sigAttached = false;

      if (toolCallsAcc.size > 0) {
        const sortedIndices = [...toolCallsAcc.keys()].sort((a, b) => a - b);
        for (const idx of sortedIndices) {
          const tc = toolCallsAcc.get(idx);
          const fcPart = {
            functionCall: {
              id: tc.id || `call_${idx}`,
              name: tc.name || 'unknown',
              args: safeParseToolArgs(tc.arguments),
            },
          };
          if (encodedSig && !sigAttached) {
            fcPart.thoughtSignature = encodedSig;
            sigAttached = true;
          }
          finalParts.push(fcPart);
        }
      } else if (encodedSig) {
        // Attach thoughtSignature on a final empty text part so multi-turn text sessions
        // also preserve opaque thought signatures cleanly without duplicating streamed text.
        finalParts.push({
          text: '',
          thoughtSignature: encodedSig,
        });
        sigAttached = true;
      } else if (!emittedAnyPart) {
        finalParts.push({ text: '' });
      }

      const finalChunk = {
        candidates: [
          {
            content: {
              role: 'model',
              parts: finalParts,
            },
            finishReason: mapFinishReasonToGemini(reasonStr || finishReason || 'stop'),
            ...(finishMessage == null ? {} : { finishMessage }),
            index: 0,
          },
        ],
        modelVersion,
      };
      if (responseId) finalChunk.responseId = responseId;
      if (latestUsage) {
        finalChunk.usageMetadata = latestUsage;
      }
      writeGeminiChunk(finalChunk);
    };

    let sseBuffer = '';

    const processSseLine = (line) => {
      const trimmed = line.trim();
      if (!trimmed || !trimmed.startsWith('data:')) return;
      const dataStr = trimmed.slice(5).trim();
      if (!dataStr) return;
      if (dataStr === '[DONE]') {
        flushPendingAndFinish(finishReason || (emittedAnyPart || toolCallsAcc.size ? 'MALFORMED_RESPONSE' : 'stop'));
        return;
      }

      let evt;
      try {
        evt = JSON.parse(dataStr);
      } catch {
        return;
      }

      if (evt.id) responseId = evt.id;
      if (evt.model) modelVersion = evt.model;

      if (evt.error) {
        streamError = true;
        const errMsg = evt.error.message || JSON.stringify(evt.error);
        writeGeminiChunk({
          error: {
            code: 500,
            message: errMsg,
            status: 'INTERNAL',
          },
        });
        flushedFinal = true;
        return;
      }

      const usageConverted = convertOpenAIUsageToGemini(evt.usage);
      if (usageConverted) {
        latestUsage = usageConverted;
      }

      const choice = evt.choices?.[0];
      if (!choice) {
        // Trailing usage-only chunk after finish_reason was already processed:
        if (flushedFinal && latestUsage) {
          writeGeminiChunk({
            candidates: [
              {
                content: { role: 'model', parts: [] },
                finishReason: mapFinishReasonToGemini(finishReason || 'stop'),
                index: 0,
              },
            ],
            usageMetadata: latestUsage,
            modelVersion,
            ...(responseId ? { responseId } : {}),
          });
        }
        return;
      }

      const delta = choice.delta || {};
      if (typeof delta.reasoning_opaque === 'string' && delta.reasoning_opaque) {
        opaqueAcc += delta.reasoning_opaque;
      }

      // Stream reasoning_text immediately as Gemini `{ text, thought: true }`
      const rText =
        typeof delta.reasoning_text === 'string'
          ? delta.reasoning_text
          : typeof delta.reasoning_content === 'string'
            ? delta.reasoning_content
            : '';
      if (rText.length > 0) {
        emittedAnyPart = true;
        writeGeminiChunk({
          candidates: [
            {
              content: {
                role: 'model',
                parts: [{ text: rText, thought: true }],
              },
              index: 0,
            },
          ],
          modelVersion,
          ...(responseId ? { responseId } : {}),
        });
      }

      // Stream visible assistant text immediately as Gemini `{ text }`
      if (typeof delta.content === 'string' && delta.content.length > 0) {
        emittedAnyPart = true;
        writeGeminiChunk({
          candidates: [
            {
              content: {
                role: 'model',
                parts: [{ text: delta.content }],
              },
              index: 0,
            },
          ],
          modelVersion,
          ...(responseId ? { responseId } : {}),
        });
      }

      // Accumulate parallel tool_calls deltas until finish_reason / [DONE] so arguments JSON is complete
      if (Array.isArray(delta.tool_calls)) {
        for (const tc of delta.tool_calls) {
          const idx = typeof tc.index === 'number' ? tc.index : 0;
          if (!toolCallsAcc.has(idx)) {
            toolCallsAcc.set(idx, {
              id: tc.id || '',
              name: '',
              arguments: '',
            });
          }
          const cur = toolCallsAcc.get(idx);
          if (tc.id) cur.id = tc.id;
          if (tc.function?.name) cur.name += tc.function.name;
          if (tc.function?.arguments) cur.arguments += tc.function.arguments;
        }
      }

      if (choice.finish_reason) {
        finishReason = choice.finish_reason;
        finishMessage = choice.finish_reason_message;
        // If usage is already attached on the finish_reason chunk (as on localhost:4141), flush now!
        if (latestUsage) {
          flushPendingAndFinish(finishReason);
        }
      }
    };

    req.on('close', () => {
      if (!upstreamRes.destroyed) upstreamRes.destroy();
    });

    upstreamRes.setEncoding('utf8');
    upstreamRes.on('data', (buf) => {
      sseBuffer += buf;
      let nlIdx;
      while ((nlIdx = sseBuffer.indexOf('\n')) !== -1) {
        const line = sseBuffer.slice(0, nlIdx);
        sseBuffer = sseBuffer.slice(nlIdx + 1);
        processSseLine(line);
      }
    });

    upstreamRes.on('end', () => {
      if (sseBuffer.trim().length > 0) {
        processSseLine(sseBuffer);
        sseBuffer = '';
      }
      if (!flushedFinal) {
        flushPendingAndFinish(finishReason || (emittedAnyPart || toolCallsAcc.size ? 'MALFORMED_RESPONSE' : 'stop'));
      }
      recordUsage(effectiveTrialId, openAIBody.model, latestUsage);

      if (captureDir) {
        try {
          fs.appendFileSync(
            path.join(captureDir, 'bridge-captures.jsonl'),
            JSON.stringify({
              reqId,
              ts: new Date().toISOString(),
              trialId: effectiveTrialId,
              path: reqUrl.pathname,
              headers: { "content-type": req.headers["content-type"] },
              geminiRequest: geminiBody,
              openAIRequest: openAIBody,
              geminiStreamChunksCount: emittedGeminiChunks.length,
              finishReason, streamError,
              toolCalls: [...toolCallsAcc.values()].map(t => ({id: t.id, name: t.name})),
              finalUsageMetadata: latestUsage,
            }) + '\n'
          );
        } catch {
          // ignore capture write failure
        }
      }
      res.end();
    });

    upstreamRes.on('error', (err) => {
      stats.total_errors += 1;
      if (!res.writableEnded) {
        writeGeminiChunk(formatGeminiError(502, `Upstream stream error: ${err.message}`));
        res.end();
      }
    });
  });

  return { server, stats };
}

// CLI entrypoint when executed directly (`node eval/gemini-bridge-proxy.mjs`)
const isMain =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname);

if (isMain) {
  const args = process.argv.slice(2);
  const getArg = (flag, fallback) => {
    const idx = args.indexOf(flag);
    return idx !== -1 && args[idx + 1] ? args[idx + 1] : fallback;
  };

  const listenHost = getArg(
    '--host',
    process.env.GEMINI_BRIDGE_LISTEN_HOST || '0.0.0.0'
  );
  const listenPort = Number(
    getArg('--port', process.env.GEMINI_BRIDGE_LISTEN_PORT || '4142')
  );
  const upstreamBaseUrl = getArg(
    '--upstream',
    process.env.GEMINI_BRIDGE_UPSTREAM_URL || 'http://127.0.0.1:4141/v1'
  );
  const captureDir = getArg(
    '--capture-dir',
    process.env.GEMINI_BRIDGE_CAPTURE_DIR || null
  );

  const { server } = createGeminiBridgeServer({
    upstreamBaseUrl,
    captureDir,
  });

  server.on('error', (err) => {
    console.error('[gemini-bridge-proxy] fatal server error:', err);
    process.exit(1);
  });

  server.listen(listenPort, listenHost, () => {
    const addr = server.address();
    const actualPort = typeof addr === 'object' && addr ? addr.port : listenPort;
    console.log(
      `[gemini-bridge-proxy] listening on http://${listenHost}:${actualPort} -> upstream ${upstreamBaseUrl}` +
        (captureDir ? ` (capturing to ${captureDir})` : '')
    );
  });
}
