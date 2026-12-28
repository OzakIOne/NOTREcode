import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { withConfigBuiltin } from '@notrecode/config/builtin'
import { ContentHash } from '@notrecode/kernel/hash'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { pluginManagerBuiltin } from '@notrecode/plugin-manager/builtin'
import { distributionBuiltins, local } from '@notrecode/runtime'
import { workspaceChangeIds } from '@notrecode/tools-core/contracts'
import { unasked } from '@notrecode/tools-core/unasked'
import { toolsExposed } from '@notrecode/runtime-contracts/exposure'
import { Config, ConfigProvider, Effect, FileSystem, Layer, Option, Schema } from 'effect'
import { counted, exceptions, reachesThrough } from './thread-rights-list.ts'

/** An input field that names a thread, or something that belongs to one. */
const names = /(?:^|\.)(?:\w*thread(?:ids?|s)?|(?:run|trigger|review|question|draft|goal|plan|workspace|ask)(?:ids?)?|runs|scope|resource|address)$/iu

/** The operations whose plain `id` is a thread, or something that belongs to one. */
const ownIds = /^(?:triggers|reviews|questions|goals|plans|todos|drafts|workspaces|integrations|workstream\.asks|runs|threads|wake|side|checkpoints)\./u

/** Every field an input can hold; one that sits inside another starts with a dot. */
const fieldsOf = (input: Schema.Top): ReadonlySet<string> => {
  const document = Schema.toJsonSchemaDocument(input)
  const definitions = new Map(Object.entries(Schema.decodeUnknownSync(Schema.Record(Schema.String, Schema.Json))(document.definitions)))
  const fields = new Set<string>()
  const visited = new Set<string>()
  const visit = (node: Schema.Json, top: boolean): void => {
    if (typeof node !== 'object' || node === null) return
    if (Array.isArray(node)) {
      for (const item of node) visit(item, top)
      return
    }
    for (const [key, value] of Object.entries(node)) {
      if (key === '$ref' && typeof value === 'string') {
        const name = value.split('/').at(-1) ?? ''
        const definition = definitions.get(name)
        const step = `${top ? 'top' : 'inner'} ${name}`
        if (definition === undefined || visited.has(step)) continue
        visited.add(step)
        visit(definition, top)
      } else if (key === 'properties' && typeof value === 'object' && value !== null && !Array.isArray(value)) {
        for (const [field, inner] of Object.entries(value)) {
          fields.add(top ? field : `.${field}`)
          visit(inner, false)
        }
      } else if (key !== 'enum' && key !== 'const' && key !== 'default') visit(value, top)
    }
  }
  visit(Schema.decodeUnknownSync(Schema.Json)(document.schema), true)
  return fields
}

const listed = Object.values(exceptions).flat()

/** The counted ids, one a line, when whoever runs this holds them: a red then names the difference instead of a number. */
const known = Effect.gen(function* () {
  const file = yield* Config.option(Config.String('NOTRECODE_THREAD_RIGHTS_FILE'))
  if (Option.isNone(file)) return null
  const fs = yield* FileSystem.FileSystem

  return (yield* fs.readFileString(file.value)).split('\n').filter(line => line !== '')
})

