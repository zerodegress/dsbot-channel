import { randomUUID } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import Schema from '@deepseek-ai/schemastery'
import { MOUNT_SERVICE, REGISTRY_SERVICE, checkAdapterKind } from './adapter-registry.js'
import type { AdapterRegistry, RegisteredAdapter } from './adapter-registry.js'
import type { AdapterMount } from './adapter-registry.js'
import { budgetVerdictOf, buildPipeline } from './build-pipeline.js'
import type { PipelineDeps } from './build-pipeline.js'
import { DEFAULT_HARD_LIMIT, createLedger } from './budget-config.js'
import type { BudgetConfig } from './budget-config.js'
import type { Hold } from './budget-ledger.js'
import { ClosedChains } from './chain-closer.js'
import { buildIdentity } from './identity.js'
import type { IdentityGraph, MountedAccountSpace } from './identity.js'
import { OwnRecent } from './own-recent.js'
import { ContextBuffer, DEFAULT_CONTEXT_CHARS, DEFAULT_CONTEXT_MESSAGES, renderContext } from './context-buffer.js'
import { mediaInline } from './media-line.js'
import { provenanceLine } from './provenance.js'
import type { ContextLimits } from './context-buffer.js'
import type { CapabilitySet } from './adapter-status.js'
import { ConfigError, validateConfig } from './config.js'
import type { AdapterCheckSettings, AdapterHandle, ChannelAdapter, InboundMessage, InboundVerdict } from './contract.js'
import { CHAIN_ID_MAX, GUIDANCE_MAX, REPLY_TARGET_MAX, REQUEST_ID_MAX, SESSION_KEY_MAX, tokenProblem } from './contract.js'
import { SOURCE_KIND_MAX } from './event-types.js'
import { createDeclineTool, createNoReplyTool } from './control-tools.js'
import type { ControlPorts, TurnRef } from './control-tools.js'
import { createImpressionForget, createImpressionGet, createImpressionPut } from './impression-tools.js'
import type { ImpressionPorts } from './impression-tools.js'
import { pickImpressions, renderImpressionBlock } from './impression-block.js'
import { importMemory } from './impression-import.js'
import { DEFAULT_IMPRESSION_CHARS, ImpressionStore, readImpressionsConfig, readImpressionsTurn } from './impressions.js'
import type { Impression, ImpressionImport, ImpressionsTurn } from './impressions.js'
import { ChainGuard, KeyGuard } from './event-keys.js'
import { InboundGate } from './inbound-gate.js'
import type { GroupBotPolicy } from './inbound-gate.js'
import { GROUP_BOT_POLICIES } from './inbound-gate.js'
import { InjectionLedger, TOOL_MODE_NOTICE, TOOL_MODE_NOTICE_MAX } from './inbound-guidance.js'
import { usageSnapshot } from './usage-view.js'
import type { BotLedger } from './usage-view.js'
import { AnchorTurnError, PeerSessions } from './peer-sessions.js'
import { BotRosterMissing, SessionAnchor, botNameOf, botOfSession, defaultBotStatePath, readBots } from './bot-sessions.js'
import type { BotRecord } from './bot-sessions.js'
import type { ModelRoute, SessionControllerLike, SessionEventLike } from './peer-sessions.js'
import type { NodeContext, PipelineEvent } from './pipeline.js'
import { unboundRuleReason } from './pipeline-bindable.js'
import type { PipelineNodeSpec, PipelineSettings } from './pipeline-config.js'
import { contextProblems } from './judge-question.js'
import { DEFAULT_PIPELINE } from './pipeline-config.js'
import type { PipelineLayer, PipelineScopes } from './pipeline-scopes.js'
import { resolveAndCheck, resolvePipeline } from './pipeline-scopes.js'
import { compilePolicy } from './policy-config.js'
import { compileDelivery } from './delivery.js'
import type { Delivery } from './delivery.js'
import { compileReply } from './reply-config.js'
import type { ReplyFacts } from './reply-config.js'
import type { PolicyConfig } from './policy-config.js'
import { PushRouter, createSendText } from './push-tool.js'
import { CapabilityGate, createReadHistory, createSendFile, createSendImage, createSendVoice } from './capability-tools.js'
import type { PushChannel, PushSource, SendTextTool } from './push-tool.js'
import type { BotScope } from './session-pipeline.js'
import { SessionPipelines } from './session-pipeline.js'
import { TurnBilling } from './turn-billing.js'
import { TurnStats } from './turn-stats.js'
import { TurnWindows } from './turn-window.js'
import type { TurnOutcome } from './turn-stats.js'
import { createWarn } from './warn.js'
import { registerSkill } from './skill-asset.js'

export interface PolicySettings extends PolicyConfig {
  relayLimit: number
  relayResetMs: number
  /** A group message must name this bot or everyone before it may start a turn. */
  requireMention: boolean
  /** How a bot's group message is treated; absent means `whenMentioned`. */
  groupBots?: GroupBotPolicy | undefined
  budget?: BudgetConfig | undefined
}

/** The non-message classes a profile may let start a turn; a meta event or a self echo never can. */
/** The transport classes core knows how to turn on; an action class is the adapter's own. */
const TURNABLE_EVENTS = [
  'notice.group_recall',
  'notice.friend_recall',
  'notice.group_ban',
  'notice.group_lift_ban',
  'notice.group_increase',
  'notice.group_decrease',
  'notice.group_admin',
  'notice.group_upload',
  'notice.group_card',
  'notice.notify',
  'request.friend',
  'request.group',
] as const

export interface AdapterConfig {
  kind?: string
  channel: string
  /** The identity this adapter reports as; a pinned adapter uses its channel. */
  botName: string
  /** What the adapter anchors to: the Bot's current segment, or one pinned session. */
  anchor: 'bot' | 'session'
  /** The session a pinned adapter uses; present when anchor is "session". */
  session?: string
  /** The model the resolved session runs on, as `provider/model`. */
  model?: string
  /** How this adapter answers; the keys it writes replace the top-level block's keys whole. */
  reply?: unknown
  /** How this adapter's messages gather; the keys it writes replace the top-level block's keys whole. */
  turn?: unknown
  /** How this adapter splits and paces a reply; the keys it writes replace the top-level block's keys whole. */
  delivery?: unknown
  policy: PolicySettings
  pipeline?: PipelineLayer | undefined
  /** Which non-message event classes may start a turn; empty by default, and adapter-level only: the names come from one transport. */
  events?: { turn?: string[] | undefined } | undefined
  status?: boolean
  /** The transport block; only the adapter of this kind reads it. */
  transport?: Record<string, unknown>
}

export interface ChannelConfig {
  adapters: AdapterConfig[]
  pipeline: PipelineSettings & { global: PipelineNodeSpec[] }
  /** How a turn answers: auto lets it write, tool requires a tool call. */
  reply?: unknown
  /** How messages arrive at a turn: one by one, or a short window merged into one. */
  turn?: unknown
  /** The default policy every adapter starts from; an adapter replaces the keys it writes. */
  policy?: unknown
  /** The default split and pacing every adapter starts from; an adapter replaces the keys it writes. */
  delivery?: unknown
  /** Who an account belongs to: declared bindings, validated at mount. */
  identity?: unknown
  /** Where this bot's notes live; absent means the feature is off. */
  impressions?: unknown
  /** Whether the packaged skill is registered with the host; on unless turned off. */
  skill?: boolean | undefined
}

export interface TurnSettings {
  /** A window shorter than this many milliseconds keeps the one-message-one-turn behaviour. */
  coalesceMs: number
  maxBatch: number
  maxChars: number
  /** What a turn may read of the messages it did not answer. */
  context: ContextLimits
  /** How much text the impressions block may spend; zero leaves the block out. */
  impressions: ImpressionsTurn
}

export const DEFAULT_TURN: TurnSettings = {
  coalesceMs: 0,
  maxBatch: 10,
  maxChars: 8000,
  context: { messages: DEFAULT_CONTEXT_MESSAGES, chars: DEFAULT_CONTEXT_CHARS },
  impressions: { chars: DEFAULT_IMPRESSION_CHARS },
}

/** How many distinct read failures one mount remembers before it forgets the oldest. */
export const IMPRESSION_READ_WARNINGS_MAX = 256

const nodeSpecSchema = Schema.object({
  id: Schema.string().required(),
  type: Schema.string().required(),
  restrictSkip: Schema.any(),
  mayRestrict: Schema.boolean(),
  question: Schema.any(),
  context: Schema.any(),
  probability: Schema.number(),
  outcome: Schema.string(),
  allowAtLeast: Schema.number(),
  belowThreshold: Schema.string(),
  test: Schema.any(),
  when: Schema.any(),
})



export const adapterSchema = Schema.object({
        kind: Schema.string().default('p2p'),
        channel: Schema.string().required(),
        botName: Schema.string(),
        session: Schema.string(),
        cwd: Schema.any(),
        agentPreset: Schema.any(),
        model: Schema.string(),
        reply: Schema.any(),
        turn: Schema.any(),
        delivery: Schema.any(),
        policy: Schema.object({
          relayLimit: Schema.number().default(3),
          requireMention: Schema.boolean().default(false),
          groupBots: Schema.string(),
          relayResetMs: Schema.number().default(300_000),
          deny: Schema.object({
            words: Schema.array(Schema.string()).default([]),
            regexes: Schema.array(Schema.string()).default([]),
          }).default({}),
          allow: Schema.object({
            peers: Schema.array(Schema.string()).default([]),
          }).default({}),
          budget: Schema.object({
            capacity: Schema.number(),
            hardLimit: Schema.number(),
            restrictAt: Schema.number(),
          }).default(undefined as never),
        }).default({}),
        pipeline: Schema.any(),
        events: Schema.object({ turn: Schema.array(Schema.string()).default([]) }).default({}),
        status: Schema.boolean().default(true),
        transport: Schema.any(),
})

/* eslint-disable @typescript-eslint/no-explicit-any */
export const Config: any = Schema.object({
  pipeline: Schema.object({
    global: Schema.array(nodeSpecSchema).default([]),
    maxTurnMs: Schema.number().default(DEFAULT_PIPELINE.maxTurnMs),
    judgeTimeoutMs: Schema.number().default(DEFAULT_PIPELINE.judgeTimeoutMs),
    judgePoints: Schema.number().default(DEFAULT_PIPELINE.judgePoints),
  }).default({}),
  /** Nested shape, enum and regex checks live in reply-config; this schema only claims the key. */
  reply: Schema.any(),
  identity: Schema.any(),
  impressions: Schema.any(),
  skill: Schema.boolean().default(true),
  policy: Schema.any(),
  delivery: Schema.any(),
  turn: Schema.object({
    coalesceMs: Schema.number(),
    maxBatch: Schema.number(),
    maxChars: Schema.number(),
    context: Schema.object({
      messages: Schema.number(),
      chars: Schema.number(),
    }),
    impressions: Schema.any(),
  }),
})
/* eslint-enable @typescript-eslint/no-explicit-any */

function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>).sort(([left], [right]) => left.localeCompare(right))
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${stable(item)}`).join(',')}}`
  }
  return JSON.stringify(value) ?? 'undefined'
}

