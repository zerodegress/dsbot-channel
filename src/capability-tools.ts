import { defineTool } from '@deepseek-ai/dsh-tools'
import type { CapabilitySet } from './adapter-status.js'
import type { HistoryInput, HistoryResult } from './contract.js'
import { handleProblem } from './event-build.js'
import { HANDLE_MAX } from './event-types.js'
import type { MediaOwner, MediaType } from './event-types.js'
import type { PushCode, PushRequest, PushResult, PushRouter } from './push-tool.js'
import { safeUrl } from './safe-url.js'
import { CHANNEL_PARAM, READ_CHANNEL_PARAM, TARGET_PARAM } from './tool-errors.js'

/** Longest media address a call may hand the transport. */
export const MEDIA_URL_MAX = 2048

/** A tool that needs a capability answers this instead of pretending the channel can carry it. */
export const UNSUPPORTED_CAPABILITY = 'unsupported_capability'

export type CapabilityCode = PushCode | typeof UNSUPPORTED_CAPABILITY

export interface CapabilityFailure {
  ok: false
  code: CapabilityCode
  retryable: boolean
  reason: string
}

export interface CapabilityGateOptions {
  router: PushRouter
  /** Delivers through the same router a text push uses; absent means no sender is wired. */
  push?: ((request: PushRequest, sessionId?: string) => Promise<PushResult>) | undefined
  /** The static capability set the adapter declared at mount time, never a sampled status. */
  capabilities: (channel: string) => CapabilitySet | undefined
  /** Reads history through the adapter that owns the channel; absent means nothing is wired. */
  history?: ((channel: string, input: HistoryInput) => Promise<HistoryResult>) | undefined
  /** The kind and instance that own a channel, so a handle can name the instance that issued it. */
  ownerOf?: ((channel: string) => MediaOwner | undefined) | undefined
}

function fail(code: CapabilityCode, reason: string): CapabilityFailure {
  return { ok: false, code, retryable: false, reason }
}

/** Names the capability and the channel that lack it, so the model can try another route. */
export class CapabilityGate {
  readonly #router: PushRouter
  readonly #capabilities: CapabilityGateOptions['capabilities']
  readonly #push: CapabilityGateOptions['push']
  readonly #history: CapabilityGateOptions['history']
  readonly #ownerOf: CapabilityGateOptions['ownerOf']

  constructor(options: CapabilityGateOptions) {
    this.#router = options.router
    this.#capabilities = options.capabilities
    this.#push = options.push
    this.#history = options.history
    this.#ownerOf = options.ownerOf
  }

