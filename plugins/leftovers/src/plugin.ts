import { Home, Host } from '@maocode/host'
import { contribute, contributeEach, definePlugin, Kernel } from '@maocode/kernel'
import { ChildProcessSpawner } from 'effect/process'
import { Effect, FileSystem, Option, Path } from 'effect'
import {
  type KindReport,
  type KindState,
  type Leftover,
  leftoverFailure,
  LeftoverFailure,
  type LeftoverOwner,
  leftoverKinds,
  leftoversDisown,
  leftoversList,
  leftoversOwn,
  leftoversOwnerGone,
  leftoversReap,
  leftoversRemove,
  leftoversScan,
  type Outcome,
} from './contracts.ts'
import { ownedReap, ownedScan } from './owned.ts'
import { makeOwners, type Owners } from './owners.ts'
import { leftoversSettingsSection } from './ui-metadata.ts'

export interface LeftoversOptions {
  /** The kinds to fan out over. Default: every kind this installation can list. */
  readonly kinds?: ReadonlyArray<string>
  /** Grace period: a leftover younger than this many days is left alone. Default 7. */
  readonly olderThanDays?: number
  /**
   * Installation home the ownership ledger lives under (`<home>/leftovers/owners.json`). Default `MAOCODE_HOME`, else
   * `$HOME/.maocode`, the same rule `packages/runtime` and the processes supervisor resolve.
   */
  readonly home?: string
}

/** One kind's scan result: its report plus what it listed. */
type KindBucket = KindReport & { readonly items: ReadonlyArray<Leftover> }

const defaultOlderThanDays = 7

/** The kind of an id: everything before its first `:`, which is the key `leftovers.scan` dispatches on. */
const kindOf = (id: string): string => id.slice(0, id.indexOf(':'))

/** `MAOCODE_HOME`, else `$HOME/.maocode`: where the ownership ledger of this installation lives (one rule, `@maocode/host`). */
const resolveHome = (configured: string | undefined) =>
  configured === undefined
    ? Effect.map(
        Effect.flatMap(Effect.service(Home), home => home.installationOption),
        Option.getOrUndefined,
      )
    : Effect.succeed(configured)

/**
 * Leftover state as one preview and one removal: `leftovers.list` fans out over the configured kinds, and
 * `leftovers.remove` groups ids by kind and reaps each kind through the owner's own operations, so nothing here signals a
 * pid or deletes a folder unless the record proves what it owns. Each owner (processes, workspace-jj, runs, artifacts)
 * contributes an impl of the two halves matched on its kind key; a kind with no owner is reported `unavailable` and
 * hides no other kind.
 *
 * This plugin also owns the ownership ledger: every starter records what it leaves running under the thread, run, test or
 * person that owns it (`leftovers.own`), and the `owned` kind lists those whose owner is gone. Removal of one of those
 * takes the proof the record carries: a command line that still matches, or a marker file inside the folder.
 *
 * This package depends on `@maocode/kernel`, `@maocode/host` and `effect` only: the exposure (`exposeTools`) lives in
 * the runtime built-in (`packages/runtime/src/leftovers-builtin.ts`), because `@maocode/mcp` reaches `@maocode/inbox` →
 * `@maocode/runs`, which depends on this package. Its Settings section needs no such indirection: the entry is plain
 * data (`ui-metadata.ts`) and `contributeEach` selects `ui.contributions` by id, so a kernel without the layout plugin
 * keeps the entry here instead of closing the cycle through `@maocode/docklayout`.
 */
