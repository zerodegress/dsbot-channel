import { copyFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const target = process.argv[2]
if (target === undefined) {
  console.error('copy-license: name a package directory, e.g. packages/core')
  process.exit(1)
}
const from = join(root, 'LICENSE')
const to = join(root, target, 'LICENSE')
if (!existsSync(from)) {
  console.error('copy-license: the root LICENSE is missing')
  process.exit(1)
}
copyFileSync(from, to)
console.log(`copy-license: ${target}`)
