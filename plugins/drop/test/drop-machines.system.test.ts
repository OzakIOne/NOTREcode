import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Option, Path, Schema, type Scope } from 'effect'
import { type CliResult, runCliIn, startCli } from '@notrecode/cli-testing'
import { scratch, type Scratch } from '@notrecode/cli-testing/scratch'

/**
 * The two-installation proof of a drop to one of the owner's own machines (plans/work/drop-finish.md, drtw0mch): two real,
 * separate homes, the receiving one running `notre serve` on an ephemeral port with the owner token it mints itself, the
 * sending one paired to it the way `notre servers add` records a pairing. A text and a file go over that link with the
 * plain CLI and arrive in the owner's inbox on the receiving machine, where `notre drop list` and `open` read them.
 *
 * Both homes switch Drop on explicitly, so this proof does not depend on Drop's default; neither touches a live home.
 */

const Sent = Schema.fromJsonString(Schema.Struct({ drop: Schema.Struct({ id: Schema.String, to: Schema.String, kind: Schema.String, status: Schema.String }) }))
const Listed = Schema.fromJsonString(
  Schema.Struct({
    drops: Schema.Array(Schema.Struct({ id: Schema.String, from: Schema.String, to: Schema.String, kind: Schema.String, name: Schema.NullOr(Schema.String) })),
  }),
)
const Targets = Schema.fromJsonString(
  Schema.Struct({
    targets: Schema.Array(Schema.Struct({ target: Schema.Struct({ kind: Schema.String }), label: Schema.String, online: Schema.NullOr(Schema.Boolean) })),
  }),
)
const OpenedText = Schema.fromJsonString(Schema.Struct({ payload: Schema.Struct({ kind: Schema.Literal('text'), text: Schema.String }) }))

const decode = <A>(schema: Schema.Codec<A, unknown>, result: CliResult): A => Schema.decodeUnknownSync(schema)(result.stdout)

/** What a failed command told: its output and the rendered failure, so a red names its cause. */
const said = (result: CliResult): string => `${result.output}${result.failure === undefined ? '' : ` ${JSON.stringify(result.failure)}`}`

const notre = (dirs: Scratch, args: ReadonlyArray<string>, stdin?: string) =>
  runCliIn(stdin === undefined ? { home: dirs.home, project: dirs.project, args } : { home: dirs.home, project: dirs.project, args, stdin })

/** Drop on, and secrets in the home's own 0600 files, never this machine's keyring. */
const dropOn = { 'secret-stores': { config: { writeTo: 'file' } }, drop: { enabled: true }, members: { enabled: true } }

/** The receiving machine serves; the sending one holds a pairing named `box-b` with the token the server minted. */
const machines = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const receiver = yield* scratch
  const sender = yield* scratch
  yield* fs.writeFileString(path.join(receiver.home, 'config.json'), JSON.stringify({ plugins: { builtin: dropOn } }))

  const server = yield* startCli({ home: receiver.home, project: receiver.project, args: ['serve', '--port', '0'] })
  // A boot that refuses prints its reason on stderr and returns: waiting on the address alone would hang the file.
  const ready = yield* Effect.race(server.nextLine.pipe(Effect.map(Option.some)), server.done.pipe(Effect.map(() => Option.none<string>())))
  assert.isTrue(Option.isSome(ready), `notre serve printed no address: ${yield* server.stderr}`)
  const url = Option.getOrThrow(ready)
  yield* Effect.addFinalizer(() => server.stop)

  // The pairing `notre servers add` records: the server's address and the owner token it minted on its loopback bind,
  // kept in the sending home's own secret file. Redeeming a one-time code is `servers add`'s own test.
  const token = (yield* fs.readFileString(path.join(receiver.home, 'secrets', 'SERVER_OWNER'))).trim()
  yield* fs.makeDirectory(path.join(sender.home, 'secrets'), { recursive: true, mode: 0o700 })
  yield* fs.writeFileString(path.join(sender.home, 'secrets', 'BOX_B'), `${token}\n`, { mode: 0o600 })
  yield* fs.writeFileString(
    path.join(sender.home, 'config.json'),
    JSON.stringify({
      plugins: { builtin: { ...dropOn, 'paired-servers': { config: { servers: [{ name: 'box-b', url, token: 'secret:BOX_B' }] } } } },
    }),
  )

  return { receiver, sender, fs, path }
})

const live = (name: string, test: () => Effect.Effect<void, unknown, NodeServices.NodeServices | Scope.Scope>, timeout: number) =>
  it.live(name, () => test().pipe(Effect.scoped, Effect.provide(NodeServices.layer)), timeout)

