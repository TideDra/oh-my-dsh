import { importDshPackage } from './dsh-deps.js'
import { buildFinishToolSpec } from './schemas.js'
import { formatAgyToolValidationErrorWire } from './truncation.js'

// Compile locally. Never install an asynchronous schema resolver. The CLI
// accepts fragment references and embedded standard drafts only.
export async function makeFinishTool(ctx, schema, { workflow = false, onFinish }) {
  const spec = buildFinishToolSpec(schema, { workflow })
  const { default: Ajv } = await importDshPackage('ajv/dist/2020.js', ctx)
  const ajv = new Ajv({ strict: false, allErrors: true, validateFormats: false, ownProperties: true })
  const validate = ajv.compile(spec.parameters)
  if (validate.$async) throw new Error('asynchronous finish schemas are not supported')
  return {
    name: spec.name,
    description: spec.description,
    parameters: spec.parameters,
    output: {
      schema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] },
      render: (_, val) => [{ type: 'text', text: val.text }],
    },
    async execute(args, exec) {
      if (!validate(args)) {
        const issues = validate.errors.map(e => `at '${e.instancePath}': ${e.message}`)
        return { text: formatAgyToolValidationErrorWire(issues) }
      }
      const value = spec.wrappedScalarResult ? args.result : args
      onFinish(value, exec)
      exec.concludeTurn()
      return { text: workflow
        ? 'Task is complete. Summarize what you did and do not call any more tools.'
        : JSON.stringify(value) }
    },
  }
}
