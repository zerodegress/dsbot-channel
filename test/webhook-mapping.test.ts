import { describe, expect, test } from 'vitest'
import {
  classOf,
  fitAdapterMeta,
  mapWebhook,
  mentionsOf,
  summaryOf,
} from '@dsbot-channel/webhook/mapping.js'

const config = { channel: 'gh:acme/api', login: 'acme-bot', bots: ['ci-bot'] }

const repo = { name: 'api', owner: { login: 'acme' } }

const issue = { number: 12, title: 'Fix the parser', updated_at: '2026-01-02T03:04:05Z' }

const comment = (overrides: Record<string, unknown> = {}) => ({
  id: 77,
  body: 'hello there',
  user: { login: 'seal', type: 'User' },
  ...overrides,
})

const map = (event: string, payload: Record<string, unknown>, delivery = 'd-1') =>
  mapWebhook({ dialect: 'github', event, delivery, payload, config })

describe('a webhook comment becomes a message', () => {
  test('an issue comment maps to the issue room', () => {
    const mapped = map('issue_comment', {
      action: 'created',
      repository: repo,
      issue,
      comment: comment({ body: 'ping @acme-bot please' }),
      sender: { login: 'seal', type: 'User' },
    })
    if (!('message' in mapped)) throw new Error('expected a message')
    const message = mapped.message
    expect(message.kind).toBe('message')
    expect(message.sessionKey).toBe('gh:acme/api#12')
    expect(message.replyTarget).toBe('gh:acme/api#12')
    expect(message.chainId).toBe('gh:acme/api#12')
    expect(message.body.text).toBe('[github] acme/api#12 \u00b7 seal (person) \u00b7 issue_comment/created\nping @acme-bot please')
    expect(message.rawText).toBe('ping @acme-bot please')
    expect(message.eventKey).toBe('comment:77')
    expect(message.requestId).toBe('77')
    expect(message.transport.mentioned).toEqual({ self: true, others: false, all: false })
    expect(message.author).toMatchObject({ senderId: 'seal', kind: 'person' })
    expect(message.body.replyTo).toBeNull()
    expect(message.source).toMatchObject({ kind: 'webhook', instance: 'gh:acme/api', scope: 'group' })
  })

  test('a review comment carries the parent it answers', () => {
    const mapped = map('pull_request_review_comment', {
      action: 'created',
      repository: repo,
      pull_request: { number: 9, title: 'Add a lane', updated_at: '2026-01-02T03:04:06Z' },
      comment: comment({ id: 78, in_reply_to_id: 55, body: 'agreed' }),
      sender: { login: 'seal', type: 'User' },
    })
    if (!('message' in mapped)) throw new Error('expected a message')
    expect(mapped.message.eventKey).toBe('review_comment:78')
    expect(mapped.message.body.replyTo).toBe('55')
    expect(mapped.message.transport.isReply).toBe(true)
    expect(mapped.message.sessionKey).toBe('gh:acme/api#9')
  })

  test('a bot login becomes bot speech', () => {
    const mapped = map('issue_comment', {
      action: 'created',
      repository: repo,
      issue,
      comment: comment({ user: { login: 'ci-bot', type: 'User' } }),
      sender: { login: 'ci-bot', type: 'User' },
    })
    if (!('message' in mapped)) throw new Error('expected a message')
    expect(mapped.message.author.kind).toBe('bot')
  })
})

