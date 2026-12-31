import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { captureProcess } from '@notrecode/kernel/bounded-output'
import { type Invocation, withInvocation } from '@notrecode/kernel/invocation'
import { makeKernel } from '@notrecode/kernel/kernel'
import { definePlugin } from '@notrecode/kernel/plugin'
import { IdleTime } from '@notrecode/kernel-test/idle-time'
import { approvalsPlugin } from '@notrecode/tools-core'
import { Effect, FileSystem, Layer, Path, type Scope } from 'effect'
import { ChildProcessSpawner } from 'effect/process'
import { landingClosePullRequest, operations } from '../src/contracts.ts'
import { landingContributions } from '../src/landing.ts'
import { type Answer, type Answering, answeredPrograms } from './answered-programs.ts'
import { readyFolder } from '@notrecode/kernel-test/ready-folder'

const ada = 'ada@example.com'

const baseTemplate = readyFolder(root =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const env = { GIT_AUTHOR_NAME: 'Ada', GIT_AUTHOR_EMAIL: ada, GIT_COMMITTER_NAME: 'Ada', GIT_COMMITTER_EMAIL: ada }
    const run = (cwd: string, args: ReadonlyArray<string>) =>
      captureProcess({ command: 'git', args, cwd, env, timeout: '30 seconds', maxBytes: 64 * 1024 }).pipe(
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
        Effect.orDie,
        Effect.flatMap(ran => (ran.exitCode === 0 ? Effect.succeed(ran.stdout.trim()) : Effect.die(new Error(`git ${args.join(' ')}: ${ran.stderr}`)))),
      )
    const origin = path.join(root, 'origin.git')
    const repo = path.join(root, 'repo')
    yield* run(root, ['init', '-q', '--bare', '--template=', '-b', 'main', origin])
    yield* run(root, ['init', '-q', '--template=', '-b', 'main', repo])
    yield* run(repo, ['config', 'user.name', 'Ada'])
    yield* run(repo, ['config', 'user.email', ada])
    yield* fs.writeFileString(path.join(repo, 'base.txt'), 'base\n')
    yield* run(repo, ['add', '-A'])
    yield* run(repo, ['commit', '-qm', 'base'])
    yield* run(repo, ['remote', 'add', 'origin', 'https://github.com/acme/widget.git'])
    yield* run(repo, ['config', 'url.' + origin + '.insteadOf', 'https://github.com/acme/widget.git'])
    yield* run(repo, ['push', '-q', 'origin', 'main'])
  }),
)

const ghJson = (input: { readonly state?: string; readonly isDraft?: boolean; readonly head: string }) =>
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
    headRefOid: input.head,
    baseRefOid: '0'.repeat(40),
    headRepository: { name: 'widget' },
    headRepositoryOwner: { login: 'acme' },
  })

const live = <A, E>(effect: Effect.Effect<A, E, FileSystem.FileSystem | Path.Path | ChildProcessSpawner.ChildProcessSpawner | Scope.Scope>) =>
  effect.pipe(Effect.scoped, Effect.provide(IdleTime.layer.pipe(Layer.provideMerge(NodeServices.layer))))

type Git = (cwd: string, args: ReadonlyArray<string>) => Effect.Effect<string>

const makeCommit = Effect.fnUntraced(function* (git: Git, repo: string, parent: string | null, file: string, content: string, message: string) {
  if (parent !== null) yield* git(repo, ['checkout', '-q', '--detach', parent])
  const path = yield* Path.Path
  yield* Effect.flatMap(FileSystem.FileSystem, fs => fs.writeFileString(path.join(repo, file), content))
  yield* git(repo, ['add', '-A'])
  yield* git(repo, ['commit', '-qm', message])
  return yield* git(repo, ['rev-parse', 'HEAD'])
})