/** The nodes a profile declares, or undefined when it declares no layer at all. */
function declaredNodes(config: ChannelConfig, adapter: AdapterConfig): PipelineNodeSpec[] | undefined {
  if (config.pipeline.global.length === 0 && adapter.pipeline === undefined) return undefined
  const scopes: PipelineScopes = {
    global: config.pipeline.global,
    ...(adapter.pipeline === undefined ? {} : { bot: adapter.pipeline }),
  }
  return resolvePipeline(scopes).nodes
}

/** Every pipeline a profile can run: the global one, or each bot's layer over it. */
function pipelineScopesOf(config: ChannelConfig): PipelineScopes[] {
  const layers = new Map<string, PipelineLayer>()
  for (const adapter of config.adapters) {
    const layer = adapter.pipeline
    if (layer === undefined) continue
    if (!layers.has(adapter.botName)) layers.set(adapter.botName, layer)
  }
  return layers.size === 0
    ? [{ global: config.pipeline.global }]
    : [...layers.values()].map((bot) => ({ global: config.pipeline.global, bot }))
}

/** Fills the turn block from its defaults and refuses a window nothing can honour. */
export function checkTurnSettings(
  raw:
    | {
        coalesceMs?: number | undefined
        maxBatch?: number | undefined
        maxChars?: number | undefined
        context?: { messages?: number | undefined; chars?: number | undefined } | undefined
        impressions?: unknown
      }
    | undefined,
): TurnSettings {
  const turn: TurnSettings = {
    coalesceMs: raw?.coalesceMs ?? DEFAULT_TURN.coalesceMs,
    maxBatch: raw?.maxBatch ?? DEFAULT_TURN.maxBatch,
    maxChars: raw?.maxChars ?? DEFAULT_TURN.maxChars,
    context: {
      messages: raw?.context?.messages ?? DEFAULT_TURN.context.messages,
      chars: raw?.context?.chars ?? DEFAULT_TURN.context.chars,
    },
    impressions: readImpressionsTurn(raw?.impressions),
  }
  if (!Number.isInteger(turn.coalesceMs) || turn.coalesceMs < 0) {
    throw new ConfigError(`turn.coalesceMs must be a whole number of milliseconds, at least 0: ${turn.coalesceMs}`, [
      'turn',
      'coalesceMs',
    ])
  }
  if (!Number.isInteger(turn.maxBatch) || turn.maxBatch < 1 || turn.maxBatch > 50) {
    throw new ConfigError(`turn.maxBatch must be a whole number between 1 and 50: ${turn.maxBatch}`, ['turn', 'maxBatch'])
  }
  if (!Number.isInteger(turn.maxChars) || turn.maxChars < 100) {
    throw new ConfigError(`turn.maxChars must be a whole number of at least 100: ${turn.maxChars}`, ['turn', 'maxChars'])
  }
  if (!Number.isInteger(turn.context.messages) || turn.context.messages < 0 || turn.context.messages > 50) {
    throw new ConfigError(`turn.context.messages must be a whole number between 0 and 50: ${turn.context.messages}`, [
      'turn',
      'context',
      'messages',
    ])
  }
  if (!Number.isInteger(turn.context.chars) || turn.context.chars < 100 || turn.context.chars > 20_000) {
    throw new ConfigError(`turn.context.chars must be a whole number between 100 and 20000: ${turn.context.chars}`, [
      'turn',
      'context',
      'chars',
    ])
  }
  return turn
}

/** A one-time import must land on a person the graph declares or a session this profile can carry. */
function checkImportSubject(
  block: ImpressionImport,
  identity: IdentityGraph,
  channels: readonly MountedChannel[],
  warn: (message: string) => void,
): void {
  const target = block.as
  if ('personId' in target) {
    const node = identity.nodes.find((entry) => entry.id === target.personId)
    if (node === undefined) {
      throw new ConfigError(`impressions.import.as names an undeclared person: ${target.personId}`, [
        'impressions',
        'import',
        'as',
        'personId',
      ])
    }
    if (node.kind !== 'person') {
      throw new ConfigError(`impressions.import.as names a bot node, not a person: ${target.personId}`, [
        'impressions',
        'import',
        'as',
        'personId',
      ])
    }
    return
  }
  const split = target.groupKey.indexOf('|')
  if (split <= 0 || split === target.groupKey.length - 1) {
    throw new ConfigError(`impressions.import.as.groupKey must be "<channel>|<sessionKey>": ${target.groupKey}`, [
      'impressions',
      'import',
      'as',
      'groupKey',
    ])
  }
  const channelName = target.groupKey.slice(0, split)
  const sessionKey = target.groupKey.slice(split + 1)
  const mounted = channels.find((entry) => entry.config.channel === channelName)
  if (mounted === undefined) {
    throw new ConfigError(`impressions.import.as names an unmounted channel: ${channelName}`, [
      'impressions',
      'import',
      'as',
      'groupKey',
    ])
  }
  const problem = mounted.adapter.checkSessionKey(sessionKey)
  if (problem !== undefined) {
    throw new ConfigError(`impressions.import.as names a session key this adapter refuses: ${problem}`, [
      'impressions',
      'import',
      'as',
      'groupKey',
    ])
  }
  if (mounted.adapter.sessionScope === undefined) {
    warn(
      `dsbot-channel: adapter "${channelName}" cannot name the scope of its session keys; the imported notes may never be injected`,
    )
    return
  }
  const scope = mounted.adapter.sessionScope(sessionKey)
  if (scope !== 'group') {
    throw new ConfigError(
      `impressions.import.as.groupKey names a ${scope ?? 'unknown'} session, not a group: ${target.groupKey}`,
      ['impressions', 'import', 'as', 'groupKey'],
    )
  }
}

/** Refuses a turn timing no pipeline can run with. */
export function checkPipelineSettings(settings: PipelineSettings): void {
  for (const field of ['maxTurnMs', 'judgeTimeoutMs'] as const) {
    const value = settings[field]
    if (!Number.isInteger(value) || value < 1) {
      throw new ConfigError(
        `${field} must be a whole number of milliseconds, at least 1: ${value}`,
        ['pipeline', field],
      )
    }
  }
  if (!Number.isInteger(settings.judgePoints) || settings.judgePoints < 0) {
    throw new ConfigError(
      `judgePoints must be a whole number of points, at least 0: ${settings.judgePoints}`,
      ['pipeline', 'judgePoints'],
    )
  }
  if (settings.judgeTimeoutMs > settings.maxTurnMs) {
    throw new ConfigError(
      `judgeTimeoutMs must not exceed maxTurnMs: ${settings.judgeTimeoutMs} > ${settings.maxTurnMs}`,
      ['pipeline', 'judgeTimeoutMs'],
    )
  }
}

/** Refuses a pipeline that cannot load, and reports the ones that only look wrong. */
export function checkPipelineScopes(
  config: ChannelConfig,
  warn: (message: string) => void,
  written: (adapter: AdapterConfig) => Record<string, unknown> | undefined = (adapter) => ({
    policy: adapter.policy,
    reply: adapter.reply,
  }),
  globalPolicy: unknown = config.policy,
): void {
  const layers = new Map<string, PipelineLayer>()
  for (const adapter of config.adapters) {
    const layer = adapter.pipeline
    if (layer === undefined) continue
    const seen = layers.get(adapter.botName)
    if (seen === undefined) {
      layers.set(adapter.botName, layer)
      continue
    }
    if (stable(seen) !== stable(layer)) {
      throw new ConfigError(
        `two adapters answer for bot "${adapter.botName}" with different pipeline layers; one bot runs one pipeline`,
        ['adapters'],
      )
    }
  }
  const scopes: PipelineScopes[] =
    layers.size === 0
      ? [{ global: config.pipeline.global }]
      : [...layers.values()].map((bot) => ({ global: config.pipeline.global, bot }))
  const fatal: string[] = []
  const warnings = new Set<string>()
  for (const one of scopes) {
    const report = resolveAndCheck(one)
    fatal.push(...report.layer.fatal, ...report.pipeline.fatal)
    for (const warning of [...report.layer.warnings, ...report.pipeline.warnings]) warnings.add(warning)
  }
  const sources: (AdapterConfig | undefined)[] = config.adapters.length === 0 ? [undefined] : config.adapters
  for (const adapter of sources) {
    const nodes =
      adapter === undefined
        ? config.pipeline.global.length === 0
          ? undefined
          : config.pipeline.global
        : declaredNodes(config, adapter)
    if (nodes === undefined) continue
    const rules = adapter === undefined ? undefined : compilePolicy(effectivePolicy(globalPolicy, written(adapter)?.policy)).deps
    const whose = adapter?.botName ? `bot "${adapter.botName}": ` : ''
    const bindings = {
      deny: (rules?.denyRules ?? []).length > 0,
      allow: (rules?.allowRules ?? []).length > 0,
    }
    for (const node of nodes) {
      const reason = unboundRuleReason(node, bindings)
      if (reason !== undefined) fatal.push(`${whose}${reason}`)
      if (node.type !== 'budget') continue
      const policy = adapter === undefined ? globalPolicy : effectivePolicy(globalPolicy, written(adapter)?.policy)
      const block = asRecord(policy).budget as { restrictAt?: number } | undefined
      if (block === undefined) fatal.push(`${whose}a budget node needs policy.budget`)
      if (node.mayRestrict === true) {
        if (block?.restrictAt === undefined) fatal.push(`node "${node.id}": mayRestrict needs policy.budget.restrictAt`)
        if ((node.restrictSkip ?? []).length === 0) {
          fatal.push(`node "${node.id}": mayRestrict needs a non-empty restrictSkip`)
        }
      } else if (node.restrictSkip !== undefined) {
        fatal.push(`node "${node.id}": restrictSkip has no effect without mayRestrict`)
      }
    }
  }
  const problems = [...new Set(fatal)]
  if (problems.length > 0) throw new ConfigError(`the pipeline cannot load: ${problems.join('; ')}`, ['pipeline'])
  for (const warning of warnings) warn(`dsbot-channel: pipeline warning: ${warning}`)
}

/** Collects what the host knows per bot: the pipeline it runs and the rules it can match. */
interface BotFacts extends BotScope {
  /** The dependencies the base pipeline is bound with, taken from the adapter that supplied it. */
  deps: PipelineDeps
}

function botScopes(
  config: ChannelConfig,
  written: (adapter: AdapterConfig) => Record<string, unknown> | undefined,
  globalPolicy: unknown,
): Map<string, BotFacts> {
  const bots = new Map<string, BotFacts>()
  for (const adapter of config.adapters) {
    const seen = bots.get(adapter.botName)
    const compiled = compilePolicy(effectivePolicy(globalPolicy, written(adapter)?.policy))
    const deny = (compiled.deps.denyRules ?? []).length > 0
    const allow = (compiled.deps.allowRules ?? []).length > 0
    const base = declaredNodes(config, adapter) ?? compiled.specs
    if (seen === undefined) {
      bots.set(adapter.botName, { base, denyRules: deny, allowRules: allow, prepare: false, deps: compiled.deps })
      continue
    }
    if (stable(seen.base) !== stable(base)) {
      throw new ConfigError(
        `two adapters answer for bot "${adapter.botName}" with different pipelines; one bot runs one pipeline`,
        ['adapters'],
      )
    }
    if (stable(seen.deps) !== stable(compiled.deps)) {
      throw new ConfigError(
        `two adapters answer for bot "${adapter.botName}" with different rules; one bot runs one pipeline`,
        ['adapters'],
      )
    }
    seen.denyRules &&= deny
    seen.allowRules &&= allow
  }
  return bots
}

