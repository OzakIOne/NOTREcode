import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { type KernelShape, makeKernel } from '@maocode/kernel'
import { backendSecretsLookup, type SecretBackend, secretBackends, secretsRemove, secretsSet } from '@maocode/runtime-contracts/secret-backends'
import { layerEnvSecrets, SecretNotFound, Secrets, type SecretsShape } from '@maocode/runtime-contracts/secrets'
import { ConfigProvider, Effect, FileSystem, Layer, Option, Path, Redacted, Ref, Schedule, type Scope, Stream, Tracer } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { secretStoresPlugin } from '../src/plugin.ts'
import { findOnPath } from '../src/run.ts'
import { secretServiceBackend } from '../src/secret-service.ts'

/**
 * The Secret Service backend against a real keyring, provisioned by this file: a private session bus, a
 * `gnome-keyring-daemon` unlocked with a throwaway password, and a scratch `HOME`, so no desktop keyring and no item
 * this person owns is ever read or written. Nothing is simulated: the `secret-tool` and the daemon are the ones a Linux
 * desktop runs, and the values go in through `secrets.set` / `secrets.resolve` / `secrets.remove`.
 *
 * Not `dbus-run-session`: that wrapper execs one child with the bus in that child's environment, while `secret-tool` is
 * spawned by this process (`run.ts` inherits our environment, it has no env of its own), so the private address has to be
 * ours to set. `dbus-daemon --config-file … --print-address` is the same session bus, one step earlier.
 *
 * Run it on a Linux box: `nix shell nixpkgs#gnome-keyring nixpkgs#libsecret nixpkgs#dbus -c pnpm exec vitest run
 * plugins/secret-stores/test/secret-service-live.system.test.ts` (the system project; `node --run test:system` has it all).
 */

/** Where a binary is on `PATH`, or nothing: what a live keyring needs is the daemon, the client and the bus between them. */
const onPath = (binary: string) =>
  Effect.runPromise(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      return yield* findOnPath({ fs, path }, { binary, searchPath: globalThis.process.env['PATH'] ?? '' })
    }).pipe(Effect.provide(NodeServices.layer)),
  )

const [secretTool, daemon, bus] = await Promise.all(
  ['secret-tool', 'gnome-keyring-daemon', 'dbus-daemon'].map(binary => onPath(binary).then(Option.getOrUndefined)),
)

const install =
  'a live keyring needs a session bus and a Secret Service: `nix shell nixpkgs#gnome-keyring nixpkgs#libsecret nixpkgs#dbus`, or `apt install gnome-keyring libsecret-tools dbus`'

/** Why this machine cannot run these cases, or `false` when it can: a missing tool is a skip that names the install. */
const absent =
  globalThis.process.platform !== 'linux'
    ? 'the Secret Service exists on Linux'
    : secretTool === undefined || daemon === undefined || bus === undefined
      ? install
      : false

/** The value the round trip stores: no output, error, span or argv of this store may contain it. */
const value = 'sk-secret-service-live-never-printed'

const alias = 'NOTRECODE_TEST_SECRET_SERVICE'

/**
 * A bus, a daemon and one `secret-tool` per operation, plus a daemon whose collection appears a moment after it starts:
 * the deadline only bounds a hung run, and every wait below is on a signal, never a sleep.
 */
const live = (name: string, test: () => Effect.Effect<void, unknown, NodeServices.NodeServices | Scope.Scope>) =>
  it.live(name, () => test().pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.orDie), 30_000)

/** Captures the spans the effect under it opens, so a case can read what the run recorded. */
const recordingTracer = () => {
  const spans: Array<Tracer.NativeSpan> = []
  const tracer = Tracer.make({
    span: options => {
      const span = new Tracer.NativeSpan(options)
      spans.push(span)
      return span
    },
  })
  return { spans, tracer }
}

/** A span's attributes, minus the `code.*` ones Effect adds to every span: nothing recorded here may hold a value. */
const annotated = (span: Tracer.NativeSpan) => [...span.attributes.entries()].filter(([key]) => !key.startsWith('code.'))

/**
 * The session bus config next to the binary that reads it, else the distro's: a `dbus-daemon` from a package finds its
 * own compiled-in path, while the one `nix shell nixpkgs#dbus` puts on `PATH` looks for `/etc/dbus-1/session.conf`, which
 * no nix profile installs.
 */
