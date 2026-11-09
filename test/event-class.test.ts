import { afterEach, describe, expect, test } from 'vitest'
import { createServer, request as httpRequest } from 'node:http'
import type { AddressInfo } from 'node:net'
import { Context } from '@deepseek-ai/cordis'
import entry from 'dsbot-channel'
import { registryPlugin } from '@meta/registry-plugin.js'
import { staticCredentials } from '@dsbot-channel/p2p/p2p-secrets.js'
import { sendToPeer } from '@dsbot-channel/p2p/p2p-send.js'
import { mapOneBotEvent } from '@dsbot-channel/onebot/adapter.js'
import type { OneBotAdapterConfig, OneBotEvent } from '@dsbot-channel/onebot/adapter.js'
import type { PipelineEvent } from '@dsbot-channel/core/pipeline.js'
import { boundPort } from './ports.js'
import { waitFor } from './wait.js'

const REF = 'event-class-ref'
const TOKEN = 'event-class-token'
const credentials = staticCredentials({ [REF]: TOKEN })

const disposers: (() => unknown)[] = []

afterEach(async () => {
  while (disposers.length > 0) await disposers.pop()?.()
})

interface Mounted {
  prompted: string[]
  seen: PipelineEvent[]
}

async function services(ctx: Context, mounted: Mounted): Promise<void> {
  await ctx.plugin({
    name: 'probe-services',
    apply(scope: Context) {
      scope.provide('credentials')
      scope.set('credentials', credentials)
      scope.provide('tools')
      scope.set('tools', { register: () => () => undefined })
      scope.provide('sessionController')
      scope.set('sessionController', {
        create: () => Promise.resolve({ sessionId: 'session-1' }),
        prompt: (request: { content: readonly { text?: string }[] }) => {
          mounted.prompted.push(request.content.map((part) => part.text ?? '').join(''))
          return Promise.resolve({ accepted: true })
        },
      })
      scope.provide('dsbot-channel/judge')
      scope.set('dsbot-channel/judge', {
        judge: (event: PipelineEvent) => {
          mounted.seen.push(event)
          return Promise.resolve({ score: 1 })
        },
      })
    },
  })
  await ctx.plugin(registryPlugin)
}

const pipeline = {
  global: [
    { id: 'named-unknown', type: 'when', test: { event: 'message.unknown' }, outcome: 'allow' },
    { id: 'j', type: 'judge' },
  ],
}

async function mountP2P(): Promise<{ port: number } & Mounted> {
  const mounted: Mounted = { prompted: [], seen: [] }
  const ctx = new Context()
  await services(ctx, mounted)
  const fork = await ctx.plugin(entry, {
    pipeline,
    adapters: [
      {
        channel: 'p2p:a',
        botName: 'bot-a',
        transport: { peers: [{ instance: 'inst-a', secret: REF }], listen: { host: '127.0.0.1', port: 0 } },
      },
    ],
  })
  disposers.push(() => fork.dispose())
  return { ...mounted, port: boundPort(ctx, 'p2p:a') }
}

function postMessage(port: number, body: unknown): Promise<number> {
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      {
        host: '127.0.0.1',
        port,
        path: '/onebot/event',
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${TOKEN}` },
      },
      (response) => {
        response.resume()
        response.on('end', () => resolve(response.statusCode ?? 0))
      },
    )
    req.on('error', reject)
    req.end(JSON.stringify(body))
  })
}

async function mountOneBot(turn: string[] = []): Promise<{ port: number } & Mounted> {
  const mounted: Mounted = { prompted: [], seen: [] }
  const ctx = new Context()
  const api = createServer((request, response) => {
    request.resume()
    response.writeHead(200, { 'content-type': 'application/json' })
    response.end(JSON.stringify({ status: 'ok', retcode: 0, data: { message_id: 77 } }))
  })
  await new Promise<void>((resolve) => api.listen(0, '127.0.0.1', resolve))
  disposers.push(() => new Promise<void>((resolve) => api.close(() => resolve())))
  const apiPort = (api.address() as AddressInfo).port
  await services(ctx, mounted)
  const fork = await ctx.plugin(entry, {
    pipeline,
    adapters: [
      {
        kind: 'onebot',
        channel: 'onebot:a',
        botName: 'bot-a',
        events: { turn },
        transport: {
          selfId: '10001',
          listen: { host: '127.0.0.1', port: 0 },
          api: { url: `http://127.0.0.1:${apiPort}` },
          accessToken: REF,
          bots: [],
        },
      },
    ],
  })
  disposers.push(() => fork.dispose())
  return { ...mounted, port: boundPort(ctx, 'onebot:a') }
}

const oneBotConfig: OneBotAdapterConfig = {
  channel: 'onebot:a',
  botName: 'bot-a',
  protocol: 'http',
  sendTimeoutMs: 5_000,
  bots: [],
}

const oneBotMessage = {
  post_type: 'message',
  message_type: 'group',
  self_id: 10001,
  message_id: 31,
  user_id: 20002,
  group_id: 12345,
  time: 1_700_000_000,
  sender: { nickname: 'peer' },
  message: [{ type: 'text', data: { text: 'hello' } }],
}

describe('a message without an event descriptor', () => {
  test('a p2p message carries no event class and never matches a rule naming one', async () => {
    const mounted = await mountP2P()
    const sent = await sendToPeer({
      peer: { instance: 'inst-a', secret: REF, url: `http://127.0.0.1:${mounted.port}` },
      credentials,
      to: 'bot-a',
      body: 'hello',
      eventId: 'evt-p2p-1',
      sender: 'bot-b',
      instance: 'inst-a',
    })
    expect(sent).toMatchObject({ ok: true })
    await waitFor(() => mounted.seen.length === 1, 'the p2p turn to reach the judge')

    expect(mounted.seen[0]?.event).toBeUndefined()
    expect(mounted.seen[0]?.kind).toBe('p2p')
    expect(mounted.prompted).toHaveLength(0)
  })

  test('a onebot message carries no event class and never matches a rule naming one', async () => {
    const mounted = await mountOneBot()
    expect(await postMessage(mounted.port, oneBotMessage)).toBe(204)
    await waitFor(() => mounted.seen.length === 1, 'the onebot turn to reach the judge')

    expect(mounted.seen[0]?.event).toBeUndefined()
    expect(mounted.seen[0]?.kind).toBe('onebot')
    expect(mounted.prompted).toHaveLength(0)
  })

  test('the onebot mapping leaves the field out rather than naming a placeholder', () => {
    const mapped = mapOneBotEvent(oneBotMessage as OneBotEvent, oneBotConfig, () => undefined)
    expect(mapped?.event).toBeUndefined()
  })
})

describe('an event that does carry a descriptor', () => {
  test('keeps its class, so a rule naming that class still matches', async () => {
    const mounted = await mountOneBot(['notice.group_recall'])
    expect(
      await postMessage(mounted.port, {
        post_type: 'notice',
        notice_type: 'group_recall',
        self_id: 10001,
        group_id: 12345,
        user_id: 20002,
        operator_id: 10001,
        message_id: 30003,
        time: 1_700_000_000,
      }),
    ).toBe(204)
    await waitFor(() => mounted.seen.length === 1, 'the notice to reach the judge')

    expect(mounted.seen[0]?.event).toBe('notice.group_recall')
    expect(mounted.seen[0]?.kind).toBe('onebot')
  })
})
