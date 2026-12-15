import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { normalized, pair } from './pair-harness.mjs'

const metadata = { Summary: 'draft', UserFacing: true, RequestFeedback: false }
const artifactDir = (body, app) => join(app, 'brain', body.messages[0].content.match(/Conversation ID: (.+)/)[1])

test('artifact edit validates both paths and writes only the owning metadata', async () => {
  let path
  const { native, candidate } = await pair({
    prepare({ cwd }) { writeFileSync(join(cwd, 'example.md'), 'original') },
    respond(body, step, { cwd, app }) {
      if (step) return { content: 'OK' }
      path = artifactDir(body, app)
      const write = (Path, extra = {}) => ({ name: 'write_file', args: { Path, Content: 'hello', ...extra } })
      const edit = (Path, Target, extra) => ({ name: 'edit_file', args: { Path, Target, Replacement: 'after', ...extra } })
      const plan = join(path, 'plan.md')
      const commands = [
        write(join(cwd, 'bad.md'), { ArtifactMetadata: metadata }),
        edit(join(cwd, 'example.md'), 'original', { ArtifactMetadata: metadata }),
        write(join(path, '..', 'unrelated', 'doc.md')),
        write(join(path, '.system_generated', 'file_diffs.txt')),
        write(plan, { ArtifactMetadata: metadata }),
        write(plan),
        edit(plan, 'hello', { ArtifactMetadata: { ...metadata, Summary: 'revised', RequestFeedback: true } }),
        write(join(path, 'nested', 'info.txt'), { ArtifactMetadata: { ...metadata, UserFacing: false } }),
        write(join(cwd, 'ok.md'), { ArtifactMetadata: { Summary: '', RequestFeedback: false, UserFacing: false } }),
      ]
      return { reasoningOpaque: 'artifacts', toolCalls: commands.map((c, i) => ({ ...c, id: 'a' + i })) }
    },
    inspect({ cwd }) {
      assert.equal(existsSync(join(cwd, 'bad.md')), false)
      assert.equal(readFileSync(join(cwd, 'example.md'), 'utf8'), 'original')
      assert.equal(existsSync(join(path, '..', 'unrelated', 'doc.md')), false)
      assert.equal(readFileSync(join(path, 'plan.md'), 'utf8'), 'after')
      const read = key => {
        const { updatedAt, ...rest } = JSON.parse(readFileSync(join(path, key + '.metadata.json'), 'utf8'))
        assert.ok(Number.isFinite(Date.parse(updatedAt)))
        return rest
      }
      assert.deepEqual(read('plan.md'), { summary: 'revised', userFacing: true, requestFeedback: true })
      assert.deepEqual(read('nested/info.txt'), { summary: 'draft' })
      assert.equal(readFileSync(join(cwd, 'ok.md'), 'utf8'), 'hello')
    },
  })
  if (native) assert.deepEqual(normalized(candidate), normalized(native))
})

test('checkpoint keeps artifact locations and timestamps, excluding private scratch and metadata', async () => {
  const { native, candidate } = await pair({
    respond(body, step, { app, cwd }) {
      if (!step) {
        const dir = artifactDir(body, app)
        const notes = join(cwd, 'regular.txt')
        writeFileSync(notes, 'line of text\n'.repeat(370))
        return { reasoningOpaque: 'test', usage: { prompt_tokens: 520000, completion_tokens: 10, total_tokens: 520010 },
          toolCalls: [
            { name: 'read_file', id: 'r', args: { Path: notes } },
            { name: 'write_file', id: 'f', args: { Path: join(dir, 'plan v2.md'), Content: 'private body', ArtifactMetadata: metadata } },
            { name: 'write_file', id: 's', args: { Path: join(dir, 'scratch', 'test.txt'), Content: 'scratch text' } },
          ] }
      }
      return { content: step === 1 ? '<summary>Continue.</summary>' : 'Done' }
    },
  })
  const format = trace => {
    const requests = normalized(trace)
    assert.equal(requests.length, 3)
    const msg = requests.at(-1).messages.at(-1)
    assert.match(msg.content, /# Artifacts\nYou have the 1 following artifacts/)
    assert.match(msg.content, /plan%20v2\.md/)
    assert.doesNotMatch(msg.content, /private body|scratch text|test\.txt|metadata\.json/)
    msg.content = msg.content.replace(/Last Edited: (\S+)/, (_, stamp) => {
      assert.ok(Number.isFinite(Date.parse(stamp)))
      return 'Last Edited: <time>'
    })
    return requests
  }
  const actual = format(candidate)
  if (native) assert.deepEqual(actual, format(native))
})
