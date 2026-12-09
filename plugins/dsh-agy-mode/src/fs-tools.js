import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { basename, dirname, extname, isAbsolute, resolve } from 'node:path'
import * as zlib from 'node:zlib'
import { importDshPackage, resolveHostSharp } from './dsh-deps.js'
import { buildFinishToolSpec, getAgyMainToolSpecMap } from './schemas.js'
import { ensureAgySessionState, getAgySessionByAgentId } from './session-state.js'
import {
  AGY_READ_FILE_MAX_BYTES,
  AGY_READ_FILE_MAX_LINES,
  formatAgyTimedOutput,
  formatAgyToolErrorWire,
  utf8SafeHead,
} from './truncation.js'

const IMAGE_MIME_BY_EXT = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
}

const OTHER_BINARY_MIME_BY_EXT = {
  '.pdf': 'application/pdf',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.flac': 'audio/flac',
  '.zip': 'application/zip',
  '.gz': 'application/gzip',
  '.tar': 'application/x-tar',
  '.wasm': 'application/wasm',
}

const PNG_SIG = [137, 80, 78, 71, 13, 10, 26, 10]
const JPEG_SIG = [255, 216, 255]
const PNG_SIG_BUF = Buffer.from(PNG_SIG)
const JPEG_SIG_BUF = Buffer.from(JPEG_SIG)
const GIF87A_BUF = Buffer.from('GIF87a', 'ascii')
const GIF89A_BUF = Buffer.from('GIF89a', 'ascii')
const RIFF_BUF = Buffer.from('RIFF', 'ascii')

// Exact `CompressConfig` defaults disassembled from `agy 1.5.9` (`google3/third_party/jetski/cortex/utils/media/media.CompressConfigFromProto` @ 0xd42af00..0xd42af18):
const AGY_COMPRESS_MAX_WIRE_BYTES = 5 * 1024 * 1024 // 5,242,880 (0x500000)
const AGY_COMPRESS_MAX_SIDE = 2000 // 0x7d0
const AGY_COMPRESS_JPEG_QUALITY = 85 // 0x55
const AGY_COMPRESS_PNG_THRESHOLD_BYTES = 131072 // 128 KiB (0x20000)
const AGY_COMPRESS_MIN_SIDE = 256 // 0x100

// Exact `agy 1.5.26` image decode hardening constants (`media.checkDecodedImageBounds` & `media.init` @ 0x9cea088..0x9cea0b5):
const AGY_IMAGE_MAX_DIMENSION = 32768
const AGY_IMAGE_MAX_PIXELS = 100_000_000
const AGY_IMAGE_DECODE_CONCURRENCY = 4
const SHARP_STRICT_OPTS = Object.freeze({
  failOn: 'truncated',
  limitInputPixels: AGY_IMAGE_MAX_PIXELS,
})

let activeImageDecodes = 0
const imageDecodeWaiters = []

async function withImageDecodeSlot(fn) {
  if (activeImageDecodes >= AGY_IMAGE_DECODE_CONCURRENCY) {
    await new Promise((resolve) => imageDecodeWaiters.push(resolve))
  }
  activeImageDecodes++
  try {
    return await fn()
  } finally {
    activeImageDecodes--
    const next = imageDecodeWaiters.shift()
    if (next) next()
  }
}

function checkDecodedImageBounds(width, height) {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) {
    return `invalid dimensions ${width}x${height}`
  }
  if (width > Math.floor(AGY_IMAGE_MAX_PIXELS / height)) {
    return `dimensions ${width}x${height} exceed ${AGY_IMAGE_MAX_PIXELS} pixel limit`
  }
  if (width > AGY_IMAGE_MAX_DIMENSION || height > AGY_IMAGE_MAX_DIMENSION) {
    return `dimensions ${width}x${height} exceed ${AGY_IMAGE_MAX_DIMENSION} dimension limit`
  }
  return null
}

function formatImageReadError(rawPath, mime, byteLength, detail, { corrupt = true } = {}) {
  const kind = corrupt ? `invalid or corrupt ${mime}` : `invalid ${mime}`
  return `file "${rawPath}" (${mime}, ${byteLength} bytes) cannot be read: ${kind}: ${detail}`
}

function normalizeImageDecodeError(err, mime) {
  const msg = String(err?.message ?? '')
  const lower = msg.toLowerCase()
  if (lower.includes('exceeds pixel limit')) {
    return `dimensions exceed ${AGY_IMAGE_MAX_PIXELS} pixel limit`
  }
  if (mime === 'image/png') {
    if (lower.includes('crc') || lower.includes('checksum')) {
      return 'png: invalid format: invalid checksum'
    }
    if (
      lower.includes('zlib') ||
      lower.includes('deflate') ||
      lower.includes('not enough') ||
      lower.includes('read error') ||
      lower.includes('end of') ||
      lower.includes('truncated') ||
      lower.includes('idat')
    ) {
      return 'png: invalid format: not enough pixel data'
    }
    return 'png: invalid format'
  }
  if (mime === 'image/jpeg') {
    if (
      lower.includes('premature end') ||
      lower.includes('truncated') ||
      lower.includes('eof') ||
      lower.includes('contains no image') ||
      lower.includes('corrupt header')
    ) {
      return 'unexpected EOF'
    }
    return 'invalid JPEG format'
  }
  if (mime === 'image/gif') {
    if (lower.includes('eof') || lower.includes('truncated') || lower.includes('premature')) {
      return 'unexpected EOF'
    }
    return 'gif: invalid format'
  }
  if (mime === 'image/webp') {
    if (lower.includes('eof') || lower.includes('truncated') || lower.includes('premature')) {
      return 'unexpected EOF'
    }
    return 'webp: invalid format'
  }
  if (lower.includes('eof') || lower.includes('truncated') || lower.includes('premature')) {
    return 'unexpected EOF'
  }
  return 'invalid image data'
}

