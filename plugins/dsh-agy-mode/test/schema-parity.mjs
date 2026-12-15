import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { call, normalized, pair } from './pair-harness.mjs'
import { AGY_FINISH_FEEDBACK, makeFinishTool } from '../src/finish.js'

function check(traces, expected) {
  const actual = normalized(traces.candidate)
  if (traces.native) assert.deepEqual(actual, normalized(traces.native))
  assert.equal(actual.length, 2)
  const messages = actual[1].messages.filter(m => m.role === 'tool')
  for (const [index, ok] of expected.entries()) {
    const item = messages.find(m => m.tool_call_id === 'check-' + index)
    assert.ok(item, 'missing result ' + index)
    if (ok) assert.equal(item.content, AGY_FINISH_FEEDBACK)
    else assert.match(JSON.parse(item.content).error, /^Encountered error in tool validation: invalid arguments:\n- /)
  }
  return messages
}

test('finish required fields, nested types, limits, enums and additional properties', async () => {
  const schema = {
    type: 'object', additionalProperties: false, required: ['names', 'amount', 'status', 'part'],
    properties: {
      names: { type: 'array', minItems: 1, maxItems: 2, items: { type: 'string', minLength: 2, maxLength: 5 } },
      amount: { type: 'integer', minimum: 2, maximum: 5 },
      status: { type: 'string', enum: ['draft', 'done'] },
      part: { type: 'object', properties: { name: { type: 'string' }, n: { type: 'integer' } },
        required: ['name', 'n'], additionalProperties: false },
    },
  }
  const valid = { names: ['ABC'], amount: 2, status: 'draft', part: { name: 'ok', n: 12 } }
  const invalid = [{}, ...[
    { foo: 0 }, { amount: '1' }, { names: [] }, { names: ['Y'] }, { names: ['123456'] },
    { names: ['AB', 'CD', 'EF'] }, { amount: 1 }, { amount: 6 }, { status: 'no' }, { part: {} },
    { part: { name: 'ok', n: 'not' } }, { part: { ...valid.part, bad: true } },
  ].map(fields => ({ ...valid, ...fields }))]
  const traces = await pair({
    schema, respond: (_, i) => i ? call('finish', valid, 'valid') : {
      reasoningOpaque: 'schema', toolCalls: invalid.map((args, j) => ({ name: 'finish', args, id: 'check-' + j })),
    },
  })
  const messages = check(traces, invalid.map(() => false))
  assert.match(messages[11].content, /at '\/part\/n': got string, want integer/)
  if (traces.native) assert.deepEqual(JSON.parse(traces.native.result.stdout).structured_output, valid)
})

