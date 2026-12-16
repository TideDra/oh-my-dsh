import { constants } from 'node:fs'
import { open } from 'node:fs/promises'
import { extname } from 'node:path'
import { AGY_READ_FILE_MAX_BYTES as PAGE, AGY_READ_FILE_MAX_LINES as LINES, utf8SafeHead } from './truncation.js'

// Linux 1.5.30, OneHarness internal/tools/read_file.go:321-452,541-755.
// The size ceiling applies before media decoding. The streamed line scan
// only retains the requested byte window, even for a single very long line.
export const MAX_FILE_BYTES = 100 * 1024 * 1024
const CHUNK = 64 * 1024
const UTF8_BOM = Buffer.from([0xef, 0xbb, 0xbf])

export function validateReadRange({ StartLine, EndLine, ByteOffset }) {
  if (StartLine < 1) return `invalid StartLine ${StartLine}: must be at least 1`
  if (EndLine < 1) return `invalid EndLine ${EndLine}: must be at least 1`
  if (StartLine > EndLine) return `invalid line range: StartLine ${StartLine} is greater than EndLine ${EndLine}`
  if (ByteOffset < 0) return `invalid ByteOffset ${ByteOffset}: must be non-negative`
}

function encodingOf(bytes) {
  if (bytes[0] === 255 && bytes[1] === 254) return 'utf-16le'
  if (bytes[0] === 254 && bytes[1] === 255) return 'utf-16be'
  return bytes.subarray(0, 3).equals(UTF8_BOM) ? 'utf-8-bom' : 'utf-8'
}

function bomLength(encoding) {
  return encoding === 'utf-8' ? 0 : encoding === 'utf-8-bom' ? 3 : 2
}

// Preserve the file's original encoding, including byte order and BOM.
export function decodeForEdit(bytes) {
  const encoding = encodingOf(bytes)
  const decoder = new TextDecoder(encoding === 'utf-8-bom' ? 'utf-8' : encoding, { fatal: true, ignoreBOM: true })
  return { encoding, text: decoder.decode(bytes.subarray(bomLength(encoding))) }
}

export function encodeForWrite(text, encoding, path) {
  if (encoding === 'utf-16be' || encoding === 'utf-16le') {
    const bytes = Buffer.from('\ufeff' + text, 'utf16le')
    return encoding === 'utf-16be' ? bytes.swap16() : bytes
  }
  // text_encoding.go:97-113 preserves non-ASCII PowerShell source
  // under Windows PowerShell 5.1. A leading shebang must remain first.
  const needsBom = !text.startsWith('#!') && /[^\x00-\x7f]/.test(text) &&
    ['.ps1', '.psd1', '.psm1'].includes(extname(path).toLowerCase())
  return Buffer.from((encoding === 'utf-8-bom' || needsBom) ? '\ufeff' + text : text)
}

// edit_file.go:539-559. Mixed line endings and one-line files deliberately
// have no preferred line break. Leave both edit arguments untouched there.
export function lineBreak(text) {
  const first = text.indexOf('\n')
  if (first < 0) return ''
  const crlf = text[first - 1] === '\r'
  for (let i = first; i >= 0; i = text.indexOf('\n', i + 1)) {
    if ((text[i - 1] === '\r') !== crlf) return ''
  }
  return crlf ? '\r\n' : '\n'
}

export function withLineBreak(text, eol) {
  return eol ? text.replace(/\r?\n/g, eol) : text
}

function inspectPrefix(buf) {
  const ascii = buf.subarray(0, 512).toString('latin1')
  if (ascii.startsWith('%PDF-')) return 'application/pdf'
  if (ascii.startsWith('RIFF') && ascii.startsWith('WAVE', 8)) return 'audio/wav'
  if (ascii.startsWith('ID3')) return 'audio/mpeg'
  if (ascii.startsWith('OggS')) return 'application/ogg'
  if (ascii.startsWith('fLaC')) return 'audio/flac'
  if (ascii.startsWith('ftyp', 4) && ascii.includes('mp4')) return 'video/mp4'
  if (ascii.startsWith('\x1a\x45\xdf\xa3')) return 'video/webm'
  if (ascii.startsWith('PK\x03\x04')) return 'application/zip'
  if (ascii.startsWith('\x1f\x8b\x08')) return 'application/x-gzip'
  if (ascii.startsWith('\0asm')) return 'application/wasm'
  if (/[\x00-\x08\x0b\x0e-\x1a\x1c-\x1f]/.test(ascii)) return 'application/octet-stream'
  return 'text/plain; charset=utf-8'
}

function checkSize(path, size) {
  if (size > MAX_FILE_BYTES) {
    const mb = (size / 1048576).toFixed(1)
    throw new Error(`cannot read ${JSON.stringify(path)}: file size (${size} bytes / ${mb} MB) exceeds the 100 MB limit`)
  }
}

class LineWindow {
  constructor(args) {
    this.start = args.StartLine ?? 1
    this.end = Math.min(args.EndLine ?? Infinity, this.start + LINES - 1)
    this.offset = args.ByteOffset ?? 0
    this.content = Buffer.allocUnsafe(PAGE + 4)
    this.used = 0
    this.rangeBytes = 0
    this.lines = 0
    this.atStart = true
  }