let crc32Table = null
function computePngCrc32(buf) {
  if (typeof zlib.crc32 === 'function') {
    return zlib.crc32(buf) >>> 0
  }
  if (!crc32Table) {
    crc32Table = new Uint32Array(256)
    for (let n = 0; n < 256; n++) {
      let c = n
      for (let k = 0; k < 8; k++) {
        c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
      }
      crc32Table[n] = c >>> 0
    }
  }
  let c = 0xffffffff
  for (let i = 0; i < buf.length; i++) {
    c = crc32Table[(c ^ buf[i]) & 0xff] ^ (c >>> 8)
  }
  return (c ^ 0xffffffff) >>> 0
}

function precheckImageContainer(rawBuf, mime) {
  if (mime === 'image/png') {
    if (rawBuf.length < 33) return { error: 'unexpected EOF' }
    let offset = 8
    let sawIhdr = false
    let sawIend = false
    while (offset < rawBuf.length) {
      if (offset + 8 > rawBuf.length) return { error: 'unexpected EOF' }
      const chunkLen = rawBuf.readUInt32BE(offset)
      const chunkType = rawBuf.subarray(offset + 4, offset + 8).toString('ascii')
      const chunkEnd = offset + 12 + chunkLen
      if (chunkEnd > rawBuf.length) return { error: 'unexpected EOF' }
      const expectedCrc = rawBuf.readUInt32BE(offset + 8 + chunkLen)
      const actualCrc = computePngCrc32(rawBuf.subarray(offset + 4, offset + 8 + chunkLen))
      if (actualCrc !== expectedCrc) {
        return { error: 'png: invalid format: invalid checksum' }
      }
      if (!sawIhdr) {
        if (chunkType !== 'IHDR' || chunkLen !== 13) {
          return { error: 'png: invalid format: missing or invalid IHDR' }
        }
        const width = rawBuf.readUInt32BE(offset + 8)
        const height = rawBuf.readUInt32BE(offset + 12)
        const boundsErr = checkDecodedImageBounds(width, height)
        if (boundsErr) return { error: boundsErr }
        sawIhdr = true
      }
      if (chunkType === 'IEND') {
        sawIend = true
        break
      }
      offset = chunkEnd
    }
    if (!sawIhdr) return { error: 'unexpected EOF' }
    // Defer missing-IEND check until after full-frame IDAT pixel decode so truncated IDAT
    // streams report `png: invalid format: not enough pixel data` matching Go `image/png`.
    return { pngMissingIend: !sawIend }
  }

  if (mime === 'image/gif') {
    if (rawBuf.length < 10) return { error: 'unexpected EOF' }
    const width = rawBuf.readUInt16LE(6)
    const height = rawBuf.readUInt16LE(8)
    const boundsErr = checkDecodedImageBounds(width, height)
    return boundsErr ? { error: boundsErr } : {}
  }

  if (mime === 'image/webp') {
    if (rawBuf.length < 12) return { error: 'unexpected EOF' }
    const riffSize = rawBuf.readUInt32LE(4)
    if (riffSize < 4 || 8 + riffSize > rawBuf.length) return { error: 'unexpected EOF' }
    return {}
  }

  if (mime === 'image/jpeg') {
    if (rawBuf.length < 4) return { error: 'unexpected EOF' }
    let offset = 2
    while (offset + 1 < rawBuf.length) {
      if (rawBuf[offset] !== 0xff) break
      while (offset < rawBuf.length && rawBuf[offset] === 0xff) offset++
      if (offset >= rawBuf.length) break
      const marker = rawBuf[offset++]
      if (marker === 0xd9 || marker === 0xda) break // EOI or SOS
      if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) continue
      if (offset + 2 > rawBuf.length) return { error: 'unexpected EOF' }
      const segLen = rawBuf.readUInt16BE(offset)
      if (segLen < 2 || offset + segLen > rawBuf.length) return { error: 'unexpected EOF' }
      const isSof =
        (marker >= 0xc0 && marker <= 0xc3) ||
        (marker >= 0xc5 && marker <= 0xc7) ||
        (marker >= 0xc9 && marker <= 0xcb) ||
        (marker >= 0xcd && marker <= 0xcf)
      if (isSof && segLen >= 7) {
        const height = rawBuf.readUInt16BE(offset + 3)
        const width = rawBuf.readUInt16BE(offset + 5)
        const boundsErr = checkDecodedImageBounds(width, height)
        if (boundsErr) return { error: boundsErr }
        break
      }
      offset += segLen
    }
    return {}
  }

  return {}
}

function base64EncodedLength(byteLen) {
  return Math.ceil(byteLen / 3) * 4
}

async function hasTransparentPixels(rawBuf, meta, sharpFn) {
  if (!meta.hasAlpha) return false
  const { data, info } = await sharpFn(rawBuf, SHARP_STRICT_OPTS)
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true })
  const channels = info.channels || 4
  for (let i = channels - 1; i < data.length; i += channels) {
    if (data[i] < 255) return true
  }
  return false
}

async function smallerAsJPEG(rawBuf, meta, quality, sharpFn) {
  if (await hasTransparentPixels(rawBuf, meta, sharpFn)) {
    return null
  }
  const jpegBuf = await sharpFn(rawBuf, SHARP_STRICT_OPTS).jpeg({ quality }).toBuffer()
  // Exact `media.smallerAsJPEG` (`0x8017eea..0x8017f1b`): `jpegLen <= Math.floor((rawLen * 3) / 4)`
  const maxAllowed = Math.floor((rawBuf.length * 3) / 4)
  return jpegBuf.length <= maxAllowed ? jpegBuf : null
}

/**
 * Validate image integrity & bounds (`agy 1.5.26` `validateImageMedia` + `checkDecodedImageBounds`
 * + 4-slot `imageDecodeSem`) and apply `media.CompressMedia` when oversized.
 * Rejects corrupt/truncated/out-of-bounds images; never silently falls back to corrupt raw bytes.
 */