describe('what names a thread has a right on it', () => {
  it.live(
    'no operation that names one joins without a right, a guard or a reason',
    () =>
      Effect.gen(function* () {
        const home = yield* Effect.flatMap(FileSystem.FileSystem, fs => fs.makeTempDirectoryScoped({ prefix: 'thread-rights-' }))
        const builtins = yield* distributionBuiltins()
        const catalog = withConfigBuiltin([...builtins, pluginManagerBuiltin], { enabledByDefault: true })
        const { running, guarded, internal, changing } = yield* Effect.gen(function* () {
          const kernel = yield* Kernel
          const operations = yield* kernel.operations
          const marks = yield* kernel.invoke(toolsExposed, {})
          const plans = yield* Effect.forEach(operations, operation => {
            const { id } = operation
            return kernel.explain(operation).pipe(
              Effect.map(({ steps }) => ({
                id,
                // `members/agent-change-*` asks before an agent's change and says nothing about who has a right on the thread.
                // A guard, or a filter that leaves out the rows a caller cannot read. Settings are filtered by key, not by thread.
                guarded: steps.some(
                  ({ phase, contribution }) =>
                    contribution.startsWith('members/') &&
                    !contribution.startsWith('members/agent-change-') &&
                    (phase === 'admit' || (contribution.startsWith('members/filter-') && !id.startsWith('config.'))),
                ),
              })),
              // Declared here and implemented by a plugin that is not part of this set.
              Effect.catchTag('ResolutionError', () => Effect.succeed({ id, guarded: false })),
            )
          })

          return {
            running: operations,
            guarded: new Set(plans.filter(plan => plan.guarded).map(({ id }) => id)),
            changing: new Set(marks.flatMap(mark => (mark._tag === 'Tool' && mark.readOnly !== true ? [mark.operation] : []))),
            internal: new Set(marks.flatMap(mark => (mark._tag === 'Internal' ? [mark.operation] : []))),
          }
        }).pipe(
          Effect.provide(
            local({
              project: home,
              // Every plugin, the ones that wait for the first share included.
              builtins: () => catalog.map(({ people: _people, ...entry }) => ({ ...entry, enabledByDefault: true })),
              pluginLoad: 'off',
              eventsBackend: 'in-process',
            }).pipe(
              Layer.provideMerge(NodeServices.layer),
              Layer.provide(ConfigProvider.layer(ConfigProvider.fromEnv({ env: { HOME: home, NOTRECODE_HOME: home } }))),
            ),
          ),
        )
        // What a plugin declares and does not add here counts as well: read, never started.
        const defined = yield* Effect.forEach(builtins, builtin => builtin.resolve({}))
        const operations = new Map([...defined.flat().flatMap(plugin => plugin.operations ?? []), ...running].map(operation => [operation.id, operation]))
        const quiet: ReadonlyArray<string> = Object.values(unasked).flat()
        assert.deepStrictEqual(
          quiet.filter((id, at) => quiet.indexOf(id) !== at || operations.get(id)?.kind !== 'mutation'),
          [],
          'stale lines in tools-core/src/unasked.ts: the operation was renamed, is gone, changes nothing or is listed twice',
        )
        assert.deepStrictEqual(
          [...operations.values()]
            .filter(({ id, kind }) => kind === 'mutation' && changing.has(id))
            .filter(({ asksAs, changesFiles, personOnly }) => asksAs === undefined && changesFiles === undefined && personOnly === undefined)
            .flatMap(({ id }) => (quiet.includes(id) || workspaceChangeIds.includes(id) ? [] : [id])),
          [],
          'a tool that changes something says what it asks as (`asksAs`, `changesFiles`, `personOnly`), or stands in tools-core/src/unasked.ts with its reason',
        )
        assert.deepStrictEqual(
          quiet.filter(id => operations.get(id)?.asksAs !== undefined || operations.get(id)?.changesFiles !== undefined),
          [],
          'an operation that says what it asks as needs no line in tools-core/src/unasked.ts',
        )
        const open = [...operations.values()]
          // Reached from inside only: whoever calls it has passed the right of the operation they called.
          .filter(({ id, exposure }) => !internal.has(id) || (exposure ?? []).length > 0)
          .filter(({ id }) => !guarded.has(id))
          .filter(
            ({ id, input }) =>
              reachesThrough.includes(id) || [...fieldsOf(input)].some(field => names.test(field) || (ownIds.test(id) && /^ids?$/u.test(field))),
          )
          .map(({ id }) => id)
          .sort()
        assert.deepStrictEqual(
          listed.filter((id, at) => !open.includes(id) || listed.indexOf(id) !== at),
          [],
          'stale exceptions: it has a right by now, was renamed, is gone or is listed twice',
        )
        const rest = open.filter(id => !listed.includes(id))
        const ids = yield* known
        if (ids !== null)
          assert.deepStrictEqual({ joined: rest.filter(id => !ids.includes(id)), left: ids.filter(id => !rest.includes(id)) }, { joined: [], left: [] })
        assert.deepStrictEqual(
          { operations: rest.length, hash: ContentHash.long(rest.join('\n')) },
          counted,
          'An operation that names a thread was added, renamed or removed, or got its right. Give a new one its right in the members plugin (`defaultOperationRights`) or a guard there, or an exception with its reason; then `counted` in thread-rights-list.ts follows.',
        )
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    // Boots the whole plugin set once and loads the module of every other plugin.
    60_000,
  )
})
