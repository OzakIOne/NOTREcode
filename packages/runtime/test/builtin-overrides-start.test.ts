import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { definePlugin } from '@notrecode/kernel/plugin'
import { Clock, Duration, Effect, Fiber, FileSystem, Path, Ref, Schedule, Schema, type Scope } from 'effect'
import { TestClock } from 'effect/testing'
import { builtin, loadingFrom } from '../src/builtin.ts'
import type { BuiltinEditTrying, BuiltinPlugin } from '../src/builtins.ts'
import { selectedBuiltinEdits, tryingCopy } from '../src/builtin-overrides.ts'
import { scratch } from './harness.ts'

/**
 * Step 3 of [plans/work/plugin-source.md](../../../plans/work/plugin-source.md), the mark a start of an edited built-in
 * leaves (`<home>/plugin-trying/<id>.json`): it is a lease, so a boot can tell a start another process is running right
 * now from one that ended without finishing. A one-shot command that boots while a server is still starting its copy used
 * to drop that copy and report "the last start … never finished" about a start that was going; it now runs the copy and
 * says nothing, while a start that stopped renewing still sorts the copy out.
 *
 * The clock is the test's (`TestClock`), so a start that stops renewing lapses in no time and without a sleep: what a boot
 * of an installation an hour later reads is `lastStart` against the clock this test moves.
 *
 * Two other cases are about the mark outliving or outvoting its writer: a copy that resolves and is never set up must leave
 * nothing renewing its mark, and a boot that runs a copy on the mark of a start that died has to let that mark go once the
 * copy proves itself — while a mark another start keeps renewing stays.
 */

/** The built-in a test edits: it loads nothing of its own, so which copy the record selects is read off the data alone. */
const noteBuiltin: BuiltinPlugin = builtin({
  id: 'note',
  description: 'A note panel.',
  enabledByDefault: true,
  config: Schema.Struct({}),
  load: async () => [],
})

/** A package folder a record can name for `note`: its entry is never imported by the reads these tests make. */
const copyPackage = (directory: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    yield* fs.makeDirectory(path.join(directory, 'src'), { recursive: true })
    yield* fs.writeFileString(
      path.join(directory, 'package.json'),
      JSON.stringify(
        {
          name: '@notrecode/note',
          version: '9.9.9',
          private: true,
          type: 'module',
          exports: { './builtin': './src/builtin.ts' },
          notrecode: { id: 'note', version: '9.9.9' },
        },
        null,
        2,
      ),
    )
    yield* fs.writeFileString(
      path.join(directory, 'src', 'builtin.ts'),
      `import { Schema } from 'effect'

export const noteBuiltin = {
  id: 'note',
  description: 'The note this installation edited.',
  config: Schema.Struct({}),
  load: async () => [],
}
`,
    )
  })

/** The installation's record of edited built-ins, naming the copy of `note` in `directory`. */
const recordOf = (options: { readonly home: string; readonly directory: string }) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    yield* fs.makeDirectory(options.home, { recursive: true })
    yield* fs.writeFileString(
      path.join(options.home, 'plugin-overrides.json'),
      `${JSON.stringify({ overrides: [{ plugin: 'note', directory: options.directory, base: 'sha256-1a2b3c' }] }, null, 2)}\n`,
    )
  })

/** Where a start marks the copy of `note`: `<home>/plugin-trying/note.json`. */
const markOf = (home: string) => `${home}/plugin-trying/note.json`

/**
 * The mark after the clock stepped past `was`, one renewal at a time: a renewal registers its first wait on the test's
 * clock, so stepping the clock once per interval is what a lease that moved answers, never a race with a fork's first turn.
 */
const renewedPast = (file: string, was: number) =>
  Effect.gen(function* () {
    let lease = yield* leaseOf(file)
    for (let stepped = 0; stepped < 4 && (lease.until ?? 0) <= was; stepped += 1) {
      yield* TestClock.adjust(Duration.millis(5_000))
      lease = yield* leaseOf(file)
    }

    return lease
  })

/** What a mark says, read the way a boot reads it: the lease it holds to, or `null` once its start ended. */
const leaseOf = (file: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const text = yield* fs.readFileString(file)
    return yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Struct({ since: Schema.Number, until: Schema.NullOr(Schema.Number) })))(text)
  })

/** The plugin a copy's entry returns in the case where nothing ever sets it up. */
const declaresNothing = definePlugin({ id: 'note', version: '9.9.9', setup: Effect.succeed([]) })

