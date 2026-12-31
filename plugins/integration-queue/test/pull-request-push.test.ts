import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { captureProcess } from '@notrecode/kernel/bounded-output'
import { IdleTime } from '@notrecode/kernel-test/idle-time'
import { Effect, FileSystem, Layer, Option, Path, PlatformError, type Scope } from 'effect'
import { ChildProcessSpawner } from 'effect/process'
import { makeLandingPush } from '../src/landing-push.ts'
import { checkGitPullRequests, checkWorkspacePullRequests } from '../src/pull-request-check.ts'
import { type Answering, answeredPrograms } from './answered-programs.ts'
import { readyFolder } from '@notrecode/kernel-test/ready-folder'
import { fixture as laneFixture, live as laneLive } from './lane-fixture.ts'

const ada = 'ada@example.com'
const grace = 'grace@example.com'
const oldHead = '0123456789ab0000000000000000000000000000'
const newHead = 'ba98000000000000000000000000000000000000'

const ghJson = (input: { readonly isDraft?: boolean; readonly state?: string; readonly head?: string } = {}) =>
  JSON.stringify({
    number: 12,
    title: 'feat: widget',
    url: 'https://github.com/acme/widget/pull/12',
    state: input.state ?? 'OPEN',
    isDraft: input.isDraft ?? false,
    author: { login: 'mona' },
    isCrossRepository: false,
    headRefName: 'feature',
    baseRefName: 'main',
    headRefOid: input.head ?? oldHead,
    baseRefOid: '0'.repeat(40),
    headRepository: { name: 'widget' },
    headRepositoryOwner: { login: 'acme' },
  })

const ready = (overrides: { readonly isDraft?: boolean; readonly state?: string; readonly head?: string } = {}) => ({
  stdout: `${ghJson(overrides)}\n`,
})

/** The origin, lander, and queue push repository made once, copied per case. */
const template = readyFolder(root =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const run = (cwd: string, args: ReadonlyArray<string>, env: Record<string, string> = {}) =>
      captureProcess({
        command: 'git',
        args,
        cwd,
        env: { GIT_AUTHOR_NAME: 'Ada', GIT_AUTHOR_EMAIL: ada, GIT_COMMITTER_NAME: 'Ada', GIT_COMMITTER_EMAIL: ada, ...env },
        timeout: '30 seconds',
        maxBytes: 64 * 1024,
      }).pipe(
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
        Effect.orDie,
        Effect.flatMap(ran => (ran.exitCode === 0 ? Effect.succeed(ran.stdout.trim()) : Effect.die(new Error(`git ${args.join(' ')}: ${ran.stderr}`)))),
      )
    const origin = path.join(root, 'origin.git')
    const lander = path.join(root, 'lander')
    const q = path.join(root, 'q')
    const pushRepo = path.join(q, 'git')
    yield* run(root, ['init', '-q', '--bare', '--template=', '-b', 'main', origin])
    yield* run(root, ['init', '-q', '--template=', '-b', 'main', lander])
    yield* run(lander, ['config', 'user.name', 'Ada'])
    yield* run(lander, ['config', 'user.email', ada])
    yield* fs.writeFileString(path.join(lander, 'base.txt'), 'base\n')
    yield* run(lander, ['add', '-A'])
    yield* run(lander, ['commit', '-qm', 'base'])
    yield* run(lander, ['remote', 'add', 'origin', origin])
    yield* run(lander, ['push', '-q', 'origin', 'main'])
    yield* run(root, ['init', '-q', '--bare', '--template=', pushRepo])
    yield* run(root, ['--git-dir', pushRepo, 'remote', 'add', 'origin', 'https://github.com/acme/widget.git'])
    yield* run(root, ['--git-dir', pushRepo, 'config', `url.${origin}.insteadOf`, 'https://github.com/acme/widget.git'])
    yield* run(root, ['--git-dir', pushRepo, 'config', 'user.name', 'Ada'])
    yield* run(root, ['--git-dir', pushRepo, 'config', 'user.email', ada])
  }),
)

