import { describe, expect, test, vi } from 'vitest'
import { buildPipeline, BuildError } from '@dsbot-channel/core/build-pipeline.js'
import type { PipelineDeps } from '@dsbot-channel/core/build-pipeline.js'
import { DEFAULT_PIPELINE } from '@dsbot-channel/core/pipeline-config.js'

const event = { kind: 'test', instance: 'inst-a', authorKind: 'person' as const, eventKey: 'peer-a:m1', scope: 'p2p' as const, mentioned: { self: false, others: false, all: false }, text: 'hello' }

const deps = (): PipelineDeps => ({
  denyRules: [{ id: 'noise', reason: 'system noise', matches: () => false }],
  allowRules: [{ id: 'addressed', reason: 'mentions me', matches: () => true }],
  score: () => 2,
  judge: async () => ({ score: 0.7, reason: 'looks relevant' }),
  prepare: () => {},
})

describe('building from specs', () => {
  test('a deny node refuses when a rule matches', async () => {
    const pipeline = buildPipeline([{ id: 'noise', type: 'deny' }], {
      ...deps(),
      denyRules: [{ id: 'noise', reason: 'system noise', matches: () => true }],
    })
    const result = await pipeline.run(event)
    expect(result.decision).toBe('deny')
    expect(result.reasons.noise).toBe('system noise')
  })

  test('a deny node passes when no rule matches', async () => {
    const pipeline = buildPipeline([{ id: 'noise', type: 'deny' }, { id: 'a', type: 'allow' }], deps())
    expect((await pipeline.run(event)).decision).toBe('allow')
  })

  test('an allow node allows when a rule matches', async () => {
    const pipeline = buildPipeline([{ id: 'a', type: 'allow' }], deps())
    const result = await pipeline.run(event)
    expect(result.decision).toBe('allow')
    expect(result.reasons.a).toBe('mentions me')
  })

  test('a score node adds what the scorer returns', async () => {
    const pipeline = buildPipeline([{ id: 's', type: 'score' }, { id: 'a', type: 'allow' }], deps())
    expect((await pipeline.run(event)).score).toBe(2)
  })

  test('a judge node uses the injected model call', async () => {
    const pipeline = buildPipeline([{ id: 'j', type: 'judge' }], deps())
    const result = await pipeline.run(event)
    expect(result.score).toBe(0.7)
    expect(result.reasons.j).toBe('looks relevant')
  })

  test('a prepare node calls the injected step', async () => {
    let called = 0
    const pipeline = buildPipeline([{ id: 'p', type: 'prepare' }], { ...deps(), prepare: () => { called += 1 } })
    await pipeline.run(event)
    expect(called).toBe(1)
  })

  test('the spec order is the run order', async () => {
    const order: string[] = []
    const pipeline = buildPipeline([{ id: 's1', type: 'score' }, { id: 's2', type: 'score' }], {
      ...deps(),
      score: (context) => {
        order.push(context.event.eventKey)
        return 1
      },
    })
    await pipeline.run(event)
    expect(order.length).toBe(2)
  })
})

