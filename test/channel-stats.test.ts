import { describe, expect, test } from 'vitest'
import { ChannelStats, countersOf } from '@dsbot-channel/core/channel-stats.js'

function stats(start = 1_000): { stats: ChannelStats; clock: (value: number) => void } {
  let now = start
  return {
    stats: new ChannelStats(() => now),
    clock: (value: number) => {
      now = value
    },
  }
}

describe('the health a channel keeps', () => {
  test('counts an empty turn', () => {
    const { stats: channel } = stats()
    channel.emptyTurn()

    expect(channel.snapshot().health.emptyTurns).toBe(1)
  })

  test('counts outbound failures by the code it was given', () => {
    const { stats: channel } = stats()
    channel.sendFailed('timeout')
    channel.sendFailed('timeout')
    channel.sendFailed('forbidden')

    expect(channel.snapshot().health.sendFailures).toEqual({ timeout: 2, forbidden: 1 })
  })
})

describe('a channel reports its own state', () => {
  test('it starts as starting and knows nothing yet', () => {
    expect(stats().stats.snapshot()).toEqual({
      state: 'starting',
      boundPort: null,
      lastAuthenticatedAt: null,
      lastSkewMs: null,
      lastFailure: null,
      inFlight: 0,
      underruns: 0,
      unknownPaths: 0,
      authFailures: 0,
      unknownInstance: 0,
      protocolMismatches: 0,
      staleSentAt: {},
      lastProtocolMismatchAt: null,
      health: { emptyTurns: 0, sendFailures: {} },
      events: {},
      sampledAt: 1_000,
    })
  })

  test('listening records the bound port, which is the one the OS gave', () => {
    const { stats: channel } = stats()
    channel.listening(18_101)
    expect(channel.snapshot()).toMatchObject({ state: 'listening', boundPort: 18_101 })
  })

  test('a failed start keeps the reason and drops the port', () => {
    const { stats: channel, clock } = stats()
    channel.listening(18_101)
    clock(2_000)
    channel.failed('EADDRINUSE')
    expect(channel.snapshot()).toMatchObject({
      state: 'failed',
      boundPort: null,
      lastFailure: { at: 2_000, reason: 'EADDRINUSE' },
    })
  })

  test('closing clears the port but keeps what was already learned', () => {
    const { stats: channel } = stats()
    channel.listening(18_101)
    channel.authenticated()
    channel.closed()
    expect(channel.snapshot()).toMatchObject({
      state: 'closed',
      boundPort: null,
      lastAuthenticatedAt: 1_000,
    })
  })
})

describe('authentication is timestamped, refusals are remembered', () => {
  test('a successful verification records when it happened', () => {
    const { stats: channel, clock } = stats()
    clock(5_000)
    channel.authenticated()
    expect(channel.snapshot().lastAuthenticatedAt).toBe(5_000)
  })

  test('a refusal never moves the authentication time', () => {
    const { stats: channel, clock } = stats()
    clock(5_000)
    channel.authenticated()
    clock(6_000)
    channel.rejected('bad signature')
    const snapshot = channel.snapshot()
    expect(snapshot.lastAuthenticatedAt).toBe(5_000)
    expect(snapshot.lastFailure).toEqual({ at: 6_000, reason: 'bad signature' })
  })

  test('the newest refusal wins', () => {
    const { stats: channel, clock } = stats()
    clock(1_000)
    channel.rejected('bad signature')
    clock(2_000)
    channel.rejected('stale_sent_at')
    expect(channel.snapshot().lastFailure).toEqual({ at: 2_000, reason: 'stale_sent_at' })
  })
})

describe('deliveries in flight are counted, and an unbalanced end is loud', () => {
  test('two deliveries in flight are reported as two', () => {
    const { stats: channel } = stats()
    channel.beginDelivery()
    channel.beginDelivery()
    expect(channel.snapshot().inFlight).toBe(2)
    channel.endDelivery()
    expect(channel.snapshot().inFlight).toBe(1)
  })

  test('a balanced pair leaves nothing behind', () => {
    const { stats: channel } = stats()
    channel.beginDelivery()
    channel.endDelivery()
    expect(channel.snapshot()).toMatchObject({ inFlight: 0, underruns: 0 })
  })

  test('ending a delivery that never began is counted instead of hidden', () => {
    const { stats: channel } = stats()
    channel.endDelivery()
    expect(channel.snapshot()).toMatchObject({ inFlight: 0, underruns: 1 })
  })
})

describe('a request for a path we do not serve is counted, not called a failure', () => {
  test('an unknown path leaves the failure field alone', () => {
    const { stats: channel } = stats()
    channel.unknownPath()
    channel.unknownPath()
    expect(channel.snapshot()).toMatchObject({ unknownPaths: 2, lastFailure: null })
  })
})

describe('a snapshot is a copy', () => {
  test('changing the snapshot does not change the channel', () => {
    const { stats: channel } = stats()
    channel.failed('EADDRINUSE')
    const snapshot = channel.snapshot()
    snapshot.lastFailure!.reason = 'tampered'
    snapshot.state = 'listening'
    expect(channel.snapshot()).toMatchObject({ state: 'failed', lastFailure: { reason: 'EADDRINUSE' } })
  })
})

describe('the events a transport reads', () => {
  test('counts each class apart and leaves messages out', () => {
    const { stats: channel } = stats()
    channel.event('notice.group_recall')
    channel.event('notice.group_recall')
    channel.event('meta.heartbeat')
    expect(countersOf(channel.snapshot()).events).toEqual({ 'notice.group_recall': 2, 'meta.heartbeat': 1 })
  })
})

describe('an instance the roster does not name', () => {
  test('is counted every time and remembered once', () => {
    const { stats: channel } = stats()
    expect(channel.unknownInstance('ghost')).toBe(true)
    expect(channel.unknownInstance('ghost')).toBe(false)
    expect(channel.unknownInstance('other')).toBe(true)
    expect(channel.snapshot()).toMatchObject({ unknownInstance: 3, authFailures: 0 })
  })
})

describe('the warn memory a hostile roster fills', () => {
  test('keeps at most 256 names and forgets the oldest', () => {
    const { stats: channel } = stats()
    for (let index = 0; index < 257; index += 1) expect(channel.unknownInstance(`ghost-${index}`)).toBe(true)
    expect(channel.unknownInstance('ghost-0')).toBe(true)
    expect(channel.unknownInstance('ghost-256')).toBe(false)
    expect(channel.snapshot().unknownInstance).toBe(259)
  })
})