async function validateAndPrepareImageForInline(rawBuf, originalMime, sharpFn) {
  const precheck = precheckImageContainer(rawBuf, originalMime)
  if (precheck.error) {
    return { error: precheck.error }
  }
  if (!originalMime?.startsWith('image/') || typeof sharpFn !== 'function') {
    if (precheck.pngMissingIend) {
      return { error: 'unexpected EOF' }
    }
    return { data: rawBuf, mediaType: originalMime }
  }

  return withImageDecodeSlot(async () => {
    let meta
    try {
      meta = await sharpFn(rawBuf, SHARP_STRICT_OPTS).metadata()
    } catch (err) {
      return { error: normalizeImageDecodeError(err, originalMime) }
    }

    const metaBoundsErr = checkDecodedImageBounds(meta.width, meta.height)
    if (metaBoundsErr) {
      return { error: metaBoundsErr }
    }

    // Full-frame pixel decode validation so truncated/corrupt payloads are never attached.
    let decodedInfo
    try {
      const decoded = await sharpFn(rawBuf, SHARP_STRICT_OPTS)
        .raw()
        .toBuffer({ resolveWithObject: true })
      decodedInfo = decoded.info
    } catch (err) {
      return { error: normalizeImageDecodeError(err, originalMime) }
    }

    const decodedBoundsErr = checkDecodedImageBounds(decodedInfo?.width, decodedInfo?.height)
    if (decodedBoundsErr) {
      return { error: decodedBoundsErr }
    }

    if (precheck.pngMissingIend) {
      return { error: 'unexpected EOF' }
    }

    if ((meta.pages ?? 1) > 1) {
      return { data: rawBuf, mediaType: originalMime }
    }

    const width = meta.width
    const height = meta.height
    const needsResize = width > AGY_COMPRESS_MAX_SIDE || height > AGY_COMPRESS_MAX_SIDE
    const wireLen = base64EncodedLength(rawBuf.length)
    const isLargePng =
      originalMime === 'image/png' && rawBuf.length >= AGY_COMPRESS_PNG_THRESHOLD_BYTES

    if (!needsResize && wireLen <= AGY_COMPRESS_MAX_WIRE_BYTES && !isLargePng) {
      return { data: rawBuf, mediaType: originalMime }
    }

    if (!needsResize && isLargePng) {
      const jpegCandidate = await smallerAsJPEG(rawBuf, meta, AGY_COMPRESS_JPEG_QUALITY, sharpFn)
      if (jpegCandidate && base64EncodedLength(jpegCandidate.length) <= AGY_COMPRESS_MAX_WIRE_BYTES) {
        return { data: jpegCandidate, mediaType: 'image/jpeg' }
      }
      if (wireLen <= AGY_COMPRESS_MAX_WIRE_BYTES) {
        return { data: rawBuf, mediaType: originalMime }
      }
    }

    // Compute initial target maxSide (`0x8017887..0x8017914`)
    let targetMaxSide = AGY_COMPRESS_MAX_SIDE
    if (!needsResize && wireLen > AGY_COMPRESS_MAX_WIRE_BYTES) {
      const ratio = Math.sqrt(AGY_COMPRESS_MAX_WIRE_BYTES / wireLen)
      const longest = Math.max(width, height)
      targetMaxSide = Math.max(AGY_COMPRESS_MIN_SIDE, Math.trunc(longest * ratio))
    }

    while (true) {
      let pipeline = sharpFn(rawBuf, SHARP_STRICT_OPTS)
      if (width > targetMaxSide || height > targetMaxSide) {
        pipeline = pipeline.resize({
          width: targetMaxSide,
          height: targetMaxSide,
          fit: 'inside',
          withoutEnlargement: true,
        })
      }

      let outBuf
      let outMime = originalMime
      if (originalMime === 'image/png') {
        const pngBuf = await pipeline.png().toBuffer()
        if (pngBuf.length >= AGY_COMPRESS_PNG_THRESHOLD_BYTES) {
          const pngMeta = await sharpFn(pngBuf, SHARP_STRICT_OPTS).metadata()
          const jpegFromPng = await smallerAsJPEG(pngBuf, pngMeta, AGY_COMPRESS_JPEG_QUALITY, sharpFn)
          if (jpegFromPng) {
            outBuf = jpegFromPng
            outMime = 'image/jpeg'
          } else {
            outBuf = pngBuf
          }
        } else {
          outBuf = pngBuf
        }
      } else {
        outBuf = await pipeline.jpeg({ quality: AGY_COMPRESS_JPEG_QUALITY }).toBuffer()
        outMime = 'image/jpeg'
      }

      if (
        base64EncodedLength(outBuf.length) <= AGY_COMPRESS_MAX_WIRE_BYTES ||
        targetMaxSide <= AGY_COMPRESS_MIN_SIDE
      ) {
        return { data: outBuf, mediaType: outMime }
      }
      targetMaxSide = Math.max(AGY_COMPRESS_MIN_SIDE, Math.floor((targetMaxSide * 3) / 4))
    }
  })
}

function matchesBytes(buf, offset, expected) {
  if (buf.length < offset + expected.length) return false
  return expected.every((b, idx) => buf[offset + idx] === b)
}

function matchesAscii(buf, offset, str) {
  if (buf.length < offset + str.length) return false
  for (let i = 0; i < str.length; i++) {
    if (buf[offset + i] !== str.charCodeAt(i)) return false
  }
  return true
}

function detectImageMimeFromMagic(buf) {
  if (matchesBytes(buf, 0, PNG_SIG)) return 'image/png'
  if (matchesBytes(buf, 0, JPEG_SIG)) return 'image/jpeg'
  if (matchesAscii(buf, 0, 'GIF87a') || matchesAscii(buf, 0, 'GIF89a')) return 'image/gif'
  if (matchesAscii(buf, 0, 'RIFF') && matchesAscii(buf, 8, 'WEBP')) return 'image/webp'
  return null
}

