import { basename, extname } from 'node:path'
import { Buffer } from 'node:buffer'
import { importDshPackage } from './dsh-deps.js'

const WIRE_IMAGE_REGISTRY_SYMBOL = Symbol.for('dsh.codexMode.wireImageRegistry')
const MAX_WIRE_IMAGE_ENTRIES = 256

/**
 * Record original lossless image bytes & requested detail level keyed by DSH's normalized
 * `attachmentId` so the Responses API wire adapter can send exact lossless PNG/original bytes
 * and `detail` instead of DSH's lossy WebP preview and hardcoded `detail: "auto"`.
 */
export function registerWireImagePayload(attachmentId, payload) {
  if (!attachmentId || !payload?.dataUrl) return
  let registry = globalThis[WIRE_IMAGE_REGISTRY_SYMBOL]
  if (!(registry instanceof Map)) {
    registry = new Map()
    globalThis[WIRE_IMAGE_REGISTRY_SYMBOL] = registry
  }
  const key = String(attachmentId)
  if (registry.has(key)) registry.delete(key)
  registry.set(key, payload)
  while (registry.size > MAX_WIRE_IMAGE_ENTRIES) {
    const oldestKey = registry.keys().next().value
    registry.delete(oldestKey)
  }
}

const IMAGE_EXTENSIONS = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
}

const PNG_SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10]
const JPEG_SIGNATURE = [255, 216, 255]

function matchesBytes(data, offset, expected) {
  if (data.byteLength < offset + expected.length) return false
  return expected.every((byte, idx) => data[offset + idx] === byte)
}

function matchesAscii(data, offset, value) {
  if (data.byteLength < offset + value.length) return false
  for (let i = 0; i < value.length; i++) {
    if (data[offset + i] !== value.charCodeAt(i)) return false
  }
  return true
}

function sniffImageMediaType(data) {
  if (matchesBytes(data, 0, PNG_SIGNATURE)) return 'image/png'
  if (matchesBytes(data, 0, JPEG_SIGNATURE)) return 'image/jpeg'
  if (matchesAscii(data, 0, 'GIF87a') || matchesAscii(data, 0, 'GIF89a')) return 'image/gif'
  if (matchesAscii(data, 0, 'RIFF') && matchesAscii(data, 8, 'WEBP')) return 'image/webp'
  return undefined
}

const IMAGE_VALUE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: true,
  properties: {
    attachmentId: { type: 'string', required: true },
    mediaType: {
      type: 'string',
      enum: ['image/png', 'image/jpeg', 'image/webp', 'image/gif'],
      required: true,
    },
    bytes: { type: 'integer', required: true },
    width: { type: 'integer', required: true },
    height: { type: 'integer', required: true },
    name: { type: 'string' },
    originalDimensions: {
      type: 'object',
      additionalProperties: false,
      properties: {
        width: { type: 'integer', required: true },
        height: { type: 'integer', required: true },
      },
    },
  },
}

function formatImageOutput(displayPath, image) {
  let scaled = ''
  if (image.originalDimensions !== undefined) {
    const x = (image.originalDimensions.width / image.width).toFixed(2)
    const y = (image.originalDimensions.height / image.height).toFixed(2)
    const advice =
      x === y
        ? `multiply coordinates by ${x}`
        : `multiply x coordinates by ${x} and y coordinates by ${y}`
    scaled = ` (downscaled from ${image.originalDimensions.width}x${image.originalDimensions.height} px; ${advice})`
  }
  return `Viewed image ${displayPath}: ${image.mediaType}, ${image.width}x${image.height} px, ${image.bytes} bytes${scaled}`
}

async function assertImageCapableRoute(ctx, exec, requestedPath) {
  const routed = exec.agent?.session.requestHeader()?.config
  const provider = routed?.provider ?? exec.agent?.options.provider
  const model = routed?.model ?? exec.agent?.options.model
  const llm = ctx.get('llm')
  if (provider === undefined || model === undefined || llm === undefined) return
  const active = await llm.resolveModelInfo(provider, model, exec.signal)
  if (active.inputModalities === undefined || !active.inputModalities.includes('image')) {
    throw new Error(
      `view_image is not allowed because model "${model}" does not support image inputs (requested "${requestedPath}")`,
    )
  }
}

/**
 * Register the Codex CLI-aligned `view_image({ path, detail? })` tool backed by DSH's
 * native `ctx.fs` and `ctx.attachments` services.
 *
 * @param {import('@deepseek-ai/cordis').Context} ctx
 */