const setup = <B extends { readonly prHead: string }>(input: {
  readonly build: (git: Git, repo: string) => Effect.Effect<B, unknown, FileSystem.FileSystem | Path.Path>
  readonly view?: (calls: number) => { readonly state?: string; readonly isDraft?: boolean; readonly head?: string }
  readonly closeAnswer?: Answer
  readonly gh?: Answering
  readonly remote?: string
  /** Puts the approval rules in front of the queue, in their default mode, which asks. */
  readonly asking?: boolean
}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-close-pr-' })
    yield* baseTemplate(root)
    const origin = path.join(root, 'origin.git')
    const repo = path.join(root, 'repo')
    const real = yield* ChildProcessSpawner.ChildProcessSpawner
    const calls: Array<string> = []
    const closeCalls: Array<string> = []
    let viewCalls = 0
    let prHead = ''
    const answer: Answering = asked =>
      Effect.suspend((): Effect.Effect<Answer> => {
        const line = asked.args.join(' ')
        calls.push(line)
        if (input.gh !== undefined) return input.gh(asked)
        if (asked.args[0] === 'pr' && asked.args[1] === 'view') {
          viewCalls += 1
          const current = input.view?.(viewCalls) ?? {}
          return Effect.succeed({ stdout: `${ghJson({ ...current, head: current.head ?? prHead })}\n` })
        }
        if (asked.args[0] === 'pr' && asked.args[1] === 'close') {
          closeCalls.push(line)
          return Effect.succeed(input.closeAnswer ?? { stdout: 'closed\n' })
        }
        return Effect.succeed({ code: 1, stderr: 'unexpected gh call\n' })
      })
    const git: Git = (cwd, args) =>
      captureProcess({
        command: 'git',
        args,
        cwd,
        env: { GIT_AUTHOR_NAME: 'Ada', GIT_AUTHOR_EMAIL: ada, GIT_COMMITTER_NAME: 'Ada', GIT_COMMITTER_EMAIL: ada },
        timeout: '30 seconds',
        maxBytes: 64 * 1024,
      }).pipe(
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, real),
        Effect.orDie,
        Effect.flatMap(ran => (ran.exitCode === 0 ? Effect.succeed(ran.stdout.trim()) : Effect.die(new Error(`git ${args.join(' ')}: ${ran.stderr}`)))),
      )
    const spawner = yield* answeredPrograms({ gh: answer }, ['git', 'jj', 'bash', 'sh', 'node'])
    const built = yield* input.build(git, repo)
    prHead = built.prHead
    yield* git(repo, ['push', '-q', 'origin', `${built.prHead}:refs/heads/pr`])
    yield* git(root, ['--git-dir', origin, 'update-ref', 'refs/pull/12/head', built.prHead])
    const queue = path.join(root, 'land-queue.txt')
    const ledger = path.join(root, 'ledger.tsv')
    yield* fs.writeFileString(queue, '')
    yield* fs.writeFileString(ledger, '')
    const plugin = definePlugin({
      id: 'landing-close-test',
      version: '1.0.0',
      operations: [...operations],
      setup: Effect.succeed(
        landingContributions({ fs, path, spawner, fleet: { queue, ledger, repo }, ...(input.remote === undefined ? {} : { remote: input.remote }) }),
      ),
    })
    const kernel = yield* makeKernel(input.asking === true ? [plugin, approvalsPlugin()] : [plugin])
    const close = (
      request: {
        readonly number: number
        readonly landedAs?: ReadonlyArray<{ readonly commit: string; readonly as: string }>
        readonly leftOut?: ReadonlyArray<{ readonly commit: string; readonly reason: string }>
        readonly confirm?: boolean
      },
      as?: Invocation,
    ) => (as === undefined ? kernel.invoke(landingClosePullRequest, request) : kernel.invoke(landingClosePullRequest, request).pipe(withInvocation(as)))

    return { fs, path, root, repo, origin, git, calls, closeCalls, viewCalls: () => viewCalls, close, ...built }
  })

const samePatchBuild = (git: Git, repo: string) =>
  Effect.gen(function* () {
    const base = yield* git(repo, ['rev-parse', 'main'])
    const prHead = yield* makeCommit(git, repo, base, 'a.txt', 'change\n', 'feat: change from pr')
    yield* makeCommit(git, repo, base, 'a.txt', 'change\n', 'feat: change on base')
    yield* git(repo, ['push', '-q', 'origin', 'HEAD:refs/heads/main'])

    return { prHead, base }
  })