  /** Sends one image from a url through the push router; the caption rides the text field. */
  async sendImage(
    request: { url: string; caption?: string | undefined; channel?: string | undefined; target?: string | undefined; idempotencyKey?: string | undefined },
    sessionId: string | undefined,
  ): Promise<CapabilityFailure | { ok: true; messageId: string }> {
    const addressed = this.#router.resolve(request, sessionId)
    if ('ok' in addressed) return addressed
    const channel = addressed.channel.channel
    const capability = this.#capabilities(channel)?.image
    if (capability?.out !== true) {
      return fail(
        UNSUPPORTED_CAPABILITY,
        `Channel "${channel}" cannot send images: images are not enabled (capabilities.image.out is false). Put the image link in a text message instead.`,
      )
    }
    if (capability.fromUrl !== true) {
      return fail(
        UNSUPPORTED_CAPABILITY,
        `Channel "${channel}" cannot take an image from a url (capabilities.image.fromUrl is false). Put the image link in a text message instead.`,
      )
    }
    if (this.#push === undefined) {
      return fail(
        UNSUPPORTED_CAPABILITY,
        `Channel "${channel}" has no image sender in this build. Put the image link in a text message instead.`,
      )
    }
    const sent = await this.#push(
      {
        text: request.caption ?? '',
        channel,
        target: addressed.target,
        ...(request.idempotencyKey === undefined ? {} : { idempotencyKey: request.idempotencyKey }),
        media: [{ type: 'image', url: request.url, handle: null }],
      },
      sessionId,
    )
    return sent.ok ? { ok: true, messageId: sent.messageId } : sent
  }

  /** Sends one file from a url or a handle this instance received; the receiver's name travels with it. */
  async sendFile(
    request: {
      url?: string | undefined
      handle?: string | undefined
      name: string
      channel?: string | undefined
      target?: string | undefined
      idempotencyKey?: string | undefined
    },
    sessionId: string | undefined,
  ): Promise<CapabilityFailure | { ok: true; messageId: string }> {
    if ((request.url === undefined) === (request.handle === undefined)) {
      return fail('unsupported_argument', 'send_file takes exactly one of url or handle; give one, not both and not neither.')
    }
    const nameProblem = fileNameProblem(request.name)
    if (nameProblem !== undefined) return fail('unsupported_argument', nameProblem)
    let url: string | undefined
    if (request.url !== undefined) {
      url = safeUrl(request.url, MEDIA_URL_MAX)
      if (url === undefined) return fail('unsupported_argument', URL_PROBLEM)
    }
    if (request.handle !== undefined) {
      const problem = handleArgumentProblem(request.handle)
      if (problem !== undefined) return fail('unsupported_argument', problem)
    }
    const addressed = this.#router.resolve(request, sessionId)
    if ('ok' in addressed) return addressed
    const channel = addressed.channel.channel
    const capability = this.#capabilities(channel)?.file
    if (capability?.out !== true) {
      return fail(
        UNSUPPORTED_CAPABILITY,
        `Channel "${channel}" cannot send files: files are not enabled (capabilities.file.out is false). Put a link in a text message instead.`,
      )
    }
    let owner: MediaOwner | undefined
    if (url !== undefined) {
      if (capability.fromUrl !== true) {
        return fail(
          UNSUPPORTED_CAPABILITY,
          `Channel "${channel}" cannot take a file from a url (capabilities.file.fromUrl is false). Send a handle this instance received, or set transport.fileFromUrl.`,
        )
      }
    } else {
      if (capability.fromHandle !== true) {
        return fail(
          UNSUPPORTED_CAPABILITY,
          `Channel "${channel}" cannot take a file from a handle (capabilities.file.fromHandle is false). Send a url instead.`,
        )
      }
      const from = this.#router.sourceOf(sessionId)
      if (from === undefined) {
        return fail(
          'unsupported_argument',
          'A file handle can only be sent back in the turn that received it; this turn is not a channel turn. Send a url instead, or send the handle in the turn that carried it.',
        )
      }
      if (from !== channel) {
        return fail(
          'unsupported_argument',
          `A file handle can only be sent back to the channel that received it: this turn came from "${from}", not "${channel}".`,
        )
      }
      owner = this.#ownerOf?.(channel)
      if (owner === undefined) {
        return fail(
          UNSUPPORTED_CAPABILITY,
          `Channel "${channel}" cannot name the instance that issued this handle. Send a url instead.`,
        )
      }
    }
    if (this.#push === undefined) {
      return fail(
        UNSUPPORTED_CAPABILITY,
        `Channel "${channel}" has no file sender in this build. Put a link in a text message instead.`,
      )
    }
    const media = url !== undefined
      ? [{ type: 'file' as const, url, handle: null, name: request.name }]
      : [{ type: 'file' as const, url: null, handle: request.handle as string, name: request.name, owner }]
    const sent = await this.#push(
      {
        text: '',
        channel,
        target: addressed.target,
        ...(request.idempotencyKey === undefined ? {} : { idempotencyKey: request.idempotencyKey }),
        media,
      },
      sessionId,
    )
    return sent.ok ? { ok: true, messageId: sent.messageId } : sent
  }

  /** Sends one voice message from a url, or from a handle this instance received. */
  async sendVoice(
    request: {
      url?: string | undefined
      handle?: string | undefined
      channel?: string | undefined
      target?: string | undefined
      idempotencyKey?: string | undefined
    },
    sessionId: string | undefined,
  ): Promise<CapabilityFailure | { ok: true; messageId: string }> {
    if ((request.url === undefined) === (request.handle === undefined)) {
      return fail('unsupported_argument', 'send_voice takes exactly one of url or handle; give one, not both and not neither.')
    }
    let url: string | undefined
    if (request.url !== undefined) {
      url = safeUrl(request.url, MEDIA_URL_MAX)
      if (url === undefined) return fail('unsupported_argument', URL_PROBLEM)
    }
    if (request.handle !== undefined) {
      const problem = handleArgumentProblem(request.handle)
      if (problem !== undefined) return fail('unsupported_argument', problem)
    }
    const addressed = this.#router.resolve(request, sessionId)
    if ('ok' in addressed) return addressed
    const channel = addressed.channel.channel
    const capability = this.#capabilities(channel)?.voice
    if (capability?.out !== true) {
      return fail(
        UNSUPPORTED_CAPABILITY,
        `Channel "${channel}" cannot send voice: voice is not enabled (capabilities.voice.out is false). Put the words in a text message instead.`,
      )
    }
    if (request.url !== undefined) {
      if (capability.fromUrl !== true) {
        return fail(
          UNSUPPORTED_CAPABILITY,
          `Channel "${channel}" cannot take voice from a url (capabilities.voice.fromUrl is false). Send a handle this instance received instead.`,
        )
      }
    } else {
      if (capability.fromHandle !== true) {
        return fail(
          UNSUPPORTED_CAPABILITY,
          `Channel "${channel}" cannot take voice from a handle (capabilities.voice.fromHandle is false). Send a url instead.`,
        )
      }
      const from = this.#router.sourceOf(sessionId)
      if (from === undefined) {
        return fail(
          'unsupported_argument',
          'A voice handle can only be sent back in the turn that received it; this turn is not a channel turn. Send a url instead, or send the handle in the turn that carried it.',
        )
      }
      if (from !== channel) {
        return fail(
          'unsupported_argument',
          `A voice handle can only be sent back to the channel that received it: this turn came from "${from}", not "${channel}".`,
        )
      }
    }
    if (this.#push === undefined) {
      return fail(
        UNSUPPORTED_CAPABILITY,
        `Channel "${channel}" has no voice sender in this build. Send a url in a text message instead.`,
      )
    }
    const media = url !== undefined
      ? [{ type: 'voice' as const, url, handle: null }]
      : (() => {
          const owner = this.#ownerOf?.(channel)
          return owner === undefined
            ? undefined
            : [{ type: 'voice' as const, url: null, handle: request.handle as string, owner }]
        })()
    if (media === undefined) {
      return fail(
        UNSUPPORTED_CAPABILITY,
        `Channel "${channel}" cannot name the instance that issued this handle. Send a url instead.`,
      )
    }
    const sent = await this.#push(
      {
        text: '',
        channel,
        target: addressed.target,
        ...(request.idempotencyKey === undefined ? {} : { idempotencyKey: request.idempotencyKey }),
        media,
      },
      sessionId,
    )
    return sent.ok ? { ok: true, messageId: sent.messageId } : sent
  }

  /** Reads earlier messages, after asking the segment this address belongs to. */
  async readHistory(
    request: { channel?: string | undefined; target?: string | undefined },
    sessionId: string | undefined,
    query: { limit: number; before?: string | undefined },
  ): Promise<CapabilityFailure | HistoryResult> {
    const addressed = this.#router.resolve(request, sessionId)
    if ('ok' in addressed) return addressed
    const channel = addressed.channel.channel
    const target = addressed.target
    // Core never reads a target: only the transport knows which kind of conversation it names,
    // so it refuses a closed segment itself. Here one fact is enough: neither kind is open.
    const history = this.#capabilities(channel)?.history
    if (history?.group !== true && history?.private !== true) {
      return fail(
        UNSUPPORTED_CAPABILITY,
        `Channel "${channel}" cannot page history: neither group nor private history is enabled (capabilities.history.group and .private are both false). Do not ask this channel for history.`,
      )
    }
    if (this.#history === undefined) {
      return fail(
        UNSUPPORTED_CAPABILITY,
        `Channel "${channel}" has no history reader in this build. Do not ask it for history.`,
      )
    }
    return this.#history(channel, {
      target,
      limit: query.limit,
      ...(query.before === undefined ? {} : { before: query.before }),
    })
  }

  refuse(
    request: { channel?: string | undefined; target?: string | undefined },
    sessionId: string | undefined,
    capability: 'text' | 'mention' | 'reply' | 'recall' | 'history' | 'stream',
    action: string,
    hint: string,
  ): CapabilityFailure {
    const addressed = this.#router.resolve(request, sessionId)
    if ('ok' in addressed) return addressed
    const channel = addressed.channel.channel
    const declared = this.#declares(channel, capability)
    if (!declared) {
      const named =
        capability === 'history'
          ? 'capabilities.history.group and .private are both false'
          : `capabilities.${capability} is false`
      return fail(UNSUPPORTED_CAPABILITY, `channel "${channel}" cannot ${action}: ${named}; ${hint}`)
    }
    return fail(
      UNSUPPORTED_CAPABILITY,
      `channel "${channel}" declares capabilities.${capability}, but this build carries no sender for it yet`,
    )
  }

  /** History is two answers in one field, so it is asked separately. */
  #declares(channel: string, capability: 'text' | 'mention' | 'reply' | 'recall' | 'history' | 'stream'): boolean {
    const caps = this.#capabilities(channel)
    if (caps === undefined) return false
    if (capability === 'history') return caps.history.group || caps.history.private
    return caps[capability] === true
  }

  /** A media call asks two questions: can this transport send the type, and from the source it was given. */
  refuseMedia(
    request: { channel?: string | undefined; target?: string | undefined },
    sessionId: string | undefined,
    type: MediaType,
    source: 'url' | 'handle',
    action: string,
    hint: string,
  ): CapabilityFailure {
    const addressed = this.#router.resolve(request, sessionId)
    if ('ok' in addressed) return addressed
    const channel = addressed.channel.channel
    const capability = type === 'video' ? undefined : this.#capabilities(channel)?.[type]
    if (capability?.out !== true) {
      return fail(UNSUPPORTED_CAPABILITY, `channel "${channel}" cannot ${action}: capabilities.${type}.out is false; ${hint}`)
    }
    const from = source === 'url' ? capability.fromUrl : capability.fromHandle
    if (from !== true) {
      return fail(
        UNSUPPORTED_CAPABILITY,
        `channel "${channel}" cannot ${action}: capabilities.${type}.${source === 'url' ? 'fromUrl' : 'fromHandle'} is false; ${hint}`,
      )
    }
    return fail(
      UNSUPPORTED_CAPABILITY,
      `channel "${channel}" declares capabilities.${type}, but this build carries no sender for it yet`,
    )
  }
}