const copy = (root: string) =>
  Effect.gen(function* () {
    const path = yield* Path.Path
    yield* template(root)

    return {
      origin: path.join(root, 'origin.git'),
      lander: path.join(root, 'lander'),
      queue: path.join(root, 'q'),
      pushRepo: path.join(root, 'q', 'git'),
    }
  })

const gitIn = (spawner: ChildProcessSpawner.ChildProcessSpawner['Service'], cwd: string, args: ReadonlyArray<string>, env: Record<string, string> = {}) =>
  captureProcess({
    command: 'git',
    args,
    cwd,
    env: { GIT_AUTHOR_NAME: 'Ada', GIT_AUTHOR_EMAIL: ada, GIT_COMMITTER_NAME: 'Ada', GIT_COMMITTER_EMAIL: ada, ...env },
    timeout: '30 seconds',
    maxBytes: 64 * 1024,
  }).pipe(
    Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
    Effect.orDie,
    Effect.flatMap(ran => (ran.exitCode === 0 ? Effect.succeed(ran.stdout.trim()) : Effect.die(new Error(`git ${args.join(' ')}: ${ran.stderr}`)))),
  )

interface PushCase {
  readonly message: string
  readonly author?: { readonly name: string; readonly email: string }
  readonly gh: Answering
  readonly ownAuthors?: ReadonlyArray<string>
  readonly missingGh?: boolean
}

const pushFixture = (spec: PushCase) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-pr-push-' })
    const repos = yield* copy(root)
    const calls: Array<string> = []
    const counting: Answering = asked =>
      Effect.suspend(() => {
        calls.push(asked.args.join(' '))
        return spec.gh(asked)
      })
    const answered = yield* answeredPrograms({ gh: counting }, ['git', 'jj', 'bash', 'sh', 'node'])
    const spawner =
      spec.missingGh === true
        ? ChildProcessSpawner.make(command =>
            command._tag === 'StandardCommand' && command.command === 'gh'
              ? Effect.fail(PlatformError.systemError({ _tag: 'NotFound', module: 'ChildProcess', method: 'spawn', pathOrDescriptor: 'gh' }))
              : answered.spawn(command),
          )
        : answered
    yield* fs.makeDirectory(path.join(repos.queue, 'consumer.lock'), { recursive: true })
    yield* fs.writeFileString(path.join(repos.queue, 'consumer.lock', 'owner'), '100 host 0 run\n')
    const git = (cwd: string, args: ReadonlyArray<string>, env: Record<string, string> = {}) => gitIn(spawner, cwd, args, env)
    const candidate = Effect.gen(function* () {
      yield* git(repos.lander, ['checkout', '-qB', '_lander', 'main'])
      yield* fs.writeFileString(path.join(repos.lander, 'work.txt'), 'work\n')
      yield* git(repos.lander, ['add', '-A'])
      const identity =
        spec.author === undefined
          ? {}
          : {
              GIT_AUTHOR_NAME: spec.author.name,
              GIT_AUTHOR_EMAIL: spec.author.email,
              GIT_COMMITTER_NAME: spec.author.name,
              GIT_COMMITTER_EMAIL: spec.author.email,
            }
      yield* git(repos.lander, ['commit', '-qm', spec.message], identity)
      return yield* git(repos.lander, ['rev-parse', 'HEAD'])
    })
    const push = () =>
      Effect.gen(function* () {
        return yield* makeLandingPush({
          directory: repos.queue,
          repo: repos.pushRepo,
          origin: Option.some(repos.origin),
          lane: 1,
          consumerPid: '100',
          alive: () => Effect.succeed(true),
          held: () => Effect.succeed(false),
          pullRequest: target =>
            checkGitPullRequests({
              spawner,
              gitDir: repos.pushRepo,
              base: 'main',
              target,
              ownAuthors: spec.ownAuthors,
              fetchBase: true,
              skipIfAncestor: true,
            }),
        }).pipe(Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner))
      })
    const verify = (sha: string) =>
      Effect.gen(function* () {
        const pusher = yield* push()
        const token = yield* pusher.begin(7, 'host-a', 'l-line', 900)
        return yield* pusher.verify(`LANDED ${token} ${sha}`, token, repos.lander)
      })
    const checkAtEnqueue = (sha: string) =>
      Effect.gen(function* () {
        return yield* checkGitPullRequests({
          spawner,
          gitDir: repos.pushRepo,
          base: 'main',
          target: sha,
          ownAuthors: spec.ownAuthors,
          fetchBase: true,
          skipIfAncestor: true,
        })
      })
    const originMain = Effect.map(git(repos.origin, ['rev-parse', 'main']), text => text.trim())

    return { fs, path, root, ...repos, calls, spawner, candidate, push, verify, checkAtEnqueue, originMain, git }
  })

