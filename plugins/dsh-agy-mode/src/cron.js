// The native parser uses Go cron's standard five fields. A descriptor or
// an explicitly zoned calendar is resolved before computing the deadline.
// See jetski/cortex/shared/schedule_args.go and oneharness/tools/schedule.go.
const MONTHS = 'jan feb mar apr may jun jul aug sep oct nov dec'.split(' ')
const WEEK = 'sun mon tue wed thu fri sat'.split(' ')
const FIELDS = [[0, 59], [0, 23], [1, 31], [1, 12, MONTHS], [0, 6, WEEK]]
const DESCRIPTORS = new Map([
  ['@yearly', '0 0 1 1 *'], ['@annually', '0 0 1 1 *'], ['@monthly', '0 0 1 * *'],
  ['@weekly', '0 0 * * 0'], ['@daily', '0 0 * * *'], ['@midnight', '0 0 * * *'],
  ['@hourly', '0 * * * *'],
])

function integer(raw) {
  if (!/^\+?\d+$/.test(raw)) {
    throw new Error(`failed to parse int from ${raw}: strconv.Atoi: parsing ${JSON.stringify(raw)}: invalid syntax`)
  }
  return Number(raw)
}

function field(text, [min, max, names]) {
  const values = new Set()
  let wildcard = false
  function value(raw) {
    const idx = names?.indexOf(raw.toLowerCase()) ?? -1
    return idx < 0 ? integer(raw) : min + idx
  }
  for (const part of text.split(',').filter(Boolean)) {
    const [range, stepText, excess] = part.split('/')
    if (excess != null) throw new Error('too many slashes: ' + part)
    const [first, last, extra] = range.split('-')
    if (extra != null) throw new Error('too many hyphens: ' + part)
    const star = first === '*' || first === '?'
    const start = star ? min : value(first)
    const end = star || (!last && stepText != null) ? max : last == null ? start : value(last)
    const step = stepText == null ? 1 : integer(stepText)
    if (start < min) throw new Error(`beginning of range (${start}) below minimum (${min}): ${part}`)
    if (end > max) throw new Error(`end of range (${end}) above maximum (${max}): ${part}`)
    if (start > end) throw new Error(`beginning of range (${start}) beyond end of range (${end}): ${part}`)
    if (!step) throw new Error('step of range should be a positive number: ' + part)
    if (star && step === 1) wildcard = true
    for (let n = start; n <= end; n += step) values.add(n)
  }
  return { values, wildcard }
}

function parseInterval(raw) {
  const units = { ns: 1e-6, us: 1e-3, 'µs': 1e-3, 'μs': 1e-3, ms: 1, s: 1000, m: 60000, h: 3600000 }
  let total = 0
  const rest = raw.replace(/^[-+]/, '').replace(/(\d+(?:\.\d*)?|\.\d+)(ns|us|µs|μs|ms|s|m|h)/g,
    (_, quantity, unit) => { total += Number(quantity) * units[unit]; return '' })
  if ((!raw || rest) && raw !== '0') {
    throw new Error(`failed to parse duration @every ${raw}: time: invalid duration ${JSON.stringify(raw)}`)
  }
  return Math.max(1000, raw.startsWith('-') ? 0 : Math.floor(total / 1000) * 1000)
}

function calendarIn(zone) {
  if (!zone || zone === 'Local') {
    return d => [d.getMinutes(), d.getHours(), d.getDate(), d.getMonth() + 1, d.getDay()]
  }
  if (zone === 'UTC') return d => [d.getUTCMinutes(), d.getUTCHours(), d.getUTCDate(), d.getUTCMonth() + 1, d.getUTCDay()]
  let format
  try {
    format = new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23',
      hour: 'numeric', minute: 'numeric', day: 'numeric', month: 'numeric', weekday: 'short' })
  } catch {
    throw new Error(`provided bad location ${zone}: unknown time zone ${zone}`)
  }
  return date => {
    const parts = Object.fromEntries(format.formatToParts(date).map(p => [p.type, p.value]))
    return [+parts.minute, +parts.hour, +parts.day, +parts.month, WEEK.indexOf(parts.weekday.toLowerCase())]
  }
}

