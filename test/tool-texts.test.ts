import { describe, expect, test } from 'vitest'
import { IMPRESSION_KINDS } from '@dsbot-channel/core/impressions.js'
import { PushRouter, createSendText } from '@dsbot-channel/core/push-tool.js'
import type { PushChannel } from '@dsbot-channel/core/push-tool.js'
import { createReadHistory, createSendFile, createSendImage, createSendVoice } from '@dsbot-channel/core/capability-tools.js'
import type { CapabilityGate } from '@dsbot-channel/core/capability-tools.js'
import { createDeclineTool, createNoReplyTool } from '@dsbot-channel/core/control-tools.js'
import type { ControlPorts } from '@dsbot-channel/core/control-tools.js'
import { createImpressionForget, createImpressionGet, createImpressionPut } from '@dsbot-channel/core/impression-tools.js'
import type { ImpressionPorts } from '@dsbot-channel/core/impression-tools.js'
import { CHANNEL_PARAM, READ_CHANNEL_PARAM, TARGET_PARAM } from '@dsbot-channel/core/tool-errors.js'

const channels: PushChannel[] = [{ channel: 'p2p:orca', botName: 'orca' }]

function router(): PushRouter {
  return new PushRouter({
    channels,
    source: () => undefined,
    checkTarget: () => undefined,
    describeTargets: () => 'seal',
    send: async () => ({ ok: true, messageId: 'm-1', duplicate: false }),
  })
}

const gate = {} as CapabilityGate
const control = {} as ControlPorts
const impressions = {} as ImpressionPorts

const tools = {
  send_text: createSendText(router()),
  send_image: createSendImage(gate),
  send_voice: createSendVoice(gate),
  send_file: createSendFile(gate),
  read_history: createReadHistory(gate),
  no_reply: createNoReplyTool(control),
  decline: createDeclineTool(control),
  impression_put: createImpressionPut(impressions),
  impression_get: createImpressionGet(impressions),
  impression_forget: createImpressionForget(impressions),
}

function textOf(tool: { description: string; parameters: unknown }): string {
  return `${tool.description} ${JSON.stringify(tool.parameters)}`
}

interface ParamSchema {
  type?: string
  description?: string
  enum?: string[]
}

function properties(tool: { parameters: unknown }): Record<string, ParamSchema> {
  return (tool.parameters as { properties: Record<string, ParamSchema> }).properties
}

function required(tool: { parameters: unknown }): string[] {
  return (tool.parameters as { required?: string[] }).required ?? []
}

describe('the text the tools hand the model', () => {
  test('no tool promises that the session remembers its channel', () => {
    for (const [name, tool] of Object.entries(tools)) {
      expect(textOf(tool), name).not.toContain('last messaged this session')
      expect(textOf(tool), name).not.toContain('Omit to answer where the last message came from')
    }
  })

  test('channel and target say when they may be omitted', () => {
    for (const name of ['send_text', 'send_image', 'send_voice', 'send_file'] as const) {
      expect(properties(tools[name]).channel).toMatchObject({ type: 'string', description: CHANNEL_PARAM })
      expect(properties(tools[name]).target).toMatchObject({ type: 'string', description: TARGET_PARAM })
    }
    expect(properties(tools.read_history).channel).toMatchObject({ type: 'string', description: READ_CHANNEL_PARAM })
    expect(properties(tools.read_history).target).toMatchObject({ type: 'string', description: TARGET_PARAM })
  })

  test('turn-bound tools say they only work inside a channel turn', () => {
    expect(tools.send_text.description).toContain('Inside a turn started by a channel message')
    for (const name of ['no_reply', 'decline'] as const) {
      expect(tools[name].description).toContain('Only inside a turn started by a channel message')
    }
    for (const name of ['impression_put', 'impression_get', 'impression_forget'] as const) {
      expect(tools[name].description).toContain(
        'Only inside a channel turn; a peer-to-peer turn has no impression partition.',
      )
    }
  })

  test('the impression parameters close their enums', () => {
    expect(properties(tools.impression_put).kind).toMatchObject({ type: 'string', enum: [...IMPRESSION_KINDS] })
    expect(required(tools.impression_put)).toContain('kind')
    expect(properties(tools.impression_put).share).toMatchObject({ type: 'string', enum: ['local', 'cross'] })
    expect(properties(tools.impression_put).about).toMatchObject({ enum: ['group'] })
    expect(properties(tools.impression_get).scope).toMatchObject({ enum: ['c2c', 'group', 'cross'] })
    expect(required(tools.impression_get)).toContain('scope')
    expect(properties(tools.impression_get).about).toMatchObject({ enum: ['group'] })
    expect(properties(tools.impression_forget).about).toMatchObject({ enum: ['group'] })
    expect(properties(tools.decline).reason).toMatchObject({ type: 'string' })
    expect(required(tools.decline)).toContain('reason')
  })
})
