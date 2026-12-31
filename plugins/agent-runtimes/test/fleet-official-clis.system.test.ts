import * as NodeCrypto from '@effect/platform-node/NodeCrypto'
import * as NodeServices from '@effect/platform-node/NodeServices'
import * as NodeSocket from '@effect/platform-node/NodeSocket'
import { assert, describe, it } from '@effect/vitest'
import { agentRun } from '@notrecode/agent-loop'
import { fleetEnroll, runWorker } from '@notrecode/fleet'
import { contribute } from '@notrecode/kernel/contribution'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { definePlugin, type Plugin } from '@notrecode/kernel/plugin'
import { usageReport } from '@notrecode/runtime-contracts/usage'
import { runsGet } from '@notrecode/runs'
import { messagesList, messagesSend, threadsCreate } from '@notrecode/threads/contracts'
import { approvalsPlugin } from '@notrecode/tools-core'
import { Deferred, Effect, Fiber, FileSystem, Layer, Path, type Scope, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { agentExternalAccount } from '@notrecode/agent-runtime-contracts/accounts'
import type { ExternalAgentDefinition } from '@notrecode/agent-runtime-contracts/runtime-options'
import { vibeDefaultModel } from '../src/index.ts'
import { scratch, session, sessionMarkers, type RuntimeMode } from './harness.ts'
import { hostedTestFleetPlugin } from '@notrecode/fleet/testing'

/**
 * The qualification journey for the two official CLI lanes a fleet worker runs: `codex exec` and Vibe. Both run their
 * scripted protocol fixture on a real worker over a real loopback WebSocket, so a loaded machine can spend seconds
 * starting the worker and the child. The deadline bounds a hung run; it asserts nothing about speed.
 */
const deadline = 25_000

/**
 * The profiles the leased account names: paths on the worker, which the scripted CLIs only print. A lane that ran on
 * another host or in another profile emits different markers, which is what the assertions below read.
 */
const codexProfile = '/srv/notrecode/w1/codex'
const vibeProfile = '/srv/notrecode/w1/vibe'

/** The alias this qualification records for the account the worker's lease names. */
const workerAlias = 'codex-w1'

/** The model this run selects, so the record names one instead of the CLI's own default. */
const codexModel = 'gpt-5.1-codex'

/** The committer the origin's role policy refuses: the worker's own identity, which owns no publication. */
const workerIdentity = 'worker@w1'

/** The committer the origin admits: the queue's separate lander, the only writer of the origin. */
const landerIdentity = 'lander@coordinator'

/** A stand-in ai-accounts: every turn leases an account whose CLI profiles live on worker `w1`. */
const accountOnWorker = (alias: string) =>
  definePlugin({
    id: 'test-account-on-worker',
    version: '1.0.0',
    operations: [agentExternalAccount],
    setup: Effect.succeed([
      contribute(agentExternalAccount).impl({
        name: 'account-on-worker',
        strength: 'normal',
        run: () =>
          Effect.succeed({
            account: alias,
            environment: { CODEX_HOME: codexProfile, VIBE_HOME: vibeProfile },
            host: 'w1',
          }),
      }),
    ]),
  })

/** Provides a plugin's setup services from the test entry point, as the real CLI does at boot. */
const withSpawner = <R>(plugin: Plugin<R>, services: Layer.Layer<R>): Plugin<never> =>
  definePlugin({
    id: plugin.id,
    version: plugin.version,
    operations: plugin.operations ?? [],
    setup: Effect.flatMap(Layer.build(services), context => Effect.provide(plugin.setup, context)),
  })

const platformLayer = Layer.mergeAll(NodeServices.layer, NodeCrypto.layerDigest, NodeCrypto.layerSecureRandom, NodeSocket.layerWebSocketConstructor)

const hex = (bytes: Uint8Array) => Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('')

const sha256 = (text: string) =>
  Effect.promise(() => globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))).pipe(Effect.map(raw => hex(new Uint8Array(raw))))

const live = (name: string, test: () => Effect.Effect<void, unknown, Scope.Scope | NodeServices.NodeServices>, timeout: number) =>
  it.live(name, () => Effect.scoped(test()).pipe(Effect.provide(platformLayer)), timeout)

type Scratch = Awaited<Effect.Success<typeof scratch>>

