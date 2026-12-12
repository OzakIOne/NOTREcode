import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Clock, Console, Effect, FileSystem, Path, Schema, Stdio } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { build } from 'rolldown'
import { Host } from '../../packages/host/src/index.ts'
import { bundleExternals } from '../../tooling/build-externals.ts'

const Status = Schema.Struct({ plugins: Schema.Struct({ builtin: Schema.Array(Schema.String) }) })
const decodeStatus = Schema.decodeUnknownEffect(Schema.fromJsonString(Status))

interface SourceElement {
  readonly code: string
  readonly start: number
  readonly end: number
}

const arrayBounds = (code: string, anchor: string) => {
  const declaration = code.indexOf(anchor)
  if (declaration < 0) throw new Error(`could not find ${anchor}`)
  const equals = code.indexOf('=', declaration + anchor.length)
  const open = code.indexOf('[', equals + 1)
  if (equals < 0 || open < 0) throw new Error(`could not find the array initializer for ${anchor}`)

  let brackets = 1
  let braces = 0
  let parentheses = 0
  let quote = ''
  let escaped = false
  let lineComment = false
  let blockComment = false

  for (let index = open + 1; index < code.length; index += 1) {
    const character = code[index] ?? ''
    const next = code[index + 1] ?? ''
    if (lineComment) {
      if (character === '\n') lineComment = false
      continue
    }
    if (blockComment) {
      if (character === '*' && next === '/') {
        blockComment = false
        index += 1
      }
      continue
    }
    if (quote !== '') {
      if (escaped) escaped = false
      else if (character === '\\') escaped = true
      else if (character === quote) quote = ''
      continue
    }
    if (character === '/' && next === '/') {
      lineComment = true
      index += 1
      continue
    }
    if (character === '/' && next === '*') {
      blockComment = true
      index += 1
      continue
    }
    if (character === "'" || character === '"' || character === '`') {
      quote = character
      continue
    }
    if (character === '[') brackets += 1
    if (character === ']') {
      brackets -= 1
      if (brackets === 0 && braces === 0 && parentheses === 0) return { open, close: index }
    }
    if (character === '{') braces += 1
    if (character === '}') braces -= 1
    if (character === '(') parentheses += 1
    if (character === ')') parentheses -= 1
  }
  throw new Error(`could not find the end of ${anchor}`)
}

const arrayElements = (code: string, bounds: { readonly open: number; readonly close: number }) => {
  const elements: Array<SourceElement> = []
  let start = bounds.open + 1
  let brackets = 1
  let braces = 0
  let parentheses = 0
  let quote = ''
  let escaped = false
  let lineComment = false
  let blockComment = false

  for (let index = start; index < bounds.close; index += 1) {
    const character = code[index] ?? ''
    const next = code[index + 1] ?? ''
    if (lineComment) {
      if (character === '\n') lineComment = false
      continue
    }
    if (blockComment) {
      if (character === '*' && next === '/') {
        blockComment = false
        index += 1
      }
      continue
    }
    if (quote !== '') {
      if (escaped) escaped = false
      else if (character === '\\') escaped = true
      else if (character === quote) quote = ''
      continue
    }
    if (character === '/' && next === '/') {
      lineComment = true
      index += 1
      continue
    }
    if (character === '/' && next === '*') {
      blockComment = true
      index += 1
      continue
    }
    if (character === "'" || character === '"' || character === '`') {
      quote = character
      continue
    }
    if (character === '[') brackets += 1
    if (character === ']') brackets -= 1
    if (character === '{') braces += 1
    if (character === '}') braces -= 1
    if (character === '(') parentheses += 1
    if (character === ')') parentheses -= 1
    if (character !== ',' || brackets !== 1 || braces !== 0 || parentheses !== 0) continue
    const raw = code.slice(start, index).trim()
    if (raw !== '') elements.push({ code: raw, start, end: index })
    start = index + 1
  }
  const raw = code.slice(start, bounds.close).trim()
  if (raw !== '') elements.push({ code: raw, start, end: bounds.close })
  return elements
}

const sourceIds = (code: string) => [...code.matchAll(/\bid\s*:\s*['"]([^'"]+)['"]/gu)].map(match => match[1] ?? '')

