#!/usr/bin/env node
import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Kernel, type KernelWatch } from '@notrecode/kernel/kernel-service'
import { testBootIndexFile } from '@notrecode/runtime-contracts/generated-paths'
import { PluginControl } from '@notrecode/runtime-contracts/services'
import { ConfigProvider, Effect, FileSystem, Layer, Path, Schema, Stdio } from 'effect'
import { local } from '@notrecode/runtime'
import { bootScope } from '@notrecode/runtime/boot-scope'

/**
 * `node tooling/test-boot/index-main.ts <root> [--check]`: writes `packages/runtime/src/test-boot-index.gen.json`.
 *
 * Which built-in entry defines each operation, and which others take part in its calls, read from the registrations of one
 * boot with every entry on, and which operations each one says it calls by id: what a test's narrow boot
 * (`packages/runtime/src/test-boot.ts`) resolves its set through.
 */

class StaleIndex extends Schema.TaggedError<StaleIndex>()('StaleIndex', { message: Schema.String, hint: Schema.String }) {}

type Contributed = Parameters<NonNullable<KernelWatch['contributed']>>[0]

/**
 * The two lists nearly every plugin appends its own rows to (`exposeTools`, `contributeUi`). Those helpers can only add
 * rows, so leaving one out never changes what another row says; any other contribution to them still counts.
 */
const appendsOnly = (each: Contributed) =>
  (each.operationId === 'tools.exposed' && each.name.startsWith('expose-')) || (each.operationId === 'ui.contributions' && each.name.startsWith('ui-'))

const sorted = (rows: ReadonlyMap<string, ReadonlySet<string>>) =>
  Object.fromEntries(
    [...rows]
      .filter(([, ids]) => ids.size > 0)
      .toSorted(([left], [right]) => (left < right ? -1 : 1))
      .map(([key, ids]) => [key, [...ids].toSorted()]),
  )

const readIndex = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const home = yield* fs.makeTempDirectoryScoped({ prefix: 'notre-boot-index-' })
  yield* fs.writeFileString(`${home}/config.json`, JSON.stringify({ sharing: true }))
  const contributed: Array<Contributed> = []
  bootScope.choose = () => Effect.succeed({ only: undefined, watch: { contributed: each => void contributed.push(each) } })
  const { active, operations } = yield* Effect.all({
    active: Effect.flatMap(Effect.service(PluginControl), control => control.active),
    operations: Effect.flatMap(Effect.service(Kernel), kernel => kernel.operations),
  }).pipe(
    Effect.provide(
      local({
        project: null,
        pluginLoad: 'off',
        eventsBackend: 'in-process',
        builtins: entries => entries.map(entry => ({ ...entry, enabledByDefault: true })),
      }),
    ),
    Effect.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env: { HOME: home, NOTRECODE_HOME: home, NOTRECODE_SHARED_SERVER: 'off' } }))),
  )
  const entryOf = new Map(Object.entries(active.members).flatMap(([entry, plugins]) => plugins.map(plugin => [plugin, entry] as const)))
  const owners = new Map(Object.entries(active.definitions()).flatMap(([entry, operations]) => operations.map(operation => [operation, entry] as const)))
  const contributors = new Map<string, Set<string>>()
  const needs = new Map<string, Set<string>>()
  const add = (rows: Map<string, Set<string>>, key: string, id: string) => rows.set(key, (rows.get(key) ?? new Set()).add(id))
  for (const each of contributed) {
    const entry = entryOf.get(each.pluginId)
    const owner = owners.get(each.operationId)
    if (entry === undefined || entry === owner) continue
    if (!each.each && owner !== undefined) add(needs, entry, owner)
    if (!appendsOnly(each)) add(contributors, each.operationId, entry)
  }

  return {
    entries: Object.keys(active.members).toSorted(),
    owners: Object.fromEntries([...owners].toSorted(([left], [right]) => (left < right ? -1 : 1))),
    contributors: sorted(contributors),
    needs: sorted(needs),
    calls: sorted(
      new Map(
        operations.flatMap(({ id, callsOthersById }) =>
          callsOthersById === undefined || callsOthersById === true ? [] : [[id, new Set(callsOthersById)] as const],
        ),
      ),
    ),
  }
}).pipe(Effect.scoped)

const rows = (value: Readonly<Record<string, string | ReadonlyArray<string>>>) =>
  Object.entries(value)
    .map(([key, each]) => `    ${JSON.stringify(key)}: ${JSON.stringify(each)}`)
    .join(',\n')

const program = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const args = yield* (yield* Stdio.Stdio).args
  const root = args.find(arg => !arg.startsWith('-')) ?? path.resolve(import.meta.dirname, '../..')
  const { entries, owners, contributors, needs, calls } = yield* readIndex
  // One line per operation, so two changes that each add one merge.
  const text = `{\n  "entries": ${JSON.stringify(entries)},\n  "owners": {\n${rows(owners)}\n  },\n  "contributors": {\n${rows(contributors)}\n  },\n  "needs": {\n${rows(needs)}\n  },\n  "calls": {\n${rows(calls)}\n  }\n}\n`
  const file = path.join(root, testBootIndexFile)
  if (!args.includes('--check')) return yield* fs.writeFileString(file, text)
  const current = yield* fs.readFileString(file).pipe(Effect.orElseSucceed(() => ''))
  if (current !== text)
    return yield* new StaleIndex({
      message: `${testBootIndexFile} is stale.`,
      hint: 'Run node --run regen -- --only test-boot-index, then commit the file it rewrites.',
    })
})

if (import.meta.main) program.pipe(Effect.provide(Layer.mergeAll(NodeServices.layer)), NodeRuntime.runMain)