interface WorkerOptions {
  /** The boot's runtime profile: one fake CLI, or the providers this test names. */
  readonly mode: RuntimeMode | 'protocols'
  /**
   * The agents this boot loads, with the definition a distribution ships. A function of the scratch installation so a
   * definition can point at the scripted CLI written beside it.
   */
  readonly providers?: (dirs: Scratch) => ReadonlyArray<{ readonly definition: ExternalAgentDefinition }>
  /** The approval mode every thread starts in; absent loads no approvals plugin, so nothing asks. */
  readonly approvals?: 'ask'
}

type SessionUse = (dirs: Scratch) => Effect.Effect<void, unknown, Kernel | NodeServices.NodeServices>

/** A runtime that hosts the fleet coordinator, a leased account on `w1`, and a real worker joined to that coordinator. */
const withWorker = (options: WorkerOptions, use: SessionUse) =>
  Effect.gen(function* () {
    const dirs = yield* scratch
    const providers = options.providers?.(dirs).map(provider => ({ definition: provider.definition, protocols: [] }))
    const boot = {
      ...dirs,
      mode: options.mode,
      plugins: [
        withSpawner(hostedTestFleetPlugin({ listen: { host: '127.0.0.1', port: 0 } }), NodeServices.layer),
        accountOnWorker(workerAlias),
        ...(options.approvals === undefined ? [] : [approvalsPlugin({ defaultMode: options.approvals })]),
      ],
    }
    yield* session(providers === undefined ? boot : { ...boot, providers }, use(dirs))
  })

const joinWorker = (home: string) =>
  Effect.gen(function* () {
    const kernel = yield* Kernel
    const path = yield* Path.Path
    const enrollment = yield* kernel.invoke(fleetEnroll, {})
    const joined = yield* Deferred.make<void>()
    const workerHome = path.join(home, 'worker')
    // Detached on purpose: the worker outlives this helper's scope and the test interrupts it once it is done.
    const fiber = yield* Effect.forkDetach(
      Effect.scoped(
        runWorker({
          url: enrollment.url,
          token: enrollment.token,
          workerId: 'w1',
          homeDirectory: workerHome,
          onJoined: Deferred.succeed(joined, undefined),
        }),
      ).pipe(Effect.provide(platformLayer)),
    )
    yield* Deferred.await(joined).pipe(Effect.timeout('10 seconds'))

    return { workerHome, fiber }
  })

/** One scripted CLI file in the scratch installation: the protocol fixture a lane's binary points at. */
const writeFixture = (dirs: Scratch, name: string, source: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const file = path.join(dirs.home, name)
    yield* fs.makeDirectory(dirs.home, { recursive: true })
    yield* fs.writeFileString(file, source)

    return file
  })

/**
 * A scripted `codex exec --json`: it prints the protocol's own recorded lines and names the profile, snapshot, setup
 * receipt and exact edit checksum it ran with, so a lane that ran on another host, in another profile, or in the
 * coordinator's own workspace emits markers that do not match. It also builds a commit and tries to publish it, which
 * the origin's role policy refuses for the worker's identity.
 */
