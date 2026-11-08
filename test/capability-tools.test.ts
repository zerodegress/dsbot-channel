import { describe, expect, test } from 'vitest'
import {
  CapabilityGate,
  UNSUPPORTED_CAPABILITY,
  createReadHistory,
  createSendFile,
  createSendImage,
  createSendVoice,
} from '@dsbot-channel/core/capability-tools.js'
import { PushRouter } from '@dsbot-channel/core/push-tool.js'
import type { PushChannel, PushRequest, PushSource } from '@dsbot-channel/core/push-tool.js'
import type { CapabilitySet } from '@dsbot-channel/core/adapter-status.js'
import { NO_MEDIA } from '@dsbot-channel/core/adapter-status.js'
import type { HistoryInput, HistoryResult, SendResult } from '@dsbot-channel/core/contract.js'

const channels: PushChannel[] = [
  { channel: 'p2p:a', botName: 'a' },
  { channel: 'onebot:main', botName: 'main' },
]

const addresses: Record<string, string[]> = {
  'p2p:a': ['peer-a'],
  'onebot:main': ['group:1', 'peer:9'],
}

function caps(over: Partial<CapabilitySet> = {}): CapabilitySet {
  return {
    text: true,
    image: NO_MEDIA,
    file: NO_MEDIA,
    voice: NO_MEDIA,
    recall: false,
    history: { group: false, private: false },
    mention: false,
    reply: true,
    stream: false,
    ...over,
  }
}

interface Harness {
  gate: CapabilityGate
  image: ReturnType<typeof createSendImage>
  file: ReturnType<typeof createSendFile>
  voice: ReturnType<typeof createSendVoice>
  history: ReturnType<typeof createReadHistory>
  sends: unknown[]
}

function harness(
  capabilities: Record<string, CapabilitySet | undefined>,
  source?: PushSource,
  history?: (channel: string, input: HistoryInput) => Promise<HistoryResult>,
  sender = true,
): Harness {
  const sends: unknown[] = []
  const router = new PushRouter({
    channels,
    source: () => source,
    checkTarget: (channel, target) =>
      (addresses[channel] ?? []).includes(target) ? undefined : `this adapter addresses no peer "${target}"`,
    describeTargets: (channel) => (addresses[channel] ?? []).join(', '),
    async send(delivery): Promise<SendResult> {
      sends.push(delivery)
      return { ok: true, messageId: 'sent-1', duplicate: false }
    },
  })
  const gate = new CapabilityGate({
    router,
    capabilities: (channel) => capabilities[channel],
    ownerOf: (channel) => ({ kind: channel.split(':')[0] ?? channel, instance: channel }),
    ...(sender ? { push: (request: PushRequest, sessionId?: string) => router.push(request, sessionId) } : {}),
    ...(history === undefined ? {} : { history }),
  })
  return {
    gate,
    image: createSendImage(gate),
    file: createSendFile(gate),
    voice: createSendVoice(gate),
    history: createReadHistory(gate),
    sends,
  }
}

async function call(tool: { execute: (args: never, exec: never) => Promise<unknown> }, args: object): Promise<Record<string, unknown>> {
  return JSON.parse((await tool.execute(args as never, {} as never)) as string) as Record<string, unknown>
}

const empty = { 'p2p:a': caps(), 'onebot:main': caps() }