export const leftoversPlugin = (options: LeftoversOptions = {}) =>
  definePlugin({
    id: 'leftovers',
    version: '0.1.0',
    operations: [leftoversScan, leftoversReap, leftoversList, leftoversRemove, leftoversOwn, leftoversDisown, leftoversOwnerGone],
    setup: Effect.gen(function* () {
      const configured = [...new Set(options.kinds ?? leftoverKinds)]
      const threshold = options.olderThanDays ?? defaultOlderThanDays
      const home = yield* resolveHome(options.home)
      // An operation implementation may only reach `Kernel`, so every other service is resolved once, here.
      const fs = yield* Effect.serviceOption(FileSystem.FileSystem)
      const path = yield* Effect.serviceOption(Path.Path)
      const host = yield* Effect.serviceOption(Host)
      const spawner = yield* Effect.serviceOption(ChildProcessSpawner.ChildProcessSpawner)

      const owners = Effect.gen(function* () {
        if (home === undefined)
          return yield* new LeftoverFailure({
            message: 'neither MAOCODE_HOME nor HOME is set, so the ownership ledger has no home',
            hint: 'Pass `home` to leftoversPlugin, or set MAOCODE_HOME to the directory maocode keeps its data in.',
          })
        if (Option.isNone(fs) || Option.isNone(path))
          return yield* new LeftoverFailure({
            message: 'the ownership ledger needs a filesystem',
            hint: 'Provide NodeServices.layer (or another FileSystem and Path layer) to the kernel, then reload the leftovers plugin.',
          })
        return makeOwners({ fs: fs.value, path: path.value, home })
      })

      const criteriaOf = (input: { readonly olderThanDays?: number | undefined; readonly project?: string | undefined }) => ({
        olderThanDays: input.olderThanDays ?? threshold,
        project: input.project ?? null,
      })

      /** One kind's scan: a missing owner or a failed scan is a report, never a failed preview. */
      const readKind = (kind: string, criteria: { readonly olderThanDays: number; readonly project: string | null }) =>
        Effect.gen(function* () {
          const kernel = yield* Kernel
          return yield* kernel.invoke(leftoversScan, { kind, ...criteria }).pipe(
            Effect.map((items): KindBucket => ({ kind, state: 'ok', count: items.length, message: null, items })),
            Effect.catchTag('ResolutionError', (error): Effect.Effect<KindBucket> =>
              Effect.succeed({
                kind,
                state: (error.kind === 'MissingImpl' ? 'unavailable' : 'failed') satisfies KindState,
                count: 0,
                message: error.kind === 'MissingImpl' ? `Enable the plugin that owns ${kind} leftovers, or drop it from leftovers.kinds.` : error.message,
                items: [],
              }),
            ),
            Effect.catch((error): Effect.Effect<KindBucket> =>
              Effect.succeed({
                kind,
                state: 'failed' satisfies KindState,
                count: 0,
                message: `Reading ${kind} leftovers failed: ${leftoverFailure(error).message}`,
                items: [],
              }),
            ),
          )
        })

      /**
       * Whether the owner a record names is gone, asked of the seam in one place: an owner nobody answers stays `false`,
       * because a doubt must never read as an orphan.
       */
      const judgeOwner = (item: Leftover) =>
        Effect.gen(function* () {
          if (item.owner === null) return { ...item, ownerGone: false }
          const kernel = yield* Kernel
          const state = yield* kernel
            .invoke(leftoversOwnerGone, item.owner)
            .pipe(
              Effect.catch((): Effect.Effect<{ readonly state: 'unknown'; readonly reason: string }> =>
                Effect.succeed({ state: 'unknown' as const, reason: 'the owner could not be resolved' }),
              ),
            )
          return { ...item, ownerGone: state.state === 'gone' }
        })

      const list = (input: typeof leftoversList.input.Type) =>
        Effect.gen(function* () {
          const requested = [...new Set(input.kinds ?? configured)]
          const criteria = criteriaOf(input)
          const buckets = yield* Effect.forEach(requested, kind => readKind(kind, criteria), { concurrency: 4 })
          const items = yield* Effect.forEach(
            buckets.flatMap(bucket => bucket.items),
            judgeOwner,
            { concurrency: 8 },
          )
          return {
            items,
            kinds: buckets.map(({ kind, state, count, message }) => ({ kind, state, count, message })),
          }
        }).pipe(Effect.withSpan('leftovers list', { attributes: { kinds: (input.kinds ?? configured).length } }))

      /** Reaps one kind's ids through its owner; every id the owner refuses still gets an outcome. */
      const reapKind = (kind: string, ids: ReadonlyArray<string>, criteria: { readonly olderThanDays: number; readonly project: string | null }) =>
        Effect.gen(function* () {
          const kernel = yield* Kernel
          return yield* kernel.invoke(leftoversReap, { kind, ids, ...criteria }).pipe(
            Effect.catchTag('ResolutionError', (error): Effect.Effect<ReadonlyArray<Outcome>> =>
              Effect.succeed(
                ids.map((id): Outcome => ({
                  id,
                  removed: false,
                  message: error.kind === 'MissingImpl' ? `Enable the plugin that owns ${kind} leftovers, or drop it from leftovers.kinds.` : error.message,
                })),
              ),
            ),
            Effect.catch((error): Effect.Effect<ReadonlyArray<Outcome>> =>
              Effect.succeed(
                ids.map((id): Outcome => ({ id, removed: false, message: `Removing ${kind} leftovers failed: ${leftoverFailure(error).message}` })),
              ),
            ),
          )
        })

      const remove = (input: typeof leftoversRemove.input.Type) =>
        Effect.gen(function* () {
          const criteria = criteriaOf(input)
          const groups = new Map<string, Array<string>>()
          for (const id of input.ids) {
            const kind = kindOf(id)
            const ids = groups.get(kind) ?? []
            ids.push(id)
            groups.set(kind, ids)
          }
          const answered = new Map<string, Outcome>()
          yield* Effect.forEach(
            groups,
            ([kind, ids]) =>
              Effect.gen(function* () {
                if (!configured.includes(kind)) {
                  for (const id of ids)
                    answered.set(id, {
                      id,
                      removed: false,
                      message: `Unknown leftover kind ${kind}: leftovers.list names the kinds this installation lists.`,
                    })
                  return
                }
                const outcomes = yield* reapKind(kind, ids, criteria)
                for (const outcome of outcomes) answered.set(outcome.id, outcome)
              }),
            { concurrency: 4, discard: true },
          ).pipe(Effect.withSpan('leftovers remove', { attributes: { kinds: groups.size, count: input.ids.length } }))
          return {
            outcomes: input.ids.map((id): Outcome => answered.get(id) ?? { id, removed: false, message: 'Not a current leftover: run leftovers.list again.' }),
          }
        })

      /** Records what a starter leaves running; the record's start time is the ledger's, not the caller's. */
      const own = (input: typeof leftoversOwn.input.Type) => Effect.flatMap(owners, ledger => ledger.record(input)).pipe(Effect.mapError(leftoverFailure))

      const disown = (input: { readonly id: string }) => Effect.flatMap(owners, ledger => ledger.forget(input.id)).pipe(Effect.mapError(leftoverFailure))

      /**
       * Who is gone among the owners this package can judge alone: an owner with no thread is a pid (a test run, a
       * person's CLI), and a pid the operating system no longer runs is a gone owner. A thread owner is resolved by the
       * plugin that owns threads, and an unanswered key is a doubt, never "gone".
       */
      const ownerGone = (owner: LeftoverOwner) =>
        Effect.gen(function* () {
          if (owner.thread !== null)
            return { state: 'unknown' as const, reason: `only the plugin that owns threads can tell whether thread ${owner.thread} is gone` }
          if (owner.pid === null)
            return { state: 'unknown' as const, reason: 'this owner recorded no thread and no pid, so a dead process cannot be told apart from a live one' }
          if (Option.isNone(host)) return { state: 'unknown' as const, reason: 'this installation has no Host service, so no pid can be checked' }
          const alive = yield* host.value.isAlive(owner.pid)
          return alive
            ? { state: 'live' as const, reason: `the owner (pid ${owner.pid}) is still running` }
            : { state: 'gone' as const, reason: `the owner (pid ${owner.pid}) is no longer running` }
        })

      const ownedDeps = (ledger: Owners) => ({ owners: ledger, home: home ?? '', host, spawner, fs, path })

      return [
        contribute(leftoversList).impl({ name: 'fan-out', strength: 'default', run: list }),
        contribute(leftoversRemove).impl({ name: 'fan-out', strength: 'default', run: remove }),
        contribute(leftoversOwn).impl({ name: 'ledger', strength: 'default', run: own }),
        contribute(leftoversDisown).impl({ name: 'ledger', strength: 'default', run: disown }),
        contribute(leftoversOwnerGone).impl({ name: 'pid owners', match: { keys: ['pid'] }, run: ownerGone }),
        contribute(leftoversScan).impl({
          name: 'ledger',
          match: { keys: ['owned'] },
          run: (input: { readonly kind: string } & { readonly olderThanDays: number; readonly project: string | null }) =>
            Effect.flatMap(owners, ledger => ownedScan({ owners: ledger })(input)),
        }),
        contribute(leftoversReap).impl({
          name: 'ledger',
          match: { keys: ['owned'] },
          run: (input: { readonly kind: string; readonly ids: ReadonlyArray<string> } & { readonly olderThanDays: number; readonly project: string | null }) =>
            Effect.flatMap(owners, ledger => ownedReap(ownedDeps(ledger))(input)),
        }),
        // Its Settings section: an Effect UI island, declared by id rather than through `@maocode/docklayout/contracts`,
        // which would close the docklayout → mcp → tools-core → inbox → runs → leftovers workspace cycle. A kernel
        // without the layout plugin simply keeps no entry.
        contributeEach({
          select: operation => operation.id === 'ui.contributions',
          build: () => ({
            phase: 'finalize',
            name: 'ui-leftovers',
            map: (entries: ReadonlyArray<unknown>, input: { readonly slot?: string | undefined }) =>
              // A Settings section is in no slot: a slot-filtered read leaves it out.
              Effect.succeed(input.slot === undefined ? [...entries, leftoversSettingsSection] : entries),
          }),
        }),
      ]
    }),
  })