export async function registerViewImageTool(ctx, regOptions = {}) {
  const [{ defineTool }, { FsError }, { AttachmentError, AttachmentId }] = await Promise.all([
    importDshPackage('@deepseek-ai/dsh-tools', ctx),
    importDshPackage('@deepseek-ai/dsh-fs', ctx),
    importDshPackage('@deepseek-ai/dsh-attachment', ctx),
  ])

  const canRequestOriginalImageDetail = regOptions.canRequestOriginalImageDetail ?? true
  const unifiedImageBudget = regOptions.unifiedImageBudget ?? true
  const detailParameter =
    canRequestOriginalImageDetail && !unifiedImageBudget
      ? {
          detail: {
            type: 'string',
            enum: ['high', 'original'],
            description:
              'Image detail level. Defaults to `high`; use `original` to preserve exact resolution.',
          },
        }
      : {}

  ctx.inject(['attachments'], (imageCtx) => {
    const registerTool = (def, predicate) => {
      if (regOptions.toolHost?.register) {
        regOptions.toolHost.register(def, predicate, imageCtx)
      } else if (predicate) {
        imageCtx.tools.register(def, { when: predicate })
      } else {
        imageCtx.tools.register(def)
      }
    }
    registerTool(
      defineTool({
        name: 'view_image',
        description:
          'View a local image file from the filesystem when visual inspection is needed. Use this for images already available on disk.',
        parameters: {
          path: {
            type: 'string',
            required: true,
            description: 'Local filesystem path to an image file.',
          },
          ...detailParameter,
        },
        output: {
          schema: {
            type: 'object',
            additionalProperties: false,
            properties: {
              path: { type: 'string', required: true },
              image: IMAGE_VALUE_SCHEMA,
            },
          },
          render: (_args, value) => [
            {
              type: 'text',
              text: formatImageOutput(value.path, value.image),
            },
            {
              type: 'image',
              attachment: {
                attachmentId: AttachmentId(value.image.attachmentId),
                mediaType: value.image.mediaType,
                bytes: value.image.bytes,
                width: value.image.width,
                height: value.image.height,
                ...(value.image.name === undefined ? {} : { name: value.image.name }),
                ...(value.image.originalDimensions === undefined
                  ? {}
                  : { originalDimensions: { ...value.image.originalDimensions } }),
              },
            },
          ],
          presentationMeta: (_args, value) => ({ path: value.path }),
        },
        isConcurrencySafe: () => true,
        async execute(args, exec) {
          const rawPath = args.path.trim()
          if (rawPath.length === 0) {
            throw new Error('view_image: `path` must be a non-empty string')
          }
          const extension = extname(rawPath).toLowerCase()
          const declared = IMAGE_EXTENSIONS[extension]
          if (declared === undefined && extension !== '') {
            throw new Error(
              `cannot view "${args.path}": unsupported extension "${extension}"; supported formats are PNG, JPEG, WebP, and GIF`,
            )
          }

          const attachments = imageCtx.get('attachments')
          if (attachments === undefined) {
            throw new Error(`cannot view "${args.path}": no attachment service is mounted`)
          }
          await assertImageCapableRoute(imageCtx, exec, args.path)

          const cwd =
            exec.agent === undefined
              ? undefined
              : await imageCtx.workingDirectory.ensure(exec.agent, exec.signal)
          const target = await imageCtx.fs.resolve(rawPath, {
            ...(cwd !== undefined ? { cwd } : {}),
            signal: exec.signal,
          })
          const info = await imageCtx.fs.stat(target, exec.signal)
          if (info === undefined) {
            imageCtx.emit('fs/observed', target, { kind: 'absent' }, exec)
            throw new FsError(`cannot view "${target.displayPath}": file not found`, 'FS_NOT_FOUND')
          }
          if (info.type !== 'file') {
            throw new FsError(`cannot view "${target.displayPath}": not a regular file`, 'FS_NOT_REGULAR_FILE')
          }

          const byteCap = Math.min(attachments.imageLimits.maxImageBytes, attachments.imageLimits.maxMessageImageBytes)
          const data = await imageCtx.fs.readBytes(target, exec.signal, byteCap)
          const mediaType = declared ?? sniffImageMediaType(data)
          if (mediaType === undefined) {
            throw new Error(`cannot view "${target.displayPath}": bytes are not a valid PNG, JPEG, WebP, or GIF image`)
          }
          if (!attachments.imageLimits.mediaTypes.includes(mediaType)) {
            throw new Error(`cannot view "${target.displayPath}": ${mediaType} is not accepted by this deployment`)
          }

          let ref
          try {
            ref = await attachments.saveImage({
              data,
              mediaType,
              name: basename(target.displayPath),
            })
          } catch (error) {
            if (error instanceof AttachmentError) {
              throw new Error(`cannot view "${target.displayPath}": ${error.message}`, { cause: error })
            }
            throw error
          }

          const requestedDetail =
            args.detail === 'original' || args.detail === 'high' || args.detail === 'low'
              ? args.detail
              : null
          registerWireImagePayload(ref.attachmentId, {
            dataUrl: `data:${mediaType};base64,${Buffer.from(data).toString('base64')}`,
            mimeType: mediaType,
            detail: requestedDetail,
            bytes: data.byteLength,
          })

          imageCtx.emit('fs/observed', target, { kind: 'present', version: info.version }, exec)

          return {
            path: imageCtx.fs.processPath(target),
            image: {
              attachmentId: ref.attachmentId,
              mediaType: ref.mediaType,
              bytes: ref.bytes,
              width: ref.width,
              height: ref.height,
              ...(ref.name === undefined ? {} : { name: ref.name }),
              ...(ref.originalDimensions === undefined ? {} : { originalDimensions: { ...ref.originalDimensions } }),
            },
          }
        },
        presentCall(args) {
          return {
            card: 'generic',
            title: `View image ${args.path}`,
            kind: 'read',
            locations: [{ path: args.path }],
          }
        },
      }),
      regOptions.when,
    )
  })
}