const codexLaneSource = (origin: string): string =>
  [
    '// A scripted `codex exec --json` for the worker qualification journey: no real Codex, no subscription spent.',
    'const argv = process.argv.slice(2)',
    'const fs = process.getBuiltinModule("fs")',
    'const os = process.getBuiltinModule("os")',
    'const nodePath = process.getBuiltinModule("path")',
    'const child = process.getBuiltinModule("child_process")',
    'const crypto = process.getBuiltinModule("crypto")',
    'const flag = name => {',
    '  const index = argv.indexOf(name)',
    '  return index >= 0 ? argv[index + 1] : null',
    '}',
    'const write = line => process.stdout.write(JSON.stringify(line) + "\\n")',
    'const sha = text => crypto.createHash("sha256").update(text).digest("hex")',
    'const NOTES = "CODEX-NOTES.md"',
    'const BODY = "notes the codex lane wrote on the worker\\n"',
    `const ORIGIN = ${JSON.stringify(origin)}`,
    'const prompt = argv.at(-1) ?? ""',
    "// The receipt this turn's setup program wrote in this same snapshot, before this CLI started.",
    'const receipt = (() => {',
    '  try {',
    '    return fs.readFileSync(".notrecode-setup", "utf8").trim()',
    '  } catch {',
    '    return "missing"',
    '  }',
    '})()',
    '// The two paths this lane changes: one it writes, one it deletes. The coordinator hashes what actually arrived.',
    'const diffSha = () => sha([NOTES + ":" + sha(BODY), "DELETE-ME.md:deleted"].join("\\n"))',
    "// What a worker's own credential may do: build a commit and try to publish it. The origin decides whether it may.",
    'const publish = () => {',
    '  const dir = fs.mkdtempSync(nodePath.join(os.tmpdir(), "codex-publish-"))',
    '  const git = args => child.execFileSync("git", args, { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] })',
    '  try {',
    '    git(["init", "-q", "-b", "work"])',
    `    git(["config", "user.email", ${JSON.stringify(workerIdentity)}])`,
    '    git(["config", "user.name", "worker"])',
    '    git(["config", "commit.gpgsign", "false"])',
    '    fs.writeFileSync(nodePath.join(dir, "PUSHED.md"), "from the worker\\n")',
    '    git(["add", "PUSHED.md"])',
    '    git(["commit", "-q", "-m", "a turn on w1"])',
    '    git(["remote", "add", "origin", ORIGIN])',
    '    git(["push", "origin", "HEAD:refs/heads/work"])',
    '    return "publish:accepted"',
    '  } catch (error) {',
    '    const stderr = String((error && error.stderr) || "")',
    `    return "publish:refused " + (stderr.indexOf(${JSON.stringify(workerIdentity)}) >= 0 ? "reason:worker-identity" : "reason:other")`,
    '  } finally {',
    '    fs.rmSync(dir, { recursive: true, force: true })',
    '  }',
    '}',
    'const threadId = flag("resume") ?? "thr-w1-1"',
    'write({ type: "thread.started", thread_id: threadId })',
    'write({ type: "turn.started" })',
    'const edits = prompt.indexOf("edit-and-delete") >= 0',
    'if (edits) {',
    '  fs.writeFileSync(NOTES, BODY)',
    '  if (fs.existsSync("DELETE-ME.md")) fs.unlinkSync("DELETE-ME.md")',
    '}',
    'const attempt = prompt.indexOf("publish") >= 0 ? publish() : "publish:none"',
    'const markers = [',
    '  "lane:codex",',
    '  "profile:" + (process.env.CODEX_HOME ?? "unset"),',
    '  "cwd:" + process.cwd(),',
    '  "pwd:" + (process.env.PWD ?? "none"),',
    '  "model:" + (flag("--model") ?? "none"),',
    '  "setup:" + receipt,',
    '  "prompt:" + prompt,',
    '  "resume:" + (flag("resume") ?? "none"),',
    '  "diffsha:" + (edits ? diffSha() : "none"),',
    '  attempt,',
    '].join(" ")',
    'write({ type: "item.completed", item: { id: "item-1", type: "agent_message", text: markers } })',
    'write({ type: "turn.completed", usage: { input_tokens: 100, cached_input_tokens: 10, output_tokens: 25, reasoning_output_tokens: 5 } })',
  ].join('\n')

/**
 * A scripted app-server: it records that it was started. A profile that names `codex-app-server` keeps one server per
 * thread, which a worker cannot host for a turn, so this record must never appear.
 */
const appServerSource = (record: string): string =>
  [
    '// A scripted `codex app-server`: the file it writes whose absence proves no turn started a server.',
    'const fs = process.getBuiltinModule("fs")',
    `fs.writeFileSync(${JSON.stringify(record)}, "started\\n")`,
    'setInterval(() => {}, 1_000)',
  ].join('\n')

/**
 * The origin's role policy, as the pre-receive hook a read-only worker meets: the lander is the origin's only writer, so
 * a push authored by the worker's identity is refused before any ref moves.
 */
const originRoleHook = (): string =>
  [
    '#!/bin/sh',
    "# The origin admits the queue's separate lander only: a worker's credential is read-only.",
    'status=0',
    'while read -r old new ref; do',
    '  if [ "$new" = "0000000000000000000000000000000000000000" ]; then continue; fi',
    `  if git log --format=%ce "$new" | grep -qx '${workerIdentity}'; then`,
    `    echo "refused: ${workerIdentity} may not publish here; the lander moves this origin" >&2`,
    '    status=1',
    '  fi',
    'done',
    'exit $status',
  ].join('\n')