describe('schema diagnostics from toolbox.go and jsonschema/v6', { concurrency: 2 }, () => {
  // All properties are optional. A valid finish and a timer at the end
  // make the model observe every sibling result, including valid ones.
  function batch(title, cases) {
    test(title, async () => {
      const schema = { type: 'object', additionalProperties: false,
        properties: Object.fromEntries(cases.map(([key, spec]) => [key, spec])) }
      const traces = await pair({
        schema,
        inspectGemini(request) {
          const finish = request.tools.flatMap(t => t.functionDeclarations).find(f => f.name === 'finish')
          assert.deepEqual(finish.parametersJsonSchema, schema, 'original Gemini finish declaration')
        },
        respond: (_, i) => i ? call('finish', {}, 'final') : {
          reasoningOpaque: 'schema',
          toolCalls: [
            ...cases.map(([key, , value], j) => ({ name: 'finish', id: 'check-' + j, args: { [key]: value } })),
            { name: 'finish', args: {}, id: 'summary' },
            { name: 'schedule', id: 'wake', args: { Prompt: 'wake', DurationSeconds: 1 } },
          ],
        },
      })
      for (const trace of [traces.native, traces.candidate].filter(Boolean)) {
        for (const body of trace.bodies) {
          const spec = body.tools.find(t => t.function.name === 'finish')
          assert.deepEqual(spec.function.parameters, schema, 'model-facing finish declaration')
        }
      }
      check(traces, cases.map(c => Boolean(c[3])))
    })
  }
  batch('unions, composition and enumerations', [
    ['union', { type: ['string', 'integer'] }, true],
    ['one', { oneOf: [{ type: 'integer' }, { type: 'string' }] }, true],
    ['both', { oneOf: [{ type: 'integer' }, { type: 'number' }] }, 2],
    ['any', { anyOf: [{ type: 'integer' }, { type: 'boolean' }] }, 'wrong'],
    ['all', { allOf: [{ type: 'string', minLength: 3 }, { pattern: '^end$' }] }, 'hi'],
    ['format', { type: 'string', format: 'date' }, '??', true],
    ['number', { type: 'number', enum: [1, 2, 3] }, 4],
    ['mixed', { enum: [true, 'abc', 3, null] }, 'a'],
    ['long', { enum: Array.from({ length: 11 }, (_, i) => 'item' + i) }, 'h'],
    ['complex', { enum: [{ a: 1 }, { a: 2 }] }, {}],
  ])
  batch('constant, pattern, numeric, collection and property bounds', [
    ['constant', { const: 'A' }, 'a'],
    ['constantNumber', { const: 12 }, 11],
    ['constantObject', { const: { a: 1 } }, { a: 2 }],
    ['pattern', { type: 'string', pattern: '^[a-z]{3,5}$' }, 'A'],
    ['exclusive', { type: 'number', exclusiveMinimum: 0 }, 0],
    ['exclusiveMax', { type: 'number', exclusiveMaximum: 10 }, 10],
    ['multiple', { type: 'integer', multipleOf: 2 }, 7],
    ['duplicate', { type: 'array', uniqueItems: true }, [1, 2, 1, 2]],
    ['a/path~here', { type: 'integer' }, 'text'],
    ['minP', { type: 'object', minProperties: 2 }, {}],
  ])
  batch('conditions, escaped messages, truncation and type precedence', [
    ['maxP', { type: 'object', maxProperties: 1 }, { name: 1, n: 1 }],
    ['dependent', { type: 'object', dependentRequired: { a: ['b', 'c'] } }, { a: 2 }],
    ['conditional', { if: { type: 'integer' }, then: { minimum: 3 } }, 2],
    ['not', { not: { const: 'abc' } }, 'abc'],
    ['many', { type: 'array', items: { type: 'string' } }, Array(14).fill(3)],
    ['nullType', { type: 'null' }, 3],
    ['escaped', { enum: ["a'b", 'one\\two', 'third\nline'] }, 'x'],
    ['contains', { type: 'array', contains: { type: 'integer' } }, ['abc']],
    ['enumAndType', { type: 'string', enum: ['one', 'two'] }, 12],
    ['number', { type: 'integer' }, 1.25],
  ])
  batch('overlapping alternatives and contains boundaries', [
    ['comb', { oneOf: [{ type: 'object' }, { type: 'boolean' }, { type: 'number' }, { const: true }] }, true],
    ['several', { oneOf: [{ type: 'string' }, { type: 'integer' }, { type: 'number' }] }, 1],
    ['conjunction', { allOf: [{ type: 'integer' }, { type: 'object' }] }, 'a'],
    ['empty', { type: 'array', contains: { type: 'string' } }, []],
    ['none', { type: 'array', contains: { type: 'string' }, minContains: 2 }, []],
    ['few', { type: 'array', contains: { type: 'string' }, minContains: 2 }, [1, 2, 'a']],
    ['many', { type: 'array', contains: { type: 'string' }, maxContains: 1 }, [1, 'a', 'b', 2, 'c']],
    ['tuple', { type: 'array', prefixItems: [{ type: 'number' }], items: false }, [1, 2, 3]],
    ['name', { type: 'object', propertyNames: { pattern: '^x$' } }, { z: 1 }],
    ['early', { type: 'integer', maximum: 5, enum: [1, 2] }, 8],
  ])
  batch('object paths, patterns and false schemas', [
    ['extra', { type: 'object', required: ['a'], additionalProperties: false }, { b: 2 }],
    ['unevaluated', { type: 'object', unevaluatedProperties: false }, { x: 2 }],
    ['nested', { type: 'object', properties: {
      'a/b': { type: 'object', properties: { "t'~z": { type: 'integer' } } },
    } }, { 'a/b': { "t'~z": false } }],
    ['pattern', { type: 'string', pattern: "^[a-z+'\\s]+$" }, "Hello 'hello'!"],
    ['types', { type: ['array', 'string', 'object', 'integer', 'boolean', 'null'] }, 1.75],
    ['requires', { type: 'object', dependentRequired: { a: ['b'] } }, { a: true }],
    ['value', { type: 'object', additionalProperties: { type: 'string' } }, { z: 42 }],
    ['keys', { type: 'object', patternProperties: { 'a.*': { type: 'string' } } }, { alpha: 2 }],
    ['empty', { type: 'array', items: false }, ['a', 'b']],
    ['array', { type: 'array', items: { type: 'integer' }, minItems: 3 }, [true]],
  ])
  batch('exact decimal multiples, equivalent objects and Unicode code points', [
    ['tenths', { type: 'number', multipleOf: 0.1 }, 0.3, true],
    ['neighbour', { type: 'number', multipleOf: 0.1 }, 0.30000000000000004],
    ['hundredths', { type: 'number', multipleOf: 0.01 }, 0.07, true],
    ['missing', { type: 'object', properties: { nested: { type: 'string', minLength: 4 } },
      required: ['absent'] }, { nested: 'x' }],
    ['number', { type: 'number', const: 3.5 }, 3.1],
    ['type', { type: 'integer', const: 2, enum: [2] }, false],
    ['equivalent', { type: 'array', uniqueItems: true }, [{ x: 1, y: 2 }, { y: 2, x: 1 }]],
    ['one', { type: 'string', minLength: 2 }, '😊'],
    ['two', { type: 'string', minLength: 2 }, 'e\u0301', true],
    ['errors', { type: 'object', allOf: [{ properties: { a: { enum: [1] } } },
      { properties: { a: { minimum: 2 } } }] }, { a: 0 }],
  ])
})

test('scientific notation and negative decimals use the same finish validator in workflow agents', async () => {
  const tool = await makeFinishTool({}, { type: 'number', multipleOf: 1e-7 }, { workflow: true })
  let closes = 0
  for (const [value, ok] of [[3e-7, true], [-3e-7, true], [3.0000000000000004e-7, false], [0, true]]) {
    const result = await tool.execute({ result: value }, { concludeTurn() { closes++ } })
    assert.equal(result.accepted, ok)
  }
  assert.equal(closes, 3)
})