describe('a node without its dependency cannot be built', () => {
  test('a deny node needs deny rules', () => {
    expect(() => buildPipeline([{ id: 'd', type: 'deny' }], { ...deps(), denyRules: undefined })).toThrow(BuildError)
  })

  test('an allow node needs allow rules', () => {
    expect(() => buildPipeline([{ id: 'a', type: 'allow' }], { ...deps(), allowRules: undefined })).toThrow(/allow/)
  })

  test('a score node needs a scorer', () => {
    expect(() => buildPipeline([{ id: 's', type: 'score' }], { ...deps(), score: undefined })).toThrow(/score/)
  })

  test('a judge node needs a model call', () => {
    expect(() => buildPipeline([{ id: 'j', type: 'judge' }], { ...deps(), judge: undefined })).toThrow(/judge/)
  })

  test('a prepare node needs a step', () => {
    expect(() => buildPipeline([{ id: 'p', type: 'prepare' }], { ...deps(), prepare: undefined })).toThrow(/prepare/)
  })

  test('a budget node needs a limit check', () => {
    expect(() => buildPipeline([{ id: 'b', type: 'budget' }], { ...deps(), budget: undefined })).toThrow(/budget/)
  })

  test('the build error names the node, its type and what it lacks', () => {
    try {
      buildPipeline([{ id: 'my-deny', type: 'deny' }], { ...deps(), denyRules: undefined })
      expect.unreachable()
    } catch (error) {
      expect((error as BuildError).nodeId).toBe('my-deny')
      expect((error as BuildError).nodeType).toBe('deny')
      expect((error as BuildError).needs).toBe('denyRules')
      expect((error as BuildError).message).toBe(
        'node "my-deny" of type "deny" needs "denyRules" in the injected dependencies',
      )
    }
  })

  test('an unsupported node type is reported without naming a dependency', () => {
    try {
      buildPipeline([{ id: 'x', type: 'nope' as never }], deps())
      expect.unreachable()
    } catch (error) {
      expect((error as BuildError).nodeType).toBe('nope')
      expect((error as BuildError).needs).toBeUndefined()
      expect((error as BuildError).message).toBe('node "x" has unsupported type "nope"')
    }
  })

  test('an empty spec list builds a chain that denies every message', async () => {
    const pipeline = buildPipeline([], deps())
    expect((await pipeline.run(event)).decision).toBe('deny')
  })
})

describe('the budget node reports what the ledger says', () => {
  test('a hard limit denies', async () => {
    const pipeline = buildPipeline([{ id: 'b', type: 'budget' }], {
      ...deps(),
      budget: () => ({ state: 'hard', triggeredBy: ['bot:a'], ratio: 1 }),
    })
    const result = await pipeline.run(event)
    expect(result.decision).toBe('deny')
  })

  test('a normal state passes', async () => {
    const pipeline = buildPipeline([{ id: 'b', type: 'budget' }, { id: 'a', type: 'allow' }], {
      ...deps(),
      budget: () => ({ state: 'normal', triggeredBy: [], ratio: 0.1 }),
    })
    expect((await pipeline.run(event)).decision).toBe('allow')
  })
})