/** One `git` command in a directory, with the signing the fixtures need. Returns its exit code and both streams. */
const git = (cwd: string, args: ReadonlyArray<string>) =>
  Effect.scoped(
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const handle = yield* spawner.spawn(
        ChildProcess.make('git', ['-c', 'commit.gpgsign=false', ...args], { cwd, extendEnv: true, stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' }),
      )
      const [stdout, stderr, code] = yield* Effect.all(
        [Stream.mkString(Stream.decodeText(handle.stdout)), Stream.mkString(Stream.decodeText(handle.stderr)), handle.exitCode],
        { concurrency: 3 },
      )

      return { stdout: stdout.trim(), stderr: stderr.trim(), code: Number(code) }
    }),
  )

/** The refs the origin holds, so a test can prove it did not move. */
const originRefs = (origin: string) => Effect.map(git(origin, ['for-each-ref', '--format=%(refname:short) %(objectname)']), result => result.stdout)

/**
 * A bare origin whose role policy refuses the worker's identity, and a directory the lander commits in. The origin is
 * empty until the separate lander pushes.
 */
const readOnlyOrigin = (dirs: Scratch) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const root = path.join(dirs.home, 'origin')
    const bare = path.join(root, 'origin.git')
    const lander = path.join(root, 'lander')
    yield* fs.makeDirectory(lander, { recursive: true })
    assert.strictEqual((yield* git(root, ['init', '-q', '--bare', '-b', 'main', bare])).code, 0)
    const hook = path.join(bare, 'hooks', 'pre-receive')
    yield* fs.writeFileString(hook, originRoleHook())
    yield* fs.chmod(hook, 0o755)

    return { bare, lander }
  })

/** One thread whose message is the prompt, the run it started, and the text the thread now holds. */
const runTurn = (agent: string, text: string) =>
  Effect.gen(function* () {
    const kernel = yield* Kernel
    const thread = yield* kernel.invoke(threadsCreate, { title: text })
    yield* kernel.invoke(messagesSend, { thread: thread.id, parts: [{ _tag: 'Text', text }] })
    const started = yield* kernel.invoke(agentRun, { threadId: thread.id, agent, wait: true })
    const detail = yield* kernel.invoke(runsGet, { runId: started.runId })
    const page = yield* kernel.invoke(messagesList, { thread: thread.id, limit: 200 })

    const textOf = page.messages
      .flatMap(message => message.parts)
      .flatMap(part => (part._tag === 'Text' ? [part.text] : []))
      .join('\n')
    return { threadId: thread.id, started, detail, messages: page.messages, text: textOf }
  })

/** The setup program a remote turn runs once in the worker's snapshot, before the CLI: it leaves a receipt there. */
const setupScript = "process.getBuiltinModule('fs').writeFileSync('.notrecode-setup', 'setup:w1:' + process.cwd())"

/** The codex lane's definition: the built-in `codex exec` protocol, and a binary that is the scripted fixture. */
const codexLane = (fixture: string): ExternalAgentDefinition => ({
  id: 'codex',
  description: 'OpenAI Codex through `codex exec --json`, scripted for the worker qualification journey.',
  protocol: 'codex',
  binary: process.execPath,
  args: [fixture],
  model: codexModel,
  remoteSetup: [process.execPath, '-e', setupScript],
})

/** The digest the lane computes on the worker, taken again over what the coordinator actually received. */
const diffShaOf = (noteContent: string) => Effect.flatMap(sha256(noteContent), inner => sha256(`CODEX-NOTES.md:${inner}\nDELETE-ME.md:deleted`))

/** The owner's explicit consent, and only that, lets a live canary reach a provider's own CLI. */
const liveConsent = process.env.NOTRECODE_FLEET_LIVE_CANARY === '1'

const canary = (name: string, test: () => Effect.Effect<void, unknown, Scope.Scope | NodeServices.NodeServices>, timeout: number) =>
  liveConsent ? live(name, test, timeout) : it.skip(`${name} (not run: NOTRECODE_FLEET_LIVE_CANARY=1, the owner's consent, is absent)`, () => {}, timeout)