const importBindings = (code: string) => {
  const bindings = new Map<string, string>()
  for (const match of code.matchAll(/import\s*\{([^}]+)\}\s*from\s*['"]([^'"]+)['"]/gu)) {
    const modulePath = match[2] ?? ''
    if (!modulePath.startsWith('.')) continue
    for (const imported of (match[1] ?? '').split(',')) {
      const names = imported.trim().split(/\s+as\s+/u)
      const local = names.at(-1)?.trim()
      if (local !== undefined) bindings.set(local, modulePath)
    }
  }
  return bindings
}

const calledNames = (element: string) => {
  const clean = element.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/gu, '')
  return new Set([...clean.matchAll(/(?:\.\.\.)?([A-Za-z_$][\w$]*)\s*(?:\.\s*[A-Za-z_$][\w$]*)*\s*\(/gu)].map(match => match[1] ?? ''))
}

const localSourceIds = (source: string, name: string) => {
  const start = new RegExp(`^(?:export\\s+)?const\\s+${name}\\s*=`, 'mu').exec(source)
  if (start === null) return []
  const after = start.index + start[0].length
  const nextDeclaration = /^(?:export\\s+)?(?:const|function|class|interface|type)\\s/gmu
  nextDeclaration.lastIndex = after
  const end = nextDeclaration.exec(source)?.index ?? source.length
  return sourceIds(source.slice(start.index, end))
}

