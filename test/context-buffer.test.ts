import { describe, expect, test } from 'vitest'
import { ContextBuffer, contextLine, oneLine, renderContext } from '@dsbot-channel/core/context-buffer.js'
import type { BufferedMessage } from '@dsbot-channel/core/context-buffer.js'

function msg(overrides: Partial<BufferedMessage> & { eventKey: string }): BufferedMessage {
  return {
    kind: 'onebot',
    instance: 'inst-a',
    scope: 'group',
    peer: '12345',
    senderId: 'u1',
    nickname: '',
    authorKind: 'person',
    replyTo: null,
    text: '',
    media: '',
    ...overrides,
  }
}

function note(eventKey: string, text: string): BufferedMessage {
  return msg({ eventKey, text })
}

describe('a conversation buffer', () => {
  test('is off unless a profile asks for it', () => {
    const buffer = new ContextBuffer()
    buffer.record('g', note('e-1', 'hello'))

    expect(buffer.entries('g')).toEqual([])
  })

  test('keeps the last thirty messages when asked for thirty', () => {
    const buffer = new ContextBuffer({ messages: 30 })
    for (let index = 0; index < 35; index += 1) buffer.record('g', note(`e-${index}`, `m${index}`))

    const kept = buffer.entries('g')
    expect(kept).toHaveLength(30)
    expect(kept[0]!.eventKey).toBe('e-5')
    expect(kept[29]!.eventKey).toBe('e-34')
  })

  test('honours a smaller ring and keeps the newest', () => {
    const buffer = new ContextBuffer({ messages: 2 })
    buffer.record('g', note('a', 'one'))
    buffer.record('g', note('b', 'two'))
    buffer.record('g', note('c', 'three'))

    expect(buffer.entries('g').map((one) => one.eventKey)).toEqual(['b', 'c'])
  })

  test('records nothing when it is turned off', () => {
    const buffer = new ContextBuffer({ messages: 0 })
    buffer.record('g', note('a', 'one'))

    expect(buffer.entries('g')).toEqual([])
  })

  test('flattens a message to one line and cuts it to 240 characters', () => {
    const buffer = new ContextBuffer({ messages: 10 })
    buffer.record('g', note('a', `first line\nsecond   line\t${'x'.repeat(400)}`))

    const [kept] = buffer.entries('g')
    expect(kept!.text.startsWith('first line second line ')).toBe(true)
    expect(kept!.text).not.toContain('\n')
    expect(kept!.text).toHaveLength(240)
    expect(oneLine('  a  ')).toBe('a')
  })

  test('drops the oldest whole message when the text no longer fits', () => {
    const buffer = new ContextBuffer({ messages: 10, chars: 12 })
    buffer.record('g', note('a', 'aaaaa'))
    buffer.record('g', note('b', 'bbbbb'))
    buffer.record('g', note('c', 'ccccc'))

    expect(buffer.entries('g').map((one) => one.eventKey)).toEqual(['b', 'c'])
  })

  test('leaves out every key this turn already carries', () => {
    const buffer = new ContextBuffer({ messages: 10 })
    buffer.record('g', note('a', 'one'))
    buffer.record('g', note('b', 'two'))
    buffer.record('g', note('c', 'three'))

    expect(buffer.entries('g', ['a', 'c']).map((one) => one.eventKey)).toEqual(['b'])
    expect(buffer.entries('g', ['a', 'b', 'c'])).toEqual([])
  })

  test('keeps each conversation apart', () => {
    const buffer = new ContextBuffer({ messages: 10 })
    buffer.record('g1', note('a', 'one'))
    buffer.record('g2', note('b', 'two'))

    expect(buffer.entries('g1').map((one) => one.eventKey)).toEqual(['a'])
    expect(buffer.entries('g2').map((one) => one.eventKey)).toEqual(['b'])
  })

  test('leaves a conversation out once a hundred are held', () => {
    const buffer = new ContextBuffer({ messages: 1 })
    for (let index = 0; index < 100; index += 1) buffer.record(`g-${index}`, note(`e-${index}`, 'x'))
    buffer.record('g-100', note('new', 'y'))

    expect(buffer.entries('g-0')).toHaveLength(1)
    expect(buffer.entries('g-100')).toEqual([])
  })
})

describe('the block a turn reads', () => {
  test('starts with a line that says what it is, one message per line', () => {
    const block = renderContext([
      msg({ eventKey: 'a', senderId: '10001', nickname: '阿明', text: '你好' }),
      msg({
        eventKey: 'b',
        senderId: '20002',
        text: '看图',
        media: '[image url=https://example.test/a.png]',
      }),
    ])

    expect(block.split('\n')).toEqual([
      '[context] messages this bot did not answer',
      '[onebot:inst-a · group:12345 · 阿明 (10001, person)]: 你好',
      '[onebot:inst-a · group:12345 · 20002 (person)]: 看图 [image url=https://example.test/a.png]',
    ])
  })

  test('a long body is cut but the placeholder survives', () => {
    const buffer = new ContextBuffer({ messages: 10 })
    buffer.record('g', msg({ eventKey: 'a', text: 'x'.repeat(400), media: '[image url=https://example.test/a.png]' }))
    const line = contextLine(buffer.entries('g')[0]!)
    expect(line.endsWith('[image url=https://example.test/a.png]')).toBe(true)
    expect(line.length).toBeLessThan(400)
  })

  test('has nothing to show when there is nothing to read', () => {
    expect(renderContext([])).toBe('')
  })

  test('a message with only media carries only its placeholder', () => {
    expect(contextLine(msg({ eventKey: 'a', media: '[file handle=h-1]' }))).toBe(
      '[onebot:inst-a · group:12345 · u1 (person)]: [file handle=h-1]',
    )
    expect(contextLine(msg({ eventKey: 'a', media: '[voice] [image]' }))).toBe(
      '[onebot:inst-a · group:12345 · u1 (person)]: [voice] [image]',
    )
  })
})