const live = <A, E>(effect: Effect.Effect<A, E, FileSystem.FileSystem | Path.Path | ChildProcessSpawner.ChildProcessSpawner | Scope.Scope>) =>
  effect.pipe(Effect.scoped, Effect.provide(IdleTime.layer.pipe(Layer.provideMerge(NodeServices.layer))))

describe('before the push', () => {
  const refusals = [
    {
      name: 'draft',
      spec: { message: `feat: copy\n\nPull-Request: #12 at ${oldHead}`, gh: () => Effect.succeed(ready({ isDraft: true })) } satisfies PushCase,
      message: 'Pull request #12 is still a draft, so nothing of it lands.',
      hint: 'Wait until its author marks it ready for review, then enqueue again.',
    },
    {
      name: 'closed without merge',
      spec: { message: `feat: copy\n\nPull-Request: #12 at ${oldHead}`, gh: () => Effect.succeed(ready({ state: 'CLOSED' })) } satisfies PushCase,
      message: 'Pull request #12 was closed without being merged, so nothing of it lands.',
      hint: 'Ask its author to reopen it, then enqueue again.',
    },
    {
      name: 'another head',
      spec: { message: `feat: copy\n\nPull-Request: #12 at ${oldHead}`, gh: () => Effect.succeed(ready({ head: newHead })) } satisfies PushCase,
      message: 'Pull request #12 has new commits: this line was made from 0123456789ab and its head is now ba9800000000….',
      hint: 'Take the new commits, write `Pull-Request: #12 at <head>` in the revision, then enqueue again.',
    },
    {
      name: 'named without mark',
      spec: { message: 'feat: copy of PR #12', gh: () => Effect.succeed({ code: 1, stderr: 'unused\n' }) } satisfies PushCase,
      message: 'names pull request #12 but not the commit it was made from.',
      hint: 'Add the line `Pull-Request: #12 at <head commit>`, or `Pull-Request: #12 not taken: <why>` when the line holds nothing of it.',
    },
    {
      name: 'unreadable mark',
      spec: { message: 'feat: copy\n\nPull-Request: #12 at nope', gh: () => Effect.succeed({ code: 1, stderr: 'unused\n' }) } satisfies PushCase,
      message: 'cannot be read.',
      hint: 'Write `Pull-Request: #<number> at <40 hex>`, or `Pull-Request: #<number> not taken: <why>` when the line holds nothing of it.',
    },
    {
      name: 'conflicting heads',
      spec: {
        message: `feat: copy\n\nPull-Request: #12 at ${oldHead}\nPull-Request: #12 at ${newHead}`,
        gh: () => Effect.succeed({ code: 1, stderr: 'unused\n' }),
      } satisfies PushCase,
      message: 'two different heads',
      hint: 'Keep one head: write `Pull-Request: #12 at <head>` in the revision, then enqueue again.',
    },
    {
      name: 'another author without a mark',
      spec: {
        message: 'chore(derived): format what the line left unformatted',
        author: { name: 'Grace', email: grace },
        gh: () => Effect.succeed({ code: 1, stderr: 'unused\n' }),
      } satisfies PushCase,
      message: 'was written by Grace, and its text does not say which pull request it comes from.',
      hint: 'integration-queue.ownAuthors.',
    },
  ]

  for (const refusal of refusals)
    it.live(`refuses ${refusal.name} and pushes nothing`, () =>
      live(
        Effect.gen(function* () {
          const t = yield* pushFixture(refusal.spec)
          const before = yield* t.originMain
          const sha = yield* t.candidate
          const result = yield* t.verify(sha)
          assert.strictEqual(result.code, 1)
          assert.deepStrictEqual(result.why, Option.some('pull-request'))
          if (Option.isNone(result.refusal)) return assert.fail('a pull-request failure names its refusal')
          assert.include(result.refusal.value.message, refusal.message)
          assert.include(result.refusal.value.hint, refusal.hint)
          assert.strictEqual(yield* t.originMain, before, 'nothing reached main')
        }),
      ),
    )

  it.live('when gh is signed out, pushes an ordinary line and refuses a pull request with a recovery step', () =>
    live(
      Effect.gen(function* () {
        const gh: Answering = () => Effect.succeed({ code: 4, stderr: 'authentication required\n' })
        const ordinary = yield* pushFixture({ message: 'feat: ordinary change', gh })
        const sha = yield* ordinary.candidate
        assert.strictEqual((yield* ordinary.verify(sha)).code, 0)
        assert.strictEqual(yield* ordinary.originMain, sha)
        assert.deepStrictEqual(ordinary.calls, [])

        const marked = yield* pushFixture({ message: `feat: copy\n\nPull-Request: #12 at ${oldHead}`, gh })
        const before = yield* marked.originMain
        const result = yield* marked.verify(yield* marked.candidate)
        assert.strictEqual(result.code, 1)
        assert.deepStrictEqual(result.why, Option.some('pull-request'))
        if (Option.isNone(result.refusal)) return assert.fail('a signed-out host must explain the refusal')
        assert.include(result.refusal.value.message, 'gh pr view exited 4: authentication required')
        assert.strictEqual(result.refusal.value.hint, 'Run `gh pr view 12 --repo acme/widget` on this host until it answers, then enqueue again.')
        assert.strictEqual(yield* marked.originMain, before)
      }),
    ),
  )

  it.live('refuses the no-answer cases at the push: gh missing, non-zero exit and unreadable JSON', () =>
    live(
      Effect.gen(function* () {
        for (const variant of ['missing', 'exit', 'json'] as const) {
          const t = yield* pushFixture({
            message: `feat: copy\n\nPull-Request: #12 at ${oldHead}`,
            missingGh: variant === 'missing',
            gh:
              variant === 'exit'
                ? () => Effect.succeed({ code: 1, stderr: 'HTTP 500\n' })
                : variant === 'json'
                  ? () => Effect.succeed({ stdout: '{bad\n' })
                  : () => Effect.succeed({ stdout: '' }),
          })
          const before = yield* t.originMain
          const sha = yield* t.candidate
          const result = yield* t.verify(sha)
          assert.strictEqual(result.code, 1)
          if (Option.isNone(result.refusal)) return assert.fail('a no-answer push names its refusal')
          assert.include(result.refusal.value.message, 'GitHub did not say whether pull request #12 is ready, so nothing of it lands: ')
          assert.include(result.refusal.value.hint, 'Run `gh pr view 12 --repo acme/widget` on this host until it answers, then enqueue again.')
          assert.strictEqual(yield* t.originMain, before)
        }
      }),
    ),
  )

  it.live('does not push when the base cannot be fetched, and requeues it as cannot-fetch-origin', () =>
    live(
      Effect.gen(function* () {
        const t = yield* pushFixture({
          message: 'feat: plain own commit',
          gh: () => Effect.succeed({ code: 1, stderr: 'gh must not be called\n' }),
        })
        yield* t.git(t.pushRepo, ['config', '--unset-all', `url.${t.origin}.insteadOf`])
        yield* t.git(t.pushRepo, ['config', `url.${t.root}/gone.git.insteadOf`, 'https://github.com/acme/widget.git'])
        const before = yield* t.originMain
        const sha = yield* t.candidate
        const result = yield* t.verify(sha)
        assert.strictEqual(result.code, 1)
        assert.deepStrictEqual(result.why, Option.some('cannot-fetch-origin'))
        assert.isTrue(Option.isNone(result.refusal), 'a base that cannot be fetched is not a refusal')
        assert.strictEqual(yield* t.originMain, before)
      }),
    ),
  )

  it.live('does not push a line ready at enqueue that turned draft before its push', () =>
    live(
      Effect.gen(function* () {
        let calls = 0
        const gh: Answering = () => Effect.sync(() => (++calls === 1 ? ready() : ready({ isDraft: true })))
        const t = yield* pushFixture({ message: `feat: copy\n\nPull-Request: #12 at ${oldHead}`, gh })
        const before = yield* t.originMain
        const sha = yield* t.candidate
        yield* t.git(t.pushRepo, ['fetch', '-q', t.lander, 'refs/heads/_lander:refs/landq/ready'])
        const atEnqueue = yield* t.checkAtEnqueue(sha)
        assert.isTrue(Option.isNone(atEnqueue), 'ready at enqueue')
        const result = yield* t.verify(sha)
        assert.strictEqual(result.code, 1)
        if (Option.isNone(result.refusal)) return assert.fail('the draft at push is a refusal')
        assert.include(result.refusal.value.message, 'is still a draft')
        assert.strictEqual(yield* t.originMain, before)
        assert.strictEqual(calls, 2)
      }),
    ),
  )

  it.live('does not push a line whose head moved between enqueue and its push', () =>
    live(
      Effect.gen(function* () {
        let calls = 0
        const gh: Answering = () => Effect.sync(() => (++calls === 1 ? ready() : ready({ head: newHead })))
        const t = yield* pushFixture({ message: `feat: copy\n\nPull-Request: #12 at ${oldHead}`, gh })
        const before = yield* t.originMain
        const sha = yield* t.candidate
        yield* t.git(t.pushRepo, ['fetch', '-q', t.lander, 'refs/heads/_lander:refs/landq/ready'])
        assert.isTrue(Option.isNone(yield* t.checkAtEnqueue(sha)))
        const result = yield* t.verify(sha)
        assert.strictEqual(result.code, 1)
        if (Option.isNone(result.refusal)) return assert.fail('the moved head is a refusal')
        assert.strictEqual(
          result.refusal.value.message,
          'Pull request #12 has new commits: this line was made from 0123456789ab and its head is now ba9800000000….',
        )
        assert.strictEqual(yield* t.originMain, before)
      }),
    ),
  )

  it.live('passes not taken, a plain own commit and a deriver own commit with no gh call, and pushes them', () =>
    live(
      Effect.gen(function* () {
        for (const message of [
          'docs: talks about PR #12\n\nPull-Request: #12 not taken: just words',
          'feat: plain own commit',
          'chore(derived): regenerate what the line left stale',
        ]) {
          const t = yield* pushFixture({ message, gh: () => Effect.succeed({ code: 1, stderr: 'gh must not be called\n' }) })
          const sha = yield* t.candidate
          const result = yield* t.verify(sha)
          assert.strictEqual(result.code, 0, `${message}: ${Option.getOrNull(result.detail) ?? ''}`)
          assert.strictEqual(yield* t.originMain, sha)
          assert.strictEqual(t.calls.length, 0, 'no gh call for an own line with nothing to ask about')
        }
      }),
    ),
  )

  it.live('passes an ownAuthors address and pushes', () =>
    live(
      Effect.gen(function* () {
        const t = yield* pushFixture({
          message: 'feat: grace wrote this',
          author: { name: 'Grace', email: grace },
          ownAuthors: [grace],
          gh: () => Effect.succeed({ code: 1, stderr: 'gh must not be called\n' }),
        })
        const sha = yield* t.candidate
        const result = yield* t.verify(sha)
        assert.strictEqual(result.code, 0)
        assert.strictEqual(yield* t.originMain, sha)
        assert.strictEqual(t.calls.length, 0)
      }),
    ),
  )
})

