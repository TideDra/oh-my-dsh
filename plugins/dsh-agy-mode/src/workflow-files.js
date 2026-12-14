import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, realpathSync } from 'node:fs'
import { dirname, join } from 'node:path'

const LIMIT = 1024 * 1024

// Open the resolved regular file once. Bound the actual read as well as
// the stat check so a concurrent append can't expand it without limit.
function readSource(file) {
  const path = realpathSync(file)
  const fd = openSync(path, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0) | (constants.O_NOFOLLOW ?? 0))
  try {
    const before = fstatSync(fd, { bigint: true })
    if (!before.isFile()) throw new Error(`"${file}" is not a regular file`)
    if (before.size > LIMIT) throw new Error(`"${file}" exceeds the 1 MiB limit`)
    const buffer = Buffer.alloc(Number(before.size) + 1)
    let offset = 0
    while (offset < buffer.length) {
      const n = readSync(fd, buffer, offset, buffer.length - offset, null)
      if (!n) break
      offset += n
    }
    const after = fstatSync(fd, { bigint: true })
    if (before.mtimeNs !== after.mtimeNs || before.ctimeNs !== after.ctimeNs ||
        offset !== Number(before.size) || realpathSync(file) !== path) {
      throw new Error(`"${file}" changed while reading the workflow`)
    }
    return { path, text: buffer.toString('utf8', 0, offset) }
  } finally {
    closeSync(fd)
  }
}

export function loadWorkflowFiles(file) {
  const script = readSource(file)
  const manifest = join(dirname(script.path), 'workflow.json')
  // Validate sibling metadata under the same read limits. Missing is OK.
  if (lstatSync(manifest, { throwIfNoEntry: false })) readSource(manifest)
  return script
}