describe('a webhook action becomes a one line event', () => {
  test('an issue opened is an action with a stable summary', () => {
    const mapped = map('issues', {
      action: 'opened',
      repository: repo,
      issue,
      sender: { login: 'seal', type: 'User' },
    })
    if (!('message' in mapped)) throw new Error('expected a message')
    const message = mapped.message
    expect(message.kind).toBe('action')
    expect(message.event).toEqual({ postType: 'issues', type: 'issues', subType: 'opened' })
    expect(classOf(message)).toBe('action.issues')
    expect(message.body.text).toBe('[github] seal opened issue acme/api#12: Fix the parser')
    expect(message.rawText).toBe('seal opened issue acme/api#12: Fix the parser')
    expect(message.eventKey).toBe('issue:acme/api#12:opened:2026-01-02T03:04:05Z')
    expect(message.sessionKey).toBe('gh:acme/api#12')
    expect(message.transport.mentioned).toEqual({ self: false, others: false, all: false })
  })

  test('a push is a repo level action keyed by its head', () => {
    const mapped = map('push', {
      repository: repo,
      ref: 'refs/heads/main',
      after: 'abc123',
      head_commit: { id: 'abc123', message: 'fix: the thing' },
      sender: { login: 'seal', type: 'User' },
    })
    if (!('message' in mapped)) throw new Error('expected a message')
    expect(classOf(mapped.message)).toBe('action.push')
    expect(mapped.message.sessionKey).toBe('gh:acme/api')
    expect(mapped.message.eventKey).toBe('push:acme/api:abc123')
    expect(mapped.message.body.text).toBe('[github] seal push acme/api: fix: the thing')
  })

  test('another event keeps its own class', () => {
    const mapped = map('fork', { repository: repo, sender: { login: 'seal', type: 'User' } })
    if (!('message' in mapped)) throw new Error('expected a message')
    expect(classOf(mapped.message)).toBe('action.fork')
  })

  test('a comment edit is not the comment creation', () => {
    const created = map('issue_comment', {
      action: 'created',
      repository: repo,
      issue,
      comment: comment(),
      sender: { login: 'seal', type: 'User' },
    })
    const edited = map('issue_comment', {
      action: 'edited',
      repository: repo,
      issue,
      comment: comment(),
      sender: { login: 'seal', type: 'User' },
    })
    if (!('message' in created) || !('message' in edited)) throw new Error('expected messages')
    expect(created.message.eventKey).toBe('comment:77')
    expect(edited.message.eventKey).toBe('comment:77:edited')
  })

  test('two ci runs of one repo keep their own identity', () => {
    const one = map('status', {
      repository: repo,
      sha: 'aaa',
      context: 'ci/build',
      state: 'success',
      sender: { login: 'seal', type: 'User' },
    })
    const two = map('status', {
      repository: repo,
      sha: 'bbb',
      context: 'ci/build',
      state: 'success',
      sender: { login: 'seal', type: 'User' },
    })
    if (!('message' in one) || !('message' in two)) throw new Error('expected messages')
    expect(one.message.eventKey).not.toBe(two.message.eventKey)
    expect(one.message.eventKey).toContain('aaa')
    expect(one.message.eventKey).toContain('ci/build')
  })

  const run = (overrides: Record<string, unknown> = {}) => ({
    id: 123,
    run_attempt: 1,
    name: 'ci',
    status: 'completed',
    conclusion: 'success',
    head_branch: 'main',
    html_url: 'https://example.test/acme/api/actions/runs/123',
    pull_requests: [],
    ...overrides,
  })

  const workflowRun = (overrides: Record<string, unknown> = {}) =>
    map('workflow_run', {
      action: 'completed',
      repository: repo,
      workflow_run: run(overrides),
      sender: { login: 'seal', type: 'User' },
    })

  test('a completed workflow run names the workflow, the state, the branch and the link', () => {
    const mapped = workflowRun()
    if (!('message' in mapped)) throw new Error('expected a message')
    const message = mapped.message
    expect(message.kind).toBe('action')
    expect(message.event).toMatchObject({ postType: 'workflow_run', type: 'ci' })
    expect(message.body.text).toBe(
      '[github] seal workflow_run acme/api "ci" completed/success on main https://example.test/acme/api/actions/runs/123',
    )
    expect(message.rawText).toBe(
      'seal workflow_run acme/api "ci" completed/success on main https://example.test/acme/api/actions/runs/123',
    )
    expect(message.eventKey).toContain('run:acme/api:123:1:success')
    const again = workflowRun()
    if (!('message' in again)) throw new Error('expected a message')
    expect(again.message.eventKey).toBe(message.eventKey)
  })

  test('a failed run says so, and names the branch that failed', () => {
    const mapped = workflowRun({ conclusion: 'failure', head_branch: 'fix/host-b' })
    if (!('message' in mapped)) throw new Error('expected a message')
    expect(mapped.message.body.text).toBe(
      '[github] seal workflow_run acme/api "ci" completed/failure on fix/host-b https://example.test/acme/api/actions/runs/123',
    )
  })

  test('a run of a pull request names the number it belongs to', () => {
    const mapped = workflowRun({ pull_requests: [{ number: 12 }] })
    if (!('message' in mapped)) throw new Error('expected a message')
    expect(mapped.message.body.text).toContain('pr #12')
    expect(mapped.message.body.text).toContain('completed/success on main')
  })

  test('a link that carries credentials loses them before the turn reads it', () => {
    const mapped = workflowRun({ html_url: 'https://user:pass@example.test/acme/api/actions/runs/123' })
    if (!('message' in mapped)) throw new Error('expected a message')
    const line = mapped.message.body.text
    expect(line).toContain('https://example.test/acme/api/actions/runs/123')
    expect(line).not.toContain('user:')
    expect(line).not.toContain('pass')
  })

  test('a link that is not http or https is left out of the turn', () => {
    const script = workflowRun({ html_url: 'javascript:alert(1)' })
    const file = workflowRun({ html_url: 'file:///etc/passwd' })
    if (!('message' in script) || !('message' in file)) throw new Error('expected messages')
    expect(script.message.body.text).not.toContain('javascript:')
    expect(file.message.body.text).not.toContain('file:')
    expect(script.message.body.text).toBe('[github] seal workflow_run acme/api "ci" completed/success on main')
  })

  test('a link over the line limit is left out whole, never cut in half', () => {
    const mapped = workflowRun({ html_url: `https://example.test/${'a'.repeat(300)}` })
    if (!('message' in mapped)) throw new Error('expected a message')
    expect(mapped.message.body.text).toBe('[github] seal workflow_run acme/api "ci" completed/success on main')
  })

  test('a link that cannot be parsed is left out too', () => {
    const mapped = workflowRun({ html_url: 'not a url' })
    if (!('message' in mapped)) throw new Error('expected a message')
    expect(mapped.message.body.text).toBe('[github] seal workflow_run acme/api "ci" completed/success on main')
  })

  test('a run still going names its status and no conclusion', () => {
    const mapped = workflowRun({ status: 'in_progress', conclusion: null })
    if (!('message' in mapped)) throw new Error('expected a message')
    expect(mapped.message.body.text).toContain('in_progress')
    expect(mapped.message.body.text).not.toContain('in_progress/')
  })

  test('forgejo names its pull request conversation comment', () => {
    const mapped = mapWebhook({
      dialect: 'forgejo',
      event: 'pull_request_comment',
      delivery: 'f-1',
      payload: {
        action: 'created',
        repository: repo,
        pull_request: { number: 4, title: 'A lane', updated_at: '2026-01-02T03:04:07Z' },
        comment: { id: 91, body: 'looks good', user: { login: 'seal' } },
        sender: { login: 'seal' },
      },
      config,
    })
    if (!('message' in mapped)) throw new Error('expected a message')
    expect(mapped.message.kind).toBe('message')
    expect(mapped.message.body.text).toBe('[forgejo] acme/api#4 \u00b7 seal (person) \u00b7 pull_request_comment/created\nlooks good')
    expect(mapped.message.sessionKey).toBe('gh:acme/api#4')
  })

  test('forgejo keys the conversation comment by its comment id', () => {
    const mapped = mapWebhook({
      dialect: 'forgejo',
      event: 'pull_request_comment',
      delivery: 'f-2',
      payload: {
        action: 'created',
        repository: repo,
        pull_request: { number: 4, title: 'A lane', updated_at: '2026-01-02T03:04:07Z' },
        comment: { id: 91, body: 'looks good', user: { login: 'seal' } },
        sender: { login: 'seal' },
      },
      config,
    })
    if (!('message' in mapped)) throw new Error('expected a message')
    expect(mapped.message.eventKey).toBe('comment:91')
  })

  test('a forgejo review without a body stays an action of class review', () => {
    const mapped = mapWebhook({
      dialect: 'forgejo',
      event: 'pull_request_approved',
      delivery: 'f-3',
      payload: {
        action: 'approved',
        repository: repo,
        pull_request: { number: 4, title: 'A lane', updated_at: '2026-01-02T03:04:07Z' },
        review: { id: 92, body: '', user: { login: 'seal' } },
        sender: { login: 'seal' },
      },
      config,
    })
    if (!('message' in mapped)) throw new Error('expected a message')
    expect(mapped.message.kind).toBe('action')
    expect(classOf(mapped.message)).toBe('action.review')
    expect(mapped.message.eventKey).toBe('review:92:approved')
  })

  test('a forgejo approval with a body is a message', () => {
    const mapped = mapWebhook({
      dialect: 'forgejo',
      event: 'pull_request_approved',
      delivery: 'f-4',
      payload: {
        action: 'approved',
        repository: repo,
        pull_request: { number: 4, title: 'A lane', updated_at: '2026-01-02T03:04:07Z' },
        review: { id: 93, body: 'ship it', user: { login: 'seal' } },
        sender: { login: 'seal' },
      },
      config,
    })
    if (!('message' in mapped)) throw new Error('expected a message')
    expect(mapped.message.kind).toBe('message')
    expect(mapped.message.body.text).toBe('[forgejo] acme/api#4 \u00b7 seal (person) \u00b7 pull_request_approved/approved\nship it')
    expect(mapped.message.eventKey).toBe('review:93')
  })

  test('a forgejo comment edit speaks as action.comment', () => {
    const mapped = mapWebhook({
      dialect: 'forgejo',
      event: 'pull_request_comment',
      delivery: 'e-1',
      payload: {
        action: 'edited',
        repository: repo,
        pull_request: { number: 9, title: 'A lane', updated_at: '2026-01-02T03:04:08Z' },
        comment: { id: 91, body: 'edited', user: { login: 'seal' } },
        sender: { login: 'seal' },
      },
      config,
    })
    if (!('message' in mapped)) throw new Error('expected a message')
    expect(mapped.message.kind).toBe('action')
    expect(classOf(mapped.message)).toBe('action.comment')
    expect(mapped.message.eventKey).toBe('comment:91:edited')
  })

  test('a ping carries no event', () => {
    expect(map('ping', { zen: 'hi', repository: repo })).toEqual({ skip: 'ping' })
  })
})

