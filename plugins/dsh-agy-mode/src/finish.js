import { importDshPackage } from './dsh-deps.js'
import { describeViolations } from './schema-errors.js'
import { buildFinishToolSpec } from './schemas.js'
import { formatAgyToolValidationErrorWire } from './truncation.js'

export const AGY_FINISH_FEEDBACK =
  'Task is complete. Summarize what you did and do not call any more tools.'

// The native jsonschema/v6 validator checks an exact rational quotient.
// Compare the decimal spellings that actually cross JSON, so 0.3 is a
// multiple of 0.1 without accepting an adjacent representable value.
function decimalParts(value) {
  const [mantissa, exponent = '0'] = String(value).split('e')
  const fraction = mantissa.split('.')[1]?.length ?? 0
  return [BigInt(mantissa.replace('.', '')), Number(exponent) - fraction]
}

function multipleOf(divisor, value) {
  if (!Number.isFinite(value) || !Number.isFinite(divisor) || divisor <= 0) return false
  if (Number.isSafeInteger(value) && Number.isSafeInteger(divisor)) return value % divisor === 0
  const [a, exp] = decimalParts(value)
  const [b, scale] = decimalParts(divisor)
  const power = 10n ** BigInt(Math.abs(exp - scale))
  return exp >= scale ? (a * power) % b === 0n : a % (b * power) === 0n
}

// Compile locally. Never install an asynchronous schema resolver. The CLI
// accepts fragment references and embedded standard drafts only.
export async function makeFinishTool(ctx, schema, { workflow = false } = {}) {
  const spec = buildFinishToolSpec(schema, { workflow })
  const { default: Ajv } = await importDshPackage('ajv/dist/2020.js', ctx)
  const ajv = new Ajv({ strict: false, allErrors: true, verbose: true, validateFormats: false, ownProperties: true })
  ajv.removeKeyword('multipleOf').addKeyword({
    keyword: 'multipleOf', type: 'number', schemaType: 'number', errors: false, validate: multipleOf,
  })
  const validate = ajv.compile(spec.parameters)
  if (validate.$async) throw new Error('asynchronous finish schemas are not supported')
  return {
    name: spec.name,
    description: spec.description,
    parameters: spec.parameters,
    output: {
      schema: {
        type: 'object',
        properties: { text: { type: 'string' }, accepted: { type: 'boolean' } },
        required: ['text', 'accepted'],
      },
      // The host stores this alongside the message. A valid structured
      // answer may itself look exactly like a tool validation error.
      presentationMeta: (_, value) => ({
        agyFinish: value.accepted ? (spec.wrappedScalarResult ? 'wrapped' : 'object') : 'invalid',
      }),
      render: (_, val) => [{ type: 'text', text: val.text }],
    },
    async execute(args, exec) {
      if (!validate(args)) {
        return { accepted: false, text: formatAgyToolValidationErrorWire(describeViolations(validate.errors, ajv)) }
      }
      const value = spec.wrappedScalarResult ? args.result : args
      exec.concludeTurn()
      return { accepted: true, text: workflow ? AGY_FINISH_FEEDBACK : JSON.stringify(value) }
    },
  }
}
