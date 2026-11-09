import { afterEach, describe, expect, test } from 'vitest'
import { registryPlugin } from '@meta/registry-plugin.js'
import { boundPort } from './ports.js'
import { createServer, request as httpRequest } from 'node:http'
import type { AddressInfo } from 'node:net'
import { Context } from '@deepseek-ai/cordis'
import entry from 'dsbot-channel'
import { staticCredentials } from '@dsbot-channel/p2p/p2p-secrets.js'

const REF = '{{SECRET_onebot_e2e}}'
const TOKEN = 'e2e-token'
const credentials = staticCredentials({ [REF]: TOKEN })

function post(port: number, body: unknown): Promise<number> {
  return new Promise((resolve, reject) => {
    const payload = JSON.stringify(body)
    const req = httpRequest(
      { host: '127.0.0.1', port, path: '/onebot/event', method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${TOKEN}` } },
      (response) => {
        response.resume()
        response.on('end', () => resolve(response.statusCode ?? 0))
      },
    )
    req.on('error', reject)
    req.end(payload)
  })
}

const disposers: (() => unknown)[] = []
afterEach(async () => {
  while (disposers.length > 0) await disposers.pop()?.()
})

interface ToolLike {
  name: string
  execute: (args: unknown, exec: unknown) => Promise<unknown>
}

interface Mounted {
  ctx: Context
  port: number
  apiPort: number
  prompted: string[]
  sessions: string[]
  calls: { action: string; body: Record<string, unknown> }[]
  tools: ToolLike[]
  hooks: { onPrompt?: (sessionId: string) => Promise<void> | void }
}

async function mount(
  policy: Record<string, unknown> = {},
  bots: string[] = [],
  extraTransport: Record<string, unknown> = {},
): Promise<Mounted> {
  const tools: ToolLike[] = []
  const prompted: string[] = []
  const sessions: string[] = []
  const calls: { action: string; body: Record<string, unknown> }[] = []
  const hooks: Mounted['hooks'] = {}
  const ctx = new Context()
  const api = createServer((request, response) => {
    let raw = ''
    request.on('data', (chunk: string) => {
      raw += chunk
    })
    request.on('end', () => {
      calls.push({ action: (request.url ?? '').replace(/^\//, ''), body: JSON.parse(raw) as Record<string, unknown> })
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ status: 'ok', retcode: 0, data: { message_id: 77 } }))
    })
  })
  await new Promise<void>((resolve) => api.listen(0, '127.0.0.1', resolve))
  disposers.push(() => new Promise<void>((resolve) => api.close(() => resolve())))
  const apiPort = (api.address() as AddressInfo).port

  await ctx.plugin({
    name: 'probe-services',
    apply(scope: Context) {
      scope.provide('credentials')
      scope.set('credentials', credentials)
      scope.provide('tools')
      scope.set('tools', {
        register: (tool: ToolLike) => {
          tools.push(tool)
          return () => undefined
        },
      })
      scope.provide('sessionController')
      scope.set('sessionController', {
        create: () => Promise.resolve({ sessionId: 'session-1' }),
        prompt: async (request: { sessionId: string; content: readonly { text?: string }[] }) => {
          prompted.push(request.content.map((part) => part.text ?? '').join(''))
          sessions.push(request.sessionId)
          if (hooks.onPrompt !== undefined) await hooks.onPrompt(request.sessionId)
          const emit = (event: unknown): void => {
            ctx.emit('session/event', { id: request.sessionId } as never, event as never)
          }
          emit({ type: 'turn/start' })
          emit({ type: 'assistant/message', data: { message: { content: [{ type: 'text', text: 'onebot 回复' }] } } })
          emit({ type: 'turn/end' })
          return { accepted: true }
        },
      })
    },
  })
  await ctx.plugin(registryPlugin)
  const fork = await ctx.plugin(entry, {
    adapters: [
      {
        kind: 'onebot',
        channel: 'onebot:a',
        botName: 'bot-a',
        policy,
        transport: {
          selfId: '10001',
          listen: { host: '127.0.0.1', port: 0 },
          api: { url: `http://127.0.0.1:${apiPort}` },
          accessToken: REF,
          bots,
          ...extraTransport,
        },
      },
    ],
  })
  disposers.push(() => fork.dispose())
  return { ctx, port: boundPort(ctx, 'onebot:a'), apiPort, prompted, sessions, calls, tools, hooks }
}

