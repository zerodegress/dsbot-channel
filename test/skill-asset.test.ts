import { describe, expect, test } from 'vitest'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import entry from 'dsbot-channel'
import { registryPlugin } from '@meta/registry-plugin.js'
import { SKILL_ADAPTER_MARKER, SKILL_DESCRIPTION, SKILL_NAME } from '@dsbot-channel/core/skill-asset.js'

interface Registered {
  name: string
  description: string
  content: string
}

async function mount(options: { skill?: boolean; withSkills?: boolean } = {}): Promise<{ registered: Registered[]; ctx: Context }> {
  const registered: Registered[] = []
  const ctx = new Context()
  await ctx.plugin({
    name: 'probe-services',
    apply(scope: Context) {
      scope.provide('credentials')
      scope.set('credentials', { resolve: () => Promise.resolve(undefined) })
      scope.provide('sessionController')
      scope.set('sessionController', { create: () => Promise.resolve({ sessionId: 's' }), prompt: () => Promise.resolve({ accepted: true }) })
      if (options.withSkills !== false) {
        scope.provide('skills')
        scope.set('skills', {
          register: (skill: Registered) => {
            registered.push(skill)
            return () => undefined
          },
        })
      }
    },
  })
  await ctx.plugin(registryPlugin)
  await ctx.plugin(entry, {
    ...(options.skill === undefined ? {} : { skill: options.skill }),
    adapters: [],
  })
  return { registered, ctx }
}

describe('the skill a profile carries', () => {
  test('is registered under a kebab-case name with the packaged body', async () => {
    const { registered } = await mount()
    expect(registered).toHaveLength(1)
    expect(registered[0]!.name).toBe(SKILL_NAME)
    expect(SKILL_NAME).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/)
    expect(registered[0]!.description).toBe(SKILL_DESCRIPTION)
    expect(registered[0]!.description).toContain('dsbot-channel')
    const body = readFileSync(new URL('../assets/skill.md', import.meta.url), 'utf8')
    expect(registered[0]!.content).toBe(body)
    expect(createHash('sha256').update(body).digest('hex')).toBe(
      'c57aed23497883b767e486005c5a5c09aa5b0212a72086996a90a7e9cf6da068',
    )
    expect(body.trimEnd().split('\n')).toHaveLength(297)
    expect(body).not.toContain(SKILL_ADAPTER_MARKER)
    expect(body.startsWith('# dsbot-channel configuration')).toBe(true)
    expect(body).toContain('## Judge provider')
  })

  test('the fragments rebuild the packaged body', () => {
    const out = execFileSync(process.execPath, ['scripts/assemble-skill.mjs', '--check'], {
      cwd: fileURLToPath(new URL('..', import.meta.url)),
      encoding: 'utf8',
    })
    expect(out).toContain('297 lines')
    expect(out).toContain('c57aed23')
  })

  test('is not registered when the profile turns it off', async () => {
    const { registered } = await mount({ skill: false })
    expect(registered).toHaveLength(0)
  })

  test('mounts without a skills service', async () => {
    const { registered } = await mount({ withSkills: false })
    expect(registered).toHaveLength(0)
  })
})