describe('the summary text never reads the clock', () => {
  test('the same facts read the same twice', () => {
    const entity = { owner: 'acme', repo: 'api', full: 'acme/api', number: 12 }
    const one = summaryOf({ actor: 'seal', event: 'issues', action: 'closed', entity, title: 'Done' })
    const two = summaryOf({ actor: 'seal', event: 'issues', action: 'closed', entity, title: 'Done' })
    expect(one).toBe(two)
    expect(one).toBe('seal closed issue acme/api#12: Done')
  })
})

describe('mentions ignore code', () => {
  test('an address inside a fence or inline code is not a mention', () => {
    expect(mentionsOf('```\n@acme-bot\n```\n`@acme-bot`', 'acme-bot')).toEqual({ self: false, others: false })
  })

  test('other logins and teams count as others', () => {
    expect(mentionsOf('ping @other and @acme/team', 'acme-bot')).toEqual({ self: false, others: true })
    expect(mentionsOf('ping @ACME-BOT', 'acme-bot')).toEqual({ self: true, others: false })
  })
})

describe('the adapter payload stays inside the core limit', () => {
  test('a big payload is dropped before the rest', () => {
    const meta = { event: 'push', action: '', payload: { blob: 'x'.repeat(9000) } }
    expect(JSON.stringify(fitAdapterMeta(meta, 8192)).length).toBeLessThanOrEqual(8192)
    expect(fitAdapterMeta(meta, 8192)).toEqual({ event: 'push', action: '' })
  })

  test('a small payload is kept whole', () => {
    const meta = { event: 'push', payload: { ref: 'main' } }
    expect(fitAdapterMeta(meta, 8192)).toEqual(meta)
  })
})