describe('a tool whose capability the channel never declared', () => {
  test('send_image names the image bit and the channel', async () => {
    const { image } = harness(empty)
    const result = await call(image, { url: 'https://example.test/a.png', channel: 'p2p:a', target: 'peer-a' })
    expect(result).toMatchObject({ ok: false, code: UNSUPPORTED_CAPABILITY, retryable: false })
    expect(result.reason).toContain('capabilities.image.out is false')
    expect(result.reason).toContain('p2p:a')
  })

  test('send_file names the file bit and the channel', async () => {
    const { file } = harness(empty)
    const result = await call(file, {
      url: 'https://example.test/a.txt',
      name: 'a.txt',
      channel: 'onebot:main',
      target: 'group:1',
    })
    expect(result).toMatchObject({ ok: false, code: UNSUPPORTED_CAPABILITY })
    expect(result.reason).toContain('capabilities.file.out is false')
    expect(result.reason).toContain('onebot:main')
  })

  test('send_voice names the voice bit and the channel', async () => {
    const { voice } = harness(empty)
    const result = await call(voice, { url: 'https://example.test/v.amr', channel: 'onebot:main', target: 'group:1' })
    expect(result).toMatchObject({ ok: false, code: UNSUPPORTED_CAPABILITY, retryable: false })
    expect(result.reason).toContain('capabilities.voice.out is false')
    expect(result.reason).toContain('onebot:main')
  })

  test('read_history names the history bit and the channel', async () => {
    const { history } = harness(empty)
    const result = await call(history, { channel: 'onebot:main', target: 'group:1', limit: 20 })
    expect(result).toMatchObject({ ok: false, code: UNSUPPORTED_CAPABILITY })
    expect(result.reason).toContain('capabilities.history.group and .private are both false')
    expect(result.reason).toContain('onebot:main')
  })

  test('a capability the adapter never declared is read as false, not as a promise', async () => {
    const partial = { 'p2p:a': { text: true, reply: true } as CapabilitySet }
    const { image } = harness(partial)
    const result = await call(image, { url: 'https://example.test/a.png', channel: 'p2p:a', target: 'peer-a' })
    expect(result).toMatchObject({ ok: false, code: UNSUPPORTED_CAPABILITY })
  })

  test('nothing is sent on a refused call', async () => {
    const gate = harness(empty)
    await call(gate.image, { url: 'https://example.test/a.png', channel: 'p2p:a', target: 'peer-a' })
    await call(gate.file, { url: 'https://example.test/a.txt', name: 'a.txt', channel: 'p2p:a', target: 'peer-a' })
    await call(gate.history, { channel: 'p2p:a', target: 'peer-a' })
    expect(gate.sends).toEqual([])
  })
})

describe('the gate is read at call time, on the channel the call names', () => {
  test('two channels answer differently in the same build', async () => {
    const { image } = harness(
      { 'p2p:a': caps(), 'onebot:main': caps({ image: { ...NO_MEDIA, out: true, fromUrl: true } }) },
      undefined,
      undefined,
      false,
    )
    const refused = await call(image, { url: 'https://example.test/a.png', channel: 'p2p:a', target: 'peer-a' })
    const declared = await call(image, { url: 'https://example.test/a.png', channel: 'onebot:main', target: 'group:1' })
    expect(refused.reason).toContain('capabilities.image.out is false')
    expect(declared.code).toBe(UNSUPPORTED_CAPABILITY)
    expect(declared.reason).toContain('has no image sender')
  })

  test('a transport that can send images only from a handle says which source is missing', async () => {
    const { image } = harness({ 'p2p:a': caps(), 'onebot:main': caps({ image: { ...NO_MEDIA, out: true } }) })
    const result = await call(image, { url: 'https://example.test/a.png', channel: 'onebot:main', target: 'group:1' })
    expect(result).toMatchObject({ ok: false, code: 'unsupported_capability' })
    expect(result.reason).toContain('capabilities.image.fromUrl is false')
  })

  test('without a channel the session source is used, exactly as send_text does', async () => {
    const { image, history } = harness(empty, { channel: 'p2p:a', replyTarget: 'peer-a' })
    const result = await call(image, { url: 'https://example.test/a.png' })
    expect(result).toMatchObject({ code: UNSUPPORTED_CAPABILITY })
    expect(result.reason).toContain('p2p:a')
    const read = await call(history, {})
    expect(read.reason).toContain('p2p:a')
  })
})