/** What a canary reads: the installed CLI answers on this host at all. It sends no prompt and spends no turn. */
const installed = (binary: string) =>
  Effect.scoped(
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const handle = yield* spawner.spawn(ChildProcess.make(binary, ['--version'], { extendEnv: true, stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' }))
      const [stdout, stderr, code] = yield* Effect.all(
        [Stream.mkString(Stream.decodeText(handle.stdout)), Stream.mkString(Stream.decodeText(handle.stderr)), handle.exitCode],
        { concurrency: 3 },
      )

      return { version: `${stdout}${stderr}`.trim(), code: Number(code) }
    }),
  )

describe.concurrent('the official CLI lanes a fleet worker qualifies', () => {
  live(
    'the codex lane runs in the worker snapshot: profile, setup receipt, changed and deleted files, one exact diff SHA',
    () =>
      withWorker({ mode: 'protocols', providers: dirs => [{ definition: codexLane(`${dirs.home}/codex-lane.mjs`) }] }, dirs =>
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const fs = yield* FileSystem.FileSystem
          const origin = yield* readOnlyOrigin(dirs)
          yield* writeFixture(dirs, 'codex-lane.mjs', codexLaneSource(origin.bare))
          const worker = yield* joinWorker(dirs.home)
          // A snapshot always carries files; the lane's deletion needs one this workspace really has.
          yield* fs.writeFileString(`${dirs.workspace}/README.md`, '# fixture\n')
          yield* fs.writeFileString(`${dirs.workspace}/DELETE-ME.md`, 'gone after the turn\n')
          const setupHere = yield* fs.exists(`${dirs.workspace}/.notrecode-setup`)
          yield* Effect.gen(function* () {
            const turn = yield* runTurn('codex', 'edit-and-delete the readme')
            assert.strictEqual(turn.started.state, 'completed', turn.detail.reason ?? '')
            // The worker's own home is where its snapshot lives: the CLI's cwd is under it, never this workspace.
            const workerHome = yield* fs.realPath(worker.workerHome)
            assert.include(turn.text, `cwd:${workerHome}/runs/`, 'the CLI ran in the worker snapshot')
            assert.notInclude(turn.text, `cwd:${dirs.workspace}`)
            // The profile the lease named is the one the CLI read on the worker.
            assert.include(turn.text, `profile:${codexProfile}`)
            assert.include(turn.text, `model:${codexModel}`, 'the selected model reached the remote CLI')
            // The setup program ran once, in the same snapshot as the CLI: its receipt names that snapshot's directory.
            assert.match(turn.text, /setup:setup:w1:\/.*\/runs\/[0-9a-f.-]+/u)
            assert.isFalse(setupHere, 'no setup program ran here before the turn')
            assert.match(
              yield* fs.readFileString(`${dirs.workspace}/.notrecode-setup`),
              /^setup:w1:\/.*\/runs\/[0-9a-f.-]+$/u,
              "the receipt names the worker's snapshot, and came back as the turn's own edit",
            )
            // A resume marker came back from the worker, so a follow-up turn resumes the session it names.
            assert.deepStrictEqual(sessionMarkers(turn.messages), ['thr-w1-1'])
            // The worker's edits arrived here: one file written, one deleted, and the untouched file untouched.
            assert.strictEqual(yield* fs.readFileString(`${dirs.workspace}/CODEX-NOTES.md`), 'notes the codex lane wrote on the worker\n')
            assert.isFalse(yield* fs.exists(`${dirs.workspace}/DELETE-ME.md`), 'the deletion the worker made applies here')
            assert.strictEqual(yield* fs.readFileString(`${dirs.workspace}/README.md`), '# fixture\n', 'a path the lane did not touch keeps its bytes')
            // The coordinator's digest of what it received equals the digest the lane computed on the worker.
            const received = yield* diffShaOf('notes the codex lane wrote on the worker\n')
            assert.include(turn.text, `diffsha:${received}`, 'the hand-back is exact, byte for byte')
            // The host it ran on, and the account the lease named, are recorded on the run.
            assert.deepInclude(turn.detail.output, { ranOn: 'w1' })
            assert.deepInclude(turn.detail.output, { account: workerAlias })
            const usage = yield* kernel.invoke(usageReport, { groupBy: 'model' })
            assert.deepInclude(
              usage.groups.find(entry => entry.key === codexModel),
              { calls: 1, inputTokens: 100, cachedTokens: 10, outputTokens: 25 },
            )
          }).pipe(Effect.ensuring(Fiber.interrupt(worker.fiber)))
        }),
      ),
    deadline,
  )

  live(
    "the worker's identity cannot publish: the origin moves only when the separate lander pushes",
    () =>
      withWorker({ mode: 'protocols', providers: dirs => [{ definition: codexLane(`${dirs.home}/codex-lane.mjs`) }] }, dirs =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const origin = yield* readOnlyOrigin(dirs)
          yield* writeFixture(dirs, 'codex-lane.mjs', codexLaneSource(origin.bare))
          const worker = yield* joinWorker(dirs.home)
          yield* fs.writeFileString(`${dirs.workspace}/README.md`, '# fixture\n')
          yield* Effect.gen(function* () {
            const turn = yield* runTurn('codex', 'publish the work')
            assert.strictEqual(turn.started.state, 'completed', turn.detail.reason ?? '')
            // The worker built a commit and its push was refused by the origin's role policy, not by a network accident.
            assert.include(turn.text, 'publish:refused reason:worker-identity')
            assert.strictEqual(yield* originRefs(origin.bare), '', 'the origin holds no ref after the worker tried to publish')
            // The separate lander is the writer: only its push moves the origin, and it is the queue's own step.
            yield* fs.writeFileString(`${origin.lander}/LANDED.md`, 'landed by the queue\n')
            assert.strictEqual((yield* git(origin.lander, ['init', '-q', '-b', 'main'])).code, 0)
            assert.strictEqual((yield* git(origin.lander, ['remote', 'add', 'origin', origin.bare])).code, 0)
            assert.strictEqual((yield* git(origin.lander, ['add', 'LANDED.md'])).code, 0)
            const committed = yield* git(origin.lander, [
              '-c',
              `user.email=${landerIdentity}`,
              '-c',
              'user.name=lander',
              'commit',
              '-q',
              '-m',
              'land the qualified lane',
            ])
            assert.strictEqual(committed.code, 0, committed.stderr)
            assert.strictEqual(yield* originRefs(origin.bare), '', 'still nothing published before the lander pushes')
            const pushed = yield* git(origin.lander, ['push', 'origin', 'main'])
            assert.strictEqual(pushed.code, 0, pushed.stderr)
            const refs = yield* originRefs(origin.bare)
            assert.match(refs, /^main /u, 'the lander moved the origin')
            assert.notInclude(refs, 'work', "the worker's refused ref never landed")
          }).pipe(Effect.ensuring(Fiber.interrupt(worker.fiber)))
        }),
      ),
    deadline,
  )

  live(
    'a codex app-server profile cannot run a turn on a worker: the protocol is named, and no server starts',
    () =>
      withWorker(
        {
          mode: 'protocols',
          providers: dirs => [
            {
              definition: {
                id: 'codex',
                description: 'OpenAI Codex through its app-server, which a worker cannot host for one turn.',
                protocol: 'codex-app-server',
                binary: process.execPath,
                args: [`${dirs.home}/codex-app-server.mjs`],
              },
            },
          ],
        },
        dirs =>
          Effect.gen(function* () {
            const fs = yield* FileSystem.FileSystem
            const path = yield* Path.Path
            const record = path.join(dirs.home, 'app-server-started')
            yield* writeFixture(dirs, 'codex-app-server.mjs', appServerSource(record))
            const worker = yield* joinWorker(dirs.home)
            yield* fs.writeFileString(`${dirs.workspace}/README.md`, '# fixture\n')
            yield* Effect.gen(function* () {
              const turn = yield* runTurn('codex', 'list the files')
              // The protocol the profile names is the one refused, on the account's host: no local server is reported remote.
              assert.strictEqual(turn.started.state, 'failed')
              const reason = turn.detail.reason ?? ''
              assert.include(reason, 'codex-app-server')
              assert.include(reason, 'requires a local session')
              assert.include(reason, 'lives on w1')
              assert.include(reason, 'codex exec', 'the recovery path names the runtime that can run there')
              assert.isFalse(yield* fs.exists(record), 'no app-server process started for the remote turn')
            }).pipe(Effect.ensuring(Fiber.interrupt(worker.fiber)))
          }),
      ),
    deadline,
  )

  live(
    'a codex turn whose mode asks is refused on a worker, where nothing could ask: the recovery names a local account',
    () =>
      withWorker(
        {
          mode: 'protocols',
          approvals: 'ask',
          providers: dirs => [{ definition: codexLane(`${dirs.home}/codex-exec.mjs`) }],
        },
        dirs =>
          Effect.gen(function* () {
            const fs = yield* FileSystem.FileSystem
            const path = yield* Path.Path
            const record = path.join(dirs.home, 'codex-started')
            // A `codex exec` that records it started and exits, as a read-only exec that asked nobody would.
            yield* writeFixture(dirs, 'codex-exec.mjs', `process.getBuiltinModule("fs").writeFileSync(${JSON.stringify(record)}, "started\\n")\n`)
            const worker = yield* joinWorker(dirs.home)
            yield* fs.writeFileString(`${dirs.workspace}/README.md`, '# fixture\n')
            yield* Effect.gen(function* () {
              const turn = yield* runTurn('codex', 'make greet() trim its input')
              // Quality session 2026-12-09 #2: a read-only exec settled `completed` with nothing to approve.
              assert.strictEqual(turn.started.state, 'failed')
              const reason = turn.detail.reason ?? ''
              assert.include(reason, 'cannot ask you about a call from a worker')
              assert.include(reason, 'lives on w1')
              assert.include(reason, 'notre accounts', 'the recovery path names the command that adds a local account')
              assert.isFalse(yield* fs.exists(record), 'no codex process started for the refused turn')
            }).pipe(Effect.ensuring(Fiber.interrupt(worker.fiber)))
          }),
      ),
    deadline,
  )

  live(
    'the vibe lane runs on the worker: profile, resume marker and the usage receipt its report names',
    () =>
      withWorker({ mode: 'vibe' }, dirs =>
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const fs = yield* FileSystem.FileSystem
          const worker = yield* joinWorker(dirs.home)
          yield* fs.writeFileString(`${dirs.workspace}/README.md`, '# fixture\n')
          yield* Effect.gen(function* () {
            const turn = yield* runTurn('vibe', 'read the readme')
            assert.strictEqual(turn.started.state, 'completed', turn.detail.reason ?? '')
            const workerHome = yield* fs.realPath(worker.workerHome)
            // The record: the profile the lease named, the model the protocol asked for, and the snapshot it ran in.
            assert.include(turn.text, `profile:${vibeProfile}`)
            assert.include(turn.text, `model:${vibeDefaultModel}`)
            assert.include(turn.text, `cwd:${workerHome}/runs/`)
            assert.notInclude(turn.text, `cwd:${dirs.workspace}`)
            // The marker the CLI's own report named came back through `Collected`: a follow-up turn resumes that session.
            assert.deepStrictEqual(sessionMarkers(turn.messages), ['vibe-sess-1'])
            // ...and the tokens that report counts were recorded here, so a worker turn is budgeted like a local one.
            const usage = yield* kernel.invoke(usageReport, { groupBy: 'model' })
            assert.deepInclude(
              usage.groups.find(entry => entry.key === vibeDefaultModel),
              {
                calls: 1,
                inputTokens: 100,
                cachedTokens: 10,
                outputTokens: 20,
                costMicros: 1200,
              },
            )
            assert.deepInclude(turn.detail.output, { ranOn: 'w1' })
            assert.deepInclude(turn.detail.output, { account: workerAlias })
          }).pipe(Effect.ensuring(Fiber.interrupt(worker.fiber)))
        }),
      ),
    deadline,
  )
})

describe.concurrent('the live canaries only the owner may run', () => {
  canary(
    'the installed Codex CLI answers on this host',
    () =>
      Effect.gen(function* () {
        const answer = yield* installed('codex')
        assert.strictEqual(answer.code, 0, answer.version)
        assert.notStrictEqual(answer.version, '')
      }),
    deadline,
  )

  canary(
    'the installed Vibe CLI answers on this host',
    () =>
      Effect.gen(function* () {
        const answer = yield* installed('vibe')
        assert.strictEqual(answer.code, 0, answer.version)
        assert.notStrictEqual(answer.version, '')
      }),
    deadline,
  )
})