const busConfig = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  if (bus === undefined) return yield* Effect.die(new Error(install))
  const candidates = [path.join(path.dirname(bus), '..', 'share', 'dbus-1', 'session.conf'), '/usr/share/dbus-1/session.conf', '/etc/dbus-1/session.conf']
  const present = yield* Effect.forEach(candidates, candidate => fs.exists(candidate).pipe(Effect.orElseSucceed(() => false)), { concurrency: 'unbounded' })
  const found = candidates[present.findIndex(each => each)]
  return found ?? (yield* Effect.die(new Error(`no dbus session.conf beside ${bus}: install dbus (${install})`)))
})

/** The first line a child writes: the address `dbus-daemon --print-address` announces before it serves. */
const firstLine = (stream: Stream.Stream<Uint8Array, unknown>) =>
  stream.pipe(
    Stream.decodeText(),
    Stream.takeUntil(text => text.includes('\n')),
    Stream.runFold(
      () => '',
      (text, chunk) => text + chunk,
    ),
    Effect.map(text => text.slice(0, text.indexOf('\n'))),
    Effect.timeoutOption('10 seconds'),
    Effect.flatMap(
      Option.match({
        onNone: () => Effect.die(new Error('the session bus announced no address within 10 s')),
        onSome: Effect.succeed,
      }),
    ),
  )

/** The daemon answers this many times, one every 100 ms, before a case gives up on it: ten seconds of a real daemon. */
const poll = <A>(effect: Effect.Effect<A>, until: (value: A) => boolean) =>
  effect.pipe(Effect.repeat({ until, schedule: Schedule.spaced('100 millis'), times: 100 }))

interface Bus {
  /** The scratch `HOME` this keyring keeps its files in. */
  readonly home: string
  /** `$XDG_DATA_HOME`, where the daemon writes `keyrings/login.keyring`. */
  readonly data: string
  readonly address: string
}

/**
 * A private session bus on a scratch home. The address reaches the `secret-tool` operations through this process's
 * environment (they have no env of their own), and only for as long as the case runs: the address a developer already
 * had is put back when the scope closes.
 */
const sessionBus = () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    if (bus === undefined) return yield* Effect.die(new Error(install))
    const home = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-secret-service-live-' })
    const data = path.join(home, '.local', 'share')
    yield* fs.makeDirectory(data, { recursive: true })
    const config = yield* busConfig
    const started = yield* spawner.spawn(
      ChildProcess.make(bus, ['--config-file', config, '--print-address=1', '--nofork'], { stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' }),
    )
    yield* Effect.addFinalizer(() => started.kill().pipe(Effect.ignore))
    const address = yield* firstLine(started.stdout)
    const previous = globalThis.process.env['DBUS_SESSION_BUS_ADDRESS']
    globalThis.process.env['DBUS_SESSION_BUS_ADDRESS'] = address
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        if (previous === undefined) delete globalThis.process.env['DBUS_SESSION_BUS_ADDRESS']
        else globalThis.process.env['DBUS_SESSION_BUS_ADDRESS'] = previous
      }),
    )
    return { home, data, address } satisfies Bus
  })

/**
 * One daemon on that bus and home, stopped by its own handle when the case ends. `unlock` hands it a throwaway password
 * on stdin; without it the daemon opens the home's existing login keyring locked, which is the state a desktop shows
 * before a person unlocks it. `journal` is the tail of its stderr, so a daemon that never answers says why.
 */