describe('the lane refuses only the line carrying the mark', () => {
  it.live('ends the marked line refused and sends the other line back to queued', () =>
    laneLive(
      Effect.gen(function* () {
        const t = yield* laneFixture
        yield* t.repositories
        const main = yield* t.main
        yield* t.gate(gate =>
          Effect.gen(function* () {
            const [first = '', second = ''] = gate.branches
            const clean = yield* t.commit(main, 'plain own commit')
            const marked = yield* t.commit(clean, `feat: copy\n\nPull-Request: #12 at ${oldHead}`)
            yield* t.git(t.lander, ['push', '-q', 'origin', `${clean}:refs/heads/${first}`])
            yield* t.git(t.lander, ['push', '-q', 'origin', `${marked}:refs/heads/${second}`])
            yield* gate.print(`LANDED ${gate.token} ${marked}`)
            yield* gate.print(`VERDICT agent-imp-${first} READY (git batch of 2) ${marked} gate 1m`)
            yield* gate.print(`VERDICT agent-imp-${second} READY (git batch of 2) ${marked} gate 1m`)

            return 0
          }),
        )
        const fakeGh = yield* answeredPrograms({ gh: () => Effect.succeed(ready({ isDraft: true })) }, ['git', 'jj', 'bash', 'sh', 'node'])
        const pusherPull = (sha: string) =>
          checkGitPullRequests({
            spawner: fakeGh,
            gitDir: `${t.queue}/git`,
            base: 'main',
            target: sha,
            ownAuthors: ['t@t'],
            fetchBase: true,
            skipIfAncestor: true,
          })
        const lane = yield* t.lane({ pullRequest: pusherPull })
        yield* lane.land('selected', [
          { seq: 31, branch: 'l-clean' },
          { seq: 32, branch: 'l-marked' },
        ])
        const cleanEvents = yield* t.events(31)
        const markedEvents = yield* t.events(32)
        assert.match(cleanEvents.join('\n'), /queued verified commit not pushed: pull-request; re-gating/u)
        assert.match(
          markedEvents.join('\n'),
          /refused Pull request #12 is still a draft, so nothing of it lands\. Next step: Wait until its author marks it ready for review, then enqueue again\./u,
        )
      }),
    ),
  )

  it.live('matches a rebased foreign line by its own refusal and requeues the other line', () =>
    laneLive(
      Effect.gen(function* () {
        const t = yield* laneFixture
        yield* t.repositories
        const main = yield* t.main
        const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
        const commitAsGrace = (message: string) =>
          captureProcess({
            command: 'git',
            args: ['commit-tree', '-p', main, '-m', message, `${main}^{tree}`],
            cwd: t.lander,
            env: {
              GIT_AUTHOR_NAME: 'Grace',
              GIT_AUTHOR_EMAIL: grace,
              GIT_COMMITTER_NAME: 'Grace',
              GIT_COMMITTER_EMAIL: grace,
            },
            timeout: '30 seconds',
            maxBytes: 64 * 1024,
          }).pipe(
            Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
            Effect.orDie,
            Effect.map(ran => ran.stdout.trim()),
          )
        yield* t.gate(gate =>
          Effect.gen(function* () {
            const [first = '', second = ''] = gate.branches
            const original = yield* commitAsGrace('feat: grace wrote this')
            yield* t.git(t.lander, ['push', '-q', 'origin', `${original}:refs/heads/${first}`])
            const own = yield* t.commit(main, 'feat: own line')
            yield* t.git(t.lander, ['push', '-q', 'origin', `${own}:refs/heads/${second}`])
            const rebased = yield* commitAsGrace('feat: grace wrote this (rebased)')
            yield* gate.print(`LANDED ${gate.token} ${rebased}`)
            yield* gate.print(`VERDICT agent-imp-${first} READY (git batch of 2) ${rebased} gate 1m`)
            yield* gate.print(`VERDICT agent-imp-${second} READY (git batch of 2) ${rebased} gate 1m`)

            return 0
          }),
        )
        const lane = yield* t.lane({
          ownAuthors: ['t@t'],
          pullRequest: sha =>
            checkGitPullRequests({
              spawner,
              gitDir: `${t.queue}/git`,
              base: 'main',
              target: sha,
              ownAuthors: ['t@t'],
              fetchBase: true,
              skipIfAncestor: true,
            }),
        })
        yield* lane.land('selected', [
          { seq: 41, branch: 'l-foreign' },
          { seq: 42, branch: 'l-own' },
        ])
        const foreignEvents = yield* t.events(41)
        const ownEvents = yield* t.events(42)
        assert.match(foreignEvents.join('\n'), /refused .*was written by Grace/u)
        assert.match(ownEvents.join('\n'), /queued .*verified commit not pushed: pull-request; re-gating/u)
      }),
    ),
  )
})