describe('the dialect a delivery came from', () => {
  const push = {
    repository: repo,
    ref: 'refs/heads/main',
    after: 'abc123',
    head_commit: { id: 'abc123', message: 'fix: the thing' },
    sender: { login: 'seal', type: 'User' },
  }

  const commentDelivery = {
    action: 'created',
    repository: repo,
    issue,
    comment: comment(),
    sender: { login: 'seal', type: 'User' },
  }

  test('an action names it ahead of a summary that stays the same', () => {
    const github = map('push', push)
    const forgejo = mapWebhook({ dialect: 'forgejo', event: 'push', delivery: 'd-1', payload: push, config })
    if (!('message' in github) || !('message' in forgejo)) throw new Error('expected messages')

    expect(github.message.body.text).toBe('[github] seal push acme/api: fix: the thing')
    expect(forgejo.message.body.text).toBe('[forgejo] seal push acme/api: fix: the thing')
    expect(github.message.rawText).toBe('seal push acme/api: fix: the thing')
    expect(forgejo.message.rawText).toBe(github.message.rawText)
    expect(github.message.eventKey).toBe(forgejo.message.eventKey)
    expect(github.message.adapter.dialect).toBe('github')
    expect(forgejo.message.adapter.dialect).toBe('forgejo')
  })

  test('a comment carries the dialect in adapter meta and keeps its text', () => {
    const github = map('issue_comment', commentDelivery)
    const forgejo = mapWebhook({
      dialect: 'forgejo',
      event: 'issue_comment',
      delivery: 'd-1',
      payload: commentDelivery,
      config,
    })
    if (!('message' in github) || !('message' in forgejo)) throw new Error('expected messages')

    expect(github.message.body.text).toBe('[github] acme/api#12 \u00b7 seal (person) \u00b7 issue_comment/created\nhello there')
    expect(forgejo.message.body.text).toBe('[forgejo] acme/api#12 \u00b7 seal (person) \u00b7 issue_comment/created\nhello there')
    expect(github.message.adapter.dialect).toBe('github')
    expect(forgejo.message.adapter.dialect).toBe('forgejo')
  })
})