  append(bytes) {
    const skip = Math.max(0, this.offset - this.rangeBytes)
    if (skip < bytes.length && this.used < this.content.length) {
      this.used += bytes.copy(this.content, this.used, skip)
    }
    this.rangeBytes += bytes.length
  }

  feed(bytes) {
    let pos = 0
    while (pos < bytes.length) {
      if (this.atStart) {
        this.lines++
        if (this.lines >= this.start && this.lines <= this.end) {
          this.append(Buffer.from((this.lines === this.start ? '' : '\n') + this.lines + ': '))
        }
      }
      const newline = bytes.indexOf(10, pos)
      const end = newline < 0 ? bytes.length : newline
      if (this.lines >= this.start && this.lines <= this.end) this.append(bytes.subarray(pos, end))
      this.atStart = newline >= 0
      pos = end + 1
    }
  }

  render() {
    if (!this.lines) return 'File is empty'
    const start = this.start
    const end = Math.min(this.end, this.lines)
    const total = this.rangeBytes
    const off = this.offset
    if (off > total) {
      throw new Error(`invalid ByteOffset: offset ${off} is beyond the content length (${total} bytes) of lines ${start}-${end}`)
    }
    // Honor explicit byte offsets. Go repairs the invalid prefix of a
    // mid-rune request as one replacement character. Generated offsets
    // always point to rune boundaries.
    const window = this.content.subarray(0, this.used)
    const part = utf8SafeHead(window, PAGE)
    const next = off + part.length
    let skip = 0
    while (skip < part.length && (part[skip] & 0xc0) === 0x80) skip++
    const body = (skip ? '\ufffd' : '') + part.toString('utf8', skip)
    let header = `Showing lines ${start}-${end} of ${this.lines}`
    if (off || total > PAGE) {
      header = `Partial read (lines ${start}-${end} of ${this.lines}). Showing bytes ${off}-${next} of ${total} in this line range`
      header += next === total ? '.' :
        `, truncated at the ${PAGE}-byte limit. To read the rest of this line range, call this tool again with the same StartLine and EndLine and ByteOffset=${next}.`
    }
    const suffix = end === this.lines && next === total && !this.atStart ? '\n(no newline at end of file)' : ''
    return header + '\n' + body + suffix
  }
}

export async function readContent(path, args, signal, detectImage) {
  const handle = await open(path, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0))
  try {
    const stat = await handle.stat()
    if (stat.isDirectory()) throw new Error('path is a directory, not a file')
    if (!stat.isFile()) throw new Error('path is a device, pipe, or socket, not a standard file')
    checkSize(path, stat.size)
    const buf = Buffer.allocUnsafe(CHUNK)
    const first = await handle.read(buf, 0, CHUNK, 0)
    const head = buf.subarray(0, first.bytesRead)
    const encoding = encodingOf(head)
    const bom = bomLength(encoding)
    const utf16 = encoding.startsWith('utf-16')
    const prefix = head.subarray(bom)
    if (!utf16) {
      const image = detectImage(prefix, stat.size - bom)
      if (image) {
        const data = Buffer.allocUnsafe(stat.size - bom)
        let pos = prefix.copy(data)
        while (pos < data.length) {
          signal?.throwIfAborted()
          const { bytesRead } = await handle.read(data, pos, data.length - pos, pos + bom)
          if (!bytesRead) break
          pos += bytesRead
        }
        return { image, bytes: data.subarray(0, pos) }
      }
    }
    const mime = utf16 ? 'text/plain; charset=' + encoding : inspectPrefix(prefix)
    if (/^(?:audio|video)\//.test(mime) || mime === 'application/pdf') {
      if (['StartLine', 'EndLine', 'ByteOffset'].some(k => args[k] !== undefined)) {
        throw new Error('StartLine, EndLine, and ByteOffset are only valid for text-based files')
      }
      return { text: 'Showing binary file of type ' + mime }
    }
    const binaryError = () => new Error(`file ${JSON.stringify(path)} appears to be a binary file (${mime}, ${stat.size - (utf16 ? 0 : bom)} bytes) and cannot be read as text`)
    const scan = async (requested, initial) => {
      const result = new LineWindow(requested)
      const decoder = new TextDecoder(utf16 ? encoding : 'utf-8', { fatal: true, ignoreBOM: true })
      let pos = bom
      let block = initial
      do {
        signal?.throwIfAborted()
        if (!block) {
          const { bytesRead } = await handle.read(buf, 0, CHUNK, pos)
          block = buf.subarray(0, bytesRead)
        }
        pos += block.length
        checkSize(path, pos)
        let text
        try { text = decoder.decode(block, { stream: block.length > 0 }) }
        catch { throw binaryError() }
        if (text.includes('\0')) throw binaryError()
        result.feed(utf16 ? Buffer.from(text) : block)
        if (!block.length) break
        block = null
      } while (true)
      return result
    }
    let result = await scan(args, prefix)
    if (result.lines && result.start > result.lines) {
      result = await scan({ ...args, StartLine: result.lines }, null)
    }
    return { text: result.render() }
  } finally {
    await handle.close()
  }
}
