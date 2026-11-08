import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import ts from 'typescript'

const root = fileURLToPath(new URL('../', import.meta.url))
const dist = join(root, 'dist', 'index.js')
const dts = join(root, 'dist', 'index.d.ts')
const fixture = join(root, 'test', 'fixtures', 'export-surface.json')
const check = process.argv.includes('--check')

async function runtimeNames() {
  const mod = await import(pathToFileURL(dist).href)
  return Object.keys(mod).sort()
}

function typeNames() {
  const program = ts.createProgram([dts], {
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    target: ts.ScriptTarget.ES2022,
    skipLibCheck: true,
  })
  const checker = program.getTypeChecker()
  const source = program.getSourceFile(dts)
  if (source === undefined) throw new Error(`cannot read ${dts}`)
  const symbol = checker.getSymbolAtLocation(source)
  if (symbol === undefined) throw new Error(`no module symbol in ${dts}`)
  return checker
    .getExportsOfModule(symbol)
    .map((one) => one.getName())
    .sort()
}

const snapshot = { runtime: await runtimeNames(), types: typeNames() }
if (!check) {
  writeFileSync(fixture, JSON.stringify(snapshot, null, 2) + '\n')
  console.log(`snapshot:exports: wrote ${snapshot.runtime.length} runtime and ${snapshot.types.length} type names`)
} else {
  const expected = JSON.parse(readFileSync(fixture, 'utf8'))
  for (const layer of ['runtime', 'types']) {
    const before = JSON.stringify(expected[layer] ?? [])
    const after = JSON.stringify(snapshot[layer])
    if (before !== after) {
      const added = snapshot[layer].filter((name) => !(expected[layer] ?? []).includes(name))
      const removed = (expected[layer] ?? []).filter((name) => !snapshot[layer].includes(name))
      console.error(`snapshot:exports: ${layer} surface changed; added: ${added.join(', ') || 'none'}; removed: ${removed.join(', ') || 'none'}`)
      process.exit(1)
    }
  }
  console.log(`snapshot:exports: unchanged (${snapshot.runtime.length} runtime, ${snapshot.types.length} types)`)
}