const startDaemon = (options: { readonly bus: Bus; readonly unlock: boolean }) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    if (daemon === undefined) return yield* Effect.die(new Error(install))
    const password = `maocode-test-${globalThis.crypto.randomUUID()}`
    const handle = yield* spawner.spawn(
      ChildProcess.make(daemon, [...(options.unlock ? ['--unlock'] : []), '-f', '-c', 'secrets'], {
        stdin: options.unlock ? Stream.make(new TextEncoder().encode(`${password}\n`)) : 'ignore',
        stdout: 'pipe',
        stderr: 'pipe',
        env: { HOME: options.bus.home, XDG_DATA_HOME: options.bus.data, DBUS_SESSION_BUS_ADDRESS: options.bus.address },
        extendEnv: true,
      }),
    )
    // A piped stderr nobody reads is a daemon that blocks once it writes more than a pipe holds: read it, keep the tail.
    const journal = yield* Ref.make('')
    const decoder = new TextDecoder()
    yield* Effect.forkScoped(
      Stream.runForEach(handle.stderr, chunk => Ref.update(journal, (text: string) => `${text}${decoder.decode(chunk)}`.slice(-2_000))).pipe(Effect.ignore),
    )
    // Waiting for the exit code, not just the signal: the next daemon on the same home takes the keyring lock this one
    // releases on the way out, and starting it a moment early reads a keyring that is still being written.
    const stop = handle.kill().pipe(Effect.andThen(handle.exitCode), Effect.ignore)
    yield* Effect.addFinalizer(() => stop)
    return { stop, journal: Ref.get(journal) }
  })

/** The kernel and the runtime's `Secrets` over one backend list: the wiring `profiles.ts` builds for a Linux install. */
const plugins = (options: { readonly home: string; readonly backend: SecretBackend }) =>
  Effect.gen(function* () {
    const kernel = yield* makeKernel([secretStoresPlugin({ home: options.home, platform: 'linux', backends: [options.backend], writeTo: 'secret-service' })])
    // An empty ConfigProvider, so a NOTRECODE_SECRET_* in this process's environment cannot stand in for the stored value.
    const provider = Layer.provide(
      layerEnvSecrets({ lookup: backendSecretsLookup({ kernel: Effect.succeed(Option.some(kernel)) }) }),
      ConfigProvider.layer(ConfigProvider.fromUnknown({})),
    )
    const secrets = yield* Effect.service(Secrets).pipe(Effect.provide(provider))
    return { kernel, secrets }
  })

/** The `maocode-test-<hex>` service this case uses, so no item of another installation or test is read. */
const testNamespace = () => `maocode-test-${globalThis.crypto.randomUUID().replaceAll('-', '').slice(0, 12)}`

/**
 * `keyrings/login.keyring` in the scratch home: the collection `--unlock` creates, and the one a daemon started without
 * the password opens locked. The file, not the probe, is the signal a collection exists — a probe of a home that has
 * none still reads as usable today (`secret-tool search` exits 0 while `store` refuses), which is the gap this waits past.
 */
const waitForKeyringFile = (bus: Bus, journal: Effect.Effect<string>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const file = path.join(bus.data, 'keyrings', 'login.keyring')
    const exists = (): Effect.Effect<boolean> => fs.exists(file).pipe(Effect.orElseSucceed(() => false))
    const present = yield* poll(exists(), Boolean)
    assert.isTrue(present, `the daemon created ${file}: ${yield* journal}`)
  })

/**
 * A keyring a case can store into: a private bus, a daemon unlocked with a throwaway password on a scratch home, and the
 * probe waited until it answers `ready`. The probe is the readiness signal: `secret-tool` cannot reach the bus for the
 * first milliseconds of a daemon's life, and the daemon answers once its collection exists.
 */
const unlockedKeyring = () =>
  Effect.gen(function* () {
    const bus = yield* sessionBus()
    const created = yield* startDaemon({ bus, unlock: true })
    yield* waitForKeyringFile(bus, created.journal)
    const namespace = testNamespace()
    const backend = yield* secretServiceBackend({ namespace, environment: { DBUS_SESSION_BUS_ADDRESS: bus.address } })
    const ready = yield* poll(backend.probe, probe => probe.state === 'ready')
    assert.strictEqual(ready.state, 'ready', `the keyring this test starts is usable: ${String(ready.next)} ${yield* created.journal}`)
    const { kernel, secrets } = yield* plugins({ home: bus.home, backend })
    return { home: bus.home, address: bus.address, namespace, backend, kernel, secrets } satisfies {
      readonly home: string
      readonly address: string
      readonly namespace: string
      readonly backend: SecretBackend
      readonly kernel: KernelShape
      readonly secrets: SecretsShape
    }
  })

