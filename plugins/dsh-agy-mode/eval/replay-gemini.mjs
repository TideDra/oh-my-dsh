// Replay recorded request transforms offline. Print counts only. Do not
// export request contents, headers, trial identifiers or model metadata.
import { createReadStream } from 'node:fs'
import { createInterface } from 'node:readline'
import { isDeepStrictEqual } from 'node:util'
import { convertGeminiRequestToOpenAI } from './gemini-bridge-proxy.mjs'

const [, , file, cap] = process.argv
if (!file) throw new Error('Expected a native bridge-captures.jsonl path')
const maxPromptImages = cap == null ? undefined : Number(cap)
if (cap != null && !Number.isSafeInteger(maxPromptImages)) throw new Error('Invalid image limit')
const input = createReadStream(file)
const report = { checked: 0, equal: 0, differingFields: {} }
for await (const line of createInterface({ input, crlfDelay: Infinity })) {
  const { path, geminiRequest, openAIRequest } = JSON.parse(line)
  const match = path?.match(/\/models\/([^/:]+):(streamGenerateContent|generateContent)$/)
  if (!match || !geminiRequest || !openAIRequest) throw new Error('Incomplete native capture')
  const current = convertGeminiRequestToOpenAI(geminiRequest, decodeURIComponent(match[1]), { maxPromptImages })
  current.stream = match[2] === 'streamGenerateContent'
  if (current.stream) current.stream_options = { include_usage: true }
  const body = JSON.parse(JSON.stringify(current))
  report.checked++
  if (isDeepStrictEqual(body, openAIRequest)) report.equal++
  else {
    for (const key of new Set([...Object.keys(body), ...Object.keys(openAIRequest)])) {
      if (isDeepStrictEqual(body[key], openAIRequest[key])) continue
      report.differingFields[key] = (report.differingFields[key] ?? 0) + 1
    }
  }
}
console.log(JSON.stringify(report))
if (!report.checked || report.checked !== report.equal) process.exitCode = 1
