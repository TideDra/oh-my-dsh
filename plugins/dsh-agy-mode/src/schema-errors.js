// OneHarness toolbox.go:167-189 walks jsonschema/v6's error tree to
// its leaves. AJV returns a flat list with extra grouping errors. Work
// only with its diagnostics, without changing acceptance or tool arguments.
const typeOrder = ['null', 'boolean', 'number', 'integer', 'string', 'array', 'object']
const precedence = ['type', 'const', 'enum']
const bounds = new Set([
  'minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum', 'multipleOf',
  'minItems', 'maxItems', 'minLength', 'maxLength', 'minProperties', 'maxProperties',
])

function quoted(s) {
  return "'" + JSON.stringify(s).slice(1, -1).replaceAll('\\"', '"').replaceAll("'", "\\'") + "'"
}

function choice(keyword, values) {
  if (values.some(value => typeof value === 'object' && value !== null)) return `'${keyword}' failed`
  const display = values.map(v => v === null ? '<nil>' : typeof v === 'string' ? quoted(v) : String(v))
  return (display.length === 1 ? 'value must be ' : 'value must be one of ') + display.join(', ')
}

// AJV reports the first pair found in a reverse scan. Go reports the
// first duplicate in input order. JSON object key order is insignificant.
function duplicatePair(items) {
  const seen = new Map()
  for (const [i, item] of items.entries()) {
    const key = JSON.stringify(item, (_, v) =>
      v && typeof v === 'object' && !Array.isArray(v)
        ? Object.fromEntries(Object.keys(v).sort().map(k => [k, v[k]])) : v)
    if (seen.has(key)) return [seen.get(key), i]
    seen.set(key, i)
  }
}

function violation({ keyword, params, data, message, schema }) {
  if (keyword === 'type') {
    const got = data === null ? 'null' : Array.isArray(data) ? 'array' : typeof data
    const want = Array.isArray(params.type) ? typeOrder.filter(t => params.type.includes(t)).join(' or ') : params.type
    return `got ${got}, want ${want}`
  }
  if (bounds.has(keyword)) {
    const actual = typeof data === 'string' ? [...data].length : Array.isArray(data) ? data.length :
      typeof data === 'object' ? Object.keys(data).length : data
    return `${keyword}: got ${actual}, want ${params.limit ?? params.multipleOf ?? schema}`
  }
  switch (keyword) {
    case 'enum': return choice(keyword, params.allowedValues)
    case 'const': return choice(keyword, [params.allowedValue])
    case 'pattern': return `${quoted(data)} does not match pattern ${quoted(params.pattern)}`
    case 'false schema': return 'false schema'
    case 'not': return "'not' failed"
    case 'uniqueItems': {
      const [a, b] = duplicatePair(data) ?? [params.j, params.i]
      return `items at ${a} and ${b} are equal`
    }
    case 'oneOf':
      if (!params.passingSchemas) return
      return `'oneOf' failed, subschemas ${params.passingSchemas.join(', ')} matched`
    case 'contains':
      if (!data.length) return params.minContains === 1 ? 'no items match contains schema'
        : `min ${params.minContains} items required to match contains schema, but none matched`
      if (params.maxContains == null) return
      break
    case 'anyOf':
    case 'if':
    case 'propertyNames':
      return
  }
  return message
}

function groupReason({ keyword, names, property }) {
  const list = names.map(quoted).join(', ')
  if (keyword === 'required') return (names.length === 1 ? 'missing property ' : 'missing properties ') + list
  if (keyword === 'dependentRequired') return `properties ${list} required, if ${quoted(property)} exists`
  return `additional properties ${list} not allowed`
}

// oneOf with two passing branches has its own error. AJV also emits
// failures from unrelated branches that the native error tree omits.
// For maxContains AJV can stop early, so count matching indices using
// the exact same compiled local schema for that keyword.
function aggregateFailures(errors, ajv) {
  const parents = new Map()
  for (const e of errors) {
    let reason
    if (e.keyword === 'oneOf' && e.params.passingSchemas) reason = violation(e)
    if (e.keyword === 'contains' && e.params.maxContains != null) {
      const check = ajv.getSchema(e.schemaPath)
      if (check && !check.$async) {
        const matches = []
        e.data.forEach((value, i) => { if (check(value)) matches.push(i) })
        if (matches.length > e.params.maxContains) {
          reason = `max ${e.params.maxContains} items required to match contains schema, but matched ${matches.length} items at ${matches.join(' ')}`
        }
      }
    }
    if (!reason) continue
    if (!parents.has(e.schemaPath)) parents.set(e.schemaPath, new Map())
    parents.get(e.schemaPath).set(e.instancePath, reason)
  }
  return parents
}

function hiddenByParent(parents, schemaPath, path) {
  if (!parents.size) return false
  for (const match of schemaPath.matchAll(/\/(?:oneOf|contains)(?=\/)/g)) {
    const entries = parents.get(schemaPath.slice(0, match.index + match[0].length))
    if (!entries) continue
    for (let p = path; ; p = p.slice(0, p.lastIndexOf('/'))) {
      if (entries.has(p)) return true
      if (!p) break
    }
  }
  return false
}

export function describeViolations(errors, ajv) {
  const parents = aggregateFailures(errors, ajv)
  const issues = []
  const grouped = new Map()
  const first = new Map()
  const parent = e => JSON.stringify([e.instancePath, e.schemaPath.slice(0, e.schemaPath.lastIndexOf('/'))])
  // The native validator returns immediately on type, const and enum
  // errors in this schema. Keep independent branches of a union separate.
  for (const e of errors) {
    const rank = precedence.indexOf(e.keyword)
    if (rank !== -1) {
      const key = parent(e)
      first.set(key, Math.min(first.get(key) ?? Infinity, rank))
    }
  }
  for (const error of errors) {
    const { instancePath, schemaPath, keyword, params } = error
    if (hiddenByParent(parents, schemaPath, instancePath)) continue
    const rank = first.get(parent(error))
    if (rank != null && precedence[rank] !== keyword) continue
    // appendViolations joins unescaped InstanceLocation segments.
    const path = error.propertyName != null ? '' : instancePath.replaceAll('~1', '/').replaceAll('~0', '~')
    if (keyword === 'items' && error.schema === false) {
      for (let i = params.limit; i < error.data.length; i++) issues.push({ path: path + '/' + i, reason: 'false schema' })
      continue
    }
    if (keyword === 'unevaluatedProperties' && error.schema === false) {
      issues.push({ path: path + '/' + params.unevaluatedProperty, reason: 'false schema' })
      continue
    }
    if (['required', 'additionalProperties', 'dependentRequired'].includes(keyword)) {
      const key = JSON.stringify([instancePath, schemaPath, params.property])
      if (!grouped.has(key)) {
        const group = { path, keyword, property: params.property, names: [] }
        grouped.set(key, group)
        issues.push(group)
      }
      grouped.get(key).names.push(params.missingProperty ?? params.additionalProperty)
      continue
    }
    const reason = parents.get(schemaPath)?.get(instancePath) ?? violation(error)
    if (reason) issues.push({ path, reason })
  }
  if (!issues.length) return [errors.at(-1)?.message ?? 'validation failed']
  const messages = issues.slice(0, 10).map(issue => {
    const reason = issue.names ? groupReason(issue) : issue.reason
    return issue.path ? `at '${issue.path}': ${reason}` : reason
  })
  if (issues.length > 10) messages.push(`(and ${issues.length - 10} more)`)
  return messages
}
