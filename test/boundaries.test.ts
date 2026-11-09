import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { afterEach, describe, expect, test } from 'vitest'

const repo = process.cwd()
const dirs: string[] = []

function fixture(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'dsbot-boundaries-'))
  dirs.push(dir)
  for (const pkg of ['core', 'p2p', 'onebot', 'mail', 'webhook']) {
    mkdirSync(join(dir, 'packages', pkg, 'src'), { recursive: true })
  }
  for (const [path, body] of Object.entries(files)) writeFileSync(join(dir, path), body)
  return dir
}

function run(dir: string) {
  return spawnSync(process.execPath, ['scripts/check-boundaries.mjs', dir], { cwd: repo, encoding: 'utf8' })
}

afterEach(() => {
  while (dirs.length > 0) rmSync(dirs.pop()!, { recursive: true, force: true })
})

describe('the package boundary check', () => {
  test('lets an adapter import core', () => {
    const dir = fixture({ 'packages/p2p/src/index.ts': "import { ConfigError } from '@dsbot-channel/core/config.js'\n" })
    expect(run(dir).status).toBe(0)
  })

  test('refuses core importing p2p, a name with a digit', () => {
    const dir = fixture({ 'packages/core/src/bad.ts': "import { createP2PAdapter } from '@dsbot-channel/p2p'\n" })
    const result = run(dir)
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('packages/core/src/bad.ts imports @dsbot-channel/p2p')
  })

  test('refuses a bare side-effect import of an adapter', () => {
    const dir = fixture({ 'packages/core/src/bad.ts': "import '@dsbot-channel/p2p'\n" })
    const result = run(dir)
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('imports @dsbot-channel/p2p')
  })

  test('refuses an adapter importing another adapter', () => {
    const dir = fixture({ 'packages/p2p/src/bad.ts': "import { createOneBotAdapter } from '@dsbot-channel/onebot'\n" })
    const result = run(dir)
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('packages/p2p/src/bad.ts imports @dsbot-channel/onebot')
  })

  test('refuses a relative import that leaves the package', () => {
    const dir = fixture({ 'packages/core/src/bad.ts': "import { createP2PAdapter } from '../../p2p/src/index.js'\n" })
    const result = run(dir)
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('escapes packages/core')
  })
})