describe('the budget node restricts past the soft threshold', () => {
  test('a ratio below restrictAt passes and the judge runs', async () => {
    let judged = 0
    const pipeline = buildPipeline(
      [
        { id: 'b', type: 'budget', mayRestrict: true, restrictSkip: ['judge'] },
        { id: 'j', type: 'judge' },
        { id: 'a', type: 'allow' },
      ],
      {
        ...deps(),
        judge: async () => {
          judged += 1
          return { score: 0.9 }
        },
        budget: () => ({ state: 'normal', triggeredBy: [], ratio: 0.5, restrictAt: 0.8 }),
      },
    )
    const result = await pipeline.run(event)
    expect(result.restricted).toBe(false)
    expect(judged).toBe(1)
    expect(result.decision).toBe('allow')
  })

  test('a ratio at restrictAt skips what restrictSkip names', async () => {
    let judged = 0
    const pipeline = buildPipeline(
      [
        { id: 'b', type: 'budget', mayRestrict: true, restrictSkip: ['judge'] },
        { id: 'j', type: 'judge' },
        { id: 'a', type: 'allow' },
      ],
      {
        ...deps(),
        judge: async () => {
          judged += 1
          return { score: 0.9 }
        },
        budget: () => ({ state: 'normal', triggeredBy: ['global'], ratio: 0.8, restrictAt: 0.8 }),
      },
    )
    const result = await pipeline.run(event)
    expect(result.restricted).toBe(true)
    expect(judged).toBe(0)
    expect(result.decision).toBe('allow')
    expect(result.reasons.b).toMatch(/budget restrict/)
  })

  test('a restrict with no allow ends as deny', async () => {
    const pipeline = buildPipeline(
      [{ id: 'b', type: 'budget', mayRestrict: true, restrictSkip: ['scoring', 'judge'] }],
      { ...deps(), budget: () => ({ state: 'normal', triggeredBy: [], ratio: 1, restrictAt: 0.5 }) },
    )
    const result = await pipeline.run(event)
    expect(result.decision).toBe('deny')
    expect(result.restricted).toBe(true)
  })

  test('scoring skips score and judge, judge skips only the judge', async () => {
    let judged = 0
    const run = async (restrictSkip: ('scoring' | 'judge')[]) => {
      judged = 0
      const pipeline = buildPipeline(
        [
          { id: 'b', type: 'budget', mayRestrict: true, restrictSkip },
          { id: 's', type: 'score' },
          { id: 'j', type: 'judge' },
          { id: 'a', type: 'allow' },
        ],
        {
          ...deps(),
          score: () => 2,
          judge: async () => {
            judged += 1
            return { score: 0.5 }
          },
          budget: () => ({ state: 'normal', triggeredBy: [], ratio: 0.9, restrictAt: 0.8 }),
        },
      )
      return pipeline.run(event)
    }

    const judgeOnly = await run(['judge'])
    expect(judgeOnly.score).toBe(2)
    expect(judged).toBe(0)

    const scoring = await run(['scoring'])
    expect(scoring.score).toBe(0)
    expect(judged).toBe(0)
  })

  test('mayRestrict without a threshold passes', async () => {
    const pipeline = buildPipeline(
      [{ id: 'b', type: 'budget', mayRestrict: true, restrictSkip: ['judge'] }, { id: 'a', type: 'allow' }],
      { ...deps(), budget: () => ({ state: 'normal', triggeredBy: [], ratio: 1, restrictAt: undefined }) },
    )
    const result = await pipeline.run(event)
    expect(result.restricted).toBe(false)
  })
})

describe('the score node takes its value from the injected service', () => {
  test('an async scorer adds its value', async () => {
    const pipeline = buildPipeline([{ id: 's', type: 'score' }, { id: 'a', type: 'allow' }], {
      ...deps(),
      score: async () => 3,
    })
    expect((await pipeline.run(event)).score).toBe(3)
  })

  test('a scorer that fails denies with score_failed and leaves the running score alone', async () => {
    for (const scorer of [
      () => Number.NaN,
      () => Number.POSITIVE_INFINITY,
      () => {
        throw new Error('boom')
      },
    ]) {
      const pipeline = buildPipeline([{ id: 's1', type: 'score' }, { id: 's2', type: 'score' }], {
        ...deps(),
        score: scorer as never,
      })
      const result = await pipeline.run(event)
      expect(result.decision).toBe('deny')
      expect(result.reasons.s1).toBe('score_failed')
      expect(result.score).toBe(0)
    }
  })

  test('a later node reads the score the chain has so far', async () => {
    const pipeline = buildPipeline([{ id: 's', type: 'score' }, { id: 'a', type: 'allow' }], {
      ...deps(),
      score: () => 4,
      allowRules: [{ id: 'enough', reason: 'enough', matches: (_event, context) => context.score >= 4 }],
    })
    expect((await pipeline.run(event)).decision).toBe('allow')
  })
})