/** Refuses a transport that takes its own policy out of the core block. */
/** The policy checks a block has to pass, wherever that block was written. */
function checkPolicyValues(
  policy: Record<string, unknown>,
  path: (field: string) => string[],
): void {
  const relayLimit = policy.relayLimit as number | undefined
  const relayResetMs = policy.relayResetMs as number | undefined
  if (relayLimit !== undefined && (!Number.isInteger(relayLimit) || relayLimit < 1)) {
    throw new ConfigError(`relayLimit must be a whole number of rounds, at least 1: ${relayLimit}`, path('relayLimit'))
  }
  if (relayResetMs !== undefined && (!Number.isInteger(relayResetMs) || relayResetMs < 1)) {
    throw new ConfigError(
      `relayResetMs must be a whole number of milliseconds, at least 1: ${relayResetMs}`,
      path('relayResetMs'),
    )
  }
  const groupBots = policy.groupBots as string | undefined
  if (groupBots !== undefined && !GROUP_BOT_POLICIES.includes(groupBots as (typeof GROUP_BOT_POLICIES)[number])) {
    throw new ConfigError(
      `policy.groupBots must be one of ${GROUP_BOT_POLICIES.join(', ')}: ${String(groupBots)}`,
      path('groupBots'),
    )
  }
  const budget = policy.budget as { capacity?: number; hardLimit?: number } | undefined
  if (budget !== undefined && budget.capacity === undefined) {
    throw new ConfigError('policy.budget.capacity is required', path('budget.capacity'))
  }
  if (budget?.capacity !== undefined && (!Number.isInteger(budget.capacity) || budget.capacity < 1)) {
    throw new ConfigError(
      `budget capacity must be a whole number of points, at least 1: ${budget.capacity}`,
      path('budget.capacity'),
    )
  }
  if (budget?.hardLimit !== undefined && (!Number.isFinite(budget.hardLimit) || budget.hardLimit <= 0 || budget.hardLimit > 1)) {
    throw new ConfigError(
      `budget hardLimit must be above 0 and at most 1: ${budget.hardLimit}`,
      path('budget.hardLimit'),
    )
  }
  const restrictAt = (budget as { restrictAt?: number } | undefined)?.restrictAt
  if (restrictAt !== undefined) {
    const ceiling = budget?.hardLimit ?? DEFAULT_HARD_LIMIT
    if (!Number.isFinite(restrictAt) || restrictAt <= 0 || restrictAt >= ceiling) {
      throw new ConfigError(
        `budget restrictAt must be above 0 and below hardLimit: ${String(restrictAt)}`,
        path('budget.restrictAt'),
      )
    }
  }
}

/** Binds this turn's hook; the bot level deps stay identical across adapters, which #77 compares.
 *  The node context is not read: the hook sees the event built for this message, not the pipeline's copy. */
function bindPrepare(
  deps: PipelineDeps,
  transport: ChannelAdapter,
  event: PipelineEvent,
  sessionKey: string,
  warn: (message: string) => void,
): PipelineDeps {
  const prepare = transport.prepare
  if (prepare === undefined) return deps
  return {
    ...deps,
    prepare: () => {
      try {
        prepare.call(transport, { event, sessionKey })
      } catch (error) {
        warn(`dsbot-channel: prepare for ${event.eventKey} on ${transport.kind} failed: ${String(error)}`)
      }
    },
  }
}

/** A prepare node runs only when every adapter answering for that bot carries the hook. */
function checkPrepareSupport(bots: Map<string, BotFacts>, channels: readonly MountedChannel[]): void {
  const perBot = new Map<string, MountedChannel[]>()
  for (const channel of channels) {
    const list = perBot.get(channel.config.botName) ?? []
    list.push(channel)
    perBot.set(channel.config.botName, list)
  }
  for (const [bot, facts] of bots) {
    const missing = (perBot.get(bot) ?? []).filter((channel) => typeof channel.adapter.prepare !== 'function')
    facts.prepare = missing.length === 0
    const node = facts.base.find((one) => one.type === 'prepare')
    if (node === undefined || missing.length === 0) continue
    const names = missing.map((channel) => `"${channel.config.channel}" (${channel.adapter.kind})`).join(', ')
    throw new ConfigError(
      `node "${node.id}": bot "${bot}" declares a prepare node, but adapter ${names} cannot prepare; every adapter answering for a bot must carry the hook`,
      ['adapters'],
    )
  }
}

/** One bot speaks with one voice: every adapter answering for it hands core the same guidance. */
function checkGuidance(channels: readonly MountedChannel[]): void {
  const byBot = new Map<string, { peer: string; group: string }>()
  for (const { config, adapter } of channels) {
    const guidance = adapter.guidance
    for (const [field, text] of [
      ['peer', guidance.peer],
      ['group', guidance.group],
    ] as const) {
      if (typeof text !== 'string' || text.length === 0) {
        throw new ConfigError(`guidance.${field} must be a non-empty string`, ['adapters', 'guidance', field])
      }
      if (Array.from(text).length > GUIDANCE_MAX) {
        throw new ConfigError(`guidance.${field} is longer than ${GUIDANCE_MAX} characters`, [
          'adapters',
          'guidance',
          field,
        ])
      }
    }
    const seen = byBot.get(config.botName)
    if (seen === undefined) {
      byBot.set(config.botName, { peer: guidance.peer, group: guidance.group })
      continue
    }
    if (seen.peer !== guidance.peer || seen.group !== guidance.group) {
      throw new ConfigError(
        `two adapters answer for bot "${config.botName}" with different guidance; one bot speaks with one voice`,
        ['adapters'],
      )
    }
  }
}

interface MountedChannel {
  config: AdapterConfig
  adapter: ChannelAdapter
  index: number
  model?: ModelRoute | undefined
}

interface ChannelRuntime {
  channel: MountedChannel
  sessions: PeerSessions
  gate: InboundGate
  billing: TurnBilling
  deps: PipelineDeps
  reply: ReturnType<typeof compileReply>
  turn: TurnSettings
  context: ContextBuffer
  delivery?: Delivery | undefined
  /** Set when the default bot rule had to fall back: warn once, then stay quiet. */
  mentionFallback: { pending: boolean; warned: boolean }
  /** Set when a runtime replacement interrupted a turn: warn once, then stay quiet. */
  replaced: { warned: boolean }
}

function asRecord(raw: unknown): Record<string, unknown> {
  return raw !== null && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {}
}

/** One block merged from the top level and the adapter: a written key replaces that key whole. */
function mergeLayer(
  globalRaw: unknown,
  adapterRaw: unknown,
  prefix: 'reply' | 'turn' | 'policy' | 'delivery',
): { merged: Record<string, unknown>; layers: Record<string, 'global' | 'adapter'> } {
  const merged: Record<string, unknown> = {}
  const layers: Record<string, 'global' | 'adapter'> = {}
  const take = (raw: unknown, from: 'global' | 'adapter'): void => {
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return
    for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
      if (value === undefined) continue
      merged[key] = value
      layers[`${prefix}.${key}`] = from
    }
  }
  take(globalRaw, 'global')
  take(adapterRaw, 'adapter')
  return { merged, layers }
}

function effectivePolicy(
  globalPolicy: unknown,
  writtenPolicy: unknown,
): Parameters<typeof compilePolicy>[0] {
  return mergeLayer(globalPolicy, writtenPolicy, 'policy').merged as Parameters<typeof compilePolicy>[0]
}

/** Refuses an adapter that still names itself twice: `instance` became `channel`. */
function checkMergedName(raw: unknown): void {
  const adapters = (raw as { adapters?: unknown } | null | undefined)?.adapters
  if (!Array.isArray(adapters)) return
  adapters.forEach((adapter, index) => {
    if (adapter === null || typeof adapter !== 'object' || !Object.hasOwn(adapter, 'instance')) return
    throw new ConfigError(
      `adapter ${index}: "instance" was merged into "channel"; name this adapter with "channel" and drop "instance"`,
      ['adapters', String(index), 'instance'],
    )
  })
}

/** Reads the profile, pointing an old `p2p` key at the block that replaced it. */
/** What a profile writes per adapter, before the anchor picks one of the two names. */
interface RawAdapterConfig extends Omit<AdapterConfig, 'botName' | 'anchor'> {
  botName?: string
  cwd?: unknown
  agentPreset?: unknown
}

interface RawChannelConfig extends Omit<ChannelConfig, 'adapters'> {
  adapters: RawAdapterConfig[]
}

/** Reads each adapter's anchor once: exactly one of botName and session, and no removed fields. */
export function normalizeConfig(config: RawChannelConfig): ChannelConfig {
  const adapters = (config.adapters ?? []).map((adapter, index) => {
    const path = (field: string): string[] => ['adapters', String(index), field]
    for (const field of ['cwd', 'agentPreset'] as const) {
      if (adapter[field] === undefined) continue
      throw new ConfigError(
        `${field} is no longer supported: sessions are never created; use botName or session`,
        path(field),
      )
    }
    const botName = adapter.botName
    const session = adapter.session
    if (botName !== undefined && botName.trim().length === 0) {
      throw new ConfigError('botName must be a non-empty string', path('botName'))
    }
    if (session !== undefined && session.trim().length === 0) {
      throw new ConfigError('session must be a non-empty string', path('session'))
    }
    if (botName !== undefined && session !== undefined) {
      throw new ConfigError('an adapter names botName or session, not both', path('session'))
    }
    if (botName === undefined && session === undefined) {
      throw new ConfigError('an adapter needs botName or session', path('botName'))
    }
    const clean: Record<string, unknown> = { ...adapter }
    delete clean.cwd
    delete clean.agentPreset
    return {
      ...clean,
      botName: botName ?? adapter.channel,
      anchor: session === undefined ? 'bot' : 'session',
    } as AdapterConfig
  })
  return { ...config, adapters }
}

function readConfig(raw: unknown): ChannelConfig {
  checkMergedName(raw)
  try {
    return normalizeConfig(validateConfig<RawChannelConfig>(Config, raw))
  } catch (error) {
    if (error instanceof ConfigError && error.fields.includes('p2p')) {
      throw new ConfigError(
        `${error.message}; the transport block is now named "transport"`,
        error.path,
        error.fields,
      )
    }
    throw error
  }
}

/** Reads the bot roster once and proves what can be proved before any adapter starts. */
async function loadRoster(warn: (message: string) => void): Promise<BotRecord[] | undefined> {
  try {
    return await readBots(defaultBotStatePath())
  } catch (error) {
    if (!(error instanceof BotRosterMissing)) {
      warn(`dsbot-channel: the bot roster cannot be read: ${String(error)}`)
    }
    return undefined
  }
}

