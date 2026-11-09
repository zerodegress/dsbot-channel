import { spawnSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { URL, fileURLToPath, pathToFileURL } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const targetArg = process.argv[2]
const base = targetArg === undefined ? root : join(root, targetArg)
const dist = join(base, 'dist')
const warningBytes = 500 * 1024

const pkg = JSON.parse(readFileSync(join(base, 'package.json'), 'utf8'))
const label = typeof pkg.name === 'string' ? pkg.name : targetArg ?? 'package'
const targets = new Set()
for (const value of Object.values(pkg.exports ?? {})) {
  const target = typeof value === 'string' ? value : value?.default
  if (typeof target === 'string' && target.endsWith('.js') && !target.includes('*')) targets.add(target.replace(/^\.\//, ''))
}
if (typeof pkg.main === 'string') targets.add(pkg.main.replace(/^\.\//, ''))

let names
try {
  names = readdirSync(dist).filter((name) => name.endsWith('.js'))
} catch {
  console.error(`verify:dist: ${label} dist is missing; run its build first`)
  process.exit(1)
}

const bundling = names.filter((name) => readFileSync(join(dist, name), 'utf8').includes('__require'))
if (bundling.length > 0) {
  console.error(`verify:dist: ${label}: ${bundling.join(', ')} still carry __require; a commonjs dependency or a Node builtin reached the bundle`)
  process.exit(1)
}

const patch = pkg.dsh?.bundle?.patch
if (
  !names.includes('index.js') ||
  (typeof patch === 'string' && !existsSync(join(base, patch)))
) {
  console.error(`verify:dist: ${label} expected dist/index.js and its bundle patch ${String(patch)}`)
  process.exit(1)
}

for (const name of names) {
  const bytes = statSync(join(dist, name)).size
  const kb = (bytes / 1024).toFixed(1)
  if (bytes > warningBytes) console.warn(`verify:dist: ${name} is ${kb} kB; check that no commonjs dependency was bundled`)
  else console.log(`verify:dist: ${name} is ${kb} kB`)
}

if (targets.size === 0) {
  console.error(`verify:dist: ${label} package.json names no js entry to import`)
  process.exit(1)
}

for (const target of targets) {
  let missing = false
  try {
    statSync(join(base, target))
  } catch {
    missing = true
  }
  if (missing) {
    console.error(`verify:dist: ${label}: ${target} is exported but missing`)
    process.exit(1)
  }
  const url = pathToFileURL(join(base, target)).href
  const run = spawnSync(process.execPath, ['--input-type=module', '-e', `await import(${JSON.stringify(url)})`], {
    stdio: 'inherit',
  })
  if (run.status !== 0) {
    console.error(`verify:dist: ${label}: ${target} does not load in an esm host`)
    process.exit(1)
  }
}

console.log(`verify:dist: ${label}: ${[...targets].join(', ')} load in an esm host`)
