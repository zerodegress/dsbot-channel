import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const marker = '<!-- dsbot-channel: adapter skill sections -->\n'
const read = (path) => readFileSync(join(root, path), 'utf8')

const core = read('packages/core/assets/skill.md')
const at = core.indexOf(marker)
if (at === -1 || core.indexOf(marker, at + marker.length) !== -1) {
  console.error('assemble:skill: the core fragment must carry the marker exactly once')
  process.exit(1)
}
const head = core.slice(0, at)
const tail = core.slice(at + marker.length)
const parts = ['p2p', 'onebot', 'webhook', 'mail'].map((name) => read(`packages/${name}/assets/skill.md`))
const assembled = head + parts.join('') + tail
if (assembled.includes(marker)) {
  console.error('assemble:skill: the marker survived assembly')
  process.exit(1)
}
const hash = createHash('sha256').update(assembled).digest('hex')
const target = join(root, 'assets/skill.md')
if (process.argv.includes('--check')) {
  const current = readFileSync(target, 'utf8')
  if (current !== assembled) {
    console.error(`assemble:skill: assets/skill.md differs from the fragments (${hash})`)
    process.exit(1)
  }
  console.log(`assemble:skill: ${assembled.split('\n').length - 1} lines, sha256 ${hash}`)
} else {
  writeFileSync(target, assembled)
  console.log(`assemble:skill: wrote assets/skill.md (${hash})`)
}
