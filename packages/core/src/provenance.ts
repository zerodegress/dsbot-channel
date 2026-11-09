import type { AuthorKind, Scope } from './event-types.js'

/** Longest field the provenance line keeps, in code points. */
export const PROVENANCE_TEXT_MAX = 64
export const PROVENANCE_ID_MAX = 128
/** Longest whole line; the author and reply segments are cut before this bites. */
export const PROVENANCE_LINE_MAX = 640

/** Who spoke, on which adapter, to whom, and whether it was a reply. */
export interface ProvenanceFacts {
  kind: string
  instance: string
  scope: Scope
  peer: string | null
  nickname: string
  authorId: string
  authorKind: AuthorKind
  replyTo: string | null
}

/** One field, one line, no separators of its own: the shape every segment is cut to. */
function folded(value: string, limit: number): string {
  let spaced = ''
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0
    spaced += code < 0x20 || (code >= 0x7f && code <= 0x9f) ? ' ' : char
  }
  const flat = spaced.replace(/\s+/g, ' ').trim().replace(/[\]\u00b7]/g, '-')
  return Array.from(flat).slice(0, limit).join('')
}

/** The one line core writes ahead of a message, a context entry and a judge input. */
export function provenanceLine(facts: ProvenanceFacts): string {
  const nickname = folded(facts.nickname, PROVENANCE_TEXT_MAX)
  const authorId = folded(facts.authorId, PROVENANCE_ID_MAX)
  const author = nickname === '' ? `${authorId} (${facts.authorKind})` : `${nickname} (${authorId}, ${facts.authorKind})`
  const peer = facts.peer === null ? '-' : folded(facts.peer, PROVENANCE_ID_MAX)
  const parts = [
    `${folded(facts.kind, PROVENANCE_TEXT_MAX)}:${folded(facts.instance, PROVENANCE_TEXT_MAX)}`,
    `${facts.scope}:${peer}`,
    author,
  ]
  if (facts.replyTo !== null) parts.push(`reply:${folded(facts.replyTo, PROVENANCE_ID_MAX)}`)
  const body = `[${parts.join(' \u00b7 ')}`
  if (Array.from(body).length + 1 <= PROVENANCE_LINE_MAX) return `${body}]`
  return `${Array.from(body).slice(0, PROVENANCE_LINE_MAX - 1).join('')}]`
}
