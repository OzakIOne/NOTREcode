import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path, Schema, type Scope } from 'effect'
import { recordOutput, runCliIn, scratch, type Scratch, startCli } from './harness.ts'

/**
 * P18/S8: which command lists the threads a server holds, asked the way the quick start tells an operator to ask it.
 *
 * Two installations, both scratch: the service host's own `NOTRECODE_HOME` (the home `mao serve` runs in, so its own
 * `threads list` needs no pairing at all) and a distinct machine's home whose only thread is its own. The paired
 * machine reaches the server's list with `--server <name>`; leaving the flag out answers this home instead, which is
 * the mutation both shapes are compared against. A listed row is not a running turn: `runs list` carries the states,
 * and the default thread list leaves archived threads out unless `--all` asks for them.
 */

/** The paired machine's own installation token: wrong for the server, which is why `--server` must send its own. */
const clientEnv = { NOTRECODE_SECRET_CLIENT_OWN: 'client-installation-token' }

/** A fresh machine home: its secret store is the plain 0600 file, never this machine's keyring. */
const clientHome = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const dirs = yield* scratch
  yield* fs.writeFileString(
    path.join(dirs.home, 'config.json'),
    JSON.stringify(
      {
        server: { tokens: [{ token: 'secret:CLIENT_OWN', participant: { id: 'laptop', kind: 'human' } }] },
        plugins: { builtin: { 'secret-stores': { config: { writeTo: 'file' } } } },
      },
      null,
      2,
    ),
  )
  return dirs
})

const live = (name: string, test: () => Effect.Effect<void, unknown, NodeServices.NodeServices | Scope.Scope>, timeout: number) =>
  it.live(name, () => test().pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.orDie), timeout)

const mao = (dirs: Scratch, args: ReadonlyArray<string>) => runCliIn({ home: dirs.home, project: dirs.project, args, env: clientEnv })

const Page = Schema.fromJsonString(
  Schema.Struct({
    threads: Schema.Array(Schema.Struct({ id: Schema.String, title: Schema.String, archivedAt: Schema.NullOr(Schema.Int) })),
    next: Schema.NullOr(Schema.String),
  }),
)
const Created = Schema.fromJsonString(Schema.Struct({ id: Schema.String }))
const Login = Schema.fromJsonString(Schema.Struct({ link: Schema.String }))
/** `runs.list` answers the summaries themselves: an empty list is "no run of this thread is in these states". */
const Runs = Schema.fromJsonString(Schema.Array(Schema.Struct({ runId: Schema.String, state: Schema.String, threadId: Schema.NullOr(Schema.String) })))

const decode = <A>(schema: Schema.Codec<A, unknown>, result: { readonly stdout: string }) => Schema.decodeUnknownSync(schema)(result.stdout)
const titles = (result: { readonly stdout: string }) => decode(Page, result).threads.map(thread => thread.title)
const ids = (result: { readonly stdout: string }) => decode(Page, result).threads.map(thread => thread.id)
/** Two lists agree when they hold the same threads, whatever order the pages came back in. */
const sorted = (values: ReadonlyArray<string>) => [...values].sort()

const create = (dirs: Scratch, title: string) =>
  Effect.gen(function* () {
    const created = yield* mao(dirs, ['threads', 'new', title, '--json'])
    assert.isTrue(created.success, `mao threads new ${title}: ${created.output}`)
    return decode(Created, created).id
  })

/** What `mao` prints with no `--json`: one row per thread, id and last update and title. */
const rows = (result: { readonly stdout: string }) => result.stdout.trim().split('\n').join('\n')