describe('a drop to one of my own machines, between two installations', () => {
  live(
    'a text and a file sent with `notre drop send box-b` arrive in the owner’s inbox on box-b and open there',
    () =>
      Effect.gen(function* () {
        const { receiver, sender, fs, path } = yield* machines

        // The paired machine is a target before any share step. A fresh CLI has opened no link yet, so whether it answers
        // is `null` (not checked), never a guessed `false`.
        const listed = yield* notre(sender, ['drop', 'targets', '--json'])
        assert.isTrue(listed.success, `notre drop targets: ${said(listed)}`)
        const machine = decode(Targets, listed).targets.find(candidate => candidate.label === 'box-b')
        assert.deepInclude(machine, { target: { kind: 'server' } }, listed.stdout)
        assert.notStrictEqual(machine?.online, false, 'a machine nobody checked is not reported offline')

        // A text as the flag: the words in one argument, no stdin. The sending side answers with a metadata row addressed
        // to the machine.
        yield* sender.write('notes.txt', 'line one\nline two\n')
        const sentText = yield* notre(sender, ['drop', 'send', 'box-b', '--text', 'ABCD-EFGH', '--note', 'the code', '--json'])
        assert.isTrue(sentText.success, `notre drop send box-b --text: ${said(sentText)}`)
        assert.deepInclude(decode(Sent, sentText).drop, { to: 'server:box-b', kind: 'text', status: 'delivered' })

        // The one stdin case: a text piped with `-`, the other way to name the words.
        const sentPiped = yield* notre(sender, ['drop', 'send', 'box-b', '-', '--json'], 'line from stdin\n')
        assert.isTrue(sentPiped.success, `notre drop send box-b - : ${said(sentPiped)}`)
        assert.deepInclude(decode(Sent, sentPiped).drop, { to: 'server:box-b', kind: 'text', status: 'delivered' })

        // A file argument and --text together are refused before anything is sent: the file name never goes out as text.
        const mixed = yield* notre(sender, ['drop', 'send', 'box-b', sender.file('notes.txt'), '--text', 'ABCD-EFGH'])
        assert.isFalse(mixed.success, said(mixed))
        assert.include(mixed.failure?.message ?? '', 'two payloads')

        // A file, by path.
        const sentFile = yield* notre(sender, ['drop', 'send', 'box-b', sender.file('notes.txt'), '--json'])
        assert.isTrue(sentFile.success, `notre drop send box-b notes.txt: ${said(sentFile)}`)
        assert.deepInclude(decode(Sent, sentFile).drop, { to: 'server:box-b', kind: 'file', status: 'delivered' })

        // On box-b, the owner's own CLI reads all three from its inbox: the participant the served owner token acts as is the
        // one the local CLI is, so a drop sent from another machine is not stranded under a second identity.
        const inbox = yield* notre(receiver, ['drop', 'list', '--json'])
        assert.isTrue(inbox.success, `notre drop list on box-b: ${said(inbox)}`)
        const arrived = decode(Listed, inbox).drops
        assert.deepStrictEqual(arrived.map(drop => drop.kind).toSorted(), ['file', 'text', 'text'], inbox.stdout)
        const texts = arrived.filter(drop => drop.kind === 'text')
        const file = arrived.find(drop => drop.kind === 'file')
        assert.isDefined(file)
        assert.strictEqual(file?.name, 'notes.txt')

        // Each text is opened by its id on box-b, and the two read back as the two words that were sent (the inbox order is not fixed).
        const spoken: Array<string> = []
        for (const each of texts) {
          const opened = yield* notre(receiver, ['drop', 'open', each.id, '--json'])
          assert.isTrue(opened.success, `notre drop open on box-b: ${said(opened)}`)
          spoken.push(decode(OpenedText, opened).payload.text)
        }
        assert.deepStrictEqual(spoken.toSorted(), ['ABCD-EFGH', 'line from stdin'])

        const saveTo = path.join(receiver.root, 'saved')
        yield* fs.makeDirectory(saveTo, { recursive: true })
        const saved = yield* notre(receiver, ['drop', 'open', file?.id ?? '', '--save', saveTo])
        assert.isTrue(saved.success, `notre drop open --save on box-b: ${said(saved)}`)
        assert.strictEqual(yield* fs.readFileString(path.join(saveTo, 'notes.txt')), 'line one\nline two\n')

        // The sending machine keeps metadata only: its outbox names box-b and never holds the text.
        const outbox = yield* notre(sender, ['drop', 'list', '--box', 'outbox', '--json'])
        assert.isTrue(outbox.success, said(outbox))
        assert.deepStrictEqual(
          decode(Listed, outbox).drops.map(drop => drop.to),
          ['server:box-b', 'server:box-b', 'server:box-b'],
        )
        assert.notInclude(outbox.stdout, 'ABCD-EFGH')
      }),
    // Two real installations boot, one serves, and seven CLI processes run against them.
    180_000,
  )
})