/** A test with a scratch home, a copy of `note`, and the record that selects it. Everything it makes is removed after it. */
const install = Effect.gen(function* () {
  const dirs = yield* scratch
  const path = yield* Path.Path
  const directory = path.join(dirs.home, 'plugin-builtins', 'note')
  yield* copyPackage(directory)
  yield* recordOf({ home: dirs.home, directory })

  return { home: dirs.home, directory, mark: markOf(dirs.home) }
})

const test = (name: string, body: () => Effect.Effect<void, unknown, FileSystem.FileSystem | Path.Path | Scope.Scope>) =>
  it.effect(name, () => body().pipe(Effect.scoped, Effect.provide(NodeServices.layer)))

describe('the mark a start of an edited built-in leaves', () => {
  test('a boot that reads the mark of a start still going runs that copy, and says nothing about it', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const { home, directory, mark } = yield* install
      const written = yield* Clock.currentTimeMillis
      // A start another process is running now: it marked the copy and renewed its lease (the numbers `tryingCopy` writes).
      yield* fs.makeDirectory(`${home}/plugin-trying`, { recursive: true })
      yield* fs.writeFileString(mark, `${JSON.stringify({ plugin: 'note', directory, since: written, until: written + 15_000 }, null, 2)}\n`)
      const selected = yield* selectedBuiltinEdits({ home, builtins: [noteBuiltin] })
      assert.deepStrictEqual(selected.skipped, {}, 'a start that is going is not reported as one that ended')
      assert.isDefined(selected.builtins[0]?.edit, 'the copy is the one this boot runs')
    }))

  test('the same mark, once its lease lapsed, runs the built-in and names the copy and the one next step', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const { home, directory, mark } = yield* install
      const now = yield* Clock.currentTimeMillis
      // A start that stopped renewing: killed, frozen, or its process taken by the machine. Nothing of it says it ended.
      yield* fs.makeDirectory(`${home}/plugin-trying`, { recursive: true })
      yield* fs.writeFileString(mark, `${JSON.stringify({ plugin: 'note', directory, since: now - 90_000, until: now - 60_000 }, null, 2)}\n`)
      const selected = yield* selectedBuiltinEdits({ home, builtins: [noteBuiltin] })
      assert.isUndefined(selected.builtins[0]?.edit, 'the built-in that ships runs instead')
      const why = selected.skipped.note
      assert.isDefined(why, 'the boot reports the copy it does not run')
      if (why === undefined) return
      assert.include(why.reason, `the last start of the edited copy of note in ${directory} never finished`)
      assert.include(why.hint, 'notre plugins edit undo note', 'the next step drops the copy, and never deletes a folder of a person’s')
    }))

  test('a start that ended on its own is not waited out: the boot after it runs the built-in at once', () =>
    Effect.gen(function* () {
      const { home, directory, mark } = yield* install
      const tried = yield* tryingCopy({ file: mark, plugin: 'note', directory, otherStart: null })
      yield* tried.mark
      // The one setup of the copy failed: the start says so before it is over, so no boot has to wait for a lease to lapse.
      yield* tried.end
      const written = yield* leaseOf(mark)
      assert.isNull(written.until, 'a start that ended without finishing holds no lease')
      const selected = yield* selectedBuiltinEdits({ home, builtins: [noteBuiltin] })
      assert.isUndefined(selected.builtins[0]?.edit)
      assert.include(selected.skipped.note?.reason ?? '', 'never finished')
    }))

  test('a start that still waits for its setups keeps its lease ahead of the clock', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const { directory, mark } = yield* install
      const tried = yield* tryingCopy({ file: mark, plugin: 'note', directory, otherStart: null })
      yield* tried.mark
      const marked = yield* leaseOf(mark)
      assert.strictEqual(marked.until, marked.since + 15_000, 'the mark holds a lease one start’s wait long')
      const keeping = yield* Effect.forkScoped(tried.renewing)
      // The fiber registers its first wait on the test's clock, so the clock is stepped one interval at a time: a lease
      // that moved is the answer this reads, never a race with the fork's first turn.
      const renewed = yield* renewedPast(mark, marked.until ?? 0)
      assert.isAbove(renewed.until ?? 0, marked.until ?? 0, 'a start still going says so, however long its setups take')
      // Every setup of the copy answered: the mark is gone, and the renewal that would bring it back is interrupted first.
      yield* Fiber.interrupt(keeping)
      yield* tried.clear
      assert.isFalse(yield* fs.exists(mark), 'a start every setup of which answered leaves no mark')
    }))

  test('a copy that resolves and is never set up renews nothing, so its mark can lapse', () =>
    Effect.gen(function* () {
      const { directory, mark } = yield* install
      const renewals = yield* Ref.make(0)
      // What `tryingCopy` builds, with the renewal counted instead of written: a boot whose copy resolved but whose setups
      // never run must leave no timer behind it.
      const tried: BuiltinEditTrying = {
        file: mark,
        mark: Effect.void,
        renewing: Effect.repeat(
          Ref.update(renewals, count => count + 1),
          Schedule.spaced(Duration.millis(5_000)),
        ).pipe(Effect.asVoid),
        clear: Effect.void,
        end: Effect.void,
      }
      const composed = loadingFrom(
        noteBuiltin,
        { directory, record: `${directory}/record.json`, base: 'sha256-1a2b3c', load: async () => [declaresNothing] },
        tried,
      )
      const resolved = yield* composed.resolve({})
      assert.lengthOf(resolved, 1, 'the copy resolved its one plugin')
      // Nothing of it is ever set up: another entry's config failed the boot, or something this copy requires is missing, so
      // the catalog drops it. A mark nobody is starting has to lapse rather than be held for the life of the process.
      yield* TestClock.adjust(Duration.minutes(5))
      assert.strictEqual(yield* Ref.get(renewals), 0, 'a copy nothing sets up leaves nothing renewing its mark')
    }))

  test('a boot that sets the copy up on the mark of a start that died clears that mark', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const { home, directory, mark } = yield* install
      // A start that wrote its mark and was killed before any of its setups answered: its lease is still ahead of the clock.
      const died = yield* tryingCopy({ file: mark, plugin: 'note', directory, otherStart: null })
      yield* died.mark
      const read = yield* leaseOf(mark)
      assert.isAbove(read.until ?? 0, yield* Clock.currentTimeMillis, 'the mark of that start still holds its lease')
      // A boot inside that lease runs the copy and leaves the mark alone: it is not its own, and that start may still be
      // going. Then every plugin of the copy answered, which is what proves that start is over.
      const held = yield* tryingCopy({ file: mark, plugin: 'note', directory, otherStart: { until: read.until ?? 0 } })
      yield* held.mark
      yield* held.end
      yield* held.clear
      assert.isFalse(yield* fs.exists(mark), 'a mark nobody renews any more is let go by the start that proved the copy')
      const selected = yield* selectedBuiltinEdits({ home, builtins: [noteBuiltin] })
      assert.isUndefined(selected.skipped.note, 'so the next boot runs the copy, not the built-in that ships')
    }))

  test('a mark another start is still renewing is left alone', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const { directory, mark } = yield* install
      const alive = yield* tryingCopy({ file: mark, plugin: 'note', directory, otherStart: null })
      yield* alive.mark
      const read = yield* leaseOf(mark)
      const held = yield* tryingCopy({ file: mark, plugin: 'note', directory, otherStart: { until: read.until ?? 0 } })
      // That start is alive: it moves its lease ahead while this boot sets the copy up.
      const keeping = yield* Effect.forkScoped(alive.renewing)
      const renewed = yield* renewedPast(mark, read.until ?? 0)
      yield* Fiber.interrupt(keeping)
      assert.isAbove(renewed.until ?? 0, read.until ?? 0, 'the start that wrote the mark is still renewing it')
      yield* held.clear
      assert.isTrue(yield* fs.exists(mark), 'a mark another start is still renewing stays, for that start to clear')
    }))

  test('a boot that finds a start still going writes nothing into that start’s mark', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const { directory, mark } = yield* install
      const other = yield* tryingCopy({ file: mark, plugin: 'note', directory, otherStart: null })
      yield* other.mark
      const read = yield* leaseOf(mark)
      const held = yield* fs.readFileString(mark)
      // The same mark, selected by a boot that is not the process which wrote it: a one-shot command must not fail, nor
      // end, a start it did not make — it marks nothing, renews nothing and ends nothing.
      const mine = yield* tryingCopy({ file: mark, plugin: 'note', directory, otherStart: { until: read.until ?? 0 } })
      yield* mine.mark
      yield* mine.end
      yield* mine.renewing
      yield* TestClock.adjust(Duration.millis(4_000))
      assert.strictEqual(yield* fs.readFileString(mark), held, 'the other process’s mark is exactly as it was')
    }))
})