describe('a stale base is fetched before GitHub is asked', () => {
  it.live('asks no GitHub about a mark that already landed on the remote base', () =>
    live(
      Effect.gen(function* () {
        const t = yield* pushFixture({ message: 'unused', gh: () => Effect.succeed(ready({ state: 'CLOSED' })) })
        // The queue knows the base before the next commit lands on it: this is the stale base.
        yield* t.git(t.pushRepo, ['fetch', '-q', t.origin, '+refs/heads/main:refs/remotes/origin/main'])
        // A pull request lands on origin main: its commit carries a mark, which is closed and merged now.
        yield* t.git(t.lander, ['checkout', '-qB', '_lander', 'main'])
        yield* t.fs.writeFileString(t.path.join(t.lander, 'landed.txt'), 'landed\n')
        yield* t.git(t.lander, ['add', '-A'])
        yield* t.git(t.lander, ['commit', '-qm', `feat: copy\n\nPull-Request: #12 at ${oldHead}`])
        yield* t.git(t.lander, ['push', '-q', t.origin, 'HEAD:refs/heads/main'])
        // A line on top of it, with one own commit.
        yield* t.fs.writeFileString(t.path.join(t.lander, 'own.txt'), 'own\n')
        yield* t.git(t.lander, ['add', '-A'])
        yield* t.git(t.lander, ['commit', '-qm', 'feat: own line'])
        yield* t.git(t.pushRepo, ['fetch', '-q', t.lander, 'refs/heads/_lander:refs/landq/ready'])
        const result = yield* checkGitPullRequests({
          spawner: t.spawner,
          gitDir: t.pushRepo,
          base: 'main',
          target: 'refs/landq/ready',
          ownAuthors: [ada],
          skipIfAncestor: true,
        })
        assert.isTrue(Option.isNone(result))
        assert.deepStrictEqual(t.calls, [])
      }),
    ),
  )
})

