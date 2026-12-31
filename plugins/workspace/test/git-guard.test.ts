import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { withInvocation } from '@notrecode/kernel/invocation'
import { makeKernel } from '@notrecode/kernel/kernel'
import { temporaryDatabase } from '@notrecode/storage-test/database'
import { human } from '@notrecode/kernel-test/invocation'
import { ShellJobs, toolsCorePlugin, Workspace } from '@notrecode/tools-core'
import { shellRun } from '@notrecode/tools-core/contracts'
import { Effect, Layer } from 'effect'
import { destructiveGitOf } from '../src/git-guard.ts'
import { workspacePlugin } from '../src/index.ts'

/**
 * The git verbs that change files or the index are recognized in the command text `shell.run` is handed, before
 * anything spawns: a jj checkout keeps its own record of the working copy, so a `git reset --hard` there loses work
 * `jj undo` can no longer bring back. The recognition is textual by design — whitespace tokenizing, no shell parser —
 * which is why the cases below also say what it must leave alone.
 */
describe('destructiveGitOf', () => {
  it('recognizes the verbs that rewrite files or the index', () => {
    assert.strictEqual(destructiveGitOf('git reset --hard'), 'git reset --hard')
    assert.strictEqual(destructiveGitOf('git reset HEAD~1'), 'git reset HEAD~1')
    assert.strictEqual(destructiveGitOf('git restore --staged a'), 'git restore --staged a')
    assert.strictEqual(destructiveGitOf('git rm a.txt'), 'git rm a.txt')
  })

  it('reads through environment assignments, git global options and the wrappers before git', () => {
    assert.strictEqual(destructiveGitOf('GIT_PAGER=cat git -C . --no-pager checkout -- src/a.ts'), 'GIT_PAGER=cat git -C . --no-pager checkout -- src/a.ts')
    assert.strictEqual(destructiveGitOf('sudo git switch -f main'), 'sudo git switch -f main')
    assert.strictEqual(destructiveGitOf('env FOO=1 git clean -fdx'), 'env FOO=1 git clean -fdx')
  })

  it('splits a command line into its segments and names the one that destroys', () => {
    assert.strictEqual(destructiveGitOf('make && git clean -fdx'), 'git clean -fdx')
    assert.strictEqual(destructiveGitOf('git status\njq -n 1 | git stash'), 'git stash')
  })

  it('leaves the read-only and reversible spellings alone', () => {
    assert.strictEqual(destructiveGitOf('git status'), undefined)
    assert.strictEqual(destructiveGitOf('git log -p'), undefined)
    assert.strictEqual(destructiveGitOf('git reset --soft HEAD~1'), undefined)
    assert.strictEqual(destructiveGitOf('git stash list'), undefined)
    assert.strictEqual(destructiveGitOf('git stash show'), undefined)
    assert.strictEqual(destructiveGitOf('git clean -n'), undefined)
    assert.strictEqual(destructiveGitOf('git checkout -b topic'), undefined)
    assert.strictEqual(destructiveGitOf('git read-tree HEAD'), undefined)
  })

  it('leaves a command that only mentions git alone', () => {
    assert.strictEqual(destructiveGitOf('echo "git reset --hard"'), undefined)
    assert.strictEqual(destructiveGitOf('jj restore'), undefined)
    assert.strictEqual(destructiveGitOf('legit reset --hard'), undefined)
    assert.strictEqual(destructiveGitOf('gitk'), undefined)
    assert.strictEqual(destructiveGitOf(''), undefined)
  })

  it('cuts the named segment to what a refusal can show', () => {
    const named = destructiveGitOf(`git rm ${'a'.repeat(200)}`)
    assert.isDefined(named)
    assert.strictEqual(named?.length, 120)
  })
})

describe('the guard of a thread with no folder', () => {
  /**
   * A thread with no folder has no checkout to look at, and `workspace.root` says so by dying: the guard cannot check
   * where the command runs, so it refuses the command in words — as it does when the check fails — instead of failing
   * the call with that defect. The installation names no project here, as the dev app's proofs run; nothing spawns.
   */
  it.live('refuses a destructive git command, naming why it could not check', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernel([workspacePlugin(), toolsCorePlugin()])
      const refused = yield* Effect.flip(
        kernel
          .invoke(shellRun, { command: 'git reset --hard' })
          .pipe(withInvocation(human('alice', { scope: { thread: 'no-folder' }, correlationId: 'corr-no-folder' }))),
      )
      assert.strictEqual(refused._tag, 'OperationDenied')
      const reason = refused._tag === 'OperationDenied' ? refused.reason : ''
      assert.include(reason, 'the git guard could not check where this command runs')
      assert.include(reason, 'Thread no-folder has no folder')
      assert.include(reason, 'nothing ran')
    }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, temporaryDatabase('git-guard.db'), Workspace.layer(null), ShellJobs.layer))),
  )
})
