import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { makeKernel } from '@notrecode/kernel/kernel'
import { type KernelShape } from '@notrecode/kernel/kernel-service'
import { temporaryDatabase } from '@notrecode/storage-test/database'
import { Effect, FileSystem, Layer, Path, Schema, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { type SourceEvent, triggersPlugin, triggersSource } from '../src/index.ts'

/**
 * `plans/17-verification-debt.md` TR2: `github.pr` reads a real PR through `gh pr view` and emits `merged`. The poll test
 * (`github-pr.test.ts`) drives hand-written snapshots through a fake `gh`, so it proves the change logic and nothing
 * about the JSON `gh` prints. This file replays one recorded document instead — verbatim output of the exact call
 * `src/sources/commands.ts` makes — and proves the observation the ledger's row words: the **first** observation of a
 * merged PR fires `merged` with its `mergedAt`, so `notre wake <t> on pr <repo>#<n> --event merged` wakes at once on a PR
 * that merged before it was asked about.
 *
 * Without the recording the test skips, naming the command that writes it (`fixtures/gh-recorded/README.md`), and TR2
 * stays unproven. With `NOTRECODE_VERIFY_GH_PR` (`owner/name#12`, a merged PR) it runs the identical assertions against the
 * real CLI: that is the live half `verification/src/checks/gh.ts` (`triggers/github-pr`) runs on a signed-in machine.
 */

/** A fresh SQLite file per test, from a temp directory the scope removes. */
const database = temporaryDatabase('notrecode.sqlite')

/** The `--json` field list the source asks for; a recording of any other list is not a recording of this code. */
const fields = 'state,url,title,mergedAt,reviewDecision,headRefOid,comments,statusCheckRollup'

/** What the test reads out of a document, typed: the rest of `gh`'s answer is ignored, as the source ignores it. */
const Document = Schema.Struct({ state: Schema.String, url: Schema.String, mergedAt: Schema.NullOr(Schema.String) })
const decodeDocument = Schema.decodeUnknownOption(Schema.fromJsonString(Document))

/** `https://github.com/owner/name/pull/12` → the trigger config; the recording names its own PR. */
const linkOf = (url: string) => {
  const found = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)/u.exec(url)
  return found === null ? null : { repo: found[1] ?? '', number: Number(found[2]) }
}

/** The PR the periodic check makes this file read with the real `gh`; unset, it replays the recording. */
const live = globalThis.process.env['NOTRECODE_VERIFY_GH_PR'] ?? ''

/** The recording, or `null` when nobody has recorded it: the absence is a skip with the reason, never a pass. */
const recorded = await Effect.runPromise(
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const file = yield* path.fromFileUrl(new URL('./fixtures/gh-recorded/merged-pr.json', import.meta.url))

    return (yield* fs.exists(file)) ? yield* fs.readFileString(file) : null
  }).pipe(
    Effect.catch(() => Effect.succeed(null)),
    Effect.provide(NodeServices.layer),
  ),
)

const absent =
  recorded !== null || live !== ''
    ? undefined
    : 'no recording: run the `gh pr view` command in plugins/triggers/test/fixtures/gh-recorded/README.md, or set NOTRECODE_VERIFY_GH_PR=owner/name#12 to run it live'

/** A stand-in for `gh` that prints one recorded document, byte for byte: no real `gh` runs in a test (plans/17 TR2). */
const replayGh = (text: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const dir = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-gh-recorded-' })
    const printed = path.join(dir, 'merged-pr.json')
    yield* fs.writeFileString(printed, text)
    const script = path.join(dir, 'gh')
    const lines = ['#!/bin/sh', `cat "${printed}"`, '']
    yield* fs.writeFileString(script, lines.join('\n'))
    yield* fs.chmod(script, 0o755)

    return script
  })

/** The same call through the real CLI: the live half of these assertions, only ever run by the periodic check. */
const ask = (pr: { readonly repo: string; readonly number: number }) =>
  Effect.scoped(
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const handle = yield* spawner.spawn(
        ChildProcess.make('gh', ['pr', 'view', String(pr.number), '--repo', pr.repo, '--json', fields], {
          stdin: 'ignore',
          forceKillAfter: '1 second',
        }),
      )
      const [exitCode, stdout, stderr] = yield* Effect.all(
        [handle.exitCode, Stream.mkString(Stream.decodeText(handle.stdout)), Stream.mkString(Stream.decodeText(handle.stderr))],
        { concurrency: 'unbounded' },
      )
      if (Number(exitCode) !== 0) return yield* Effect.die(`gh pr view exited ${exitCode}: ${stderr.slice(0, 300)} (is gh signed in?)`)

      return stdout
    }),
  )

/** The document under test and the `gh` the source runs: the recording through a one-line script, or the real CLI. */
const observation = Effect.gen(function* () {
  if (live !== '') {
    const [repo, number] = live.split('#')
    if (repo === undefined || number === undefined) return yield* Effect.die(`NOTRECODE_VERIFY_GH_PR must be owner/name#12, not ${live}`)
    return { gh: 'gh', text: yield* ask({ repo, number: Number(number) }) }
  }
  if (recorded === null) return yield* Effect.die(`no recording and no NOTRECODE_VERIFY_GH_PR: ${absent ?? ''}`)

  return { gh: yield* replayGh(recorded), text: recorded }
})

/** The first event of one `github.pr` source asked with no cursor, as a wake asks it the first time. */
const firstEvent = (kernel: KernelShape, config: typeof Schema.Json.Type) =>
  kernel.stream(triggersSource, { triggerId: 'recorded', type: 'github.pr', config, cursor: null, createdAt: 0 }).pipe(
    Stream.filter(event => event.checkpoint !== true),
    Stream.take(1),
    Stream.runCollect,
    Effect.map(events => [...events]),
    Effect.orDie,
  )

/** The `event` field of an event's payload, which is what names the change (`merged`, `closed`, `push`…). */
const nameOf = (event: SourceEvent) => (typeof event.data === 'object' && event.data !== null && 'event' in event.data ? event.data.event : undefined)

describe('github.pr replays a recorded gh pr view', () => {
  it.live.skipIf(absent !== undefined)('the first observation of a merged PR fires merged with its mergedAt, before any change', () =>
    Effect.gen(function* () {
      const seen = yield* observation
      const document = decodeDocument(seen.text)
      if (document._tag === 'None') return yield* Effect.die(`the gh pr view document does not decode as one: ${seen.text.slice(0, 300)}`)
      const link = linkOf(document.value.url)
      if (link === null) return yield* Effect.die(`no /owner/name/pull/<n> in the document's url: ${document.value.url}`)
      assert.strictEqual(document.value.state, 'MERGED', 'the recording must be of a merged PR: any other state never fires merged on a first look')

      const kernel = yield* makeKernel([triggersPlugin({ reconcileInterval: '1 day', restartDelay: '1 day' })])
      const events = yield* firstEvent(kernel, { repo: link.repo, number: link.number, every: '10 millis', gh: seen.gh })
      const [first] = events
      if (first === undefined) return yield* Effect.die('the source emitted nothing for a merged PR on its first observation')
      assert.strictEqual(nameOf(first), 'merged', 'an already-merged PR fires merged on the first observation, so a wake asked about it wakes at once')
      assert.strictEqual(
        first.key,
        `pr:${link.repo}#${link.number}:merged:${document.value.mergedAt}`,
        'the event is keyed by the PR and the mergedAt gh reported, not by a later poll',
      )
      assert.include(first.summary, 'merged')
    }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, database))),
  )
})