describe.skipIf(absent)('the Linux Secret Service, live', () => {
  live('round-trips a value through a real keyring and never prints it', () =>
    Effect.gen(function* () {
      const { namespace, backend, kernel, secrets } = yield* unlockedKeyring()
      const recording = recordingTracer()
      yield* Effect.gen(function* () {
        const report = yield* kernel.invoke(secretBackends, {})
        assert.deepInclude(
          report.backends.find(row => row.id === 'secret-service'),
          { state: 'ready', writable: true, next: null },
        )
        assert.strictEqual(report.writeTo, 'secret-service', 'the only backend in this list is the one secrets.set writes to')
        assert.include(report.backends[0]?.location, namespace)

        const stored = yield* kernel.invoke(secretsSet, { value: Redacted.make(value), alias })
        assert.deepInclude(stored, { alias, reference: `secret:${alias}`, store: 'secret-service' })
        assert.include(stored.location, namespace)
        // The item is in the keyring itself, not in a side index: this listing is `secret-tool search` over the service.
        assert.include(yield* backend.names, alias)

        const resolved = yield* secrets.resolve(`secret:${alias}`)
        assert.strictEqual(Redacted.value(resolved), value)
        assert.strictEqual(String(resolved), '<redacted>', 'a resolved value prints as redacted everywhere')

        for (const encoded of [
          yield* kernel.invokeEncoded('secrets.set', { value, alias: 'NOTRECODE_TEST_SECOND', replace: true }),
          yield* kernel.invokeEncoded('secrets.backends', {}),
          yield* kernel.invokeEncoded('secrets.remove', { alias: 'NOTRECODE_TEST_SECOND', confirm: true }),
        ])
          assert.notInclude(JSON.stringify(encoded), value)

        const removed = yield* kernel.invoke(secretsRemove, { alias, confirm: true })
        assert.deepInclude(removed, { alias, store: 'secret-service' })
        assert.notInclude(yield* backend.names, alias)
        assert.instanceOf(yield* Effect.flip(secrets.resolve(`secret:${alias}`)), SecretNotFound)
      }).pipe(Effect.withTracer(recording.tracer))

      // The spans of every operation above: the alias and the backend may be there, the value never.
      const recorded = recording.spans.map(span => JSON.stringify([span.name, annotated(span)])).join('\n')
      assert.include(recorded, 'secret backend run', 'the recording saw the spans these operations opened')
      assert.notInclude(recorded, value)
      assert.include(recorded, alias)
    }),
  )

  live('a locked collection refuses the write and stores nothing', () =>
    Effect.gen(function* () {
      const bus = yield* sessionBus()
      // An unlocked daemon first: `--unlock` is what creates `login.keyring`, and a home without one has no collection to
      // lock. It is stopped once the collection exists, then the same home is reopened without the password.
      const creating = yield* startDaemon({ bus, unlock: true })
      yield* waitForKeyringFile(bus, creating.journal)
      yield* creating.stop

      const reopened = yield* startDaemon({ bus, unlock: false })
      const backend = yield* secretServiceBackend({ namespace: testNamespace(), environment: { DBUS_SESSION_BUS_ADDRESS: bus.address } })
      // Until the daemon owns org.freedesktop.secrets the probe reports `unsupported`: that, not a timer, says it is up.
      const answered = yield* poll(backend.probe, probe => probe.state !== 'unsupported')
      assert.notStrictEqual(answered.state, 'unsupported', `the reopened daemon answers on the private bus: ${yield* reopened.journal}`)
      const { kernel, secrets } = yield* plugins({ home: bus.home, backend })

      const refused = yield* Effect.flip(kernel.invoke(secretsSet, { value: Redacted.make(value), alias }))
      if (refused._tag !== 'SecretBackendFailure') return assert.fail(`the write reports a store failure, not ${refused._tag}`)
      // Both recoveries are correct: today the probe reads a locked collection as ready and `store` refuses with the
      // unlock prompt, while a probe that reports `locked` refuses before spawning and names the backend list instead.
      assert.match(refused.hint, /Unlock the login keyring|mao secrets backends/u)
      assert.notInclude(`${refused.message} ${refused.hint}`, value)
      // Nothing landed: a locked collection holds no such alias, and asking for it answers no value.
      assert.notInclude(yield* backend.names, alias)
      assert.instanceOf(yield* Effect.flip(secrets.resolve(`secret:${alias}`)), SecretNotFound)
    }),
  )
})
