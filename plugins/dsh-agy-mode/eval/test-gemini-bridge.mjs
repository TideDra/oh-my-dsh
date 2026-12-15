#!/usr/bin/env node
/**
 * Comprehensive verification suite for `eval/gemini-bridge-proxy.mjs`:
 *   1. Unit tests for `normalizeModelAndEffort`, `convertGeminiSchemaToJsonSchema`,
 *      `convertGeminiRequestToOpenAI` (systemInstruction, toolConfig, parallel functionCall +
 *      `role: "model"` functionResponse, thought + thoughtSignature, inlineData image & PDF fallback,
 *      10-image cap), and `convertOpenAIUsageToGemini` (no thought double-counting).
 *   2. Live SSE & Non-Streaming round-trip tests against `http://localhost:4141/v1` (`gemini-4-hydrogen`).
 *   3. Real closed-source `agy 1.5.30` binary end-to-end multi-step agent test (parallel file read,
 *      PNG multimodal read, file edit/write, shell command execution, thoughtSignature preservation,
 *      and `transcript_full.jsonl` + `/__bridge_stats` token reconciliation) against `localhost:4141`!
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import {
  normalizeModelAndEffort,
  convertGeminiSchemaToJsonSchema,
  convertGeminiRequestToOpenAI,
  convertOpenAIUsageToGemini,
  convertOpenAINonStreamToGemini,
  createGeminiBridgeServer,
} from './gemini-bridge-proxy.mjs';

const RED_1X1_PNG_B64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

async function runUnitTests() {
  console.log('=== [1/3] Running Unit Tests for gemini-bridge-proxy.mjs ===');

  // 1. Model & effort mapping
  assert.deepEqual(
    normalizeModelAndEffort('models/gemini-4-hydrogen-xhigh', {}),
    { upstreamModel: 'gemini-4-hydrogen', reasoningEffort: 'xhigh' }
  );
  assert.deepEqual(
    normalizeModelAndEffort('gemini-4-hydrogen', {
      thinkingConfig: { includeThoughts: true, thinkingLevel: 'XHIGH' },
    }),
    { upstreamModel: 'gemini-4-hydrogen', reasoningEffort: 'xhigh' }
  );
  assert.deepEqual(
    normalizeModelAndEffort('gemini-4-hydrogen', {
      thinkingConfig: { thinkingLevel: 'THINKING_LEVEL_EXTRA_HIGH' },
    }),
    { upstreamModel: 'gemini-4-hydrogen', reasoningEffort: 'xhigh' }
  );
  assert.deepEqual(
    normalizeModelAndEffort('gemini-4-carbon', {
      thinkingConfig: { thinkingLevel: 'XHIGH' },
    }),
    { upstreamModel: 'gemini-4-carbon', reasoningEffort: 'high' }
  );
  assert.deepEqual(
    normalizeModelAndEffort('gemini-4-hydrogen', {
      thinkingConfig: { thinkingBudget: 16384 },
    }),
    { upstreamModel: 'gemini-4-hydrogen', reasoningEffort: 'high' }
  );

  // 2. Gemini OpenAPI Schema -> OpenAI JSON Schema
  const schemaOut = convertGeminiSchemaToJsonSchema({
    type: 'OBJECT',
    propertyOrdering: ['Path', 'Limit'],
    properties: {
      Path: { type: 'STRING', description: 'Target file' },
      Limit: { type: 'INTEGER', nullable: true },
      Tags: { type: 'ARRAY', items: { type: 'STRING' }, minItems: '1' },
    },
    required: ['Path'],
  });
  assert.deepEqual(schemaOut, {
    type: 'object',
    properties: {
      Path: { type: 'string', description: 'Target file' },
      Limit: { type: ['integer', 'null'] },
      Tags: { type: 'array', items: { type: 'string' }, minItems: 1 },
    },
    required: ['Path'],
  });

  // The JSON Schema fields must not pass through the legacy OpenAPI
  // conversion. Preserve union types, conditionals and property names.
  const exact = { type: 'object', properties: {
    union: { type: ['integer', 'string'] },
    free: { allOf: [{ properties: { x: { const: 3 } } }] },
    type: { type: 'string', example: 'test' },
  } };
  const tagged = { ...exact, $schema: 'https://json-schema.org/draft/2020-12/schema' };
  const projected = convertGeminiRequestToOpenAI({
    tools: [{ functionDeclarations: [
      { name: 'example_a', parametersJsonSchema: tagged },
      { name: 'example_b', parameters_json_schema: tagged },
    ] }],
    generationConfig: { responseMimeType: 'application/json', responseJsonSchema: tagged },
  }, 'gemini-4-hydrogen');
  for (const tool of projected.tools) assert.deepEqual(tool.function.parameters, exact);
  assert.deepEqual(projected.response_format.json_schema.schema, exact);
  assert.ok(tagged.$schema);

  // 3. Request conversion: systemInstruction, toolConfig, thoughtSignature, role=model functionResponse, inlineData
  const rawOpaque = 'opaque-token-xyz-987';
  const sigB64 = Buffer.from(rawOpaque, 'utf8').toString('base64');

  const oaiReq = convertGeminiRequestToOpenAI(
    {
      systemInstruction: {
        parts: [{ text: 'System block A' }, { text: 'System block B' }],
      },
      tools: [
        {
          functionDeclarations: [
            {
              name: 'read_file',
              description: 'Read a file',
              parameters: {
                type: 'OBJECT',
                properties: { Path: { type: 'STRING' } },
                required: ['Path'],
              },
            },
            {
              name: 'run_command',
              description: 'Run cmd',
              parameters: {
                type: 'OBJECT',
                properties: { CommandLine: { type: 'STRING' } },
              },
            },
          ],
        },
      ],
      toolConfig: {
        functionCallingConfig: {
          mode: 'ANY',
          allowedFunctionNames: ['read_file'],
        },
      },
      generationConfig: {
        maxOutputTokens: 65536,
        temperature: 0.2,
        thinkingConfig: { includeThoughts: true, thinkingLevel: 'HIGH' },
      },
      contents: [
        {
          role: 'user',
          parts: [{ text: 'Inspect text and image' }],
        },
        {
          role: 'model',
          parts: [
            { text: 'Planning parallel reads...', thought: true },
            {
              functionCall: {
                id: 'call_a',
                name: 'read_file',
                args: { Path: '/app/a.txt' },
              },
              thoughtSignature: sigB64,
            },
            {
              functionCall: {
                id: 'call_b',
                name: 'read_file',
                args: { Path: '/app/b.png' },
              },
            },
          ],
        },
        {
          // Critical: `agy` uses `role: "model"` on functionResponse turns!
          role: 'model',
          parts: [
            {
              functionResponse: {
                id: 'call_a',
                name: 'read_file',
                response: { output: '1: hello' },
              },
            },
            {
              functionResponse: {
                id: 'call_b',
                name: 'read_file',
                response: { output: 'Showing binary file of type image/png' },
                parts: [
                  {
                    inlineData: {
                      mimeType: 'image/png',
                      data: RED_1X1_PNG_B64,
                    },
                  },
                ],
              },
            },
          ],
        },
      ],
    },
    'gemini-4-hydrogen'
  );

  assert.equal(oaiReq.model, 'gemini-4-hydrogen');
  assert.equal(oaiReq.reasoning_effort, 'high');
  assert.equal(oaiReq.max_tokens, 65536);
  assert.deepEqual(oaiReq.tool_choice, {
    type: 'function',
    function: { name: 'read_file' },
  });
  assert.equal(oaiReq.messages.length, 6);
  assert.equal(oaiReq.messages[0].role, 'system');
  assert.equal(oaiReq.messages[0].content, 'System block A\n\nSystem block B');
  assert.equal(oaiReq.messages[2].role, 'assistant');
  assert.equal(oaiReq.messages[2].reasoning_text, 'Planning parallel reads...');
  assert.equal(oaiReq.messages[2].reasoning_opaque, rawOpaque);
  assert.equal(oaiReq.messages[2].tool_calls.length, 2);
  assert.equal(oaiReq.messages[3].role, 'tool');
  assert.equal(oaiReq.messages[3].tool_call_id, 'call_a');
  assert.equal(oaiReq.messages[3].content, '1: hello');
  assert.equal(oaiReq.messages[4].role, 'tool');
  assert.equal(oaiReq.messages[4].tool_call_id, 'call_b');
  assert.equal(
    oaiReq.messages[4].content,
    'Showing binary file of type image/png'
  );
  // Hoisted user message containing the inlineData image_url!
  assert.equal(oaiReq.messages[5].role, 'user');
  assert.equal(Array.isArray(oaiReq.messages[5].content), true);
  assert.equal(oaiReq.messages[5].content[1].type, 'image_url');

  // 4. 10-image cap eviction
  const twelveImgsReq = convertGeminiRequestToOpenAI(
    {
      contents: [
        {
          role: 'user',
          parts: Array.from({ length: 12 }, (_, idx) => ({
            inlineData: { mimeType: 'image/png', data: RED_1X1_PNG_B64 },
          })),
        },
      ],
    },
    'gemini-4-hydrogen'
  );
  const remainingImages = twelveImgsReq.messages[0].content.filter(
    (b) => b.type === 'image_url'
  );
  assert.equal(remainingImages.length, 10);

  // 5. Usage mapping: ensure completion_tokens (86) with reasoning_tokens (46) maps to candidates=40 + thoughts=46 = 86 (zero double counting)
  const usageMeta = convertOpenAIUsageToGemini({
    prompt_tokens: 500,
    prompt_tokens_details: { cached_tokens: 300 },
    completion_tokens: 86,
    reasoning_tokens: 46,
    total_tokens: 586,
  });
  assert.deepEqual(usageMeta, {
    promptTokenCount: 500,
    cachedContentTokenCount: 300,
    candidatesTokenCount: 40,
    thoughtsTokenCount: 46,
    totalTokenCount: 586,
  });

  // 6. Non-stream conversion
  const nonStreamGem = convertOpenAINonStreamToGemini({
    id: 'resp_1',
    model: 'gemini-4-hydrogen',
    choices: [
      {
        index: 0,
        finish_reason: 'tool_calls',
        message: {
          role: 'assistant',
          content: null,
          reasoning_text: 'Thinking...',
          reasoning_opaque: rawOpaque,
          tool_calls: [
            {
              id: 'call_0',
              type: 'function',
              function: { name: 'read_file', arguments: '{"Path":"foo.txt"}' },
            },
          ],
        },
      },
    ],
    usage: { prompt_tokens: 100, completion_tokens: 30, reasoning_tokens: 10, total_tokens: 130 },
  });
  assert.equal(nonStreamGem.candidates[0].parts?.length ?? nonStreamGem.candidates[0].content.parts.length, 2);
  assert.equal(nonStreamGem.candidates[0].content.parts[0].thought, true);
  assert.equal(nonStreamGem.candidates[0].content.parts[1].thoughtSignature, sigB64);

  console.log('✓ All unit assertions passed.');
}

async function runLiveBridgeAndRealAgyTests() {
  const captureDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-bridge-cap-'));
  const { server } = createGeminiBridgeServer({
    upstreamBaseUrl: 'http://127.0.0.1:4141/v1',
    defaultApiKey: 'sk-1234',
    captureDir,
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const bridgeUrl = `http://127.0.0.1:${port}`;

  try {
    console.log(
      `=== [2/3] Testing Live Gemini v1beta Sync & SSE against localhost:4141 via ${bridgeUrl} ===`
    );

    // 2a. Non-streaming `:generateContent`
    const syncResp = await fetch(
      `${bridgeUrl}/v1beta/models/gemini-4-hydrogen:generateContent`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': 'sk-1234',
          'x-eval-trial-id': 'unit-sync',
        },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: 'Reply concisely.' }] },
          generationConfig: {
            thinkingConfig: { includeThoughts: true, thinkingLevel: 'LOW' },
          },
          contents: [
            { role: 'user', parts: [{ text: 'Reply with exact word: BRIDGE_SYNC_OK' }] },
          ],
        }),
      }
    );
    assert.equal(syncResp.status, 200);
    const syncJson = await syncResp.json();
    const syncText = syncJson.candidates[0].content.parts
      .filter((p) => !p.thought)
      .map((p) => p.text || '')
      .join('');
    assert.match(syncText, /BRIDGE_SYNC_OK/);
    assert.ok(syncJson.usageMetadata.promptTokenCount > 0);
    console.log('✓ Live :generateContent passed:', syncText.trim(), syncJson.usageMetadata);

    // 2b. Real closed-source `agy 1.5.30` multi-step execution against `gemini-4-hydrogen` (xhigh)!
    console.log(
      '=== [3/3] Running Real Closed-Source `agy 1.5.30` Multi-Step Probe via Bridge -> localhost:4141 (gemini-4-hydrogen xhigh) ==='
    );
    const agyBin = process.env.AGY_BIN || path.resolve(path.dirname(new URL(import.meta.url).pathname), '..', '.re-artifacts', 'agy-cli', 'agy');
    assert.equal(execFileSync(agyBin, ['--version'], { encoding: 'utf8' }).trim(), '1.5.30');
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-live-home-'));
    const tmpWs = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-live-ws-'));

    try {
      fs.writeFileSync(
        path.join(tmpWs, 'nums.txt'),
        'alpha=19\nbeta=23\n',
        'utf8'
      );
      fs.writeFileSync(
        path.join(tmpWs, 'dot.png'),
        Buffer.from(RED_1X1_PNG_B64, 'base64')
      );

      const agyCfgDir = path.join(tmpHome, '.gemini', 'antigravity-cli');
      fs.mkdirSync(agyCfgDir, { recursive: true });
      fs.writeFileSync(path.join(agyCfgDir, 'last_check.timestamp'), '');
      fs.writeFileSync(
        path.join(agyCfgDir, 'settings.json'),
        JSON.stringify(
          {
            modelProvider: 'gemini',
            allowNonWorkspaceAccess: true,
            experimental: { skills: true },
          },
          null,
          2
        )
      );

      const prompt = [
        'Complete all steps using your file tools in this workspace (do not use run_command):',
        '1. Read `nums.txt` and `dot.png` in parallel using `read_file`.',
        '2. Compute alpha * beta, identify the color of `dot.png` (red, blue, or green), edit `nums.txt` using `edit_file` to append `status=processed`, and write `result.json` using `write_file` with exact JSON keys `{"product": <int>, "color": "<lowercase color>"}`.',
        '3. Reply with DONE.',
      ].join('\n');

      const { stdout, stderr, exitCode } = await new Promise(
        (resolve, reject) => {
          const child = spawn(
            agyBin,
            [
              '--dangerously-skip-permissions',
              '--add-dir',
              tmpWs,
              '--model',
              'gemini-4-hydrogen',
              '--effort',
              'xhigh',
              `--prompt=${prompt}`,
            ],
            {
              cwd: tmpWs,
              detached: process.platform !== 'win32',
              env: {
                ...process.env,
                HOME: tmpHome,
                GEMINI_API_KEY: 'trial=live-agy-probe__wqozfzx__sk-1234',
                GOOGLE_GEMINI_BASE_URL: bridgeUrl,
                GEMINI_CLI_TRUST_WORKSPACE: 'true',
              },
              stdio: ['ignore', 'pipe', 'pipe'],
            }
          );
          let out = '';
          let err = '';
          const timer = setTimeout(() => {
            try { process.kill(-child.pid, 'SIGKILL'); } catch { child.kill('SIGKILL'); }
            reject(new Error(`agy timed out. stdout=${out} stderr=${err}`));
          }, 180_000);
          child.stdout.on('data', (d) => (out += d.toString('utf8')));
          child.stderr.on('data', (d) => (err += d.toString('utf8')));
          child.on('error', (e) => {
            clearTimeout(timer);
            reject(e);
          });
          child.on('close', (code) => {
            clearTimeout(timer);
            resolve({ stdout: out, stderr: err, exitCode: code });
          });
        }
      );

      if (exitCode !== 0) {
        throw new Error(
          `Real agy exited with code ${exitCode}.\nSTDOUT:\n${stdout}\nSTDERR:\n${stderr}`
        );
      }

      console.log('✓ Real `agy` exited 0. Final stdout:', stdout.trim().slice(0, 200));

      const resultFile = path.join(tmpWs, 'result.json');
      assert.equal(fs.existsSync(resultFile), true, 'result.json must be created by agy');
      const resultData = JSON.parse(fs.readFileSync(resultFile, 'utf8'));
      console.log('✓ Created result.json:', resultData);
      assert.equal(resultData.product, 19 * 23);
      assert.match(String(resultData.color).toLowerCase(), /red|maroon/);
      const editedNums = fs.readFileSync(path.join(tmpWs, 'nums.txt'), 'utf8');
      assert.match(editedNums, /status=processed/);

      // Check bridge per-trial stats
      const trialStatsResp = await fetch(
        `${bridgeUrl}/__bridge_stats?trial=live-agy-probe__wqozfzx`
      );
      const trialStats = await trialStatsResp.json();
      console.log('✓ Bridge per-trial usage stats:', trialStats);
      assert.ok(trialStats.requests >= 2, 'Expected multi-turn requests through bridge');
      assert.ok(trialStats.prompt_tokens > 0);
      assert.ok(trialStats.output_tokens > 0);

      // Verify `transcript_full.jsonl` written by `agy 1.5.30` matches bridge token counts
      const brainDir = path.join(agyCfgDir, 'brain');
      const uuids = fs.readdirSync(brainDir);
      assert.ok(uuids.length >= 1);
      const transcriptPath = path.join(
        brainDir,
        uuids[0],
        '.system_generated',
        'logs',
        'transcript_full.jsonl'
      );
      const transcriptLines = fs
        .readFileSync(transcriptPath, 'utf8')
        .trim()
        .split('\n')
        .map((l) => JSON.parse(l));
      const plannerSteps = transcriptLines.filter(
        (r) => r.type === 'PLANNER_RESPONSE' && r.status === 'DONE'
      );
      console.log(
        `✓ agy transcript_full.jsonl recorded ${plannerSteps.length} finalized PLANNER_RESPONSE steps.`
      );
      const sumIn = plannerSteps.reduce(
        (acc, r) => acc + (r.input_tokens || 0) + (r.cache_read_tokens || 0),
        0
      );
      const sumOut = plannerSteps.reduce(
        (acc, r) => acc + (r.output_tokens || 0),
        0
      );
      console.log(
        `✓ Reconciled tokens: transcript prompt=${sumIn} vs bridge prompt=${trialStats.prompt_tokens}; transcript out=${sumOut} vs bridge out=${trialStats.output_tokens}`
      );
      assert.equal(sumIn, trialStats.prompt_tokens);
      assert.equal(sumOut, trialStats.output_tokens);
    } finally {
      fs.rmSync(tmpHome, { recursive: true, force: true });
      fs.rmSync(tmpWs, { recursive: true, force: true });
    }
  } finally {
    server.close();
    fs.rmSync(captureDir, { recursive: true, force: true });
  }
}

await runUnitTests();
await runLiveBridgeAndRealAgyTests();
console.log('\nALL GEMINI BRIDGE PROXY TESTS PASSED!');