describe('a voice send the gate lets through', () => {
  test('the push carries one voice item from the url', async () => {
    const { voice, sends } = harness({
      'onebot:main': caps({ voice: { in: true, out: true, fromUrl: true, fromHandle: false } }),
    })
    const result = await call(voice, { url: 'https://example.test/v.amr', channel: 'onebot:main', target: 'group:1' })
    expect(result).toEqual({ ok: true, messageId: 'sent-1' })
    expect(sends[0]).toMatchObject({
      channel: 'onebot:main',
      target: 'group:1',
      media: [{ type: 'voice', url: 'https://example.test/v.amr', handle: null }],
    })
  })

  test('a handle names the instance that issued it and rides the push', async () => {
    const { voice, sends } = harness(
      { 'onebot:main': caps({ voice: { in: true, out: true, fromUrl: true, fromHandle: true } }) },
      { channel: 'onebot:main', replyTarget: 'group:1' },
    )
    const result = await call(voice, { handle: 'v-1', channel: 'onebot:main', target: 'group:1' })
    expect(result).toEqual({ ok: true, messageId: 'sent-1' })
    expect(sends[0]).toMatchObject({
      media: [{ type: 'voice', url: null, handle: 'v-1', owner: { kind: 'onebot', instance: 'onebot:main' } }],
    })
  })

  test('a voice call takes exactly one of url and handle', async () => {
    const { voice } = harness({ 'onebot:main': caps({ voice: { in: true, out: true, fromUrl: true, fromHandle: true } }) })
    const both = await call(voice, {
      url: 'https://example.test/v.amr',
      handle: 'v-1',
      channel: 'onebot:main',
      target: 'group:1',
    })
    expect(both).toMatchObject({ ok: false, code: 'unsupported_argument' })
    const neither = await call(voice, { channel: 'onebot:main', target: 'group:1' })
    expect(neither).toMatchObject({ ok: false, code: 'unsupported_argument' })
  })

  test('a handle is refused when the call is not in a channel turn', async () => {
    const { voice } = harness({ 'onebot:main': caps({ voice: { in: true, out: true, fromUrl: true, fromHandle: true } }) })
    const result = await call(voice, { handle: 'v-1', channel: 'onebot:main', target: 'group:1' })
    expect(result).toMatchObject({ ok: false, code: 'unsupported_argument' })
    expect(result.reason).toContain('not a channel turn')
  })

  test('a voice url is trimmed and stripped of credentials before the push', async () => {
    const { voice, sends } = harness({
      'onebot:main': caps({ voice: { in: true, out: true, fromUrl: true, fromHandle: true } }),
    })
    const result = await call(voice, {
      url: ` https://user:pass@example.test/v.amr `,
      channel: 'onebot:main',
      target: 'group:1',
    })
    expect(result).toEqual({ ok: true, messageId: 'sent-1' })
    expect(sends[0]).toMatchObject({ media: [{ type: 'voice', url: 'https://example.test/v.amr', handle: null }] })
  })

  test('a voice url of exactly the ceiling passes and one over is refused', async () => {
    const { voice } = harness({
      'onebot:main': caps({ voice: { in: true, out: true, fromUrl: true, fromHandle: true } }),
    })
    const base = 'https://example.test/'
    const atLimit = `${base}${'a'.repeat(2048 - base.length)}`
    const overLimit = `${base}${'a'.repeat(2049 - base.length)}`
    expect(atLimit).toHaveLength(2048)
    const ok = await call(voice, { url: atLimit, channel: 'onebot:main', target: 'group:1' })
    expect(ok).toMatchObject({ ok: true })
    const refused = await call(voice, { url: overLimit, channel: 'onebot:main', target: 'group:1' })
    expect(refused).toMatchObject({ ok: false, code: 'unsupported_argument' })
  })

  test('a handle cannot be sent back through another channel', async () => {
    const { voice } = harness(
      { 'onebot:main': caps({ voice: { in: true, out: true, fromUrl: true, fromHandle: true } }) },
      { channel: 'p2p:a', replyTarget: 'peer-a' },
    )
    const result = await call(voice, { handle: 'v-1', channel: 'onebot:main', target: 'group:1' })
    expect(result).toMatchObject({ ok: false, code: 'unsupported_argument' })
    expect(result.reason).toContain('p2p:a')
    expect(result.reason).toContain('onebot:main')
  })

  test('a transport that cannot take a handle says which source is missing', async () => {
    const { voice } = harness({ 'onebot:main': caps({ voice: { ...NO_MEDIA, out: true } }) })
    const result = await call(voice, { handle: 'v-1', channel: 'onebot:main', target: 'group:1' })
    expect(result).toMatchObject({ ok: false, code: UNSUPPORTED_CAPABILITY })
    expect(result.reason).toContain('capabilities.voice.fromHandle is false')
  })

  test('the gate itself enforces the web scheme, the ceiling and the handle token', async () => {
    const { gate } = harness({ 'onebot:main': caps({ voice: { in: true, out: true, fromUrl: true, fromHandle: true } }) })
    const nonWeb = await gate.sendVoice({ url: 'file:///etc/passwd', channel: 'onebot:main', target: 'group:1' }, undefined)
    expect(nonWeb).toMatchObject({ ok: false, code: 'unsupported_argument' })
    const long = await gate.sendVoice(
      { url: `https://example.test/${'a'.repeat(2100)}`, channel: 'onebot:main', target: 'group:1' },
      undefined,
    )
    expect(long).toMatchObject({ ok: false, code: 'unsupported_argument' })
    const spaced = await gate.sendVoice({ handle: 'has space', channel: 'onebot:main', target: 'group:1' }, undefined)
    expect(spaced).toMatchObject({ ok: false, code: 'unsupported_argument' })
  })

  test('a voice url longer than the ceiling is refused before the capability', async () => {
    const { voice } = harness(empty)
    const result = await call(voice, {
      url: `https://example.test/${'a'.repeat(2100)}`,
      channel: 'onebot:main',
      target: 'group:1',
    })
    expect(result).toMatchObject({ ok: false, code: 'unsupported_argument' })
    expect(result.reason).toContain('2048')
  })

  test('a handle argument that is not one printable token is refused before the capability', async () => {
    const { voice } = harness(empty)
    for (const handle of ['has space', 'has]bracket', 'has=equals', 'x'.repeat(300)]) {
      const result = await call(voice, { handle, channel: 'onebot:main', target: 'group:1' })
      expect(result).toMatchObject({ ok: false, code: 'unsupported_argument' })
    }
  })

  test('a transport that cannot take a url says which source is missing', async () => {
    const { voice } = harness({ 'onebot:main': caps({ voice: { ...NO_MEDIA, out: true } }) })
    const result = await call(voice, { url: 'https://example.test/v.amr', channel: 'onebot:main', target: 'group:1' })
    expect(result).toMatchObject({ ok: false, code: UNSUPPORTED_CAPABILITY })
    expect(result.reason).toContain('capabilities.voice.fromUrl is false')
  })
})