const event = (overrides: Record<string, unknown> = {}) => ({
  post_type: 'message',
  message_type: 'group',
  self_id: 10001,
  message_id: 31,
  user_id: 20002,
  group_id: 12345,
  time: 1_700_000_000,
  sender: { nickname: '阿明' },
  message: [{ type: 'at', data: { qq: '10001' } }, { type: 'text', data: { text: ' 帮我看看' } }],
  ...overrides,
})

/** Lets the pending callbacks run when a case asserts that nothing happened. */
function drain(): Promise<void> {
  return new Promise<void>((resolve) => setImmediate(() => setImmediate(resolve)))
}

async function waitFor(check: () => boolean, timeoutMs = 3000): Promise<void> {
  const started = Date.now()
  while (!check()) {
    if (Date.now() - started > timeoutMs) throw new Error('timed out waiting for the onebot round trip')
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

describe('an onebot group message through the mounted plugin', () => {
  test('runs a turn and answers through send_group_msg', async () => {
    const mounted = await mount()
    expect(await post(mounted.port, event())).toBe(204)
    await waitFor(() => mounted.calls.length > 0)

    expect(mounted.prompted).toHaveLength(1)
    expect(mounted.prompted[0]).toContain('[onebot:onebot:a · group:12345 · 阿明 (20002, person)]')
    expect(mounted.prompted[0]).toContain('帮我看看')
    expect(mounted.calls[0]).toMatchObject({ action: 'send_group_msg', body: { group_id: '12345', message: 'onebot 回复' } })
  })

  test('an image-only message carries its address into the turn', async () => {
    const mounted = await mount()
    expect(
      await post(
        mounted.port,
        event({ message: [{ type: 'image', data: { url: 'https://example.test/a.png', file: 'ab12.image' } }] }),
      ),
    ).toBe(204)
    await waitFor(() => mounted.prompted.length === 1)

    expect(mounted.prompted[0]).toContain('[image url=https://example.test/a.png handle=ab12.image]')
  })

  test('requireMention refuses a group message that names nobody', async () => {
    const mounted = await mount({ requireMention: true })
    expect(await post(mounted.port, event({ message_id: 32, message: [{ type: 'text', data: { text: '随便聊聊' } }] }))).toBe(204)
    await drain()

    expect(mounted.prompted).toHaveLength(0)
    expect(mounted.calls).toHaveLength(0)
  })

  test('the raw payload never reaches the turn', async () => {
    const mounted = await mount()
    expect(
      await post(
        mounted.port,
        event({
          message_id: 34,
          raw_message: '[CQ:at,qq=10001] 看图[CQ:image,file=ab12.image]',
          message: [
            { type: 'at', data: { qq: '10001' } },
            { type: 'text', data: { text: ' 看图' } },
            { type: 'image', data: { file: 'ab12.image' } },
          ],
        }),
      ),
    ).toBe(204)
    await waitFor(() => mounted.prompted.length > 0)

    expect(mounted.prompted[0]).toContain('看图')
    expect(mounted.prompted[0]).not.toContain('[CQ:')
  })

  test('a private message answers through send_private_msg', async () => {
    const mounted = await mount()
    expect(
      await post(
        mounted.port,
        event({ message_id: 33, message_type: 'private', group_id: undefined, message: [{ type: 'text', data: { text: '在吗' } }] }),
      ),
    ).toBe(204)
    await waitFor(() => mounted.calls.length > 0)

    expect(mounted.prompted).toHaveLength(1)
    expect(mounted.calls[0]).toMatchObject({ action: 'send_private_msg', body: { user_id: '20002', message: 'onebot 回复' } })
  })
})

describe('the reply ceiling in a group', () => {
  test('a bot that answers twice in a row is stopped, and a person speaking frees it', async () => {
    const mounted = await mount({ relayLimit: 1 }, ['20002'])
    const turns = mounted.ctx.get('dsbot-channel.turns') as {
      snapshot(): { recent: { eventKey: string; outcome: string }[] }
    }

    expect(await post(mounted.port, event({ message_id: 41 }))).toBe(204)
    await waitFor(() => turns.snapshot().recent.some((one) => one.outcome === 'replied'))

    expect(await post(mounted.port, event({ message_id: 42 }))).toBe(204)
    await waitFor(() => turns.snapshot().recent.some((one) => one.outcome === 'rejected'))
    expect(mounted.prompted).toHaveLength(1)

    expect(await post(mounted.port, event({ message_id: 43, user_id: 40004 }))).toBe(204)
    await waitFor(() => mounted.prompted.length === 2)
  })
})

describe('an address that carries its own destination', () => {
  test('a group address and a private address each take their own api action', async () => {
    const mounted = await mount()
    const tool = mounted.tools.find((one) => one.name === 'send_text')
    expect(tool).toBeDefined()

    const group = JSON.parse((await tool!.execute({ text: 'to the group', channel: 'onebot:a', target: 'group:30003' }, {})) as string)
    expect(group).toMatchObject({ ok: true, target: 'group:30003' })
    expect(mounted.calls[0]).toMatchObject({ action: 'send_group_msg', body: { group_id: '30003', message: 'to the group' } })

    const priv = JSON.parse((await tool!.execute({ text: 'to one member', channel: 'onebot:a', target: 'peer:20002' }, {})) as string)
    expect(priv).toMatchObject({ ok: true, target: 'peer:20002' })
    expect(mounted.calls[1]).toMatchObject({ action: 'send_private_msg', body: { user_id: '20002', message: 'to one member' } })
  })
})

describe('an OneBot link that carries no media or history yet', () => {
  test('each of the three tools answers with the capability the channel lacks', async () => {
    const mounted = await mount()
    const call = async (name: string, args: Record<string, unknown>): Promise<Record<string, unknown>> => {
      const tool = mounted.tools.find((one) => one.name === name)
      expect(tool).toBeDefined()
      return JSON.parse(String(await tool?.execute(args, {}))) as Record<string, unknown>
    }

    const image = await call('send_image', { url: 'https://example.test/a.png', channel: 'onebot:a', target: 'group:30003', caption: 'look' })
    const file = await call('send_file', { url: 'https://example.test/a.txt', name: 'a.txt', channel: 'onebot:a', target: 'group:30003' })
    const history = await call('read_history', { channel: 'onebot:a', target: 'group:30003', limit: 10 })

    expect(image).toMatchObject({ ok: true, messageId: '77' })
    expect(mounted.calls[0]).toMatchObject({
      action: 'send_group_msg',
      body: {
        message: [
          { type: 'text', data: { text: 'look' } },
          { type: 'image', data: { file: 'https://example.test/a.png' } },
        ],
      },
    })
    expect(file).toMatchObject({ ok: false, code: 'unsupported_capability' })
    expect(file.reason).toContain('capabilities.file.fromUrl')
    expect(file.reason).toContain('onebot:a')
    expect(history).toMatchObject({ ok: false, code: 'unsupported_capability' })
    expect(history.reason).toContain('capabilities.history')
    expect(history.reason).toContain('onebot:a')
    expect(mounted.calls).toHaveLength(1)
  })

  test('send_voice sends a handle this instance received as a record segment', async () => {
    const mounted = await mount()
    const tool = mounted.tools.find((one) => one.name === 'send_voice')
    if (tool === undefined) throw new Error('send_voice is not registered')
    let answer: Record<string, unknown> | undefined
    mounted.hooks.onPrompt = async (sessionId) => {
      if (answer !== undefined) return
      answer = JSON.parse(
        (await tool.execute(
          { handle: 'ab12.amr', channel: 'onebot:a', target: 'group:30003' },
          { agent: { id: sessionId } },
        )) as string,
      ) as Record<string, unknown>
    }
    expect(
      await post(mounted.port, event({ message: [{ type: 'record', data: { file: 'ab12.amr' } }] })),
    ).toBe(204)
    await waitFor(() => answer !== undefined)

    expect(answer).toEqual({ ok: true, messageId: '77' })
    expect(mounted.calls[0]).toMatchObject({
      action: 'send_group_msg',
      body: { group_id: '30003', message: [{ type: 'record', data: { file: 'ab12.amr' } }] },
    })

    const late = JSON.parse(
      (await tool.execute(
        { handle: 'ab12.amr', channel: 'onebot:a', target: 'group:30003' },
        { agent: { id: mounted.sessions[0] } },
      )) as string,
    ) as Record<string, unknown>
    expect(late).toMatchObject({ ok: false, code: 'unsupported_argument' })
  })

  test('send_voice sends a record segment', async () => {
    const mounted = await mount()
    const tool = mounted.tools.find((one) => one.name === 'send_voice')
    if (tool === undefined) throw new Error('send_voice is not registered')

    const answer = JSON.parse(
      (await tool.execute(
        { url: 'https://example.test/v.amr', channel: 'onebot:a', target: 'group:30003' },
        {},
      )) as string,
    ) as Record<string, unknown>

    expect(answer).toEqual({ ok: true, messageId: '77' })
    expect(mounted.calls).toHaveLength(1)
    expect(mounted.calls[0]).toMatchObject({
      action: 'send_group_msg',
      body: { group_id: '30003', message: [{ type: 'record', data: { file: 'https://example.test/v.amr' } }] },
    })
  })

  test('send_file sends a handle this instance received', async () => {
    const mounted = await mount()
    const tool = mounted.tools.find((one) => one.name === 'send_file')
    if (tool === undefined) throw new Error('send_file is not registered')
    let answer: Record<string, unknown> | undefined
    mounted.hooks.onPrompt = async (sessionId) => {
      if (answer !== undefined) return
      answer = JSON.parse(
        (await tool.execute(
          { handle: 'f-9', name: 'report.pdf', channel: 'onebot:a', target: 'group:30003' },
          { agent: { id: sessionId } },
        )) as string,
      ) as Record<string, unknown>
    }
    expect(
      await post(mounted.port, event({ message: [{ type: 'file', data: { file: 'f-9', name: 'report.pdf' } }] })),
    ).toBe(204)
    await waitFor(() => answer !== undefined)

    expect(answer).toEqual({ ok: true, messageId: '77' })
    expect(mounted.calls[0]).toMatchObject({
      action: 'upload_group_file',
      body: { group_id: '30003', file: 'f-9', name: 'report.pdf' },
    })

    const late = JSON.parse(
      (await tool.execute(
        { handle: 'f-9', name: 'report.pdf', channel: 'onebot:a', target: 'group:30003' },
        { agent: { id: mounted.sessions[0] } },
      )) as string,
    ) as Record<string, unknown>
    expect(late).toMatchObject({ ok: false, code: 'unsupported_argument' })
  })

  test('send_file reaches the upload action when the profile opened it', async () => {
    const mounted = await mount({}, [], { fileFromUrl: true })
    const tool = mounted.tools.find((one) => one.name === 'send_file')
    if (tool === undefined) throw new Error('send_file is not registered')

    const answer = JSON.parse(
      (await tool.execute(
        { url: 'https://example.test/a.txt', name: 'a.txt', channel: 'onebot:a', target: 'group:30003' },
        {},
      )) as string,
    ) as Record<string, unknown>

    expect(answer).toEqual({ ok: true, messageId: '77' })
    expect(mounted.calls).toHaveLength(1)
    expect(mounted.calls[0]!.action).toBe('upload_group_file')
    expect(mounted.calls[0]!.body).toEqual({ group_id: '30003', file: 'https://example.test/a.txt', name: 'a.txt' })
  })
})

describe('a group message from an account in bots', () => {
  const plain = (messageId: number) => event({ message_id: messageId, message: [{ type: 'text', data: { text: 'hello' } }] })

  test('is refused as bot-speaker by default', async () => {
    const mounted = await mount({}, ['20002'])
    expect(await post(mounted.port, plain(41))).toBe(204)
    await drain()
    expect(mounted.prompted).toHaveLength(0)
  })

  test('is answered when the profile says groupBots answer', async () => {
    const mounted = await mount({ groupBots: 'answer' }, ['20002'])
    expect(await post(mounted.port, plain(42))).toBe(204)
    await waitFor(() => mounted.prompted.length === 1)
  })
})