function findLeadingImageMagicOffset(buf, expectedMime) {
  if (expectedMime === 'image/png') {
    const off = buf.indexOf(PNG_SIG_BUF, 1)
    return off > 0 ? off : -1
  }
  if (expectedMime === 'image/jpeg') {
    const off = buf.indexOf(JPEG_SIG_BUF, 1)
    return off > 0 ? off : -1
  }
  if (expectedMime === 'image/gif') {
    const off87 = buf.indexOf(GIF87A_BUF, 1)
    const off89 = buf.indexOf(GIF89A_BUF, 1)
    if (off87 > 0 && off89 > 0) return Math.min(off87, off89)
    return off87 > 0 ? off87 : off89 > 0 ? off89 : -1
  }
  if (expectedMime === 'image/webp') {
    let pos = 1
    while (pos < buf.length - 12) {
      const off = buf.indexOf(RIFF_BUF, pos)
      if (off === -1) return -1
      if (matchesAscii(buf, off + 8, 'WEBP')) return off
      pos = off + 4
    }
    return -1
  }
  return -1
}

function detectOtherBinaryMime(buf, ext) {
  if (OTHER_BINARY_MIME_BY_EXT[ext]) return OTHER_BINARY_MIME_BY_EXT[ext]
  if (matchesAscii(buf, 0, '%PDF-')) return 'application/pdf'
  // Check first 8 KiB for NUL bytes indicating raw binary
  const probeLen = Math.min(buf.length, 8192)
  for (let i = 0; i < probeLen; i++) {
    if (buf[i] === 0) return 'application/octet-stream'
  }
  return null
}

function checkWriteAllowedBySandbox(ctx, exec, targetAbsPath, sessionState) {
  const sandboxPolicySvc = ctx.get('sandboxPolicy')
  if (!sandboxPolicySvc || !exec?.agent) return null
  let policy
  try {
    policy = sandboxPolicySvc.resolve({ session: exec.agent.session })
  } catch {
    return null
  }
  if (!policy || policy.mode === 'danger-full-access') return null
  if (policy.mode === 'read-only') {
    return `write access denied under read-only sandbox mode: ${targetAbsPath}`
  }
  // In workspace-write mode, allow workspaceRoot, additionalWritableRoots, `/tmp`, and `<appDataDir>`
  const normalizedTarget = resolve(targetAbsPath)
  const allowedRoots = [
    policy.workspaceRoot,
    ...(policy.additionalWritableRoots ?? []),
    ...(sessionState?.workspaces ?? []),
    sessionState?.appDataDir,
    '/tmp',
  ]
    .filter((r) => typeof r === 'string' && r.length > 0)
    .map((r) => resolve(r))

  const isInsideAllowed = allowedRoots.some(
    (root) => normalizedTarget === root || normalizedTarget.startsWith(`${root}/`),
  )
  if (!isInsideAllowed) {
    return `write access denied outside workspace roots under workspace-write mode: ${targetAbsPath}`
  }
  return null
}

function isToolAdmittedForSession(ctx, stepCtx, toolName, pluginConfig) {
  const state = stepCtx?.agent ? ensureAgySessionState(ctx, stepCtx.agent, pluginConfig) : null
  if (!state || !state.allowedToolsSet) return true
  return state.allowedToolsSet.has(toolName)
}

const GENERIC_TEXT_OUTPUT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['text'],
  properties: {
    text: { type: 'string' },
  },
}

const READ_FILE_OUTPUT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['text'],
  properties: {
    text: { type: 'string' },
    image: {
      type: 'object',
      additionalProperties: false,
      required: ['attachmentId', 'mediaType', 'bytes', 'width', 'height'],
      properties: {
        attachmentId: { type: 'string' },
        mediaType: {
          type: 'string',
          enum: ['image/png', 'image/jpeg', 'image/webp', 'image/gif'],
        },
        bytes: { type: 'integer' },
        width: { type: 'integer' },
        height: { type: 'integer' },
        name: { type: 'string' },
        originalDimensions: {
          type: 'object',
          additionalProperties: false,
          required: ['width', 'height'],
          properties: {
            width: { type: 'integer' },
            height: { type: 'integer' },
          },
        },
      },
    },
  },
}

/**
 * Register Antigravity's 3 verbatim filesystem tools (`read_file`, `write_file`, `edit_file`)
 * plus the conditional structured-output `finish` tool (active ONLY when `jsonSchema` or a
 * workflow child's `finishToolSpec` is configured).
 */
