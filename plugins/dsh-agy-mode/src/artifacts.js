import { lstatSync, readFileSync, realpathSync } from 'node:fs'
import { readdir, stat } from 'node:fs/promises'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import { formatAgyTimestamp, utf8SafeHead } from './truncation.js'

const excluded = new Set(['scratch', '.system_generated', '.tempmediaStorage',
  'browser_sandbox', 'computer_sandbox', '.git', '.jj'])

// file_edit_helpers.go:185-208. The caller may contribute to the
// parent's artifacts, subject to the original DSH write policy.
export function artifactTarget(path, state, metadata, create) {
  const hasMetadata = metadata?.Summary || metadata?.UserFacing || metadata?.RequestFeedback
  if (!state?.artifactDir) {
    if (hasMetadata) throw new Error('no active conversation state')
    return null
  }
  const root = dirname(state.artifactDir)
  const file = resolve(path)
  const [owner, ...parts] = relative(root, file).split(sep)
  if (!owner || owner === '..') {
    if (hasMetadata) throw new Error(`ArtifactMetadata was provided but ${path} is not a valid artifact path; artifacts must be in ${state.artifactDir}/`)
    return null
  }
  if (owner !== state.conversationId && owner !== state.callerId) {
    throw new Error('files must be written to the correct artifact directory: ' + state.artifactDir)
  }
  const directory = join(root, owner)
  if (!parts.length) throw new Error(path + ' is a directory, not a file')
  if (create && parts.join('/') === '.system_generated/file_diffs.txt') {
    throw new Error('you may not create the file diffs artifact, the system will update it automatically')
  }
  return { directory, metadata: hasMetadata ? metadata : null, file }
}

// Route metadata through the same session policy and version checks as
// the primary edit. Never follow a sibling metadata link.
export async function prepareArtifactMetadata(target, prepare) {
  if (!target?.metadata) return
  const { file, metadata, directory } = target
  const path = file + '.metadata.json'
  let parent = dirname(file)
  while (parent !== directory) {
    const st = lstatSync(parent, { throwIfNoEntry: false })
    if (st?.isSymbolicLink()) throw new Error('invalid artifact directory: ' + parent)
    parent = dirname(parent)
  }
  if (realpathSync(directory) !== resolve(directory)) throw new Error('invalid artifact directory: ' + directory)
  const record = lstatSync(path, { throwIfNoEntry: false })
  if (record && !record.isFile()) throw new Error('invalid artifact metadata path: ' + path)
  const publish = await prepare(path)
  let previous
  if (record && record.size < 1024 * 1024) {
    try { previous = JSON.parse(readFileSync(path, 'utf8')) } catch { /* replace malformed metadata */ }
  }
  return async () => {
    const data = {
      ...previous,
      summary: metadata.Summary || undefined,
      updatedAt: new Date().toISOString(),
      requestFeedback: metadata.RequestFeedback || undefined,
      userFacing: metadata.UserFacing || undefined,
    }
    const text = JSON.stringify(data, null, 2).replace(/^(\s*"\w+":) /gm, '$1  ')
    await publish(Buffer.from(text), !record)
  }
}

// The primary 1.5.30 checkpoint path records recent artifact names,
// timestamps and file URIs, without reading the files' bodies.
export async function checkpointArtifacts(root, signal) {
  const files = []
  const queue = [root]
  while (queue.length) {
    signal?.throwIfAborted()
    const dir = queue.pop()
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => [])
    for (const entry of entries) {
      const path = join(dir, entry.name)
      if (entry.isDirectory() && !excluded.has(entry.name)) queue.push(path)
      if (!entry.isFile() || entry.name === '.gitignore' || entry.name.endsWith('.metadata.json')) continue
      const file = await stat(path).catch(() => null)
      if (file?.isFile()) files.push({ path, name: entry.name, mtime: file.mtimeMs })
    }
  }
  if (!files.length) return ''
  files.sort((a, b) => b.mtime - a.mtime)
  const heading = `You have the ${files.length} following artifacts written to the artifacts directory:`
  const lines = files.map(({ path, name, mtime }) => {
    const title = name.replace(/\.[^.]*$/, '')
    return `[ARTIFACT: ${title}]\nPath: ${pathToFileURL(path).href}\nLast Edited: ${formatAgyTimestamp(mtime)}`
  })
  const block = Buffer.from(['# Artifacts', heading, ...lines].join('\n'))
  const cutoff = utf8SafeHead(block, 4096)
  const suffix = block.length > cutoff.length
    ? '\n<truncated ' + (block.length - cutoff.length) + ' bytes>\nThe remaining artifacts were omitted to keep this summary short. List your artifacts directory to see all of them.' : ''
  return cutoff.toString() + suffix
}
