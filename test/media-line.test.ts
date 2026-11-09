import { describe, expect, test } from 'vitest'
import { mediaInline, mediaLine } from '@dsbot-channel/core/media-line.js'
import type { CapabilitySet } from '@dsbot-channel/core/adapter-status.js'
import type { MediaRef } from '@dsbot-channel/core/event-types.js'

const capabilities: CapabilitySet = {
  text: true,
  image: { in: true, out: true, fromUrl: true, fromHandle: true },
  file: { in: true, out: true, fromUrl: true, fromHandle: true },
  voice: { in: true, out: false, fromUrl: false, fromHandle: false },
  recall: false,
  history: { group: false, private: false },
  mention: true,
  reply: true,
  stream: false,
}

const owner = { kind: 'onebot', instance: 'onebot:a' }
const context = { owner, capabilities }

const item = (overrides: Partial<MediaRef> = {}): MediaRef => ({
  type: 'image',
  url: null,
  handle: null,
  owner,
  ...overrides,
})

describe('a media item as the turn reads it', () => {
  test('prints fields in the fixed order', () => {
    expect(
      mediaLine(
        item({ type: 'file', name: 'report.pdf', url: 'https://example.test/r.pdf', handle: 'IV1_abc' }),
        context,
      ),
    ).toBe('[file name=report.pdf url=https://example.test/r.pdf handle=IV1_abc]')
  })

  test('keeps only the type when nothing can be printed', () => {
    expect(mediaLine(item(), context)).toBe('[image]')
    expect(mediaLine(item({ type: 'voice' }), context)).toBe('[voice]')
    expect(mediaLine(item({ type: 'video' }), context)).toBe('[video]')
    expect(mediaLine(item({ type: 'file', name: 'notes.txt' }), context)).toBe('[file name=notes.txt]')
  })

  test('folds a file name to one token and cuts it to 64 code points', () => {
    expect(mediaLine(item({ type: 'file', name: 'my report.pdf' }), context)).toBe('[file name=my_report.pdf]')
    expect(mediaLine(item({ type: 'file', name: 'a]b=c"d' }), context)).toBe('[file name=a_b_c_d]')
    expect(mediaLine(item({ type: 'file', name: 'x'.repeat(100) }), context)).toBe(
      `[file name=${'x'.repeat(64)}]`,
    )
  })

  test('drops the credentials out of a web address', () => {
    expect(mediaLine(item({ url: 'https://user:pass@example.test/a.png' }), context)).toBe(
      '[image url=https://example.test/a.png]',
    )
  })

  test('leaves out an address that is not a short, plain web address', () => {
    for (const url of ['file:///etc/passwd', 'javascript:alert(1)', 'not a url', 'relative/path']) {
      expect(mediaLine(item({ url }), context)).toBe('[image]')
    }
    expect(mediaLine(item({ url: `https://example.test/${'a'.repeat(600)}` }), context)).toBe('[image]')
    expect(mediaLine(item({ url: 'https://example.test/a]b.png' }), context)).toBe('[image]')
  })

  test('prints a handle only when this instance received it and could send it back', () => {
    expect(mediaLine(item({ handle: 'abc123' }), context)).toBe('[image handle=abc123]')
    expect(mediaLine(item({ handle: 'abc123' }), { owner: { kind: 'onebot', instance: 'onebot:b' }, capabilities })).toBe(
      '[image]',
    )
    expect(mediaLine(item({ handle: 'abc123' }), { owner: { kind: 'p2p', instance: 'onebot:a' }, capabilities })).toBe(
      '[image]',
    )
  })

  test('leaves out a handle the adapter cannot send back or cannot print', () => {
    expect(mediaLine(item({ type: 'voice', handle: 'v-1' }), context)).toBe('[voice]')
    expect(mediaLine(item({ type: 'video', handle: 'v-1' }), context)).toBe('[video]')
    for (const handle of ['has space', 'has]bracket', 'has=equals', 'x'.repeat(257)]) {
      expect(mediaLine(item({ handle }), context)).toBe('[image]')
    }
  })

  test('a url and a handle may ride one item', () => {
    expect(mediaLine(item({ url: 'https://example.test/a.png', handle: 'abc123' }), context)).toBe(
      '[image url=https://example.test/a.png handle=abc123]',
    )
  })
})

describe('the media of one message', () => {
  test('keeps transport order and repeats what repeats', () => {
    const media = [item({ type: 'image', url: 'https://example.test/a.png' }), item({ type: 'video' })]
    expect(mediaInline(media, context)).toBe('[image url=https://example.test/a.png] [video]')
    expect(mediaInline([item(), item()], context)).toBe('[image] [image]')
    expect(mediaInline([], context)).toBe('')
  })

  test('prints at most 16 items and counts the rest', () => {
    const media = Array.from({ length: 20 }, () => item())
    const line = mediaInline(media, context)
    expect(line.split(' ').filter((one) => one === '[image]')).toHaveLength(16)
    expect(line.endsWith('[+4 more]')).toBe(true)
  })
})