export function parseCron(expression) {
  let text = expression.trim()
  let zone
  if (!text) throw new Error('empty spec string')
  if (/^(CRON_)?TZ=/.test(text)) {
    const setting = /^(?:CRON_)?TZ=([^ ]+) +(.+)$/.exec(text)
    if (!setting) throw new Error('missing cron expression after timezone prefix')
    zone = setting[1]
    text = setting[2].trim()
  }
  const fields = calendarIn(zone)
  if (text.startsWith('@every ')) {
    const interval = parseInterval(text.slice(7))
    return { interval, next: time => Math.floor(time / 1000) * 1000 + interval }
  }
  if (text.startsWith('@') && !DESCRIPTORS.has(text)) throw new Error('unrecognized descriptor: ' + text)
  const parts = (DESCRIPTORS.get(text) ?? text).split(/\s+/)
  if (parts.length !== 5) throw new Error(`expected exactly 5 fields, found ${parts.length}: [${parts.join(' ')}]`)
  const [minute, hour, dom, month, dow] = parts.map((p, i) => field(p, FIELDS[i]))
  const dayMatches = (day, m, weekday) => month.values.has(m) && (dom.wildcard || dow.wildcard
    ? dom.values.has(day) && dow.values.has(weekday)
    : dom.values.has(day) || dow.values.has(weekday))
  const matches = date => {
    const [min, h, day, m, weekday] = fields(date)
    return minute.values.has(min) && hour.values.has(h) && dayMatches(day, m, weekday)
  }
  // Walk real instants, including both occurrences of a repeated local
  // hour. Skip whole hours when the day or hour cannot match.
  const next = after => {
    const limit = after + 6 * 366 * 86400000
    for (let t = Math.floor(after / 60000) * 60000 + 60000; t <= limit;) {
      const [min, h, day, m, weekday] = fields(new Date(t))
      if (!hour.values.has(h) || !dayMatches(day, m, weekday)) t += (60 - min) * 60000
      else if (minute.values.has(min)) return t
      else t += 60000
    }
    return Infinity
  }
  // cronJitterWindow samples the first two gaps from local Jan 1 1970
  // when the three date fields are unrestricted and midnight matches.
  let windowMs = 60000
  if (dom.wildcard && month.wildcard && dow.wildcard && minute.values.has(0) && hour.values.has(0)) {
    const times = []
    for (let d = 0; d < 3 && times.length < 3; d++) {
      for (const h of [...hour.values].sort((a, b) => a - b)) {
        for (const m of [...minute.values].sort((a, b) => a - b)) times.push((d * 24 + h) * 60 + m)
      }
    }
    const period = times[1] - times[0]
    if (period > 0 && period < 1440 && period === times[2] - times[1]) windowMs = period * 60000
  }
  return { matches, next, windowMs }
}

export function cronJitterMs(spec, conversation, step, args) {
  if (args.ExactTiming || spec.interval) return 0
  // Go fnv.New64a, over bytes. The modulus is a time.Duration in nanoseconds.
  let hash = 0xcbf29ce484222325n
  const seed = [conversation, step, args.CronExpression, args.Prompt].join('_')
  for (const b of Buffer.from(seed)) hash = BigInt.asUintN(64, (hash ^ BigInt(b)) * 0x100000001b3n)
  return Number(hash % (BigInt(spec.windowMs) * 1000000n)) / 1000000
}

export function cronDescription(text) {
  const [m, h, ...rest] = text.trim().split(/\s+/)
  if (rest.length !== 3 || rest.some(p => p !== '*')) return text
  if (h === '*') {
    if (m === '*') return 'every minute'
    if (m.startsWith('*/')) return 'every ' + m.slice(2) + ' minutes'
    if (m === '0') return 'every hour'
    return 'every hour at minute ' + m
  }
  if (m === '0' && h.startsWith('*/')) return 'every ' + h.slice(2) + ' hours'
  if (/^\d+$/.test(h) && /^\d+$/.test(m)) return 'daily at ' + h.padStart(2, '0') + ':' + m.padStart(2, '0')
  return text
}