describe('landing.closePullRequest', () => {
  it.live('previews a same-patch pull request, runs no gh pr close and changes nothing', () =>
    live(
      Effect.gen(function* () {
        const t = yield* setup({ build: samePatchBuild })
        const result = yield* t.close({ number: 12 })
        assert.strictEqual(result.action, 'preview')
        assert.deepStrictEqual(
          result.commits.map(commit => commit.coveredBy),
          ['same-patch'],
        )
        assert.strictEqual(result.commits[0]?.commit, t.prHead)
        assert.strictEqual(t.closeCalls.length, 0)
        assert.strictEqual(t.viewCalls(), 1)
      }),
    ),
  )

  it.live('closes with confirm after reading once more at the same ready head, writing no comment', () =>
    live(
      Effect.gen(function* () {
        const t = yield* setup({ build: samePatchBuild })
        const result = yield* t.close({ number: 12, confirm: true })
        assert.strictEqual(result.action, 'closed')
        assert.strictEqual(result.head, t.prHead)
        assert.strictEqual(t.closeCalls.length, 1)
        assert.include(t.closeCalls[0] ?? '', 'pr close 12 --repo acme/widget')
        assert.notInclude(t.closeCalls[0] ?? '', 'comment')
        assert.strictEqual(t.viewCalls(), 2)
      }),
    ),
  )

  it.live('points a failed close back to a read and a checked preview', () =>
    live(
      Effect.gen(function* () {
        const t = yield* setup({ build: samePatchBuild, closeAnswer: { code: 1, stderr: 'HTTP 403\n' } })
        const refused = yield* Effect.flip(t.close({ number: 12, confirm: true }))
        assert.include(refused.message, 'HTTP 403')
        assert.include(refused.hint, 'gh pr view 12 --repo acme/widget')
        assert.include(refused.hint, 'landing.closePullRequest')
        assert.include(refused.hint, 'without `confirm`')
        assert.notInclude(refused.hint, 'gh pr close')
        assert.strictEqual(t.closeCalls.length, 1)
      }),
    ),
  )

  it.live('an agent previews without a question, and its close asks a person and closes nothing until one says yes', () =>
    live(
      Effect.gen(function* () {
        const t = yield* setup({ build: samePatchBuild, asking: true })
        const agent: Invocation = {
          participant: { id: 'claude', kind: 'agent', onBehalfOf: { id: 'ada', kind: 'human' } },
          scope: { thread: 't1' },
          correlationId: 'run-close',
        }
        const preview = yield* t.close({ number: 12 }, agent)
        assert.strictEqual(preview.action, 'preview', 'the preview runs freely')
        assert.strictEqual(t.viewCalls(), 1)

        for (const _ of [1, 2]) {
          const asked = yield* Effect.flip(t.close({ number: 12, confirm: true }, agent))
          assert.strictEqual(asked._tag, 'ApprovalRequired', 'the close waits on a question, also when tried again before an answer')
          if (asked._tag === 'ApprovalRequired') assert.include(asked.reason, 'landing.closePullRequest closes a pull request')
        }
        assert.strictEqual(t.closeCalls.length, 0, 'nothing is closed while the question is open or after a no')
        assert.strictEqual(t.viewCalls(), 1, 'the asked close did not even read the pull request')

        const closed = yield* t.close({ number: 12, confirm: true }, { participant: { id: 'ada', kind: 'human' }, scope: {}, correlationId: 'ada-close' })
        assert.strictEqual(closed.action, 'closed', 'a person closes it')
        assert.strictEqual(t.closeCalls.length, 1)
      }),
    ),
  )

  it.live('refuses a head that moved after the preview and never calls gh pr close', () =>
    live(
      Effect.gen(function* () {
        const moved = 'b'.repeat(40)
        const t = yield* setup({ build: samePatchBuild, view: calls => (calls === 1 ? {} : { head: moved }) })
        const preview = yield* t.close({ number: 12 })
        assert.strictEqual(preview.action, 'preview')
        const refused = yield* Effect.flip(t.close({ number: 12, confirm: true }))
        assert.strictEqual(refused._tag, 'LandingPullRequestRefused')
        assert.include(refused.message, 'has new commits')
        assert.strictEqual(t.closeCalls.length, 0)
      }),
    ),
  )

  it.live('refuses a commit in none of the three coverages, naming it', () =>
    live(
      Effect.gen(function* () {
        const t = yield* setup({
          build: (git, repo) =>
            Effect.gen(function* () {
              const base = yield* git(repo, ['rev-parse', 'main'])
              const prHead = yield* makeCommit(git, repo, base, 'only-pr.txt', 'nothing on base\n', 'feat: only in pr')

              return { prHead, base }
            }),
        })
        const refused = yield* Effect.flip(t.close({ number: 12 }))
        assert.strictEqual(refused._tag, 'LandingPullRequestRefused')
        assert.strictEqual(refused.message, `Pull request #12 has commits neither on the base, in landedAs nor in leftOut: ${t.prHead.slice(0, 12)}.`)
      }),
    ),
  )

  it.live('accepts landedAs only when the named commit is on the base and carries this pull request’s mark at its head', () =>
    live(
      Effect.gen(function* () {
        const t = yield* setup({
          build: (git, repo) =>
            Effect.gen(function* () {
              const base = yield* git(repo, ['rev-parse', 'main'])
              const prHead = yield* makeCommit(git, repo, base, 'pr.txt', 'pr body\n', 'feat: pr')
              yield* git(repo, ['checkout', '-qB', 'main', base])
              const landed = yield* makeCommit(git, repo, base, 'copy.txt', 'copy body\n', `feat: copy\n\nPull-Request: #12 at ${prHead}`)
              yield* git(repo, ['push', '-q', 'origin', 'HEAD:refs/heads/main'])
              const plain = yield* makeCommit(git, repo, landed, 'other.txt', 'other\n', 'feat: no mark')
              yield* git(repo, ['push', '-q', 'origin', 'HEAD:refs/heads/main'])
              const wrong = yield* makeCommit(git, repo, plain, 'wrong.txt', 'wrong\n', `feat: wrong head\n\nPull-Request: #12 at ${'b'.repeat(40)}`)
              yield* git(repo, ['push', '-q', 'origin', 'HEAD:refs/heads/main'])

              return { prHead, base, landed, plain, wrong }
            }),
        })
        const ok = yield* t.close({ number: 12, landedAs: [{ commit: t.prHead, as: t.landed }] })
        assert.strictEqual(ok.action, 'preview')
        assert.deepStrictEqual(
          ok.commits.map(commit => commit.coveredBy),
          ['landedAs'],
        )

        const noMark = yield* Effect.flip(t.close({ number: 12, landedAs: [{ commit: t.prHead, as: t.plain }] }))
        assert.strictEqual(noMark._tag, 'LandingPullRequestRefused')
        assert.include(noMark.message, 'does not carry `Pull-Request: #12')

        const wrongHead = yield* Effect.flip(t.close({ number: 12, landedAs: [{ commit: t.prHead, as: t.wrong }] }))
        assert.strictEqual(wrongHead._tag, 'LandingPullRequestRefused')
        assert.include(wrongHead.message, `does not carry \`Pull-Request: #12 at ${t.prHead.slice(0, 12)}\``)

        const offBase = yield* Effect.flip(t.close({ number: 12, landedAs: [{ commit: t.prHead, as: t.prHead }] }))
        assert.include(offBase.message, `named in landedAs for pull request #12 is not on main`)

        const notThere = yield* Effect.flip(t.close({ number: 12, landedAs: [{ commit: 'ffffffffffff', as: t.landed }] }))
        assert.include(notThere.message, 'does not contain the commit ffffffffffff named in landedAs')
      }),
    ),
  )

  it.live('accepts landedAs with the mark of an earlier commit of the pull request', () =>
    live(
      Effect.gen(function* () {
        const t = yield* setup({
          build: (git, repo) =>
            Effect.gen(function* () {
              const base = yield* git(repo, ['rev-parse', 'main'])
              const first = yield* makeCommit(git, repo, base, 'first.txt', 'first\n', 'feat: first')
              const prHead = yield* makeCommit(git, repo, first, 'second.txt', 'second\n', 'feat: second')
              yield* git(repo, ['checkout', '-qB', 'main', base])
              const landed = yield* makeCommit(git, repo, base, 'copy.txt', 'copy\n', `feat: copy\n\nPull-Request: #12 at ${first}`)
              yield* git(repo, ['push', '-q', 'origin', 'HEAD:refs/heads/main'])

              return { prHead, base, first, landed }
            }),
        })
        const ok = yield* t.close({
          number: 12,
          landedAs: [{ commit: t.prHead, as: t.landed }],
          leftOut: [{ commit: t.first, reason: 'earlier commit' }],
        })
        assert.strictEqual(ok.action, 'preview')
      }),
    ),
  )

  it.live('reads patch ids only since the merge base, never older history', () =>
    live(
      Effect.gen(function* () {
        const t = yield* setup({
          build: (git, repo) =>
            Effect.gen(function* () {
              const base = yield* git(repo, ['rev-parse', 'main'])
              const old = yield* makeCommit(git, repo, base, 'same.txt', 'same\n', 'feat: old adds same')
              yield* git(repo, ['rm', '-q', 'same.txt'])
              yield* git(repo, ['commit', '-qm', 'feat: base drops same'])
              const fork = yield* git(repo, ['rev-parse', 'HEAD'])
              yield* git(repo, ['push', '-q', 'origin', 'HEAD:refs/heads/main'])
              const prHead = yield* makeCommit(git, repo, fork, 'same.txt', 'same\n', 'feat: pr adds same')

              return { prHead, base, old, fork }
            }),
        })
        const refused = yield* Effect.flip(t.close({ number: 12 }))
        assert.strictEqual(refused._tag, 'LandingPullRequestRefused')
        assert.include(refused.message, 'neither on the base, in landedAs nor in leftOut')
      }),
    ),
  )

  it.live('accepts leftOut with a non-blank reason, and refuses a commit not in the pull request or a blank reason', () =>
    live(
      Effect.gen(function* () {
        const t = yield* setup({
          build: (git, repo) =>
            Effect.gen(function* () {
              const base = yield* git(repo, ['rev-parse', 'main'])
              const prHead = yield* makeCommit(git, repo, base, 'pr.txt', 'pr body\n', 'feat: pr')

              return { prHead, base }
            }),
        })
        const ok = yield* t.close({ number: 12, leftOut: [{ commit: t.prHead, reason: 'not wanted' }] })
        assert.deepStrictEqual(
          ok.commits.map(commit => [commit.coveredBy, commit.reason]),
          [['leftOut', 'not wanted']],
        )
        const notThere = yield* Effect.flip(t.close({ number: 12, leftOut: [{ commit: 'eeeeeeeeeeee', reason: 'x' }] }))
        assert.include(notThere.message, 'does not contain the commit eeeeeeeeeeee named in leftOut')
        const blank = yield* Effect.flip(t.close({ number: 12, leftOut: [{ commit: t.prHead, reason: '   ' }] }))
        assert.include(blank.message, 'must hold non-blank text')
      }),
    ),
  )

  it.live('covers a merge of the base into the branch only when merge-tree of its parents gives the same tree', () =>
    live(
      Effect.gen(function* () {
        const t = yield* setup({
          build: (git, repo) =>
            Effect.gen(function* () {
              const base = yield* git(repo, ['rev-parse', 'main'])
              const side = yield* makeCommit(git, repo, base, 'side.txt', 'side change\n', 'feat: side')
              yield* git(repo, ['checkout', '-qB', 'main', base])
              const copy = yield* makeCommit(git, repo, base, 'side.txt', 'side change\n', 'feat: side on base')
              const moved = yield* makeCommit(git, repo, copy, 'main.txt', 'main change\n', 'feat: main moves')
              yield* git(repo, ['push', '-q', 'origin', 'HEAD:refs/heads/main'])
              yield* git(repo, ['checkout', '-qB', 'pr', side])
              yield* git(repo, ['merge', '--no-ff', '-m', 'merge main', moved])
              const prHead = yield* git(repo, ['rev-parse', 'HEAD'])

              return { prHead, base, side, copy, moved }
            }),
        })
        const clean = yield* t.close({ number: 12, leftOut: [{ commit: t.side, reason: 'same patch before the merge base' }] })
        assert.deepStrictEqual(clean.commits.map(commit => commit.coveredBy).sort(), ['leftOut', 'merge'])
      }),
    ),
  )

  it.live('refuses a merge whose resolution changes its tree unless it is named in landedAs or leftOut', () =>
    live(
      Effect.gen(function* () {
        const t = yield* setup({
          build: (git, repo) =>
            Effect.gen(function* () {
              const base = yield* git(repo, ['rev-parse', 'main'])
              const side = yield* makeCommit(git, repo, base, 'base.txt', 'side\n', 'feat: side edits base')
              yield* git(repo, ['checkout', '-q', '--detach', base])
              const moved = yield* makeCommit(git, repo, base, 'base.txt', 'main\n', 'feat: main edits base')
              yield* git(repo, ['push', '-q', 'origin', 'HEAD:refs/heads/main'])
              const tree = yield* git(repo, ['rev-parse', `${side}^{tree}`])
              const merge = yield* git(repo, ['commit-tree', tree, '-p', moved, '-p', side, '-m', 'merge main'])

              return { prHead: merge, base, side, moved }
            }),
        })
        const refused = yield* Effect.flip(t.close({ number: 12, leftOut: [{ commit: t.side, reason: 'side change' }] }))
        assert.strictEqual(refused._tag, 'LandingPullRequestRefused')
        assert.strictEqual(refused.message, `Pull request #12 has commits neither on the base, in landedAs nor in leftOut: ${t.prHead.slice(0, 12)}.`)
        const named = yield* t.close({
          number: 12,
          leftOut: [
            { commit: t.side, reason: 'side change' },
            { commit: t.prHead, reason: 'merge resolution' },
          ],
        })
        assert.deepStrictEqual(named.commits.map(commit => commit.coveredBy).sort(), ['leftOut', 'leftOut'])
      }),
    ),
  )

  it.live('uses the queue remote instead of origin for its fetch and its GitHub read', () =>
    live(
      Effect.gen(function* () {
        const t = yield* setup({ build: samePatchBuild, remote: 'upstream' })
        yield* t.git(t.repo, ['remote', 'rename', 'origin', 'upstream'])
        const result = yield* t.close({ number: 12 })
        assert.strictEqual(result.action, 'preview')
        assert.deepStrictEqual(
          result.commits.map(commit => commit.coveredBy),
          ['same-patch'],
        )
      }),
    ),
  )

  it.live('refuses a draft, an already closed or merged pull request and a pull request GitHub does not answer for', () =>
    live(
      Effect.gen(function* () {
        const build = (git: Git, repo: string) =>
          Effect.gen(function* () {
            const base = yield* git(repo, ['rev-parse', 'main'])
            const prHead = yield* makeCommit(git, repo, base, 'pr.txt', 'pr body\n', 'feat: pr')

            return { prHead, base }
          })
        const draft = yield* setup({ build, view: () => ({ isDraft: true }) })
        const draftRefused = yield* Effect.flip(draft.close({ number: 12 }))
        assert.strictEqual(draftRefused.message, 'Pull request #12 is still a draft, so it was not closed.')

        const closed = yield* setup({ build, view: () => ({ state: 'CLOSED' }) })
        const closedRefused = yield* Effect.flip(closed.close({ number: 12 }))
        assert.strictEqual(closedRefused.message, 'Pull request #12 is already closed, so there is nothing to close.')

        const merged = yield* setup({ build, view: () => ({ state: 'MERGED' }) })
        const mergedRefused = yield* Effect.flip(merged.close({ number: 12 }))
        assert.strictEqual(mergedRefused.message, 'Pull request #12 is already merged, so there is nothing to close.')

        const noAnswer = yield* setup({ build, gh: () => Effect.succeed({ code: 1, stderr: 'HTTP 500\n' }) })
        const refused = yield* Effect.flip(noAnswer.close({ number: 12 }))
        assert.strictEqual(refused._tag, 'LandingPullRequestRefused')
        assert.include(refused.message, 'GitHub did not say whether pull request #12 can be closed, so it was not closed: ')
      }),
    ),
  )
})