describe('a workspace is read above the remote base too', () => {
  it.live('passes a workspace on a newer remote base whose landed commits have another author', () =>
    live(
      Effect.gen(function* () {
        const t = yield* pushFixture({ message: 'unused', gh: () => Effect.succeed({ code: 1, stderr: 'unused\n' }) })
        yield* t.git(t.lander, ['checkout', '-qB', '_lander', 'main'])
        // Grace's commit lands on origin main; the local main of the workspace stays on the older base.
        yield* t.fs.writeFileString(t.path.join(t.lander, 'grace.txt'), 'grace\n')
        yield* t.git(t.lander, ['add', '-A'])
        yield* t.git(t.lander, ['commit', '-qm', 'feat: grace landed'], {
          GIT_AUTHOR_NAME: 'Grace',
          GIT_AUTHOR_EMAIL: grace,
          GIT_COMMITTER_NAME: 'Grace',
          GIT_COMMITTER_EMAIL: grace,
        })
        yield* t.git(t.lander, ['push', '-q', 'origin', 'HEAD:refs/heads/main'])
        // Ada's own commit on top of it.
        yield* t.fs.writeFileString(t.path.join(t.lander, 'own.txt'), 'own\n')
        yield* t.git(t.lander, ['add', '-A'])
        yield* t.git(t.lander, ['commit', '-qm', 'feat: own line'])
        const result = yield* checkWorkspacePullRequests({
          spawner: t.spawner,
          path: t.lander,
          vcs: 'git',
          base: 'main',
          ownAuthors: [ada],
          remote: 'origin',
        })
        assert.isTrue(Option.isNone(result))
        assert.deepStrictEqual(t.calls, [])
      }),
    ),
  )
})