describe('a CI call names its own facts', () => {
  const checkRunPayload = (over: Record<string, unknown> = {}) => ({
    action: 'completed',
    repository: repo,
    check_run: {
      id: 501,
      name: 'build',
      status: 'completed',
      conclusion: 'success',
      head_sha: 'abc123def456',
      html_url: 'https://example.test/acme/api/checks/501',
      ...over,
    },
    sender: { login: 'seal', type: 'User' },
  })

  const checkSuitePayload = (over: Record<string, unknown> = {}) => ({
    action: 'completed',
    repository: repo,
    check_suite: {
      id: 77,
      status: 'completed',
      conclusion: 'failure',
      head_branch: 'fix/host-b',
      html_url: 'https://example.test/acme/api/suites/77',
      ...over,
    },
    sender: { login: 'seal', type: 'User' },
  })

  const statusPayload = (over: Record<string, unknown> = {}) => ({
    repository: repo,
    sha: 'abc123def456',
    context: 'ci/build',
    state: 'success',
    target_url: 'https://example.test/acme/api/commits/abc123def456',
    sender: { login: 'seal', type: 'User' },
    ...over,
  })

  test('a check run names the check, its state, the commit and the link', () => {
    const mapped = map('check_run', checkRunPayload())
    if (!('message' in mapped)) throw new Error('expected a message')
    expect(classOf(mapped.message)).toBe('action.ci')
    expect(mapped.message.kind).toBe('action')
    expect(mapped.message.body.text).toBe(
      '[github] seal check_run acme/api "build" completed/success abc123def456 https://example.test/acme/api/checks/501',
    )
  })

  test('a check run omits a name and a link the payload does not carry', () => {
    const mapped = map('check_run', checkRunPayload({ name: undefined, html_url: undefined }))
    if (!('message' in mapped)) throw new Error('expected a message')
    expect(mapped.message.body.text).toBe('[github] seal check_run acme/api completed/success abc123def456')
  })

  test('a check suite names its state, the branch and the link', () => {
    const mapped = map('check_suite', checkSuitePayload())
    if (!('message' in mapped)) throw new Error('expected a message')
    expect(mapped.message.body.text).toBe(
      '[github] seal check_suite acme/api completed/failure on fix/host-b https://example.test/acme/api/suites/77',
    )
  })

  test('a check suite omits a branch the payload does not carry', () => {
    const mapped = map('check_suite', checkSuitePayload({ head_branch: undefined }))
    if (!('message' in mapped)) throw new Error('expected a message')
    expect(mapped.message.body.text).toBe('[github] seal check_suite acme/api completed/failure https://example.test/acme/api/suites/77')
  })

  test('a commit status names the commit, the context, the state and the link', () => {
    const mapped = map('status', statusPayload())
    if (!('message' in mapped)) throw new Error('expected a message')
    expect(mapped.message.body.text).toBe(
      '[github] seal status acme/api abc123def456 ci/build: success https://example.test/acme/api/commits/abc123def456',
    )
  })

  test('a commit status keeps only the facts the payload carries', () => {
    const mapped = map('status', statusPayload({ context: undefined, target_url: undefined }))
    if (!('message' in mapped)) throw new Error('expected a message')
    expect(mapped.message.body.text).toBe('[github] seal status acme/api abc123def456 success')
  })

  test('a redelivery of a CI class keeps its eventKey', () => {
    for (const [event, payload] of [
      ['check_run', checkRunPayload()],
      ['check_suite', checkSuitePayload()],
      ['status', statusPayload()],
    ] as const) {
      const one = map(event, payload, 'd-1')
      const two = map(event, payload, 'd-2')
      if (!('message' in one) || !('message' in two)) throw new Error('expected messages')
      expect(two.message.eventKey).toBe(one.message.eventKey)
      expect(two.message.body.text).toBe(one.message.body.text)
    }
  })

  test('a workflow run and a non-ci event keep the lines they had', () => {
    const run = map('workflow_run', {
      action: 'completed',
      repository: repo,
      workflow_run: {
        id: 123,
        run_attempt: 1,
        name: 'ci',
        status: 'completed',
        conclusion: 'success',
        head_branch: 'main',
        html_url: 'https://example.test/acme/api/actions/runs/123',
        pull_requests: [],
      },
      sender: { login: 'seal', type: 'User' },
    })
    if (!('message' in run)) throw new Error('expected a message')
    expect(run.message.body.text).toBe(
      '[github] seal workflow_run acme/api "ci" completed/success on main https://example.test/acme/api/actions/runs/123',
    )

    const push = map('push', {
      repository: repo,
      ref: 'refs/heads/main',
      after: 'abc123',
      head_commit: { id: 'abc123', message: 'fix: the thing' },
      sender: { login: 'seal', type: 'User' },
    })
    if (!('message' in push)) throw new Error('expected a message')
    expect(push.message.body.text).toBe('[github] seal push acme/api: fix: the thing')
  })
})