describe('which command lists the threads a server holds', () => {
  live(
    'the service host answers its own list, a paired machine reaches the same ids with --server, and a row is not a running run',
    () =>
      Effect.gen(function* () {
        const served = yield* scratch
        const client = yield* clientHome
        const server = yield* startCli({ home: served.home, project: served.project, args: ['serve', '--port', '0'] })
        // An ephemeral port: the address comes from the server's own ready line, never from a guessed one.
        const url = yield* server.nextLine
        yield* Effect.addFinalizer(() => server.stop)

        // The operator's threads live in the server's home; the paired machine has one of its own and never sees it here.
        const alpha = yield* create(served, 'host marker alpha')
        const beta = yield* create(served, 'host marker beta')
        const laptop = yield* create(client, 'laptop marker')

        // Shape 1: on the service host, with the home `mao serve` runs in. No pairing, no flag.
        const onHost = yield* mao(served, ['threads', 'list', '--json'])
        assert.isTrue(onHost.success, `mao threads list --json on the service host: ${onHost.output}`)
        assert.deepStrictEqual(sorted(ids(onHost)), sorted([alpha, beta]), 'the service host lists its own threads')
        assert.deepStrictEqual(titles(onHost), ['host marker beta', 'host marker alpha'], 'most recently updated first, as the contract says')
        assert.notInclude(titles(onHost), 'laptop marker', 'the paired machine’s thread is not the server’s')
        // The same answer as rows, captured here: the recording below runs once the scenario has archived one thread.
        const onHostRows = yield* mao(served, ['threads', 'list'])

        // The pairing the quick start uses: `mao web login` on the server mints a one-use code, `servers add` redeems it.
        const login = yield* mao(served, ['web', 'login', '--json'])
        assert.isTrue(login.success, `mao web login --json: ${login.output}`)
        const link = decode(Login, login).link
        assert.include(link, '#login=', 'a sign-in link carries its one-time code in the fragment')
        const code = /#login=([A-Za-z0-9_-]{20,})/u.exec(link)?.[1] ?? ''
        const paired = yield* mao(client, ['servers', 'add', 'vps', url, '--code', code])
        assert.isTrue(paired.success, `mao servers add vps: ${paired.output}`)
        assert.notInclude(paired.output, code, 'the one-time code is never echoed back')

        // Shape 2: the paired machine, `--server <name>`: the same rows, the server's token, this home's list untouched.
        const overThere = yield* mao(client, ['threads', 'list', '--server', 'vps', '--json'])
        assert.isTrue(overThere.success, `mao threads list --server vps --json: ${overThere.output}`)
        assert.deepStrictEqual(sorted(ids(overThere)), sorted(ids(onHost)), 'both shapes name the same server threads')
        assert.notInclude(titles(overThere), 'laptop marker', 'the server never lists the caller’s own thread')
        const overThereRows = yield* mao(client, ['threads', 'list', '--server', 'vps'])

        // The mutation: the same call without `--server` answers this home, so comparing the two shapes fails.
        const here = yield* mao(client, ['threads', 'list', '--json'])
        assert.isTrue(here.success, here.output)
        assert.deepStrictEqual(ids(here), [laptop], 'omitting --server lists this installation’s threads')
        assert.notDeepEqual(sorted(ids(here)), sorted(ids(overThere)), 'a bare `threads list` is not the server’s list')
        const hereRows = yield* mao(client, ['threads', 'list'])

        // A visible row is not a running turn: `runs list` carries the state.
        const running = yield* mao(served, ['runs', 'list', '--thread', alpha, '--state', 'running', '--json'])
        assert.isTrue(running.success, `mao runs list --thread: ${running.output}`)
        assert.deepStrictEqual(decode(Runs, running), [], 'a listed thread has no active run')
        const runsHelp = yield* mao(served, ['runs', '--help'])
        assert.include(runsHelp.stdout, 'filtered by state, kind, thread or project', 'mao runs --help names the list that answers this')
        const runsListHelp = yield* mao(served, ['runs', 'list', '--help'])
        assert.include(runsListHelp.stdout, '--thread string', 'mao runs list --thread narrows to one thread')
        assert.include(runsListHelp.stdout, '--state choice', 'mao runs list --state names the states, `parked` included')

        // The default filter: archived threads are hidden, never deleted, and `--all` brings the same row back.
        const archived = yield* mao(served, ['threads', 'archive', beta])
        assert.isTrue(archived.success, `mao threads archive: ${archived.output}`)
        const afterArchive = yield* mao(served, ['threads', 'list', '--json'])
        assert.deepStrictEqual(ids(afterArchive), [alpha], 'archived threads are left out unless includeArchived is true')
        const afterArchiveRows = yield* mao(served, ['threads', 'list'])
        const withArchived = yield* mao(served, ['threads', 'list', '--all', '--json'])
        const withArchivedRows = yield* mao(served, ['threads', 'list', '--all'])
        assert.deepStrictEqual(sorted(ids(withArchived)), sorted([alpha, beta]), '--all shows the archived row again')
        // The paired machine honours the same default: one command, one filter, wherever it runs.
        const overThereArchived = yield* mao(client, ['threads', 'list', '--server', 'vps', '--json'])
        assert.deepStrictEqual(ids(overThereArchived), [alpha], 'the server’s own default travels over `--server`')

        // `mao web login` is a sign-in link, not an inventory: it lives under `web`, and no thread command mints a session.
        const threadsHelp = yield* mao(client, ['threads', 'list', '--help'])
        assert.notInclude(threadsHelp.stdout, 'login', 'no flag of `threads list` mints a session')
        const webLoginHelp = yield* mao(served, ['web', 'login', '--help'])
        assert.include(webLoginHelp.stdout, 'Mint a single-use browser login link', '`mao web login` mints a link')

        yield* recordOutput({
          name: 'host-thread-inventory',
          command: 'mao threads list (the service host, and a paired machine)',
          replace: [
            [link, 'http://127.0.0.1:<port>/#login=<one-time code>'],
            [url, 'http://127.0.0.1:<port>'],
            [client.home, '<scratch>'],
            [served.home, '<scratch>'],
            [client.project, '<project>'],
            [served.project, '<project>'],
          ],
          text: [
            '# P18/S8: the server holds the threads; a paired machine asks for them by name.',
            '$ mao threads list --json          # on the service host, in the home `mao serve` runs in: no pairing, no flag',
            rows(onHost),
            '',
            '$ mao threads list                 # the same list as rows: thread id, last update, title',
            rows(onHostRows),
            '',
            '$ mao web login --json             # the same host: a one-use sign-in link, never a listing',
            // Every line the command printed; the QR is a terminal rendering of the link above it, cut with `…`.
            ...login.stdout
              .trim()
              .split('\n')
              .map(line => (line.includes('"qr"') ? '  "qr": …' : line)),
            '# `qr` is a terminal rendering of the link above it: the recording keeps the link, never the art.',
            '',
            '$ mao servers add vps <url> --code <one-time code>          # on the paired machine',
            paired.stdout.trim(),
            '',
            '$ mao threads list --server vps                       # the paired machine: the server’s rows, its own token',
            rows(overThereRows),
            '',
            '$ mao threads list --json --server vps                # the same ids as above, encoded',
            rows(overThere),
            '',
            '$ mao threads list                                    # the same machine without --server: this home answers',
            rows(hereRows),
            '',
            '$ mao threads archive <thread>                        # on the service host: hidden from lists, read-only, nothing deleted',
            rows(archived),
            '$ mao threads list                                    # default: the archived row is left out',
            rows(afterArchiveRows),
            '$ mao threads list --all                              # asked for: the same row, still there',
            rows(withArchivedRows),
            '',
            '# A row is not a running turn: the thread list says nothing about runs, `runs list` does.',
            '$ mao runs --help | grep list',
            runsHelp.stdout
              .split('\n')
              .filter(line => line.includes('list, l'))
              .join('\n'),
            '$ mao runs list --help | grep -- --thread --state',
            runsListHelp.stdout
              .split('\n')
              .filter(line => line.includes('--thread string') || line.includes('--state choice'))
              .join('\n'),
            '$ mao runs list --thread <thread> --state running --json',
            rows(running),
          ].join('\n'),
        })
      }),
    // One `mao serve` boot, then sixteen in-process boots on two fresh homes.
    240_000,
  )
})
