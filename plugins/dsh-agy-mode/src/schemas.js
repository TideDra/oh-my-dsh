import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))

const RAW_MAIN_15_TOOLS = JSON.parse(
  readFileSync(join(__dirname, 'agy-main-15-tools.json'), 'utf8'),
)
const RAW_RESEARCH_6_TOOLS = JSON.parse(
  readFileSync(join(__dirname, 'agy-research-6-tools.json'), 'utf8'),
)

/**
 * Normalize a Gemini `parametersJsonSchema` into the exact JSON Schema object sent over
 * OpenAI `/v1/chat/completions` (`tools[].function.parameters`), stripping only the root
 * `$schema` URI while preserving every property name case, `additionalProperties`, `required`,
 * `enum`, `minLength`, `minItems`, and `minimum` byte-for-byte.
 */
export function stripRootSchemaKeyword(schema) {
  if (!schema || typeof schema !== 'object' || Array.isArray(schema)) return schema
  const cloned = structuredClone(schema)
  delete cloned.$schema
  return cloned
}

export function resolveAgyOsName(platform = process.platform) {
  if (platform === 'darwin') return 'darwin'
  if (platform === 'win32') return 'windows'
  return 'linux'
}

export function resolveAgyShellName(platform = process.platform) {
  if (platform === 'win32') return 'powershell'
  return 'bash'
}

/**
 * Return the exact 15 tool declarations of `agy 1.5.30` (`agy-main-15-tools.json`), adapting only
 * the dynamic `Operating System: <os>. Shell: <shell>.` segment of `run_command.description`.
 */
export function getAgyMainToolSpecs(options = {}) {
  const osName = options.osName ?? resolveAgyOsName()
  const shellName = options.shellName ?? resolveAgyShellName()
  return RAW_MAIN_15_TOOLS.map((entry) => {
    let description = entry.description
    if (entry.name === 'run_command' && (osName !== 'linux' || shellName !== 'bash')) {
      description = description.replace(
        'Operating System: linux. Shell: bash.',
        `Operating System: ${osName}. Shell: ${shellName}.`,
      )
    }
    return {
      name: entry.name,
      description,
      parameters: stripRootSchemaKeyword(entry.parametersJsonSchema),
    }
  })
}

export function getAgyMainToolSpecMap(options = {}) {
  const specs = getAgyMainToolSpecs(options)
  return new Map(specs.map((spec) => [spec.name, spec]))
}

export const AGY_MAIN_15_TOOL_NAMES = Object.freeze(RAW_MAIN_15_TOOLS.map((t) => t.name))
export const AGY_MAIN_TOOL_NAMES = AGY_MAIN_15_TOOL_NAMES
/** @deprecated Alias preserved for compatibility; equals `AGY_MAIN_15_TOOL_NAMES`. */
export const AGY_MAIN_14_TOOL_NAMES = AGY_MAIN_15_TOOL_NAMES
export const AGY_RESEARCH_6_TOOL_NAMES = Object.freeze(RAW_RESEARCH_6_TOOLS.map((t) => t.name))

export const AGY_SWARM_MODELS_CATALOG = Object.freeze([
  'gemini-3.1-flash-lite',
  'gemini-3.1-pro-low',
  'gemini-3.1-pro-preview-customtools',
  'gemini-3.6-flash-high',
  'gemini-3.6-flash-low',
  'gemini-3.6-flash-medium',
  'gemini-3.7-flash-high',
  'gemini-3.7-flash-low',
  'gemini-3.7-flash-medium',
  'gemini-3.8-flash-high',
  'gemini-3.8-flash-low',
  'gemini-3.8-flash-medium',
  'gemini-4-argon-high',
  'gemini-4-argon-low',
  'gemini-4-argon-medium',
  'gemini-4-carbon-high',
  'gemini-4-carbon-low',
  'gemini-4-carbon-medium',
  'gemini-4-hydrogen-high',
  'gemini-4-hydrogen-low',
  'gemini-4-hydrogen-medium',
  'gemini-4-hydrogen-xhigh',
  'gemini-4-neon-high',
  'gemini-4-neon-low',
  'gemini-4-neon-medium',
  'gemini-4-neon-xhigh',
])

export const AGY_FINISH_TOOL_DESCRIPTION =
  'End your task and return its result. Only call this once you are confident the task is complete and correct.'

function validateLocalSchemaRefs(node) {
  if (!node || typeof node !== 'object') return
  if (Array.isArray(node)) {
    for (const item of node) validateLocalSchemaRefs(item)
    return
  }
  for (const [key, value] of Object.entries(node)) {
    if (['$ref', '$dynamicRef', '$recursiveRef'].includes(key) &&
        (typeof value !== 'string' || !value.startsWith('#'))) {
      throw new Error(`external ${key} is not allowed in a finish schema`)
    }
    if (key === '$schema' && !/^https?:\/\/json-schema\.org\/(?:draft\/(?:2019-09|2020-12)|draft-0[467])\/schema#?$/.test(value)) {
      throw new Error('external $schema is not allowed in a finish schema')
    }
    if (['const', 'enum', 'examples', 'default'].includes(key)) continue
    if (['properties', 'patternProperties', '$defs', 'definitions', 'dependentSchemas'].includes(key)) {
      for (const item of Object.values(value ?? {})) validateLocalSchemaRefs(item)
    } else validateLocalSchemaRefs(value)
  }
}

// The CLI requires an object root. Python workflow agents can also return a
// scalar or array via the native { result: ... } wrapper.
export function buildFinishToolSpec(rawSchema, { workflow = false } = {}) {
  const schema = typeof rawSchema === 'string' ? JSON.parse(rawSchema) : rawSchema
  if (!schema || typeof schema !== 'object' || Array.isArray(schema)) {
    throw new Error('finish schema must be a JSON object')
  }
  validateLocalSchemaRefs(schema)
  const parsed = stripRootSchemaKeyword(schema)
  if (parsed.type !== 'object') {
    if (!workflow) throw new Error('schema root "type" must be "object"')
    return {
      name: 'finish',
      description: AGY_FINISH_TOOL_DESCRIPTION,
      wrappedScalarResult: true,
      parameters: {
        type: 'object',
        properties: {
          result: parsed,
        },
        required: ['result'],
      },
    }
  }
  return {
    name: 'finish',
    description: AGY_FINISH_TOOL_DESCRIPTION,
    wrappedScalarResult: false,
    parameters: parsed,
  }
}