async function checkAnchors(
  config: ChannelConfig,
  bots: readonly BotRecord[] | undefined,
  warn: (message: string) => void,
): Promise<void> {
  if (bots === undefined) return
  for (const [index, adapter] of config.adapters.entries()) {
    if (adapter.anchor !== 'session' || adapter.session === undefined) continue
    const anchor = new SessionAnchor({
      channel: adapter.channel,
      session: adapter.session,
      adapterIndex: index,
      warn,
    })
    await anchor.mountCheck(bots)
  }
  const followed = new Set(config.adapters.filter((adapter) => adapter.anchor === 'bot').map((adapter) => adapter.botName))
  for (const adapter of config.adapters) {
    if (adapter.anchor !== 'session' || adapter.session === undefined) continue
    const owner = botOfSession(bots, adapter.session)
    if (owner === undefined) continue
    const name = botNameOf(owner)
    const id = typeof owner.id === 'string' ? owner.id : ''
    if (!followed.has(name) && (id === '' || !followed.has(id))) continue
    throw new ConfigError(
      `adapter "${adapter.channel}" pins a session of Bot "${name}", which another adapter follows; one Bot takes one anchor`,
      ['adapters', 'session'],
    )
  }
}

/** Starts only the adapters the profile declares; an empty list starts nothing. */
/** How the window reads time and schedules itself; only tests hand in their own clock. */
interface ChannelDeps {
  now?: (() => number) | undefined
  setTimer?: ((callback: () => void, ms: number) => unknown) | undefined
  clearTimer?: ((handle: unknown) => void) | undefined
  /** The compatibility shell mounted its own `adapters` list, so every instance is here at apply. */
  legacy?: boolean | undefined
}

export async function apply(ctx: Context, raw: unknown): Promise<void> {
  return applyWith(ctx, raw, {})
}

/** Applies the plugin with a skill body the caller resolved, such as the assembled meta file. */
export async function applyWithSkill(
  ctx: Context,
  raw: unknown,
  skillFile: URL,
  options: ChannelDeps = {},
): Promise<void> {
  return applyWith(ctx, raw, options, skillFile)
}

/** Fills the defaults a plugin-configured instance leaves out, so both paths mount the same way. */
function toAdapterConfig(one: RegisteredAdapter): AdapterConfig {
  if ((one as unknown as Record<string, unknown>).instance !== undefined) {
    throw new ConfigError('"instance" was merged into "channel"', [one.channel, 'instance'])
  }
  const { source: _source, ...raw } = one as RegisteredAdapter & { source?: string }
  void _source
  let validated: RawAdapterConfig
  try {
    validated = validateConfig<RawAdapterConfig>(adapterSchema, raw)
  } catch (error) {
    if (error instanceof ConfigError && error.fields.includes('p2p')) {
      throw new ConfigError(
        `${error.message}; the transport block is now named "transport"`,
        error.path,
        error.fields,
      )
    }
    throw error
  }
  const normalized = normalizeConfig({ adapters: [validated] } as unknown as RawChannelConfig).adapters[0]!
  return { ...normalized, kind: one.kind }
}