describe('an argument that cannot become a request', () => {
  test('a local path is not a url', async () => {
    const { image, file } = harness(empty)
    const path = await call(image, { url: '/tmp/a.png', channel: 'p2p:a', target: 'peer-a' })
    expect(path).toMatchObject({ ok: false, code: 'unsupported_argument' })
    expect(path.reason).toContain('local path')
    const relative = await call(file, { url: './a.txt', name: 'a.txt', channel: 'p2p:a', target: 'peer-a' })
    expect(relative).toMatchObject({ code: 'unsupported_argument' })
  })

  test('a limit that is not a whole number of at least one', async () => {
    const { history } = harness(empty)
    for (const limit of [0, -3, 1.5]) {
      const result = await call(history, { channel: 'p2p:a', target: 'peer-a', limit })
      expect(result).toMatchObject({ ok: false, code: 'unsupported_argument' })
    }
  })

  test('a channel this bot does not run, and a session with no source', async () => {
    const { image } = harness(empty)
    const unknown = await call(image, { url: 'https://example.test/a.png', channel: 'nope', target: 'x' })
    expect(unknown).toMatchObject({ ok: false, code: 'unknown_channel' })
    const orphan = await call(image, { url: 'https://example.test/a.png' })
    expect(orphan).toMatchObject({ ok: false, code: 'no_source' })
  })

})