const URL_PROBLEM = `url must be an http(s) address of at most ${MEDIA_URL_MAX} characters, without credentials.`
const HANDLE_PROBLEM = `handle must be a printable token of at most ${HANDLE_MAX} characters, without whitespace, "]", or "=".`
const NAME_PROBLEM = 'name must be a non-empty file name of at most 128 characters without control characters.'

function urlProblem(url: unknown): string | undefined {
  if (typeof url !== 'string' || url.trim().length === 0) return 'url must be a non-empty string.'
  if (!/^https?:\/\//i.test(url.trim())) {
    return `url must be an http(s) address the channel can fetch, not "${url.trim()}". A transport cannot read a local path.`
  }
  return undefined
}


function fileNameProblem(name: unknown): string | undefined {
  if (typeof name !== 'string' || name.trim().length === 0) return NAME_PROBLEM
  const points = Array.from(name)
  if (points.length > 128) return NAME_PROBLEM
  for (const char of points) {
    const code = char.codePointAt(0) ?? 0
    if (code <= 0x1f || code === 0x7f) return NAME_PROBLEM
  }
  return undefined
}

function handleArgumentProblem(handle: unknown): string | undefined {
  if (typeof handle !== 'string') return HANDLE_PROBLEM
  if (handleProblem(handle) !== undefined) return HANDLE_PROBLEM
  for (const char of handle) {
    if (char === ']' || char === '=') return HANDLE_PROBLEM
  }
  return undefined
}