async function applyWith(
  ctx: Context,
  raw: unknown,
  options: ChannelDeps = {},
  skillFile?: URL,
): Promise<void> {
  const clock = options.now ?? (() => Date.now())
  const setTimer = options.setTimer ?? ((callback: () => void, ms: number) => setTimeout(callback, ms))
  const clearTimer = options.clearTimer ?? ((handle: unknown) => clearTimeout(handle as ReturnType<typeof setTimeout>))
  const registry = ctx.get(REGISTRY_SERVICE) as AdapterRegistry | undefined
  if (registry === undefined) {
    throw new ConfigError(
      `dsbot-channel found no adapter registry: mount "dsbot-channel/registry" before "dsbot-channel"`,
      ['adapters'],
    )
  }
  const config = readConfig(raw)
  const instanceRaw = registry.takeInstances()
  const mountedBy = new Map<string, string>()
  for (const one of instanceRaw) {
    const source = one.source ?? 'a plugin instance'
    const earlier = mountedBy.get(one.channel)
    if (earlier !== undefined) {
      throw new ConfigError(
        `adapter_channel_duplicate: channel "${one.channel}" is declared twice (${earlier} and ${source})`,
        [one.channel],
      )
    }
    mountedBy.set(one.channel, source)
  }
  const instanceConfigs = instanceRaw.map(toAdapterConfig)
  const mounts: AdapterConfig[] = [...instanceConfigs]
  const writtenRaw: unknown[] = [...instanceRaw]
  const effective = { ...config, adapters: mounts }
  const warn = createWarn(ctx)
  const roster = await loadRoster(warn)
  await checkAnchors(effective, roster, warn)
  const written = (adapter: AdapterConfig): Record<string, unknown> | undefined =>
    writtenRaw[mounts.indexOf(adapter)] as Record<string, unknown> | undefined
  const rawProfile = (raw ?? {}) as { reply?: unknown; turn?: unknown; policy?: unknown; delivery?: unknown }
  registerSkill(ctx, config.skill !== false, warn, skillFile)
  const flushFailures = { count: 0 }
  const judgeFailures = { count: 0 }
  const flushSessions = async (when: 'reply' | 'shutdown'): Promise<void> => {
    const service = ctx.get('sessionPersistence') as { flush?: () => Promise<void> } | undefined
    if (typeof service?.flush !== 'function') return
    try {
      await service.flush()
    } catch (error) {
      flushFailures.count += 1
      warn(`dsbot-channel: the session log could not be flushed after ${when}: ${String(error)}`)
    }
  }
  const settings: PipelineSettings = {
    maxTurnMs: config.pipeline.maxTurnMs,
    judgeTimeoutMs: config.pipeline.judgeTimeoutMs,
    judgePoints: config.pipeline.judgePoints,
  }
  checkPipelineSettings(settings)
  checkTurnSettings(config.turn as Parameters<typeof checkTurnSettings>[0])
  checkPipelineScopes(effective, warn, written, rawProfile.policy)
  const bots = botScopes(effective, written, rawProfile.policy)
  const pipelines = new SessionPipelines({ bots })
  const channels: MountedChannel[] = mountAdapters(
    effective,
    settings,
    warn,
    registry,
    (index) => writtenRaw[index] as Record<string, unknown> | undefined,
    rawProfile.policy,
    roster,
  )
  // One live view: the push router and the capability gate read these, so a late mount or an unmount is
  // visible to them at once without rebuilding anything per send.
  const byChannel = new Map<string, MountedChannel>(channels.map((channel) => [channel.config.channel, channel]))
  const pushChannels: PushChannel[] = channels.map((channel) => ({
    channel: channel.config.channel,
    botName: channel.config.botName,
  }))
  let refreshSendText: () => void = () => undefined
  const scoreService = ctx.get('dsbot-channel/score') as
    | { score?: (event: PipelineEvent, context: unknown) => number | Promise<number> }
    | undefined
  const judgeService = ctx.get('dsbot-channel/judge') as
    | {
        judge?: (event: PipelineEvent, context: unknown) => Promise<{ score: number; reason?: string }>
        needsQuestion?: boolean
        maxChars?: number
      }
    | undefined
  const declaredPipelines = pipelineScopesOf(effective).map((scopes) => resolvePipeline(scopes).nodes)
  const declaresJudge = declaredPipelines.some((nodes) => nodes.some((node) => node.type === 'judge'))
  if (declaresJudge && (judgeService === undefined || typeof judgeService.judge !== 'function')) {
    throw new ConfigError(
      'a judge node needs the "dsbot-channel/judge" service: mount a plugin that provides it',
      ['pipeline'],
    )
  }
  const declaresScore = declaredPipelines.some((nodes) => nodes.some((node) => node.type === 'score'))
  if (declaresScore && (scoreService === undefined || typeof scoreService.score !== 'function')) {
    throw new ConfigError(
      'a score node needs the "dsbot-channel/score" service: mount a plugin that provides it',
      ['pipeline'],
    )
  }
  if (declaresJudge && judgeService !== undefined) {
    const needsQuestion = judgeService.needsQuestion === true
    const contextMax = typeof judgeService.maxChars === 'number' ? judgeService.maxChars : 2000
    for (const nodes of declaredPipelines) {
      for (const node of nodes) {
        if (node.type !== 'judge') continue
        if (needsQuestion && node.question === undefined) {
          throw new ConfigError(
            `judge node "${node.id}" names no question, which this provider needs`,
            ['pipeline'],
          )
        }
        if (!needsQuestion && node.question !== undefined) {
          throw new ConfigError(
            `judge node "${node.id}" carries a question this provider does not read`,
            ['pipeline'],
          )
        }
        if (node.context !== undefined) {
          const problems = contextProblems(node.context, contextMax)
          if (problems.length > 0) {
            throw new ConfigError(`judge node "${node.id}": ${problems[0]}`, ['pipeline'])
          }
        }
      }
    }
  }
  // Parsed after the adapters so a binding can be checked against instances that really exist.
  const identityPending = new Map<string, ConfigError>()
  const readIdentity = (defer: boolean): IdentityGraph => {
    identityPending.clear()
    return buildIdentity(
      config.identity,
      accountSpaces(channels),
      warn,
      defer
        ? (error) => {
            identityPending.set(error.path.join('.'), error)
          }
        : undefined,
    )
  }
  let identity = readIdentity(options.legacy !== true)
  let identitySettled = false
  const impressionsConfig = readImpressionsConfig(config.impressions)
  const importPending = new Map<string, ConfigError>()
  const readImportTarget = (): void => {
    importPending.clear()
    if (impressionsConfig?.import === undefined) return
    try {
      checkImportSubject(impressionsConfig.import, identity, channels, warn)
    } catch (error) {
      if (!(error instanceof ConfigError)) throw error
      importPending.set('impressions.import', error)
    }
  }
  if (impressionsConfig?.import !== undefined) {
    if (options.legacy === true) checkImportSubject(impressionsConfig.import, identity, channels, warn)
    else readImportTarget()
  }
  // The gateway may mount before its adapters, so a missing instance is refused before the first request.
  const ensureMounted = (): void => {
    if (identitySettled) return
    identity = readIdentity(true)
    readImportTarget()
    const first = identityPending.values().next().value ?? importPending.values().next().value
    if (first !== undefined) throw first
    identitySettled = true
  }
  checkGuidance(channels)
  checkPrepareSupport(bots, channels)
  const replyOf = (adapter: AdapterConfig): ReturnType<typeof compileReply> =>
    compileReply(mergeLayer(rawProfile.reply, written(adapter)?.reply, 'reply').merged)
  const checkReplyModes = (list: readonly MountedChannel[]): void => {
    for (const channel of list) {
      if (channel.adapter.capabilities.outbound !== false) continue
      if ((channel.config.events?.turn ?? []).length === 0) continue
      if (replyOf(channel.config).alwaysTool) continue
      throw new ConfigError(
        `adapter "${channel.config.channel}" writes no replies and starts turns, so its reply block must always choose "tool"`,
        ['adapters', String(channel.index), 'reply'],
      )
    }
  }
  checkReplyModes(channels)
  // A guard against a future edit to the notice text, not profile validation: the block is core-owned.
  if (TOOL_MODE_NOTICE.length > TOOL_MODE_NOTICE_MAX) {
    throw new ConfigError(`the tool-mode block is longer than ${TOOL_MODE_NOTICE_MAX} characters`, ['reply'])
  }
  type AnyTool =
    | SendTextTool
    | ReturnType<typeof createNoReplyTool>
    | ReturnType<typeof createDeclineTool>
    | ReturnType<typeof createImpressionPut>
    | ReturnType<typeof createImpressionGet>
    | ReturnType<typeof createImpressionForget>
  const tools = ctx.get('tools') as { register: (definition: AnyTool) => () => void } | undefined
  if (mounts.some((adapter) => replyOf(adapter).possibleTool) && (tools === undefined || typeof tools.register !== 'function')) {
    throw new ConfigError('the tools service is required when a profile can choose tool mode', ['reply'])
  }
  if (impressionsConfig !== undefined && (tools === undefined || typeof tools.register !== 'function')) {
    throw new ConfigError('the tools service is required when impressions.dir is set', ['impressions'])
  }
  const byBot = new Map<string, MountedChannel>()
  for (const channel of channels) {
    if (!byBot.has(channel.config.botName)) byBot.set(channel.config.botName, channel)
  }
  ctx.provide('dsbot-channel.pipeline')
  ctx.set('dsbot-channel.pipeline', {
    forSession: (botName: string, key: string, layer: PipelineLayer) => {
      const channel = byBot.get(botName)
      const problem = channel === undefined ? `no adapter answers for bot "${botName}"` : channel.adapter.checkSessionKey(key)
      if (problem !== undefined) throw new ConfigError(problem, ['pipeline'])
      pipelines.forSession(botName, key, layer)
    },
    forgetSession: (botName: string, key: string) => pipelines.forgetSession(botName, key),
    pipelineFor: (botName: string, key?: string) => pipelines.pipelineFor(botName, key),
  })
  const credentials = ctx.get('credentials') as {
    resolve?: (reference: string) => Promise<{ value: string } | undefined>
  }
  if (mounts.length > 0 && typeof credentials?.resolve !== 'function') {
    throw new ConfigError('the credentials service is required to resolve peer secrets', ['adapters'])
  }
  const controller = ctx.get('sessionController') as SessionControllerLike
  if (mounts.length > 0 && (controller === undefined || typeof controller.prompt !== 'function')) {
    throw new ConfigError('the sessionController service is required to run peer messages', ['adapters'])
  }
  const observe = (listener: (sessionId: string, event: SessionEventLike) => void): (() => void) =>
    ctx.on('session/event', (session, event) => listener(session.id, event as unknown as SessionEventLike))
  const sources = new Map<string, PushSource>()
  const ownRecent = new OwnRecent(() => Date.now())
  const chains = new ClosedChains()
  const injected = new InjectionLedger()
  const activeTurns = new Map<string, TurnRef>()
  const windowBuffers: TurnWindows<InboundMessage>[] = []
  const eventKeys = new KeyGuard()
  const chainKeys = new ChainGuard()
  const turns = new TurnStats()
  const impressionReadWarnings = new Map<string, true>()
  const readImpressions = async (
    store: ImpressionStore,
    subjectKind: 'person' | 'group',
    subject: string,
  ): Promise<readonly Impression[]> => {
    const path = store.fileFor(subjectKind, subject)
    const read = await store.read(subjectKind, subject)
    if (read.ok) {
      for (const key of impressionReadWarnings.keys()) {
        if (key.startsWith(`${path}\u0000`)) impressionReadWarnings.delete(key)
      }
      return read.records
    }
    const key = `${path}\u0000${read.reason}`
    if (!impressionReadWarnings.has(key)) {
      if (impressionReadWarnings.size >= IMPRESSION_READ_WARNINGS_MAX) {
        const oldest = impressionReadWarnings.keys().next().value
        if (oldest !== undefined) impressionReadWarnings.delete(oldest)
      }
      impressionReadWarnings.set(key, true)
      warn(`dsbot-channel: could not read ${path}: ${read.reason}`)
    }
    return []
  }
  const impressionStores = new Map<string, ImpressionStore>()
  const importedBots = new Set<string>()
  const importBots = async (): Promise<void> => {
    if (impressionsConfig === undefined || importPending.size > 0) return
    for (const botName of new Set(channels.map((channel) => channel.config.botName))) {
      if (importedBots.has(botName)) continue
      importedBots.add(botName)
      const store = new ImpressionStore({ dir: impressionsConfig.dir, bot: botName, now: clock, warn })
      await store.load()
      if (impressionsConfig.import !== undefined) {
        const outcome = await importMemory({ store, bot: botName, config: impressionsConfig.import, now: clock() })
        if (!outcome.ok) {
          const where = outcome.reason === 'unreadable' ? 'read' : 'store notes read from'
          warn(`dsbot-channel: impression import could not ${where} ${outcome.path}`)
        } else {
          warn(
            `dsbot-channel: imported ${outcome.counts.imported} impressions into bot "${botName}" (${outcome.counts.skipped} lines skipped, ${outcome.counts.overflow} without room, ${outcome.counts.topics} topic files skipped)`,
          )
          if (outcome.counts.overflow > 0) {
            const subject =
              'personId' in impressionsConfig.import.as
                ? impressionsConfig.import.as.personId
                : impressionsConfig.import.as.groupKey
            warn(`dsbot-channel: import found no room for ${outcome.counts.overflow} lines about "${subject}"`)
          }
        }
      }
      await store.renderAtMount()
      impressionStores.set(botName, store)
    }
  }
  await importBots()
  const resolveSecret = async (reference: string): Promise<string | undefined> => {
    const found = await credentials.resolve?.(reference)
    return found?.value
  }

  /** One message as the turn reads it: the provenance line core writes, then the body and its media. */
  const turnLine = (one: InboundMessage, capabilities: CapabilitySet): string => {
    const header = provenanceLine({
      kind: one.source.kind,
      instance: one.source.instance,
      scope: one.source.scope,
      peer: one.source.peer,
      nickname: one.declared.nickname,
      authorId: one.author.senderId,
      authorKind: one.author.kind,
      replyTo: one.transport.isReply ? one.body.replyTo : null,
    })
    const media = mediaInline(one.body.media, {
      owner: { kind: one.source.kind, instance: one.source.instance },
      capabilities,
    })
    const line = media.length === 0 ? one.body.text : one.body.text.length === 0 ? media : `${one.body.text} ${media}`
    return line.length === 0 ? header : `${header} ${line}`
  }

  const runTurn = async (
    runtime: ChannelRuntime,
    message: InboundMessage,
    rest: readonly InboundMessage[] = [],
  ): Promise<void> => {
    const last = rest.length === 0 ? message : rest[rest.length - 1]!
    const { config: adapter, adapter: transport } = runtime.channel
    const turnRef: TurnRef = {
      // The refusal answers the newest message of the batch; the record below uses the first.
      eventId: last.requestId,
      eventKey: message.eventKey,
      eventKeys: [message.eventKey, ...rest.map((one) => one.eventKey)],
      chainId: message.chainId,
      channel: adapter.channel,
      target: message.replyTarget,
      sender: message.author.senderId,
      bot: adapter.botName,
      sessionKey: message.sessionKey,
      kind: transport.kind,
      scope: message.source.scope,
      personId: message.author.personId,
      suppressed: message.suppressed === true || chains.isClosed(message.chainId),
      pushed: false,
    }
    turns.started()
    turns.open(message.eventKey)
    const ended = (outcome: TurnOutcome, code?: string): void => {
      turns.close({
        eventKey: message.eventKey,
        bot: adapter.botName,
        channel: adapter.channel,
        sessionKey: message.sessionKey,
        outcome,
        mergedKeys: [message.eventKey, ...rest.map((one) => one.eventKey)],
        ...(code === undefined ? {} : { code }),
      })
    }
    let hold: Hold | undefined
    let boundSession: string | undefined
    let boundSource: PushSource | undefined
    try {
      hold = runtime.billing.begin(adapter.botName, message.sessionKey, message.eventKey)
      const mode = runtime.reply.modeFor(replyFactsOf(last))
      const blocks: string[] = []
      if (injected.claim(message.sessionKey)) {
        const guidance = transport.guidance[message.source.scope === 'group' ? 'group' : 'peer']
        blocks.push(`[${transport.kind}] ${guidance}`)
      }
      if (injected.claimMode(message.sessionKey, mode)) blocks.push(TOOL_MODE_NOTICE)
      if (runtime.turn.impressions.chars > 0 && message.source.scope !== 'p2p') {
        const store = impressionStores.get(adapter.botName)
        if (store !== undefined) {
          const groupKey = `${adapter.channel}|${message.sessionKey}`
          const inGroup = message.source.scope === 'group'
          const person =
            message.author.personId === null
              ? []
              : await readImpressions(store, 'person', message.author.personId)
          const archive = inGroup ? await readImpressions(store, 'group', groupKey) : []
          const seenNotes = pickImpressions(person, archive, { personId: message.author.personId, inGroup, groupKey })
          const block = renderImpressionBlock(seenNotes, clock(), runtime.turn.impressions.chars)
          if (block !== '') blocks.push(block)
        }
      }
      const mergedKeys = [message.eventKey, ...rest.map((one) => one.eventKey)]
      const seen = runtime.context.entries(`${adapter.botName}|${message.sessionKey}`, mergedKeys)
      if (seen.length > 0) blocks.push(renderContext(seen))
      const turn = await runtime.sessions.runTurn({
        peer: message.sessionKey,
        requestId: message.requestId,
        onSession: (sessionId) => {
          boundSession = sessionId
          activeTurns.set(sessionId, turnRef)
          boundSource = {
            channel: adapter.channel,
            ...(transport.capabilities.outbound === false ? {} : { replyTarget: message.replyTarget }),
            sender: message.author.senderId,
          }
          sources.set(sessionId, boundSource)
        },
        text:
          blocks.length === 0
            ? [message, ...rest].map((one) => turnLine(one, transport.capabilities)).join('\n')
            : `${blocks.join('\n')}\n\n${[message, ...rest].map((one) => turnLine(one, transport.capabilities)).join('\n')}`,
      })
      if (turnRef.suppressed) {
        if (turnRef.declined === true) {
          turns.suppressed('refused')
          ended('refused', turnRef.declinedCode)
          if (turnRef.declinedCode === undefined) {
            runtime.gate.recordReply(adapter.botName, message.sessionKey)
          }
          runtime.billing.reject(hold)
        } else {
          turns.suppressed('ended')
          ended('ended')
          runtime.billing.refund(hold)
        }
        hold = undefined
        return
      }
      if (turnRef.pushed) {
        turns.pushed()
        ended('pushed')
        runtime.billing.accept(hold)
        hold = undefined
        return
      }
      if (mode === 'tool' && turn.text.length > 0) {
        warn(
          `dsbot-channel: dropped the plain text answer for ${message.requestId} from ${message.replyTarget}: tool mode requires a tool call`,
        )
        turns.dropped()
        ended('dropped')
        runtime.billing.reject(hold)
        hold = undefined
        return
      }
      if (turn.text.trim().length === 0) {
        warn(`dsbot-channel: the turn for ${message.requestId} from ${message.replyTarget} ended without an answer`)
        turns.empty()
        ended('empty')
        runtime.billing.reject(hold)
        hold = undefined
        return
      }
      if (transport.capabilities.outbound === false) {
        warn(`dsbot-channel: the turn for ${message.requestId} cannot be answered: the adapter does not write back`)
        turns.dropped()
        ended('dropped')
        runtime.billing.reject(hold)
        hold = undefined
        return
      }
      const delivery = runtime.delivery
      const parts = delivery === undefined ? [turn.text] : delivery.parts(turn.text)
      const replyEventId = `reply:${randomUUID()}`
      let sent: Awaited<ReturnType<typeof transport.send>> = { ok: true, messageId: '', duplicate: false }
      let sentParts = 0
      for (const [index, part] of parts.entries()) {
        if (index > 0 && delivery !== undefined) {
          await new Promise<void>((resolve) => {
            setTimer(() => resolve(), delivery.gapMs(part))
          })
        }
        sent = await transport.send({
          target: message.replyTarget,
          to: last.author.senderId,
          body: part,
          eventId: index === 0 ? replyEventId : `${replyEventId}:${index + 1}`,
          chainId: message.chainId,
          sender: adapter.botName,
          instance: adapter.channel,
          ...(index === 0 ? { inReplyTo: last.requestId, inReplyToText: last.rawText } : {}),
        })
        if (!sent.ok) break
        sentParts += 1
      }
      if (sent.ok) {
        ownRecent.reset(adapter.channel, message.sessionKey)
        turns.replied()
        ended('replied')
        runtime.gate.recordReply(adapter.botName, message.sessionKey)
        runtime.billing.accept(hold)
        hold = undefined
        await flushSessions('reply')
        return
      }
      turns.sendFailed(sent.code)
      ended('failed', sent.code)
      runtime.billing.reject(hold)
      hold = undefined
      warn(
        `dsbot-channel: reply to ${message.replyTarget} was not delivered: ${sent.code} ${sent.reason}` +
          (sentParts > 0 ? ` (after ${sentParts} part(s))` : ''),
      )
    } finally {
      if (boundSession !== undefined) {
        if (activeTurns.get(boundSession) === turnRef) activeTurns.delete(boundSession)
        if (sources.get(boundSession) === boundSource) sources.delete(boundSession)
      }
      if (hold !== undefined) runtime.billing.refund(hold)
    }
  }

  const replyFactsOf = (message: InboundMessage): ReplyFacts => ({
    source: {
      kind: message.source.kind,
      instance: message.source.instance,
      peer: message.source.peer,
      scope: message.source.scope,
    },
    author: { kind: message.author.kind, senderId: message.author.senderId },
    transport: { mentioned: message.transport.mentioned, isReply: message.transport.isReply },
    body: { text: message.rawText, media: message.body.media },
  })

  const ledgers: BotLedger[] = []
  const reporting = new Set(channels.map((channel) => channel.adapter))
  const chanceCounts = new Map<string, Map<string, { hit: number; miss: number }>>()
  const selections = new Map<string, PeerSessions>()
  const started: AdapterHandle[] = []
  const handles = new Map<string, AdapterHandle>()
  const windowsByChannel = new Map<string, TurnWindows<InboundMessage>>()
  const runtimes: PeerSessions[] = []
  const configLayers: { channel: string; layers: Record<string, 'global' | 'adapter'> }[] = []
  ctx.effect(() => async () => {
    for (const buffer of windowBuffers.splice(0)) buffer.clear()
    await Promise.allSettled(started.map((handle) => handle.stop()))
    for (const sessions of runtimes.splice(0)) sessions.dispose()
    await flushSessions('shutdown')
    reporting.clear()
    chanceCounts.clear()
    selections.clear()
    started.length = 0
  }, 'dsbot-channel: peer listeners')
  const startChannels = async (list: readonly MountedChannel[]): Promise<void> => {
    for (const channel of list) {
    const { config: adapter, adapter: transport } = channel
    const anchor = new SessionAnchor({
      channel: adapter.channel,
      ...(adapter.anchor === 'session' ? { session: adapter.session as string } : { botName: adapter.botName }),
      adapterIndex: channel.index,
      followed: mounts.filter((one) => one.anchor === 'bot').map((one) => one.botName),
      warn,
    })
    const sessions = new PeerSessions({
      controller,
      observe,
      anchor,
      warn,
      ...(channel.model === undefined ? {} : { model: channel.model }),
    })
    runtimes.push(sessions)
    selections.set(adapter.channel, sessions)
    const writtenBlock = written(adapter)
    const turnLayer = mergeLayer(rawProfile.turn, writtenBlock?.turn, 'turn')
    const deliveryLayer = mergeLayer(rawProfile.delivery, writtenBlock?.delivery, 'delivery')
    const delivery = compileDelivery(deliveryLayer.merged, (key) =>
      deliveryLayer.layers[`delivery.${key}`] === 'adapter'
        ? ['adapters', String(channel.index), 'delivery', key]
        : ['delivery', key],
    )
    const turnSettings = checkTurnSettings(turnLayer.merged as Parameters<typeof checkTurnSettings>[0])
    const context = new ContextBuffer(turnSettings.context)
    const windows = new TurnWindows<InboundMessage>(
      { now: clock, setTimer, clearTimer },
      { limits: { maxBatch: turnSettings.maxBatch, maxChars: turnSettings.maxChars }, windowMs: turnSettings.coalesceMs },
    )
    windowBuffers.push(windows)
    windowsByChannel.set(adapter.channel, windows)
    const mergedPolicy = effectivePolicy(rawProfile.policy, writtenBlock?.policy)
    const compiled = compilePolicy(mergedPolicy)
    const policyBlock = mergedPolicy as PolicySettings
    const replyBlock = mergeLayer(rawProfile.reply, writtenBlock?.reply, 'reply')
    const policyLayer = mergeLayer(rawProfile.policy, writtenBlock?.policy, 'policy')
    configLayers.push({
      channel: adapter.channel,
      layers: { ...replyBlock.layers, ...turnLayer.layers, ...policyLayer.layers, ...deliveryLayer.layers },
    })
    const budget = policyBlock.budget
    const ledger = budget === undefined ? undefined : createLedger(budget, { points: { judge: settings.judgePoints } })
    if (!ledgers.some((one) => one.bot === adapter.botName)) ledgers.push({ bot: adapter.botName, ledger })
    const mentionCapable = transport.capabilities.mention === true
    const declaredGroupBots = policyBlock.groupBots
    const wantedGroupBots: GroupBotPolicy = declaredGroupBots ?? (transport.kind === 'webhook' ? 'answer' : 'whenMentioned')
    const groupBots: GroupBotPolicy =
      wantedGroupBots === 'whenMentioned' && !mentionCapable ? 'silent' : wantedGroupBots
    const runtime: ChannelRuntime = {
      channel,
      sessions,
      gate: new InboundGate({
        loop: { relayLimit: policyBlock.relayLimit, relayResetMs: policyBlock.relayResetMs },
        requireMention: policyBlock.requireMention === true,
        groupBots,
        ledger,
      }),
      billing: new TurnBilling({ ledger }),
      deps: bots.get(adapter.botName)?.deps ?? compiled.deps,
      reply: replyOf(adapter),
      turn: turnSettings,
      context,
      delivery,
      mentionFallback: { pending: declaredGroupBots === undefined && !mentionCapable, warned: false },
      replaced: { warned: false },
    }
    const onMessage = async (message: InboundMessage): Promise<InboundVerdict> => {
      ensureMounted()
      // Identity is a property of the message, so it is stamped before anything may refuse it,
      // including a malformed source.kind: the account is named by the adapter kind, not by that field.
      message.author = {
        ...message.author,
        personId: identity.resolve({
          kind: transport.kind,
          instance: message.source.instance,
          accountId: message.author.senderId,
        }),
      }
      const kindProblem = tokenProblem('source.kind', message.source.kind, SOURCE_KIND_MAX)
      if (kindProblem !== undefined) return { ok: false, code: 'source_kind_invalid', reason: kindProblem }
      if (message.source.kind !== transport.kind) {
        return {
          ok: false,
          code: 'source_kind_invalid',
          reason: `message claims source.kind "${message.source.kind}", but this adapter is "${transport.kind}"`,
        }
      }
      const keyProblem =
        tokenProblem('session key', message.sessionKey, SESSION_KEY_MAX) ?? transport.checkSessionKey(message.sessionKey)
      if (keyProblem !== undefined) return { ok: false, code: 'session_key_invalid', reason: keyProblem }
      const requestProblem = tokenProblem('requestId', message.requestId, REQUEST_ID_MAX)
      if (requestProblem !== undefined) return { ok: false, code: 'request_id_invalid', reason: requestProblem }
      const targetProblem = tokenProblem('replyTarget', message.replyTarget, REPLY_TARGET_MAX)
      if (targetProblem !== undefined) return { ok: false, code: 'reply_target_invalid', reason: targetProblem }
      const conflict = eventKeys.check(message.eventKey, message.body.text)
      if (conflict !== undefined) return { ok: false, code: 'event_key_conflict', reason: conflict }
      const chainProblem = tokenProblem('chainId', message.chainId, CHAIN_ID_MAX)
      if (chainProblem !== undefined) return { ok: false, code: 'chain_conflict', reason: chainProblem }
      const chainConflict = chainKeys.check(message.chainId, message.eventKey)
      if (chainConflict !== undefined) return { ok: false, code: 'chain_conflict', reason: chainConflict }
      const specs = pipelines.pipelineFor(adapter.botName, message.sessionKey)
      const kind = message.kind ?? 'message'
      const eventClass = message.event === undefined ? undefined : `${kind}.${message.event.type}`
      if (kind === 'message') ownRecent.touch(adapter.channel, message.sessionKey)
      const event: PipelineEvent = {
        eventKey: message.eventKey,
        kind: message.source.kind,
        instance: message.source.instance,
        ...(eventClass === undefined ? {} : { event: eventClass }),
        ...(message.event?.subType === undefined ? {} : { action: message.event.subType }),
        scope: message.source.scope,
        mentioned: message.transport.mentioned,
        text: message.rawText,
        authorId: message.author.senderId,
        authorKind: message.author.kind,
        ...(message.source.peer === null ? {} : { peer: message.source.peer }),
        replyToMe: message.replyToMe === true,
        ownRecent: kind === 'message' && ownRecent.recent(adapter.channel, message.sessionKey),
      }
      const judge =
        judgeService?.judge === undefined
          ? undefined
          : async (judgeEvent: PipelineEvent, context: unknown) => {
              const verdict = await judgeService.judge!(judgeEvent, context)
              runtime.billing.judge(adapter.botName, message.sessionKey, judgeEvent.eventKey)
              return verdict
            }
      const score =
        scoreService?.score === undefined
          ? undefined
          : (context: NodeContext) => scoreService.score!(context.event, context)
      const budgetDeps =
        ledger === undefined
          ? undefined
          : () => {
              const budgetConfig = policyBlock.budget as BudgetConfig | undefined
              return budgetVerdictOf(ledger, adapter.botName, message.sessionKey, budgetConfig?.restrictAt)
            }
      const perTurn = {
        ...(judge === undefined ? {} : { judge }),
        ...(score === undefined ? {} : { score }),
        ...(budgetDeps === undefined ? {} : { budget: budgetDeps }),
      }
      const deps = Object.keys(perTurn).length === 0 ? runtime.deps : { ...runtime.deps, ...perTurn }
      const pipeline =
        specs.length > 0
          ? buildPipeline(specs, bindPrepare(deps, transport, event, message.sessionKey, warn), {
              ...settings,
              onJudgeFailure: (code) => {
                judgeFailures.count += 1
                warn(`dsbot-channel: judge for ${message.source.instance} failed: ${code}`)
              },
              onChance: (hit, nodeId) => {
                const byNode = chanceCounts.get(adapter.channel) ?? new Map()
                const one = byNode.get(nodeId) ?? { hit: 0, miss: 0 }
                if (hit === 'miss') one.miss += 1
                else one.hit += 1
                byNode.set(nodeId, one)
                chanceCounts.set(adapter.channel, byNode)
              },
            })
          : undefined
      if (kind === 'meta') return { ok: true }
      if (kind !== 'message') {
        const mayTurn = eventClass !== undefined && adapter.events?.turn?.includes(eventClass) === true
        if (message.event?.postType !== 'message_sent') {
          runtime.context.record(`${adapter.botName}|${message.sessionKey}`, {
            eventKey: message.eventKey,
            kind: message.source.kind,
            instance: message.source.instance,
            scope: message.source.scope,
            peer: message.source.peer,
            senderId: message.author.senderId,
            nickname: message.declared.nickname,
            authorKind: message.author.kind,
            replyTo: message.transport.isReply ? message.body.replyTo : null,
            text: message.rawText,
            media: mediaInline(message.body.media, {
              owner: { kind: message.source.kind, instance: message.source.instance },
              capabilities: transport.capabilities,
            }),
          })
        }
        const verdict = mayTurn && pipeline !== undefined ? await pipeline.run(event) : undefined
        if (!mayTurn || (verdict !== undefined && verdict.decision !== 'allow')) return { ok: true }
      }
      if (
        runtime.mentionFallback.pending &&
        !runtime.mentionFallback.warned &&
        message.author.kind === 'bot' &&
        message.source.scope === 'group'
      ) {
        runtime.mentionFallback.warned = true
        warn(
          `policy.groupBots defaults to "whenMentioned", but adapter "${adapter.channel}" (${transport.kind}) ` +
            `cannot tell mentions apart; a bot's group message is refused as bot-speaker`,
        )
      }
      if (message.author.kind === 'person') runtime.gate.resetPeer(message.sessionKey, adapter.botName)
      const decision = await runtime.gate.admit({
        event,
        peer: message.source.peer ?? message.replyTarget,
        botId: adapter.botName,
        author: message.author.kind,
        session: message.sessionKey,
        ...(pipeline === undefined || kind !== 'message' ? {} : { pipeline }),
        ...(kind === 'message' ? {} : { skipMention: true }),
      })
      if (kind === 'message' && message.source.scope === 'group') {
        runtime.context.record(`${adapter.botName}|${message.sessionKey}`, {
          eventKey: message.eventKey,
          kind: message.source.kind,
          instance: message.source.instance,
          scope: message.source.scope,
          peer: message.source.peer,
          senderId: message.author.senderId,
          nickname: message.declared.nickname,
          authorKind: message.author.kind,
          replyTo: message.transport.isReply ? message.body.replyTo : null,
          text: message.rawText,
          media: mediaInline(message.body.media, {
            owner: { kind: message.source.kind, instance: message.source.instance },
            capabilities: transport.capabilities,
          }),
        })
      }
      if (!decision.allow) {
        const detail = decision.detail === undefined ? '' : ` (${decision.detail})`
        turns.close({
          eventKey: message.eventKey,
          bot: adapter.botName,
          channel: adapter.channel,
          sessionKey: message.sessionKey,
          outcome: 'rejected',
          code: decision.reason,
        })
        return { ok: false, code: 'rejected', reason: `${decision.reason}${detail}` }
      }
      const runBatch = (batch: readonly InboundMessage[]): void => {
        const first = batch[0]!
        for (const one of batch) {
          if (one.sessionKey !== first.sessionKey) {
            throw new Error(`a batch mixes sessions: "${first.sessionKey}" and "${one.sessionKey}"`)
          }
        }
        setTimer(() => {
          void runTurn(runtime, first, batch.slice(1)).catch((error: unknown) => {
            if (runtime.sessions.disposed) {
              turns.interrupted()
              turns.close({
                eventKey: first.eventKey,
                bot: adapter.botName,
                channel: adapter.channel,
                sessionKey: first.sessionKey,
                outcome: 'failed',
                code: 'runtime_replaced',
                mergedKeys: batch.map((one) => one.eventKey),
              })
              if (!runtime.replaced.warned) {
                runtime.replaced.warned = true
                warn(
                  `dsbot-channel: peer turn for ${first.replyTarget} (request ${first.requestId}) ` +
                    'was interrupted by a runtime reload',
                )
              }
              return
            }
            const code = error instanceof AnchorTurnError ? error.code : undefined
            turns.failed()
            turns.close({
              eventKey: first.eventKey,
              bot: adapter.botName,
              channel: adapter.channel,
              sessionKey: first.sessionKey,
              outcome: 'failed',
              ...(code === undefined ? {} : { code }),
              mergedKeys: batch.map((one) => one.eventKey),
            })
            if (!(error instanceof AnchorTurnError)) {
              warn(`dsbot-channel: peer turn for ${first.replyTarget} failed: ${String(error)}`)
            }
          })
        }, 0)
      }
      windows.offer(
        `${adapter.botName}|${message.sessionKey}`,
        { eventKey: message.eventKey, chars: message.body.text.length, value: message },
        (batch) => runBatch(batch),
      )
      return { ok: true }
    }
    const handle = await transport.start({ onMessage, resolveSecret })
    started.push(handle)
    handles.set(adapter.channel, handle)
    }
  }
  try {
    await startChannels(channels)
  } catch (error) {
    await Promise.allSettled(started.map((handle) => handle.stop()))
    for (const sessions of runtimes.splice(0)) sessions.dispose()
    throw error
  }
  let starting: Promise<void> = Promise.resolve()
  const startQueued = (list: readonly MountedChannel[]): void => {
    starting = starting
      .then(() => importBots())
      .then(() => startChannels(list))
      .catch((error: unknown) => {
        warn(`dsbot-channel: an adapter mounted after the gateway could not start: ${String(error)}`)
      })
  }
  // The gateway mounted before the adapters, so a late instance has to widen the bot scope it joined.
  const refreshBots = (): void => {
    const rebuilt = botScopes(effective, written, rawProfile.policy)
    bots.clear()
    for (const [name, facts] of rebuilt) bots.set(name, facts)
    byBot.clear()
    for (const channel of channels) {
      if (!byBot.has(channel.config.botName)) byBot.set(channel.config.botName, channel)
    }
    checkGuidance(channels)
    checkPrepareSupport(bots, channels)
  }
  const addInstance = (one: RegisteredAdapter): void => {
    const config = toAdapterConfig(one)
    const source = one.source ?? 'a plugin instance'
    const earlier = mountedBy.get(config.channel)
    if (earlier !== undefined) {
      throw new ConfigError(
        `adapter_channel_duplicate: channel "${config.channel}" is declared twice (${earlier} and ${source})`,
        [config.channel],
      )
    }
    const index = mounts.length
    const raw = one as unknown as Record<string, unknown>
    // Refused before the commit, so a mount this context cannot serve leaves nothing behind.
    const fresh = mountAdapters(
      { ...effective, adapters: [config] },
      settings,
      warn,
      registry,
      (at) => (at === index ? raw : (writtenRaw[at] as Record<string, unknown> | undefined)),
      rawProfile.policy,
      roster,
      index,
    )
    mounts.push(config)
    writtenRaw.push(raw)
    channels.push(...fresh)
    mountedBy.set(config.channel, source)
    for (const mounted of fresh) {
      reporting.add(mounted.adapter)
      byChannel.set(mounted.config.channel, mounted)
      pushChannels.push({ channel: mounted.config.channel, botName: mounted.config.botName })
    }
    try {
      checkReplyModes(fresh)
      refreshBots()
    } catch (error) {
      for (const mounted of fresh) {
        reporting.delete(mounted.adapter)
        byChannel.delete(mounted.config.channel)
        const pushed = pushChannels.findIndex((one) => one.channel === mounted.config.channel)
        if (pushed >= 0) pushChannels.splice(pushed, 1)
      }
      mountedBy.delete(config.channel)
      channels.splice(channels.length - fresh.length, fresh.length)
      writtenRaw.pop()
      mounts.pop()
      refreshBots()
      throw error
    }
    if (!identitySettled) {
      identity = readIdentity(true)
      readImportTarget()
    }
    refreshSendText()
    startQueued(fresh)
  }
  /** Drops one mounted channel: every live view forgets it, and its listener and sessions are released. */
  const removeChannel = (channel: string, source: string | undefined): Promise<void> => {
    const run = async (): Promise<void> => {
      const mounted = byChannel.get(channel)
      if (mounted === undefined) return
      const declared = mountedBy.get(channel)
      if (source !== undefined && declared !== undefined && declared !== source) return
      const windows = windowsByChannel.get(channel)
      if (windows !== undefined) {
        const at = windowBuffers.indexOf(windows)
        if (at >= 0) windowBuffers.splice(at, 1)
        windows.clear()
        windowsByChannel.delete(channel)
      }
      const sessions = selections.get(channel)
      if (sessions !== undefined) {
        const at = runtimes.indexOf(sessions)
        if (at >= 0) runtimes.splice(at, 1)
        selections.delete(channel)
        sessions.dispose()
      }
      const handle = handles.get(channel)
      handles.delete(channel)
      if (handle !== undefined) {
        const at = started.indexOf(handle)
        if (at >= 0) started.splice(at, 1)
        try {
          await handle.stop()
        } catch (error) {
          warn(`dsbot-channel: stopping "${channel}" failed: ${String(error)}`)
        }
      }
      const configAt = mounts.indexOf(mounted.config)
      if (configAt >= 0) {
        mounts.splice(configAt, 1)
        writtenRaw.splice(configAt, 1)
      }
      const at = channels.indexOf(mounted)
      if (at >= 0) channels.splice(at, 1)
      const pushed = pushChannels.findIndex((one) => one.channel === channel)
      if (pushed >= 0) pushChannels.splice(pushed, 1)
      byChannel.delete(channel)
      mountedBy.delete(channel)
      reporting.delete(mounted.adapter)
      chanceCounts.delete(channel)
      const layerAt = configLayers.findIndex((entry) => entry.channel === channel)
      if (layerAt >= 0) configLayers.splice(layerAt, 1)
      if (!channels.some((one) => one.config.botName === mounted.config.botName)) {
        const ledgerAt = ledgers.findIndex((one) => one.bot === mounted.config.botName)
        if (ledgerAt >= 0) ledgers.splice(ledgerAt, 1)
      }
      try {
        refreshBots()
        identity = readIdentity(true)
        readImportTarget()
        const dangling = [...identityPending.values(), ...importPending.values()].filter((error) =>
          error.message.includes(channel),
        )
        if (dangling.length > 0) warn(`dsbot-channel: after unmounting "${channel}": ${dangling[0]!.message}`)
      } catch (error) {
        warn(`dsbot-channel: re-checking the profile after unmounting "${channel}" failed: ${String(error)}`)
      }
      refreshSendText()
    }
    const queued = starting.then(run)
    starting = queued.then(
      () => undefined,
      () => undefined,
    )
    return queued
  }
  ctx.provide(MOUNT_SERVICE)
  ctx.set(MOUNT_SERVICE, { add: addInstance, remove: removeChannel })
  // An instance queued while the gateway was still applying is mounted here instead of being lost.
  for (const one of registry.takeInstances()) addInstance(one)
  ctx.provide('dsbot-channel.status')
  ctx.set('dsbot-channel.status', {
    snapshot: () => ({
      sampledAt: Date.now(),
      adapters: [...reporting].map((adapter) => {
        const status = adapter.status()
        const selection = selections.get(status.channel)?.modelSelection
        const chance = chanceCounts.get(status.channel)
        const counters =
          chance === undefined
            ? status.counters
            : { ...status.counters, chance: Object.fromEntries([...chance].map(([id, one]) => [id, { ...one }])) }
        return {
          ...status,
          counters,
          ...(selection === undefined ? {} : { modelSelection: selection }),
        }
      }),
      config: configLayers.map((entry) => ({ channel: entry.channel, layers: { ...entry.layers } })),
      flushFailures: flushFailures.count,
      judgeFailures: judgeFailures.count,
    }),
  })
  ctx.provide('dsbot-channel.turns')
  ctx.set('dsbot-channel.turns', { snapshot: () => turns.snapshot() })
  ctx.provide('dsbot-channel.usage')
  ctx.set('dsbot-channel.usage', { snapshot: () => usageSnapshot(ledgers) })
  ctx.provide('dsbot-channel.peers')
  ctx.set('dsbot-channel.peers', started)
  if (tools !== undefined && typeof tools.register === 'function') {
    const router = new PushRouter({
      channels: pushChannels,
      source: (sessionId) => (sessionId === undefined ? undefined : sources.get(sessionId)),
      checkTarget: (channel, target) => byChannel.get(channel)?.adapter.checkTarget(target),
      describeTargets: (channel) => byChannel.get(channel)?.adapter.describeTargets() ?? '',
      delivered: (sessionId) => {
        if (sessionId === undefined) return
        const turn = activeTurns.get(sessionId)
        if (turn !== undefined) turn.pushed = true
      },
      send: async (delivery) => {
        const channel = byChannel.get(delivery.channel)
        if (channel !== undefined && channel.adapter.capabilities.outbound === false) {
          return {
            ok: false,
            code: 'unsupported',
            retryable: false,
            reason: `channel "${delivery.channel}" does not write back`,
          }
        }
        if (channel === undefined) {
          return {
            ok: false,
            code: 'no_url',
            retryable: false,
            reason: `channel "${delivery.channel}" is no longer configured`,
          }
        }
        const sent = await channel.adapter.send({
          target: delivery.target,
          to: delivery.to,
          body: delivery.text,
          ...(delivery.media === undefined ? {} : { media: delivery.media }),
          eventId: delivery.eventId,
          chainId: delivery.eventId,
          sender: channel.config.botName,
          instance: channel.config.channel,
        })
        if (sent.ok) ownRecent.resetTarget(channel.config.channel, delivery.target)
        return sent
      },
    })
    let releaseSendText: (() => void) | undefined
    // The description lists the live channels, so a mount or an unmount republished it.
    refreshSendText = (): void => {
      releaseSendText?.()
      releaseSendText = tools.register(createSendText(router))
    }
    ctx.effect(() => {
      refreshSendText()
      return () => {
        releaseSendText?.()
        releaseSendText = undefined
      }
    }, 'dsbot-channel: send_text tool')
    const gate = new CapabilityGate({
      router,
      capabilities: (channel) => byChannel.get(channel)?.adapter.capabilities,
      ownerOf: (channel) => {
        const held = byChannel.get(channel)
        return held === undefined ? undefined : { kind: held.adapter.kind, instance: held.config.channel }
      },
      push: (request, sessionId) => router.push(request, sessionId),
      history: (channel, input) => {
        const adapter = byChannel.get(channel)?.adapter
        if (adapter?.history === undefined) {
          return Promise.resolve({
            ok: false as const,
            code: 'unsupported' as const,
            reason: `channel "${channel}" has no history reader`,
          })
        }
        return adapter.history(input)
      },
    })
    ctx.effect(() => tools.register(createSendImage(gate)), 'dsbot-channel: send_image tool')
    ctx.effect(() => tools.register(createSendFile(gate)), 'dsbot-channel: send_file tool')
    ctx.effect(() => tools.register(createSendVoice(gate)), 'dsbot-channel: send_voice tool')
    ctx.effect(() => tools.register(createReadHistory(gate)), 'dsbot-channel: read_history tool')
    const ports: ControlPorts = {
      turnOf: (sessionId) => (sessionId === undefined ? undefined : activeTurns.get(sessionId)),
      isClosed: (eventId) => chains.isClosed(eventId),
      closeChain: (eventId) => {
        chains.close(eventId)
      },
      decline: async (turn, reason, note) => {
        const channel = byChannel.get(turn.channel)
        if (channel === undefined) {
          return { ok: false, code: 'no_url', reason: `channel "${turn.channel}" is gone` }
        }
        if (channel.adapter.capabilities.outbound === false) {
          return { ok: false, supported: false, code: 'unsupported', reason: 'this channel does not write back' }
        }
        const refuse = channel.adapter.refuse?.bind(channel.adapter)
        if (refuse === undefined) {
          return { ok: false, supported: false, code: 'rejected', reason: 'this channel cannot carry a refusal' }
        }
        const sent = await refuse({
          target: turn.target,
          ...(turn.sender.length === 0 ? {} : { to: turn.sender }),
          inReplyTo: turn.eventId,
          chainId: turn.chainId,
          reason,
          ...(note === undefined ? {} : { note }),
        })
        return sent.ok ? { ok: true } : { ok: false, code: sent.code, reason: sent.reason }
      },
    }
    ctx.effect(() => tools.register(createNoReplyTool(ports)), 'dsbot-channel: no_reply tool')
    ctx.effect(() => tools.register(createDeclineTool(ports)), 'dsbot-channel: decline tool')
    if (impressionStores.size > 0) {
      const impressionPorts: ImpressionPorts = {
        storeOf: (bot) => impressionStores.get(bot),
        turnOf: (sessionId) => (sessionId === undefined ? undefined : activeTurns.get(sessionId)),
        now: clock,
      }
      ctx.effect(() => tools.register(createImpressionPut(impressionPorts)), 'dsbot-channel: impression_put tool')
      ctx.effect(() => tools.register(createImpressionGet(impressionPorts)), 'dsbot-channel: impression_get tool')
      ctx.effect(() => tools.register(createImpressionForget(impressionPorts)), 'dsbot-channel: impression_forget tool')
    }
  }
}