describe('reading history asks the adapter, never the address', () => {
  const calls: { channel: string; input: HistoryInput }[] = []
  const reader = (channel: string, input: HistoryInput): Promise<HistoryResult> => {
    calls.push({ channel, input })
    return Promise.resolve({ ok: true, records: [] })
  }

  test('a transport with one segment open is asked for any address it accepts', async () => {
    calls.length = 0
    const groupOnly = harness(
      { 'onebot:main': caps({ history: { group: true, private: false } }) },
      undefined,
      reader,
    )

    const peer = await call(groupOnly.history, { channel: 'onebot:main', target: 'peer:9', limit: 5 })
    expect(peer).toEqual({ ok: true, records: [] })
    expect(calls).toEqual([{ channel: 'onebot:main', input: { target: 'peer:9', limit: 5 } }])
  })

  test('both segments closed refuses before the adapter is asked', async () => {
    calls.length = 0
    const closed = harness({ 'onebot:main': caps() }, undefined, reader)

    const refused = await call(closed.history, { channel: 'onebot:main', target: 'group:1', limit: 5 })
    expect(refused).toMatchObject({ ok: false, code: UNSUPPORTED_CAPABILITY })
    expect(refused.reason).toContain('capabilities.history.group and .private are both false')
    expect(calls).toEqual([])
  })

  test('the limit is bounded rather than truncated', async () => {
    calls.length = 0
    const ready = harness(
      { 'onebot:main': caps({ history: { group: true, private: true } }) },
      undefined,
      reader,
    )

    for (const limit of [0, 2.5, 201]) {
      const refused = await call(ready.history, { channel: 'onebot:main', target: 'group:1', limit })
      expect(refused).toMatchObject({ ok: false, code: 'unsupported_argument' })
    }
    expect(calls).toEqual([])

    await call(ready.history, { channel: 'onebot:main', target: 'group:1' })
    await call(ready.history, { channel: 'onebot:main', target: 'group:1', limit: 200, before: 's9' })
    expect(calls).toEqual([
      { channel: 'onebot:main', input: { target: 'group:1', limit: 50 } },
      { channel: 'onebot:main', input: { target: 'group:1', limit: 200, before: 's9' } },
    ])
  })

})

