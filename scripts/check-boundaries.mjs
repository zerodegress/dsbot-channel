import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(process.argv[2] ?? fileURLToPath(new URL('../', import.meta.url)))
const packages = ['core', 'p2p', 'onebot', 'mail', 'webhook']
const allowed = { core: [], p2p: ['core'], onebot: ['core'], mail: ['core'], webhook: ['core'] }
const specifier = /(?:from\s*|import\s*\(\s*|import\s+)['"]@dsbot-channel\/([a-z0-9-]+)(?:\/[^'"]*)?['"]/g
const relativeImport = /(?:from\s*|import\s*\(\s*)['"](\.{1,2}\/[^'"]+)['"]/g

function walk(dir) {
  let entries
  try {
    entries = readdirSync(dir, { withFileTypes: true })
  } catch {
    return []
  }
  const out = []
  for (const entry of entries) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) out.push(...walk(path))
    else if (entry.name.endsWith('.ts')) out.push(path)
  }
  return out
}

const offenders = []
for (const pkg of packages) {
  const dir = join(root, 'packages', pkg, 'src')
  let adapterImports = 0
  for (const file of walk(dir)) {
    const source = readFileSync(file, 'utf8')
    for (const match of source.matchAll(specifier)) {
      const target = match[1]
      adapterImports += 1
      if (target === pkg) offenders.push(`${relative(root, file)} imports its own package name`)
      else if (!allowed[pkg].includes(target)) offenders.push(`${relative(root, file)} imports @dsbot-channel/${target}`)
    }
    for (const match of source.matchAll(relativeImport)) {
      const resolved = resolve(dirname(file), match[1])
      if (relative(join(root, 'packages', pkg), resolved).startsWith('..')) {
        offenders.push(`${relative(root, file)} escapes packages/${pkg}`)
      }
    }
  }
  console.log(`check-boundaries: ${pkg}: ${adapterImports} package-name imports`)
}

if (offenders.length > 0) {
  console.error('check-boundaries: forbidden imports')
  for (const one of offenders) console.error(`  ${one}`)
  process.exit(1)
}
console.log('check-boundaries: core has no adapter imports; adapters only depend on core')