describe('a contributor pull request lands as one merge commit with our own commits above it', () => {
  // The pull request's head is Grace's commit; the merge takes it whole with base first and head second.
  const mergeLine = (withMark: boolean) =>
    Effect.gen(function* () {
      let head = ''
      const t = yield* pushFixture({ message: 'unused', gh: () => Effect.succeed(ready({ head })) })
      yield* t.git(t.lander, ['checkout', '-qB', '_pr', 'main'])
      yield* t.fs.writeFileString(t.path.join(t.lander, 'grace.txt'), 'grace\n')
      yield* t.git(t.lander, ['add', '-A'])
      const graceIdentity = { GIT_AUTHOR_NAME: 'Grace', GIT_AUTHOR_EMAIL: grace, GIT_COMMITTER_NAME: 'Grace', GIT_COMMITTER_EMAIL: grace }
      yield* t.git(t.lander, ['commit', '-qm', 'feat: grace contribution'], graceIdentity)
      head = yield* t.git(t.lander, ['rev-parse', 'HEAD'])
      yield* t.git(t.lander, ['checkout', '-qB', '_lander', 'main'])
      // Without the mark the text names no pull request, so only the author rule can refuse the line.
      const text = withMark ? `Merge pull request #12\n\nPull-Request: #12 at ${head}` : 'Merge the grace contribution'
      yield* t.git(t.lander, ['merge', '--no-ff', '-q', '-m', text, head])
      yield* t.fs.writeFileString(t.path.join(t.lander, 'own.txt'), 'own\n')
      yield* t.git(t.lander, ['add', '-A'])
      yield* t.git(t.lander, ['commit', '-qm', 'feat: own line'])
      yield* t.git(t.pushRepo, ['fetch', '-q', t.lander, 'refs/heads/_lander:refs/landq/ready'])
      const result = yield* checkGitPullRequests({
        spawner: t.spawner,
        gitDir: t.pushRepo,
        base: 'main',
        target: 'refs/landq/ready',
        ownAuthors: [ada],
        fetchBase: true,
        skipIfAncestor: true,
      })

      return { result, calls: t.calls }
    })

  it.live('passes with the mark: GitHub is asked once, about the head the merge names', () =>
    live(
      Effect.gen(function* () {
        const { result, calls } = yield* mergeLine(true)
        assert.isTrue(Option.isNone(result))
        assert.lengthOf(calls, 1)
      }),
    ),
  )

  it.live('refuses the same line without the mark, for the author below the merge', () =>
    live(
      Effect.gen(function* () {
        const { result, calls } = yield* mergeLine(false)
        assert.isTrue(Option.isSome(result))
        assert.match(Option.getOrUndefined(result)?.message ?? '', /was written by Grace/u)
        assert.deepStrictEqual(calls, [])
      }),
    ),
  )
})