/** Sends an image to an address; this version has no image sender, so it answers why. */
export function createSendImage(gate: CapabilityGate) {
  return defineTool({
    name: 'send_image',
    description:
      'Send an image from an http(s) url to an address on one channel. A caption rides the same text field a message uses. This build takes the image from a url only; a handle from a turn is not a source for send_image yet.',
    parameters: {
      url: { type: 'string', required: true, description: 'An http(s) address the channel fetches; a local path is not readable by a transport.' },
      caption: { type: 'string', description: 'One optional line to send beside the image.' },
      channel: { type: 'string', description: CHANNEL_PARAM },
      target: { type: 'string', description: TARGET_PARAM },
      idempotencyKey: { type: 'string', description: 'Repeat this call safely within ten minutes; only a delivered send holds the key.' },
    },
    output: {
      schema: { type: 'string' as const },
      render: (_args: unknown, value: unknown) => [{ type: 'text' as const, text: String(value) }],
    },
    async execute(
      args: { url: string; caption?: string; channel?: string; target?: string; idempotencyKey?: string },
      exec: { agent?: { id?: string } },
    ): Promise<string> {
      const problem = urlProblem(args.url)
      if (problem !== undefined) return JSON.stringify(fail('unsupported_argument', problem))
      return JSON.stringify(await gate.sendImage(args, exec?.agent?.id))
    },
  })
}