const program = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  const args = yield* (yield* Stdio.Stdio).args
  const flag = (name: string, fallback: string) => {
    const index = args.indexOf(name)
    return index < 0 ? fallback : (args[index + 1] ?? fallback)
  }
  const profile = flag('--profile', 'minimal')
  const dist = path.resolve(flag('--dist', `/tmp/mao-forge-${profile}-${Date.now()}`))
  if (yield* fs.exists(dist)) return yield* Effect.die(new Error(`output already exists: ${dist}; choose a fresh --dist directory`))
  const here = path.dirname(yield* path.fromFileUrl(new URL(import.meta.url)))
  const repo = path.resolve(here, '../..')
  const baseline = path.resolve(flag('--baseline', `/tmp/mao-forge-2026-11-28/baseline`))
  const work = path.resolve(flag('--work-dir', `${dist}-resolve`))
  const home = path.join(work, 'home')
  const project = path.join(work, 'project')
  yield* fs.makeDirectory(home, { recursive: true })
  yield* fs.makeDirectory(project, { recursive: true })
  const node = (yield* Host).execPath
  const statusText = yield* spawner.string(
    ChildProcess.make(node, [path.join(baseline, 'mao.mjs'), '--profile', profile, 'status', '--json'], {
      cwd: project,
      env: { NOTRECODE_HOME: home, NOTRECODE_PROJECT: project, NODE_NO_WARNINGS: '1' },
      extendEnv: true,
    }),
  )
  const status = yield* decodeStatus(statusText)
  const pluginIds = status.plugins.builtin
  if (pluginIds.length === 0) return yield* Effect.die(new Error(`profile ${profile} resolved no built-in plugins`))

  const arrays = [
    { relativePath: 'packages/runtime/src/builtins.ts', anchor: 'export const builtinPlugins' },
    { relativePath: 'packages/capability-builtins/src/builtins.ts', anchor: 'export const capabilityBuiltins' },
  ].map(each => ({ ...each, absolutePath: path.join(repo, each.relativePath) }))
  const sourceData = yield* Effect.forEach(arrays, each =>
    Effect.gen(function* () {
      const source = yield* fs.readFileString(each.absolutePath)
      const bindings = importBindings(source)
      const importedSources = new Map<string, string>()
      for (const modulePath of new Set(bindings.values())) {
        const absolute = path.resolve(path.dirname(each.absolutePath), modulePath)
        if (yield* fs.exists(absolute)) importedSources.set(modulePath, yield* fs.readFileString(absolute))
      }
      const elements = arrayElements(source, arrayBounds(source, each.anchor))
      const idsOf = (element: SourceElement) => {
        const ids = new Set(sourceIds(element.code))
        for (const name of calledNames(element.code)) {
          const modulePath = bindings.get(name)
          if (modulePath !== undefined) {
            for (const id of sourceIds(importedSources.get(modulePath) ?? '')) ids.add(id)
          }
          for (const id of localSourceIds(source, name)) ids.add(id)
        }
        return [...ids]
      }
      const selected = elements.filter(element => idsOf(element).some(id => pluginIds.includes(id)))
      const includedIds = selected.flatMap(element => idsOf(element).filter(id => pluginIds.includes(id)))
      return { ...each, source, selected, idsOf, includedIds }
    }),
  )
  const managerSource = yield* fs.readFileString(path.join(repo, 'plugins/plugin-manager/src/builtin.ts'))
  const staticallyIncludedIds = [
    ...new Set([...sourceData.flatMap(each => each.includedIds), ...sourceIds(managerSource).filter(id => pluginIds.includes(id))]),
  ]
  const missing = pluginIds.filter(id => !staticallyIncludedIds.includes(id))
  if (missing.length > 0) return yield* Effect.die(new Error(`could not map resolved profile plugins to built-in expressions: ${missing.join(', ')}`))

  const transformed = new Set<string>()
  const profilePlugin = {
    name: 'forge-static-profile-builtins',
    transform(code: string, id: string) {
      const target = sourceData.find(each => id.endsWith(`/${each.relativePath}`))
      if (target === undefined) return null
      const actualBounds = arrayBounds(code, target.anchor)
      const actualElements = arrayElements(code, actualBounds)
      const retained = actualElements.filter(element => target.selected.some(chosen => chosen.code === element.code))
      if (retained.length !== target.selected.length) throw new Error(`profile transform did not match ${target.relativePath} expressions`)
      transformed.add(target.relativePath)
      const replacement = `[\n${retained.map(element => element.code).join(',\n')}\n]`
      return { code: `${code.slice(0, actualBounds.open)}${replacement}${code.slice(actualBounds.close + 1)}` }
    },
  }

  const buildStarted = yield* Clock.currentTimeMillis
  yield* Effect.promise(() =>
    build({
      input: path.join(repo, 'apps/cli/src/main.ts'),
      platform: 'node',
      transform: {
        define: {
          'globalThis.MAO_BUILD_ID': JSON.stringify(`forge-${profile}`),
          'globalThis.MAO_SOURCE_COMMIT': 'undefined',
        },
      },
      external: [...bundleExternals],
      plugins: [profilePlugin],
      logLevel: 'warn',
      output: { dir: dist, entryFileNames: 'mao.mjs', format: 'esm', minify: true, codeSplitting: true, chunkFileNames: 'chunks/[name]-[hash].mjs' },
    }),
  )
  const buildDurationMs = (yield* Clock.currentTimeMillis) - buildStarted
  const expectedTransforms = sourceData.filter(each => each.selected.length > 0).map(each => each.relativePath)
  if (expectedTransforms.some(source => !transformed.has(source)))
    return yield* Effect.die(
      new Error(`profile build did not specialize every input array: ${expectedTransforms.filter(source => !transformed.has(source)).join(', ')}`),
    )

  const artifact = {
    profile,
    sourceCommit: (yield* fs.readFileString(path.join(baseline, '.source-commit'))).trim(),
    buildDurationMs,
    resolvedPluginIds: pluginIds,
    staticallyIncludedPluginIds: staticallyIncludedIds,
    selectedExpressions: Object.fromEntries(sourceData.map(each => [each.relativePath, each.selected.length])),
    source: 'apps/cli/src/main.ts + statically filtered runtime and capability built-in lists',
    limitation: 'PoC filters the built-in catalog for one fixed resolved profile; runtime profile/config and trusted-plugin invalidation are not implemented.',
  }
  yield* fs.writeFileString(path.join(dist, 'forge-profile.json'), `${JSON.stringify(artifact, null, 2)}\n`)
  const selectedExpressionCount = sourceData.reduce((total, each) => total + each.selected.length, 0)
  yield* Console.log(
    `profile ${profile}: statically retained ${staticallyIncludedIds.length}/${pluginIds.length} resolved built-ins in ${selectedExpressionCount} expressions`,
  )
  yield* Console.log(`profile bundle: ${dist}`)
})

program.pipe(Effect.provide(NodeServices.layer), NodeRuntime.runMain)
