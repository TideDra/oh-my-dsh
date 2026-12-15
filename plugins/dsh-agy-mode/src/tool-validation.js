import { formatAgyToolValidationErrorWire } from './truncation.js'

// OneHarness core/toolbox.go:139-189 validates calls before dispatch. This
// covers the keywords in the shipped tool declarations. Arbitrary 'finish'
// schemas use the separate draft 2020-12 compiler.
export function validateToolArgs(schema, value) {
  const issues = []
  const quote = names => names.map(name => "'" + name + "'").join(', ')
  function visit(spec, item, path) {
    const report = text => issues.push(path ? "at '" + path + "': " + text : text)
    const type = item === null ? 'null' : Array.isArray(item) ? 'array' : typeof item
    const valid = spec.type === 'integer' ? Number.isInteger(item) : type === spec.type
    if (spec.type && !valid) {
      report('got ' + type + ', want ' + spec.type)
      return
    }
    if (spec.enum && !spec.enum.includes(item)) report('value must be one of ' + quote(spec.enum))
    if (spec.minimum != null && item < spec.minimum) {
      report('minimum: got ' + item + ', want ' + spec.minimum)
    }
    if (type === 'string' && spec.minLength && item.length < spec.minLength * 2) {
      const length = [...item].length
      if (length < spec.minLength) report('minLength: got ' + length + ', want ' + spec.minLength)
    }
    if (type === 'array') {
      if (item.length > spec.maxItems) report('maxItems: got ' + item.length + ', want ' + spec.maxItems)
      if (item.length < spec.minItems) report('minItems: got ' + item.length + ', want ' + spec.minItems)
      if (spec.items) item.forEach((part, i) => visit(spec.items, part, path + '/' + i))
    }
    if (type !== 'object') return
    const missing = (spec.required ?? []).filter(key => !Object.hasOwn(item, key))
    if (missing.length) report((missing.length === 1 ? 'missing property ' : 'missing properties ') + quote(missing))
    const extra = []
    for (const key of Object.keys(item)) {
      if (Object.hasOwn(spec.properties ?? {}, key)) {
        visit(spec.properties[key], item[key], path + '/' + key.replaceAll('~', '~0').replaceAll('/', '~1'))
      } else if (spec.additionalProperties === false) {
        extra.push(key)
      }
    }
    if (extra.length) report('additional properties ' + quote(extra) + ' not allowed')
  }
  visit(schema, value, '')
  if (issues.length > 10) issues.splice(10, issues.length - 10, '(and ' + (issues.length - 10) + ' more)')
  return issues
}

export function withValidatedArguments(definition) {
  if (definition.name === 'finish') return definition
  return {
    ...definition,
    async execute(args, exec) {
      const issues = validateToolArgs(definition.parameters, args)
      if (issues.length) return { text: formatAgyToolValidationErrorWire(issues) }
      return definition.execute(args, exec)
    },
  }
}
