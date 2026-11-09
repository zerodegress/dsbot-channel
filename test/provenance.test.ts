import { describe, expect, test } from 'vitest'
import { PROVENANCE_ID_MAX, PROVENANCE_LINE_MAX, PROVENANCE_TEXT_MAX, provenanceLine } from '@dsbot-channel/core/provenance.js'
import { renderInput } from '@dsbot-channel/core/judge-providers.js'
import type { PipelineEvent } from '@dsbot-channel/core/pipeline.js'

const facts = {
  kind: 'onebot',
  instance: 'inst-a',
  scope: 'group' as const,
  peer: '12345',
  nickname: '阿明',
  authorId: '10001',
  authorKind: 'person' as const,
  replyTo: null,
}

describe('the line core writes about a message', () => {
  test('names the adapter, the peer and the author with its nickname', () => {
    expect(provenanceLine(facts)).toBe('[onebot:inst-a · group:12345 · 阿明 (10001, person)]')
  })

  test('falls back to the id when the transport declared no nickname', () => {
    expect(provenanceLine({ ...facts, nickname: '' })).toBe('[onebot:inst-a · group:12345 · 10001 (person)]')
  })

  test('writes a dash when the scope carries no peer', () => {
    expect(provenanceLine({ ...facts, scope: 'c2c', peer: null })).toBe(
      '[onebot:inst-a · c2c:- · 阿明 (10001, person)]',
    )
  })

  test('names the quoted message only when the event says it is a reply', () => {
    expect(provenanceLine({ ...facts, replyTo: 'm-9' })).toBe(
      '[onebot:inst-a · group:12345 · 阿明 (10001, person) · reply:m-9]',
    )
    expect(provenanceLine(facts)).not.toContain('reply:')
  })

  test('folds every field to one line and keeps its separators intact', () => {
    const line = provenanceLine({
      ...facts,
      nickname: 'a\nb\tc',
      peer: 'p\u0007eer',
      replyTo: 'r\n1',
    })
    expect(line).toBe('[onebot:inst-a · group:p eer · a b c (10001, person) · reply:r 1]')
    expect(line).toBe(provenanceLine({ ...facts, nickname: 'a b c', peer: 'p eer', replyTo: 'r 1' }))
  })

  test('replaces the characters that would break the line apart', () => {
    expect(provenanceLine({ ...facts, nickname: 'x] y', instance: 'a]b' })).toBe(
      '[onebot:a-b · group:12345 · x- y (10001, person)]',
    )
    expect(provenanceLine({ ...facts, nickname: 'a·b' })).toBe('[onebot:inst-a · group:12345 · a-b (10001, person)]')
  })

  test('cuts each field to its own ceiling', () => {
    const line = provenanceLine({
      ...facts,
      kind: 'k'.repeat(PROVENANCE_TEXT_MAX + 10),
      instance: 'i'.repeat(PROVENANCE_TEXT_MAX + 10),
      nickname: 'n'.repeat(PROVENANCE_TEXT_MAX + 10),
      peer: 'p'.repeat(PROVENANCE_ID_MAX + 10),
      authorId: 'a'.repeat(PROVENANCE_ID_MAX + 10),
      replyTo: 'r'.repeat(PROVENANCE_ID_MAX + 10),
    })
    expect(line).toBe(
      `[${'k'.repeat(PROVENANCE_TEXT_MAX)}:${'i'.repeat(PROVENANCE_TEXT_MAX)} · group:${'p'.repeat(PROVENANCE_ID_MAX)} · ` +
        `${'n'.repeat(PROVENANCE_TEXT_MAX)} (${'a'.repeat(PROVENANCE_ID_MAX)}, person) · reply:${'r'.repeat(PROVENANCE_ID_MAX)}]`,
    )
  })

  test('keeps the whole line under its ceiling', () => {
    const line = provenanceLine({
      ...facts,
      kind: 'k'.repeat(200),
      instance: 'i'.repeat(200),
      nickname: 'n'.repeat(200),
      peer: 'p'.repeat(200),
      authorId: 'a'.repeat(200),
      replyTo: 'r'.repeat(200),
    })
    expect(Array.from(line).length).toBeLessThanOrEqual(PROVENANCE_LINE_MAX)
    expect(line.startsWith('[')).toBe(true)
    expect(line.endsWith(']')).toBe(true)
  })
})

describe('telling two adapters apart', () => {
  test('the same author id on two instances reads as two sources', () => {
    const one = provenanceLine({ ...facts, kind: 'onebot', instance: 'onebot:a' })
    const two = provenanceLine({ ...facts, kind: 'onebot', instance: 'onebot:b' })

    expect(one).toBe('[onebot:onebot:a · group:12345 · 阿明 (10001, person)]')
    expect(two).toBe('[onebot:onebot:b · group:12345 · 阿明 (10001, person)]')
    expect(one).not.toBe(two)
  })

  test('the same author id on two kinds reads as two sources', () => {
    const p2p = provenanceLine({ ...facts, kind: 'p2p', instance: 'inst-a', scope: 'p2p', peer: 'inst-a' })
    const onebot = provenanceLine({ ...facts, kind: 'onebot', instance: 'inst-a' })

    expect(p2p).toBe('[p2p:inst-a · p2p:inst-a · 阿明 (10001, person)]')
    expect(p2p).not.toBe(onebot)
  })
})

describe('what a judge is told about the source', () => {
  const event: PipelineEvent = {
    eventKey: 'group:12345:1',
    kind: 'onebot',
    instance: 'onebot:a',
    scope: 'group',
    mentioned: { self: true, others: false, all: false },
    text: 'hello',
    peer: '12345',
    authorId: '10001',
    authorKind: 'bot',
  }

  test('names the channel, the peer and the author kind beside the scope and author', () => {
    const input = renderInput(event, 100)
    expect(input).toContain('channel: onebot:onebot:a')
    expect(input).toContain('peer: group:12345')
    expect(input).toContain('scope: group')
    expect(input).toContain('author: 10001')
    expect(input).toContain('authorKind: bot')
    expect(input).toContain('message:\nhello')
  })

  test('writes a dash when the event names no peer', () => {
    const noPeer: PipelineEvent = {
      eventKey: 'c2c:1',
      kind: 'onebot',
      instance: 'onebot:a',
      scope: 'c2c',
      mentioned: { self: false, others: false, all: false },
      text: 'hello',
      authorId: '10001',
      authorKind: 'person',
    }
    expect(renderInput(noPeer, 100)).toContain('peer: c2c:-')
  })
})
