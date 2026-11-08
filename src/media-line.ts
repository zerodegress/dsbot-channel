import type { CapabilitySet } from './adapter-status.js'
import type { MediaOwner, MediaRef } from './event-types.js'
import { safeUrl } from './safe-url.js'

/** Most items one message prints; the rest collapse into one trailer. */
export const MEDIA_ITEMS_MAX = 16
export const MEDIA_NAME_MAX = 64
export const MEDIA_HANDLE_MAX = 256

/** What the renderer needs to decide whether a handle can be quoted again. */
export interface MediaContext {
  owner: MediaOwner
  capabilities: CapabilitySet
}

function unsafe(code: number): boolean {
  return code < 0x20 || code === 0x7f || (code >= 0x80 && code <= 0x9f)
}

/** A file label folded to one token: control, whitespace and the separators become `_`, then cut. */
function mediaName(value: string): string | undefined {
  let folded = ''
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0
    const drop = code <= 0x20 || char === ']' || char === '=' || char === '"' || unsafe(code)
    folded += drop ? '_' : char
  }
  if (folded.length === 0) return undefined
  return Array.from(folded).slice(0, MEDIA_NAME_MAX).join('')
}

/** A handle prints as it is only when it is one short printable token; otherwise it is left out. */
function mediaHandle(value: string | null, type: MediaRef['type'], context: MediaContext): string | undefined {
  if (value === null || type === 'video') return undefined
  const capability = context.capabilities[type]
  if (capability.out !== true || capability.fromHandle !== true) return undefined
  const points = Array.from(value)
  if (points.length === 0 || points.length > MEDIA_HANDLE_MAX) return undefined
  for (const char of points) {
    const code = char.codePointAt(0) ?? 0
    if (code <= 0x20 || code > 0x7e || char === ']' || char === '=') return undefined
  }
  return value
}

/** One media item as the turn reads it, fields in the fixed order the contract names. */
export function mediaLine(item: MediaRef, context: MediaContext): string {
  let line = `[${item.type}`
  if (item.type === 'file' && item.name !== undefined) {
    const name = mediaName(item.name)
    if (name !== undefined) line += ` name=${name}`
  }
  const url = safeUrl(item.url)
  if (url !== undefined) line += ` url=${url}`
  const owned = item.owner.kind === context.owner.kind && item.owner.instance === context.owner.instance
  if (owned) {
    const handle = mediaHandle(item.handle, item.type, context)
    if (handle !== undefined) line += ` handle=${handle}`
  }
  return `${line}]`
}

/** Every item one message carries, in transport order, at most the contract's ceiling. */
export function mediaInline(media: readonly MediaRef[], context: MediaContext): string {
  const shown = media.slice(0, MEDIA_ITEMS_MAX).map((one) => mediaLine(one, context))
  if (media.length > MEDIA_ITEMS_MAX) shown.push(`[+${media.length - MEDIA_ITEMS_MAX} more]`)
  return shown.join(' ')
}