describe('a file argument is answered before the capability', () => {
  test('the schema requires a name before the gate is reached', async () => {
    const gate = harness({ 'onebot:main': caps({ file: { in: true, out: true, fromUrl: true, fromHandle: true } }) })
    await expect(
      gate.file.execute({ url: 'https://example.test/a.txt', channel: 'onebot:main', target: 'group:1' } as never, {} as never),
    ).rejects.toThrow(/name/)
    expect(gate.sends).toEqual([])
  })

  test('a missing name is refused on a channel that could send it', async () => {
    const gate = harness({ 'onebot:main': caps({ file: { in: true, out: true, fromUrl: true, fromHandle: true } }) })
    const result = await gate.gate.sendFile(
      { url: 'https://example.test/a.txt', name: '', channel: 'onebot:main', target: 'group:1' },
      undefined,
    )
    expect(result).toMatchObject({ ok: false, code: 'unsupported_argument' })
    expect((result as { reason: string }).reason).toContain('name')
    expect(gate.sends).toEqual([])
  })

  test('a missing name is still the first answer on a channel that cannot', async () => {
    const gate = harness(empty)
    const result = await gate.gate.sendFile(
      { url: 'https://example.test/a.txt', name: '', channel: 'p2p:a', target: 'peer-a' },
      undefined,
    )
    expect(result).toMatchObject({ ok: false, code: 'unsupported_argument' })
    expect((result as { reason: string }).reason).toContain('name')
    expect(gate.sends).toEqual([])
  })

  test('a file with a name is sent through the push router', async () => {
    const gate = harness({ 'onebot:main': caps({ file: { in: true, out: true, fromUrl: true, fromHandle: true } }) })
    const result = await call(gate.file, {
      url: 'https://example.test/a.txt',
      name: 'a.txt',
      channel: 'onebot:main',
      target: 'group:1',
    })

    expect(result).toEqual({ ok: true, messageId: 'sent-1' })
    expect(gate.sends).toHaveLength(1)
    expect(gate.sends[0]).toMatchObject({
      text: '',
      channel: 'onebot:main',
      target: 'group:1',
      media: [{ type: 'file', url: 'https://example.test/a.txt', handle: null, name: 'a.txt' }],
    })
  })

  test('a file handle names the instance that issued it and rides the push', async () => {
    const gate = harness(
      { 'onebot:main': caps({ file: { in: true, out: true, fromUrl: false, fromHandle: true } }) },
      { channel: 'onebot:main', replyTarget: 'group:1' },
    )
    const result = await call(gate.file, {
      handle: 'f-1',
      name: 'report.pdf',
      channel: 'onebot:main',
      target: 'group:1',
    })

    expect(result).toEqual({ ok: true, messageId: 'sent-1' })
    expect(gate.sends[0]).toMatchObject({
      media: [
        { type: 'file', url: null, handle: 'f-1', name: 'report.pdf', owner: { kind: 'onebot', instance: 'onebot:main' } },
      ],
    })
  })

  test('a file handle is refused outside its own channel turn', async () => {
    const caps_ = caps({ file: { in: true, out: true, fromUrl: false, fromHandle: true } })
    const noSource = harness({ 'onebot:main': caps_ })
    const missing = await noSource.gate.sendFile(
      { handle: 'f-1', name: 'a.txt', channel: 'onebot:main', target: 'group:1' },
      undefined,
    )
    expect(missing).toMatchObject({ ok: false, code: 'unsupported_argument' })

    const otherSource = harness({ 'onebot:main': caps_ }, { channel: 'p2p:a', replyTarget: 'peer-a' })
    const crossed = await otherSource.gate.sendFile(
      { handle: 'f-1', name: 'a.txt', channel: 'onebot:main', target: 'group:1' },
      undefined,
    )
    expect(crossed).toMatchObject({ ok: false, code: 'unsupported_argument' })
    expect((crossed as { reason: string }).reason).toContain('p2p:a')
  })

  test('a file call takes exactly one of url and handle', async () => {
    const gate = harness({ 'onebot:main': caps({ file: { in: true, out: true, fromUrl: true, fromHandle: true } }) })
    const both = await gate.gate.sendFile(
      {
        url: 'https://example.test/a.txt',
        handle: 'f-1',
        name: 'a.txt',
        channel: 'onebot:main',
        target: 'group:1',
      },
      undefined,
    )
    expect(both).toMatchObject({ ok: false, code: 'unsupported_argument' })
    const neither = await gate.gate.sendFile(
      { name: 'a.txt', channel: 'onebot:main', target: 'group:1' },
      undefined,
    )
    expect(neither).toMatchObject({ ok: false, code: 'unsupported_argument' })
  })

  test('a file name that is empty, too long or carries controls is refused', async () => {
    const gate = harness({ 'onebot:main': caps({ file: { in: true, out: true, fromUrl: true, fromHandle: true } }) })
    for (const name of ['   ', 'x'.repeat(129), 'a\nb']) {
      const result = await gate.gate.sendFile(
        { url: 'https://example.test/a.txt', name, channel: 'onebot:main', target: 'group:1' },
        undefined,
      )
      expect(result).toMatchObject({ ok: false, code: 'unsupported_argument' })
    }
  })

  test('a file url over the ceiling is refused', async () => {
    const gate = harness({ 'onebot:main': caps({ file: { in: true, out: true, fromUrl: true, fromHandle: true } }) })
    const result = await gate.gate.sendFile(
      {
        url: `https://example.test/${'a'.repeat(2100)}`,
        name: 'a.txt',
        channel: 'onebot:main',
        target: 'group:1',
      },
      undefined,
    )
    expect(result).toMatchObject({ ok: false, code: 'unsupported_argument' })
  })

  test('a channel without fileFromUrl refuses a file before it is sent', async () => {
    const gate = harness({ 'onebot:main': caps({ file: { in: true, out: true, fromUrl: false, fromHandle: false } }) })
    const result = await call(gate.file, {
      url: 'https://example.test/a.txt',
      name: 'a.txt',
      channel: 'onebot:main',
      target: 'group:1',
    })

    expect(result).toMatchObject({ ok: false, code: UNSUPPORTED_CAPABILITY })
    expect(result.reason).toContain('capabilities.file.fromUrl')
    expect(gate.sends).toEqual([])
  })
})