describe('a comment header names where it came from', () => {
  test('a review comment names the repo, the number, the author, the class and the link', () => {
    const mapped = map('pull_request_review_comment', {
      action: 'created',
      repository: repo,
      pull_request: { number: 9, title: 'A lane' },
      comment: {
        id: 89,
        body: 'one nit',
        user: { login: 'reviewer', type: 'User' },
        html_url: 'https://example.test/acme/api/pull/9#discussion_r89',
      },
      sender: { login: 'reviewer', type: 'User' },
    })
    if (!('message' in mapped)) throw new Error('expected a message')
    expect(mapped.message.body.text).toBe(
      '[github] acme/api#9 \u00b7 reviewer (person) \u00b7 pull_request_review_comment/created \u00b7 https://example.test/acme/api/pull/9#discussion_r89\none nit',
    )
    expect(mapped.message.rawText).toBe('one nit')
  })

  test('a repository level comment omits a number it does not have', () => {
    const mapped = map('issue_comment', {
      action: 'created',
      repository: repo,
      comment: { id: 90, body: 'hi', user: { login: 'seal', type: 'User' } },
      sender: { login: 'seal', type: 'User' },
    })
    if (!('message' in mapped)) throw new Error('expected a message')
    expect(mapped.message.body.text).toBe('[github] acme/api \u00b7 seal (person) \u00b7 issue_comment/created\nhi')
  })

  test('a link that is not http or https is left out of the header', () => {
    const mapped = map('issue_comment', {
      action: 'created',
      repository: repo,
      issue: { number: 3 },
      comment: { id: 91, body: 'hi', user: { login: 'seal', type: 'User' }, html_url: 'javascript:alert(1)' },
      sender: { login: 'seal', type: 'User' },
    })
    if (!('message' in mapped)) throw new Error('expected a message')
    expect(mapped.message.body.text).toBe('[github] acme/api#3 \u00b7 seal (person) \u00b7 issue_comment/created\nhi')
  })

  test('mentions count from the comment, not from the header', () => {
    const mapped = map('issue_comment', {
      action: 'created',
      repository: repo,
      issue: { number: 3 },
      comment: { id: 92, body: 'plain words', user: { login: 'seal', type: 'User' } },
      sender: { login: 'seal', type: 'User' },
    })
    if (!('message' in mapped)) throw new Error('expected a message')
    expect(mapped.message.transport.mentioned).toEqual({ self: false, others: false, all: false })
    expect(mapped.message.body.text).toContain('seal (person)')
  })
})