/** Creates every adapter the profile declares, before any of them opens a socket. */
/** What each mounted adapter says about the instances its accounts can name. */
function accountSpaces(channels: readonly MountedChannel[]): MountedAccountSpace[] {
  return channels.map(({ config }) => {
    const peers = config.transport?.peers
    const names = Array.isArray(peers)
      ? peers
          .map((peer) => (peer !== null && typeof peer === 'object' ? (peer as Record<string, unknown>).instance : undefined))
          .filter((name): name is string => typeof name === 'string' && name.length > 0)
      : peers !== null && typeof peers === 'object'
        ? Object.keys(peers as Record<string, unknown>).filter((name) => name.length > 0)
        : []
    return { kind: config.kind ?? 'p2p', instance: config.channel, peers: names }
  })
}

function mountAdapters(
  config: ChannelConfig,
  settings: AdapterCheckSettings,
  warn: (message: string) => void,
  registry: AdapterRegistry,
  written: (index: number) => Record<string, unknown> | undefined,
  globalPolicy: unknown,
  bots: readonly BotRecord[] | undefined,
  offset = 0,
): MountedChannel[] {
  const seen = new Set<string>()
  return config.adapters.map((adapter, position) => {
    const index = offset + position
    if (seen.has(adapter.channel)) {
      throw new ConfigError(`duplicate adapter channel: ${adapter.channel}`, ['adapters', String(index), 'channel'])
    }
    seen.add(adapter.channel)
    let model: ModelRoute | undefined
    if (adapter.model !== undefined) {
      const slash = typeof adapter.model === 'string' ? adapter.model.indexOf('/') : -1
      if (slash <= 0 || slash === adapter.model.length - 1) {
        throw new ConfigError(
          `model must name a route as "provider/model": ${String(adapter.model)}`,
          ['adapters', String(index), 'model'],
        )
      }
      model = { provider: adapter.model.slice(0, slash), model: adapter.model.slice(slash + 1) }
    }
    const adapterPath = (field: string): string[] => ['adapters', String(index), 'policy', field]
    checkPolicyValues(adapter.policy as unknown as Record<string, unknown>, adapterPath)
    const writtenPolicy = asRecord(written(index)?.policy)
    const defaults: Record<string, unknown> = { ...(adapter.policy as unknown as Record<string, unknown>) }
    for (const key of Object.keys(writtenPolicy)) delete defaults[key]
    const effective = { ...defaults, ...asRecord(globalPolicy), ...writtenPolicy }
    const layers = mergeLayer(globalPolicy, writtenPolicy, 'policy').layers
    checkPolicyValues(effective, (field) =>
      layers[`policy.${field.split('.')[0]}`] === 'global'
        ? ['policy', field]
        : ['adapters', String(index), 'policy', field],
    )
    for (const name of adapter.events?.turn ?? []) {
      const [classKind, classType, ...rest] = name.split('.')
      const action = classKind === 'action' && classType !== undefined && classType.length > 0 && rest.length === 0
      if (!action && !(TURNABLE_EVENTS as readonly string[]).includes(name)) {
        throw new ConfigError(
          `events.turn names "${name}", which is not an event class that may start a turn; an action names its own, e.g. "action.push"`,
          ['adapters', String(index), 'events', 'turn'],
        )
      }
    }
    const kind = adapter.kind ?? 'p2p'
    checkAdapterKind(kind)
    const owner = adapter.session === undefined || bots === undefined ? undefined : botOfSession(bots, adapter.session)
    const ownerName = owner === undefined ? undefined : botNameOf(owner)
    const wireBotName =
      adapter.anchor === 'bot' ? adapter.botName : ownerName === undefined || ownerName.length === 0 ? adapter.channel : ownerName
    const mount: AdapterMount = {
      kind,
      channel: adapter.channel,
      botName: adapter.botName,
      ...(wireBotName === adapter.botName ? {} : { wireBotName }),
      transport: adapter.transport ?? {},
      ...(adapter.status === undefined ? {} : { status: adapter.status }),
    }
    const transport = registry.factory(kind)(mount, { warn })
    if (adapter.policy.requireMention === true && transport.capabilities.mention !== true) {
      throw new ConfigError(
        `policy.requireMention needs a transport that can tell mentions apart; "${kind}" cannot`,
        ['adapters', String(index), 'policy', 'requireMention'],
      )
    }
    if (adapter.policy.groupBots === 'whenMentioned' && transport.capabilities.mention !== true) {
      warn(
        `policy.groupBots "whenMentioned" cannot be honoured by adapter "${adapter.channel}" (${kind}), ` +
          `which cannot tell mentions apart; a bot's group message is refused as bot-speaker`,
      )
    }
    if (transport.kind !== kind) {
      throw new ConfigError(
        `adapter mounted as kind "${kind}" reports kind "${transport.kind}"; a transport answers to the kind it registered`,
        ['adapters', String(index), 'kind'],
      )
    }
    transport.checkConfig(settings)
    return { config: adapter, adapter: transport, index, ...(model === undefined ? {} : { model }) }
  })
}