export async function registerAgyFilesystemTools(ctx, pluginConfig = {}, toolHost = null) {
  const { AttachmentId } = await importDshPackage('@deepseek-ai/dsh-attachment', ctx)
  const hostSharp = resolveHostSharp(ctx)
  const specMap = getAgyMainToolSpecMap()
  const registerTool = (def, predicate) => {
    if (toolHost?.register) {
      toolHost.register(def, predicate)
    } else {
      ctx.tools.register(def)
    }
  }
  const allowIfAdmitted = (toolName) => (agent, state) => {
    const st = state ?? (agent ? ensureAgySessionState(ctx, agent, pluginConfig) : null)
    if (!st || !st.allowedToolsSet) return true
    return st.allowedToolsSet.has(toolName)
  }

  const renderReadFileBlocks = (val) => {
    const blocks = [{ type: 'text', text: val.text }]
    if (val.image) {
      blocks.push({
        type: 'image',
        attachment: {
          attachmentId: AttachmentId(val.image.attachmentId),
          mediaType: val.image.mediaType,
          bytes: val.image.bytes,
          width: val.image.width,
          height: val.image.height,
          ...(val.image.name === undefined ? {} : { name: val.image.name }),
          ...(val.image.originalDimensions === undefined
            ? {}
            : { originalDimensions: { ...val.image.originalDimensions } }),
        },
      })
    }
    return blocks
  }

  // 1. `read_file`
  const readSpec = specMap.get('read_file')
  registerTool(
    {
      name: 'read_file',
      description: readSpec.description,
      parameters: readSpec.parameters,
      output: {
        schema: READ_FILE_OUTPUT_SCHEMA,
        render: (_args, val) => renderReadFileBlocks(val),
      },
      // Protect `read_file`'s exact 46,080-byte pagination output + multimodal image block
      // from Host `spill-policy` (which defaults to 12,500 tokens on non-`read` tool names in Web!)
      finalizeContent(_exec, result) {
        if (result.isError || !result.value) return result.content
        return renderReadFileBlocks(result.value)
      },
      isConcurrencySafe: () => true,
      async execute(rawArgs, exec) {
        const createdAt = Date.now()
        const args = rawArgs && typeof rawArgs === 'object' ? rawArgs : {}
        const rawPath = args.Path
        if (typeof rawPath !== 'string' || rawPath.length === 0) {
          return {
            text: formatAgyToolErrorWire('Path is required and must be a non-empty string'),
          }
        }
        if (!isAbsolute(rawPath)) {
          return {
            text: formatAgyToolErrorWire(
              `declaring permissions: failed to parse path: ${rawPath} must be an absolute path: path is not absolute`,
            ),
          }
        }

        if (!existsSync(rawPath)) {
          return { text: formatAgyToolErrorWire('file does not exist') }
        }

        let st
        try {
          st = statSync(rawPath)
        } catch (err) {
          return { text: formatAgyToolErrorWire(err.message || 'file does not exist') }
        }
        if (st.isDirectory()) {
          return { text: formatAgyToolErrorWire('path is a directory, not a file') }
        }

        let rawBuf
        try {
          rawBuf = readFileSync(rawPath)
        } catch (err) {
          return { text: formatAgyToolErrorWire(err.message || 'failed to read file') }
        }

        if (rawBuf.length === 0) {
          return { text: 'File is empty' }
        }

        const ext = extname(rawPath).toLowerCase()
        const imgMime = detectImageMimeFromMagic(rawBuf)
        if (!imgMime) {
          const extImgMime = IMAGE_MIME_BY_EXT[ext] ?? null
          if (extImgMime) {
            const leadingOffset = findLeadingImageMagicOffset(rawBuf, extImgMime)
            if (leadingOffset > 0) {
              return {
                text: formatAgyToolErrorWire(
                  formatImageReadError(
                    rawPath,
                    extImgMime,
                    rawBuf.length,
                    `header found at byte offset ${leadingOffset} after leading non-image bytes`,
                    { corrupt: false },
                  ),
                ),
              }
            }
          }
        }
        if (imgMime) {
          let prepared
          try {
            prepared = await validateAndPrepareImageForInline(rawBuf, imgMime, hostSharp)
          } catch (err) {
            prepared = { error: normalizeImageDecodeError(err, imgMime) }
          }
          if (prepared.error) {
            return {
              text: formatAgyToolErrorWire(
                formatImageReadError(rawPath, imgMime, rawBuf.length, prepared.error, {
                  corrupt: true,
                }),
              ),
            }
          }

          const textOut = `Showing binary file of type ${imgMime}`
          const attachments = ctx.get('attachments')
          if (attachments && attachments.imageLimits?.mediaTypes?.includes(prepared.mediaType)) {
            try {
              const ref = await attachments.saveImage({
                data: prepared.data,
                mediaType: prepared.mediaType,
                name: basename(rawPath),
              })
              return {
                text: textOut,
                image: {
                  attachmentId: ref.attachmentId,
                  mediaType: ref.mediaType,
                  bytes: ref.bytes,
                  width: ref.width,
                  height: ref.height,
                  ...(ref.name === undefined ? {} : { name: ref.name }),
                  ...(ref.originalDimensions === undefined
                    ? {}
                    : { originalDimensions: { ...ref.originalDimensions } }),
                },
              }
            } catch {
              // If attachment admission fails (e.g., text-only model policy), return validated text output cleanly
            }
          }
          return { text: textOut }
        }

        const otherBinMime = detectOtherBinaryMime(rawBuf, ext)
        if (otherBinMime) {
          // Do NOT attach `image_url` for non-`image/*` (such as `application/pdf`), avoiding HTTP 400
          // on `/v1/chat/completions` while returning `agy`'s exact binary file summary header.
          return {
            text: `Showing binary file of type ${otherBinMime}`,
          }
        }

        const textContent = rawBuf.toString('utf8')
        const rawLines = textContent.split('\n')
        if (textContent.endsWith('\n') && rawLines.length > 0) {
          rawLines.pop()
        }
        const totalLines = rawLines.length
        if (totalLines === 0) {
          return { text: 'File is empty' }
        }

        const startLine =
          typeof args.StartLine === 'number' && Number.isFinite(args.StartLine)
            ? Math.max(1, Math.trunc(args.StartLine))
            : 1
        if (startLine > totalLines) {
          return {
            text: formatAgyToolErrorWire(
              `StartLine (${startLine}) exceeds total lines in file (${totalLines})`,
            ),
          }
        }

        if (
          typeof args.EndLine === 'number' &&
          Number.isFinite(args.EndLine) &&
          Math.trunc(args.EndLine) < startLine
        ) {
          return {
            text: formatAgyToolErrorWire(
              `EndLine (${Math.trunc(args.EndLine)}) must be >= StartLine (${startLine})`,
            ),
          }
        }

        const requestedEnd =
          typeof args.EndLine === 'number' && Number.isFinite(args.EndLine)
            ? Math.min(totalLines, Math.trunc(args.EndLine))
            : totalLines
        const endLine = Math.min(requestedEnd, startLine + AGY_READ_FILE_MAX_LINES - 1)

        const selectedLines = rawLines.slice(startLine - 1, endLine)
        const formattedRange = selectedLines
          .map((lineText, idx) => `${startLine + idx}: ${lineText}`)
          .join('\n')
        const rangeBuf = Buffer.from(formattedRange, 'utf8')
        const totalRangeBytes = rangeBuf.length

        const byteOffset =
          typeof args.ByteOffset === 'number' && Number.isFinite(args.ByteOffset)
            ? Math.max(0, Math.trunc(args.ByteOffset))
            : 0

        if (byteOffset > totalRangeBytes) {
          return {
            text: formatAgyToolErrorWire(
              `ByteOffset (${byteOffset}) exceeds byte length of line range (${totalRangeBytes})`,
            ),
          }
        }

        if (byteOffset === 0 && totalRangeBytes <= AGY_READ_FILE_MAX_BYTES) {
          return {
            text: `Showing lines ${startLine}-${endLine} of ${totalLines}\n${formattedRange}`,
          }
        }

        // Advance `effectiveStart` if `byteOffset` lands mid-UTF-8 character
        let effectiveStart = byteOffset
        while (effectiveStart < totalRangeBytes && (rangeBuf[effectiveStart] & 0xc0) === 0x80) {
          effectiveStart++
        }
        const safeSlice = utf8SafeHead(
          rangeBuf.subarray(effectiveStart),
          AGY_READ_FILE_MAX_BYTES,
        )
        const nextByteOffset = effectiveStart + safeSlice.length
        const bodyText = safeSlice.toString('utf8')

        if (nextByteOffset < totalRangeBytes) {
          return {
            text: `Partial read (lines ${startLine}-${endLine} of ${totalLines}). Showing bytes ${effectiveStart}-${nextByteOffset} of ${totalRangeBytes} in this line range, truncated at the ${AGY_READ_FILE_MAX_BYTES}-byte limit. To read the rest of this line range, call this tool again with the same StartLine and EndLine and ByteOffset=${nextByteOffset}.\n${bodyText}`,
          }
        }

        return {
          text: `Partial read (lines ${startLine}-${endLine} of ${totalLines}). Showing bytes ${effectiveStart}-${nextByteOffset} of ${totalRangeBytes} in this line range.\n${bodyText}`,
        }
      },
      presentCall(args) {
        return {
          card: 'generic',
          title: `Read ${args?.Path ?? 'file'}`,
          kind: 'read',
          ...(typeof args?.Path === 'string' ? { locations: [{ path: args.Path }] } : {}),
        }
      },
    },
    allowIfAdmitted('read_file'),
  )

  // 2. `write_file`
  const writeSpec = specMap.get('write_file')
  registerTool(
    {
      name: 'write_file',
      description: writeSpec.description,
      parameters: writeSpec.parameters,
      output: {
        schema: GENERIC_TEXT_OUTPUT_SCHEMA,
        render: (_args, val) => [{ type: 'text', text: val.text }],
      },
      isConcurrencySafe: () => false,
      async execute(rawArgs, exec) {
        const createdAt = Date.now()
        const args = rawArgs && typeof rawArgs === 'object' ? rawArgs : {}
        const rawPath = args.Path
        const content = args.Content
        if (typeof rawPath !== 'string' || rawPath.length === 0) {
          return { text: formatAgyToolErrorWire('Path is required and must be non-empty') }
        }
        if (typeof content !== 'string') {
          return { text: formatAgyToolErrorWire('Content is required and must be a string') }
        }
        if (!isAbsolute(rawPath)) {
          return {
            text: formatAgyToolErrorWire(
              `declaring permissions: failed to parse path: ${rawPath} must be an absolute path: path is not absolute`,
            ),
          }
        }
        if (args.Overwrite === true && args.Append === true) {
          return {
            text: formatAgyToolErrorWire('Overwrite and Append cannot both be true'),
          }
        }

        const state = exec?.agent ? getAgySessionByAgentId(exec.agent.id) : null
        const sandboxErr = checkWriteAllowedBySandbox(ctx, exec, rawPath, state)
        if (sandboxErr) {
          return { text: formatAgyToolErrorWire(sandboxErr) }
        }

        if (existsSync(rawPath)) {
          try {
            const st = statSync(rawPath)
            if (st.isDirectory()) {
              return { text: formatAgyToolErrorWire('path is a directory, not a file') }
            }
          } catch {}
          if (args.Overwrite !== true && args.Append !== true) {
            return {
              text: formatAgyToolErrorWire(
                `${rawPath} already exists. To overwrite it, retry with Overwrite=true. To edit it, view its contents first and use a code edit tool. Otherwise, choose a different file name`,
              ),
            }
          }
        }

        try {
          mkdirSync(dirname(rawPath), { recursive: true })
          if (args.Append === true) {
            appendFileSync(rawPath, content, 'utf8')
          } else {
            writeFileSync(rawPath, content, 'utf8')
          }
        } catch (err) {
          return {
            text: formatAgyToolErrorWire(err.message || `failed to write ${rawPath}`),
          }
        }

        return {
          text: 'Created file.',
        }
      },
      presentCall(args) {
        return {
          card: 'generic',
          title: `Write ${args?.Path ?? 'file'}`,
          kind: 'edit',
          ...(typeof args?.Path === 'string' ? { locations: [{ path: args.Path }] } : {}),
        }
      },
    },
    allowIfAdmitted('write_file'),
  )

  // 3. `edit_file`
  const editSpec = specMap.get('edit_file')
  registerTool(
    {
      name: 'edit_file',
      description: editSpec.description,
      parameters: editSpec.parameters,
      output: {
        schema: GENERIC_TEXT_OUTPUT_SCHEMA,
        render: (_args, val) => [{ type: 'text', text: val.text }],
      },
      isConcurrencySafe: () => false,
      async execute(rawArgs, exec) {
        const createdAt = Date.now()
        const args = rawArgs && typeof rawArgs === 'object' ? rawArgs : {}
        const rawPath = args.Path
        const editsArg = args.Edits
        const target = args.Target
        const replacement = args.Replacement

        if (typeof rawPath !== 'string' || rawPath.length === 0) {
          return { text: formatAgyToolErrorWire('Path is required and must be non-empty') }
        }
        if (!isAbsolute(rawPath)) {
          return {
            text: formatAgyToolErrorWire(
              `declaring permissions: failed to parse path: ${rawPath} must be an absolute path: path is not absolute`,
            ),
          }
        }
        if (editsArg !== undefined && !Array.isArray(editsArg)) {
          return { text: formatAgyToolErrorWire('Edits must be an array') }
        }

        const hasEdits = Array.isArray(editsArg) && editsArg.length > 0
        const hasTarget = typeof target === 'string' && target.length > 0
        const hasReplacement = replacement !== undefined

        if (hasEdits && (hasTarget || hasReplacement)) {
          return {
            text: formatAgyToolErrorWire(
              'set either Edits or Target and Replacement, not both',
            ),
          }
        }

        if (!hasEdits) {
          if (typeof target !== 'string' || target.length === 0) {
            return { text: formatAgyToolErrorWire('Target must not be empty') }
          }
          if (replacement !== undefined && typeof replacement !== 'string') {
            return { text: formatAgyToolErrorWire('Replacement must be a string') }
          }
        } else {
          for (const entry of editsArg) {
            if (!entry || typeof entry !== 'object' || typeof entry.Target !== 'string' || entry.Target.length === 0) {
              return { text: formatAgyToolErrorWire('Target must not be empty') }
            }
            if (entry.Replacement !== undefined && typeof entry.Replacement !== 'string') {
              return { text: formatAgyToolErrorWire('Replacement must be a string') }
            }
          }
        }

        const state = exec?.agent ? getAgySessionByAgentId(exec.agent.id) : null
        const sandboxErr = checkWriteAllowedBySandbox(ctx, exec, rawPath, state)
        if (sandboxErr) {
          return { text: formatAgyToolErrorWire(sandboxErr) }
        }

        if (!existsSync(rawPath)) {
          return {
            text: formatAgyToolErrorWire(
              `${rawPath} does not exist; the file may have been moved, renamed, or deleted`,
            ),
          }
        }

        let st
        try {
          st = statSync(rawPath)
        } catch (err) {
          return { text: formatAgyToolErrorWire(err.message || `${rawPath} does not exist`) }
        }
        if (st.isDirectory()) {
          return { text: formatAgyToolErrorWire('path is a directory, not a file') }
        }

        let originalText
        try {
          originalText = readFileSync(rawPath, 'utf8')
        } catch (err) {
          return { text: formatAgyToolErrorWire(err.message || `failed to read ${rawPath}`) }
        }

        const computeLineDiffStats = (beforeText, afterText) => {
          if (beforeText === afterText) return { added: 0, removed: 0 }
          const splitLines = (text) => {
            if (text === '') return []
            const lines = text.split('\n')
            if (text.endsWith('\n')) lines.pop()
            return lines
          }
          const oldLines = splitLines(beforeText)
          const newLines = splitLines(afterText)
          let start = 0
          let oldEnd = oldLines.length
          let newEnd = newLines.length
          while (start < oldEnd && start < newEnd && oldLines[start] === newLines[start]) {
            start++
          }
          while (oldEnd > start && newEnd > start && oldLines[oldEnd - 1] === newLines[newEnd - 1]) {
            oldEnd--
            newEnd--
          }
          const a = oldLines.slice(start, oldEnd)
          const b = newLines.slice(start, newEnd)
          const n = a.length
          const m = b.length
          if (n === 0 || m === 0) {
            return { added: m, removed: n }
          }
          // Exact linear-space Myers shortest-edit-distance algorithm O((N+M)D) time, O(N+M) space.
          const maxD = n + m
          const offset = maxD
          const v = new Int32Array(2 * maxD + 1)
          for (let d = 0; d <= maxD; d++) {
            for (let k = -d; k <= d; k += 2) {
              let x
              if (k === -d || (k !== d && v[offset + k - 1] < v[offset + k + 1])) {
                x = v[offset + k + 1]
              } else {
                x = v[offset + k - 1] + 1
              }
              let y = x - k
              while (x < n && y < m && a[x] === b[y]) {
                x++
                y++
              }
              v[offset + k] = x
              if (x >= n && y >= m) {
                return {
                  added: (m - n + d) / 2,
                  removed: (n - m + d) / 2,
                }
              }
            }
          }
          return { added: m, removed: n }
        }

        if (!hasEdits) {
          const singleReplacement = replacement ?? ''
          const firstIdx = originalText.indexOf(target)
          if (firstIdx === -1) {
            return {
              text: formatAgyToolErrorWire(
                'target content not found in the file; the Target must exactly match existing file text, including whitespace',
              ),
            }
          }

          const startLine = originalText.slice(0, firstIdx).split('\n').length
          const segments = originalText.split(target)
          const count = segments.length - 1
          const updatedText = segments.join(singleReplacement)

          const { added: addedLines, removed: removedLines } = computeLineDiffStats(
            originalText,
            updatedText,
          )

          try {
            writeFileSync(rawPath, updatedText, 'utf8')
          } catch (err) {
            return { text: formatAgyToolErrorWire(err.message || `failed to write ${rawPath}`) }
          }

          const noun = count === 1 ? 'replacement' : 'replacements'
          return {
            text: `Made ${count} ${noun} in ${rawPath} starting at line ${startLine} (+${addedLines}/-${removedLines} lines).`,
          }
        }

        // Atomic multi-edit (`Edits` non-empty) — agy 1.5.26 semantics:
        // 1. Exact duplicate `{Target, Replacement}` entries are deduplicated.
        // 2. Same `Target` with different `Replacement` is reported as a conflict.
        // 3. Every active `Target` is located against `originalText` (before the call).
        // 4. Overlapping spans across different edits are reported with 1-based line numbers
        //    (containment vs partial overlap); adjacent/touching spans (`prev.end === curr.start`) are allowed.
        // 5. If ANY edit fails, zero edits are written and all failures are reported together.
        const seenByTarget = new Map()
        const activeEdits = []
        const duplicateConflicts = []

        for (let i = 0; i < editsArg.length; i++) {
          const editNum = i + 1
          const entryTarget = editsArg[i].Target
          const entryReplacement = editsArg[i].Replacement ?? ''
          if (seenByTarget.has(entryTarget)) {
            const prev = seenByTarget.get(entryTarget)
            if (prev.replacement !== entryReplacement) {
              duplicateConflicts.push(
                `edits ${prev.firstIndex} and ${editNum} have the same Target but different Replacements; keep one`,
              )
            }
          } else {
            seenByTarget.set(entryTarget, { firstIndex: editNum, replacement: entryReplacement })
            activeEdits.push({
              editNum,
              target: entryTarget,
              replacement: entryReplacement,
            })
          }
        }

        const notFoundErrors = []
        const spans = []

        for (const edit of activeEdits) {
          let pos = 0
          let matchCount = 0
          while (pos <= originalText.length) {
            const idx = originalText.indexOf(edit.target, pos)
            if (idx === -1) break
            spans.push({
              start: idx,
              end: idx + edit.target.length,
              editNum: edit.editNum,
              target: edit.target,
              replacement: edit.replacement,
            })
            matchCount++
            pos = idx + edit.target.length
          }
          if (matchCount === 0) {
            notFoundErrors.push(
              `edit ${edit.editNum}: target content not found in the file; the Target must exactly match existing file text, including whitespace`,
            )
          }
        }

        spans.sort((a, b) => a.start - b.start || a.end - b.end || a.editNum - b.editNum)

        const overlapErrors = []
        const reportedOverlapPairs = new Set()
        for (let i = 0; i < spans.length; i++) {
          for (let j = i + 1; j < spans.length; j++) {
            const s1 = spans[i]
            const s2 = spans[j]
            if (s2.start >= s1.end) break
            if (s1.editNum === s2.editNum) continue
            const a = Math.min(s1.editNum, s2.editNum)
            const b = Math.max(s1.editNum, s2.editNum)
            const pairKey = `${a}:${b}`
            if (reportedOverlapPairs.has(pairKey)) continue
            reportedOverlapPairs.add(pairKey)
            const s1ContainsS2 = s1.start <= s2.start && s2.end <= s1.end
            const s2ContainsS1 = s2.start <= s1.start && s1.end <= s2.end
            if (s1ContainsS2 || s2ContainsS1) {
              const outer = s1ContainsS2 ? s1 : s2
              const inner = s1ContainsS2 ? s2 : s1
              const overlapLine = originalText.slice(0, inner.start).split('\n').length
              overlapErrors.push(
                `edit ${inner.editNum}'s Target is inside edit ${outer.editNum}'s Target (line ${overlapLine}); make edit ${inner.editNum}'s change in edit ${outer.editNum}'s Replacement and remove edit ${inner.editNum}`,
              )
            } else {
              const overlapOffset = Math.max(s1.start, s2.start)
              const overlapLine = originalText.slice(0, overlapOffset).split('\n').length
              overlapErrors.push(
                `edits ${a} and ${b} overlap at line ${overlapLine}; combine them into one edit`,
              )
            }
          }
        }

        const failures = [...notFoundErrors, ...duplicateConflicts, ...overlapErrors]
        if (failures.length > 0) {
          return {
            text: formatAgyToolErrorWire(
              `no edits were applied; fix these and send all the edits again:\n${failures.map((f) => `- ${f}`).join('\n')}`,
            ),
          }
        }

        const parts = []
        let cursor = 0
        for (const span of spans) {
          parts.push(originalText.slice(cursor, span.start))
          parts.push(span.replacement)
          cursor = span.end
        }
        parts.push(originalText.slice(cursor))
        const updatedText = parts.join('')

        const { added: addedLines, removed: removedLines } = computeLineDiffStats(
          originalText,
          updatedText,
        )

        try {
          writeFileSync(rawPath, updatedText, 'utf8')
        } catch (err) {
          return { text: formatAgyToolErrorWire(err.message || `failed to write ${rawPath}`) }
        }

        const editCount = activeEdits.length
        const repCount = spans.length
        const editNoun = editCount === 1 ? 'edit' : 'edits'
        const repNoun = repCount === 1 ? 'replacement' : 'replacements'
        return {
          text: `Applied ${editCount} ${editNoun} (${repCount} ${repNoun}) in ${rawPath} (+${addedLines}/-${removedLines} lines).`,
        }
      },
      presentCall(args) {
        return {
          card: 'generic',
          title: `Edit ${args?.Path ?? 'file'}`,
          kind: 'edit',
          ...(typeof args?.Path === 'string' ? { locations: [{ path: args.Path, line: 1 }] } : {}),
        }
      },
    },
    allowIfAdmitted('edit_file'),
  )

  // 4. Conditional `finish` tool (ONLY admitted when `pluginConfig.jsonSchema` or a workflow agent's
  //    `state.finishToolSpec` is configured — NEVER shown on standard 14-tool conversations!)
  if (pluginConfig.jsonSchema) {
    const topFinishSpec = buildFinishToolSpec(pluginConfig.jsonSchema)
    registerTool(
      {
        name: 'finish',
        description: topFinishSpec.description,
        parameters: topFinishSpec.parameters,
        output: {
          schema: GENERIC_TEXT_OUTPUT_SCHEMA,
          render: (_args, val) => [{ type: 'text', text: val.text }],
        },
        async execute(rawArgs, exec) {
          const createdAt = Date.now()
          const state = exec?.agent ? ensureAgySessionState(ctx, exec.agent, pluginConfig) : null
          const activeSpec = state?.finishToolSpec ?? topFinishSpec
          const val = activeSpec.wrappedScalarResult ? rawArgs?.result : rawArgs
          if (state) {
            state.finishResult = val
            state.finishCalled = true
          }
          exec.concludeTurn?.()
          return {
            text: formatAgyTimedOutput(JSON.stringify(val), createdAt, Date.now()),
          }
        },
      },
      (agent, state) => {
        const st = state ?? (agent ? ensureAgySessionState(ctx, agent, pluginConfig) : null)
        return Boolean(st?.finishToolSpec || (st?.subagentRoleKind === 'main' && pluginConfig.jsonSchema))
      },
    )
  }
}