/** Sends a voice message from an http(s) url, or from a handle this instance received. */
export function createSendVoice(gate: CapabilityGate) {
  return defineTool({
    name: 'send_voice',
    description:
      'Send a voice message to an address on one channel, from an http(s) url or from a handle this instance received. A local path is not readable by a transport.',
    parameters: {
      url: { type: 'string', description: 'An http(s) address the channel fetches; give exactly one of url or handle.' },
      handle: { type: 'string', description: 'A handle this instance received, printed beside the voice in the turn; give exactly one of url or handle.' },
      channel: { type: 'string', description: CHANNEL_PARAM },
      target: { type: 'string', description: TARGET_PARAM },
      idempotencyKey: { type: 'string', description: 'Repeat this call safely within ten minutes; only a delivered send holds the key.' },
    },
    output: {
      schema: { type: 'string' as const },
      render: (_args: unknown, value: unknown) => [{ type: 'text' as const, text: String(value) }],
    },
    async execute(
      args: { url?: string; handle?: string; channel?: string; target?: string; idempotencyKey?: string },
      exec: { agent?: { id?: string } },
    ): Promise<string> {
      return JSON.stringify(await gate.sendVoice(args, exec?.agent?.id))
    },
  })
}

/** Sends a file from an http(s) url or a handle this instance received; the receiver's name travels with it. */
export function createSendFile(gate: CapabilityGate) {
  return defineTool({
    name: 'send_file',
    description:
      'Send a file to an address on one channel, from an http(s) url or from a handle this instance received; the receiver sees it under `name`. A local path is not readable by a transport.',
    parameters: {
      url: { type: 'string', description: 'An http(s) address the channel fetches; give exactly one of url or handle.' },
      handle: { type: 'string', description: 'A handle this instance received, printed beside the file in the turn; give exactly one of url or handle.' },
      name: { type: 'string', required: true, description: 'The file name the receiver sees, 1 to 128 characters.' },
      channel: { type: 'string', description: CHANNEL_PARAM },
      target: { type: 'string', description: TARGET_PARAM },
      idempotencyKey: { type: 'string', description: 'Repeat this call safely within ten minutes; only a delivered send holds the key.' },
    },
    output: {
      schema: { type: 'string' as const },
      render: (_args: unknown, value: unknown) => [{ type: 'text' as const, text: String(value) }],
    },
    async execute(
      args: { url?: string; handle?: string; name: string; channel?: string; target?: string; idempotencyKey?: string },
      exec: { agent?: { id?: string } },
    ): Promise<string> {
      return JSON.stringify(await gate.sendFile(args, exec?.agent?.id))
    },
  })
}

/** How many messages a history call asks for when it names no limit, and the most it may ask. */
export const DEFAULT_HISTORY_LIMIT = 50
export const HISTORY_LIMIT_MAX = 200

function historyLimit(value: number | undefined): { ok: true; limit: number } | { ok: false; reason: string } {
  if (value === undefined) return { ok: true, limit: DEFAULT_HISTORY_LIMIT }
  if (!Number.isInteger(value) || value < 1 || value > HISTORY_LIMIT_MAX) {
    return { ok: false, reason: `limit must be a whole number between 1 and ${HISTORY_LIMIT_MAX}.` }
  }
  return { ok: true, limit: value }
}

/** Reads earlier messages from an address, one page at a time. */
export function createReadHistory(gate: CapabilityGate) {
  return defineTool({
    name: 'read_history',
    description:
      'Read earlier messages from an address on one channel, newest page first. The answer names the cursor to ask for the page before it. This channel must be able to page history; otherwise the call explains why.',
    parameters: {
      channel: { type: 'string', description: READ_CHANNEL_PARAM },
      target: { type: 'string', description: TARGET_PARAM },
      limit: { type: 'number', description: `How many messages this page asks for; a whole number between 1 and ${HISTORY_LIMIT_MAX}, default ${DEFAULT_HISTORY_LIMIT}.` },
      before: { type: 'string', description: 'The cursor the previous page answered with; omit for the newest page.' },
    },
    output: {
      schema: { type: 'string' as const },
      render: (_args: unknown, value: unknown) => [{ type: 'text' as const, text: String(value) }],
    },
    async execute(
      args: { channel?: string; target?: string; limit?: number; before?: string },
      exec: { agent?: { id?: string } },
    ): Promise<string> {
      const sized = historyLimit(args.limit)
      if (!sized.ok) return JSON.stringify(fail('unsupported_argument', sized.reason))
      const answered = await gate.readHistory(args, exec?.agent?.id, {
        limit: sized.limit,
        ...(args.before === undefined ? {} : { before: args.before }),
      })
      return JSON.stringify(answered)
    },
  })
}

export type SendImageTool = ReturnType<typeof createSendImage>
export type SendVoiceTool = ReturnType<typeof createSendVoice>
export type SendFileTool = ReturnType<typeof createSendFile>
export type ReadHistoryTool = ReturnType<typeof createReadHistory>