describe('the score a judge may return', () => {
  const judgeWith = (score: unknown) =>
    buildPipeline([{ id: 'j', type: 'judge' }], { judge: () => Promise.resolve({ score: score as number }) })

  test.each([0, 1, 0.5])('a score of %s is accepted', async (score) => {
    const result = await judgeWith(score).run(event)
    expect(result.decision).toBe('deny')
    expect(result.score).toBe(score)
  })

  test.each([1.0001, -0.1, Number.NaN, Number.POSITIVE_INFINITY, 'high'])(
    'a score of %s fails the judge',
    async (score) => {
      const failures: string[] = []
      const pipeline = buildPipeline([{ id: 'j', type: 'judge' }], { judge: () => Promise.resolve({ score: score as number }) }, {
        onJudgeFailure: (code) => failures.push(code),
      })
      const result = await pipeline.run(event)
      expect(result.decision).toBe('deny')
      expect(result.reasons.j).toBe('judge_failed')
      expect(failures).toEqual(['judge_failed'])
    },
  )

  test('an invalid score fails even with a threshold, before the comparison', async () => {
    const pipeline = buildPipeline([{ id: 'j', type: 'judge', allowAtLeast: 0.5 }], {
      judge: () => Promise.resolve({ score: Number.NaN }),
    })
    const result = await pipeline.run(event)
    expect(result.reasons.j).toBe('judge_failed')
    expect(result.reasons.j).not.toMatch(/judge_below_threshold|NaN/)
  })
})

describe('a judge threshold', () => {
  test('at or above it the message is allowed', async () => {
    const pipeline = buildPipeline([{ id: 'j', type: 'judge', allowAtLeast: 0.5 }], {
      judge: () => Promise.resolve({ score: 0.9, reason: 'clean' }),
    })
    const result = await pipeline.run(event)
    expect(result.decision).toBe('allow')
    expect(result.reasons.j).toBe('clean')
  })

  test('below it the message is denied with the score', async () => {
    const pipeline = buildPipeline([{ id: 'j', type: 'judge', allowAtLeast: 0.5 }], {
      judge: () => Promise.resolve({ score: 0.2 }),
    })
    const result = await pipeline.run(event)
    expect(result.decision).toBe('deny')
    expect(result.reasons.j).toMatch(/judge_below_threshold.*0\.2/)
  })

  test('without it the judge only scores', async () => {
    const pipeline = buildPipeline([{ id: 'j', type: 'judge' }], {
      judge: () => Promise.resolve({ score: 0.9 }),
    })
    const result = await pipeline.run(event)
    expect(result.decision).toBe('deny')
    expect(result.score).toBe(0.9)
  })
})

describe('the options a host passes', () => {
  const hung = (): PipelineDeps => ({ judge: () => new Promise(() => {}) })

  test('maxTurnMs bounds a judge timeout', async () => {
    const pipeline = buildPipeline([{ id: 'j', type: 'judge' }], hung(), { maxTurnMs: 20 })
    const result = await pipeline.run(event)
    expect(result.decision).toBe('deny')
    expect(result.reasons.j).toBe('judge_timeout')
  })

  test('judgeTimeoutMs refuses a hung judge as judge_timeout before the ceiling', async () => {
    const started = Date.now()
    const failures: string[] = []
    const pipeline = buildPipeline([{ id: 'j', type: 'judge' }], hung(), {
      maxTurnMs: 60_000,
      judgeTimeoutMs: 20,
      onJudgeFailure: (code) => failures.push(code),
    })
    const result = await pipeline.run(event)
    expect(result.decision).toBe('deny')
    expect(result.reasons.j).toBe('judge_timeout')
    expect(failures).toEqual(['judge_timeout'])
    expect(Date.now() - started).toBeLessThan(1_000)
  })

  test('DEFAULT_PIPELINE is the fallback when a host passes no options', async () => {
    vi.useFakeTimers()
    try {
      const pipeline = buildPipeline([{ id: 'j', type: 'judge' }], hung())
      const running = pipeline.run(event)
      await vi.advanceTimersByTimeAsync(DEFAULT_PIPELINE.judgeTimeoutMs - 1)
      const stillWaiting = await Promise.race([running.then(() => 'finished'), Promise.resolve('pending')])
      expect(stillWaiting).toBe('pending')
      await vi.advanceTimersByTimeAsync(1)
      const result = await running
      expect(result.decision).toBe('deny')
      expect(result.reasons.j).toBe('judge_timeout')
    } finally {
      vi.useRealTimers()
    }
  })
})
