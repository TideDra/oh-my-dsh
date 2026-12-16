import { utf8SafeHead } from './truncation.js'

// checkpoint_user_requests.go:195-211 and checkpoint_utils.go:417-457.
// Budget the numbered entries in UTF-8. Fully satisfy smaller requests
// first, then give the remaining bytes to newer requests first.
export function checkpointRequests(requests) {
  const parts = requests.slice(-10).map((text, n) => Buffer.from(`${n + 1}. ${text}`))
  let available = 10240
  const sizes = new Array(parts.length)
  let count = parts.length
  while (count > 0) {
    const share = Math.floor(available / count)
    const before = count
    for (let i = 0; i < parts.length; i++) {
      if (sizes[i] === undefined && parts[i].length <= share) {
        sizes[i] = parts[i].length
        available -= sizes[i]
        count--
      }
    }
    if (count === before) {
      let remainder = available % count
      for (let i = parts.length - 1; i >= 0; i--) {
        if (sizes[i] === undefined) sizes[i] = share + (remainder-- > 0 ? 1 : 0)
      }
      break
    }
  }
  return parts.map((part, i) => {
    const prefix = utf8SafeHead(part, sizes[i])
    return prefix.length === part.length ? part.toString()
      : `${prefix}\n<truncated ${part.length - prefix.length} bytes>`
  }).join('\n')
}

// ProtoJSON in this pinned Go build separates fields from values using
// two spaces. Replace just the field delimiter, leaving user text intact.
function snapshot(item) {
  return JSON.stringify(item, null, 2).replace(/^(\s*"\w+":) /gm, '$1  ')
}

export function checkpointSubagents(children) {
  if (!children.length) return ''
  const running = a => a.state === 'running' && !a.killed
  const sorted = [...children].sort((a, b) => Number(running(b)) - Number(running(a)))
  const entries = sorted.slice(0, 20).map(child => snapshot({
    spec: { typeName: child.type, role: child.role },
    result: { conversationId: child.conversationId, logAbsoluteUri: child.transcriptUri,
      workspaceUris: child.workspaceUris },
    running: running(child) || undefined,
  }))
  return `# Subagents (${children.length} total)
The following subagents were spawned during this conversation. "running" shows whether each subagent was still working when this checkpoint was created.
View the conversation log to see the full conversation with the subagent and use send_message with the conversation_id to communicate with them.

${entries.join('\n')}`
}

export function checkpointTasks(tasks) {
  const entries = tasks.filter(t => t.status === 'RUNNING').map(t => snapshot({
    taskId: t.taskId, toolName: t.toolName, toolSummary: t.toolSummary || undefined,
    description: t.description || undefined, startTime: t.checkpointStart ?? t.startTime,
    stepIndex: Number(t.taskId.split('/task-').at(-1)), logUri: t.logUri,
  }))
  if (!entries.length) return ''
  return `# Running Background Tasks
The following background tasks were running at the time this checkpoint was created.
Use the manage_task tool to interact with them (e.g. to kill them or check their status).

${entries.join('\n')}`
}
