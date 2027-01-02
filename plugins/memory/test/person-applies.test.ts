import { assert, describe, it } from '@effect/vitest'
import { withInvocation } from '@notrecode/kernel/invocation'
import { makeKernel } from '@notrecode/kernel/kernel'
import { callersBesides } from '@notrecode/kernel-test/invocation'
import { Effect } from 'effect'
import { memoryApply, memoryImport, memoryList, memoryPropose } from '../src/contracts.ts'
import { memoryPlugin } from '../src/index.ts'
import { addNote, alice, database } from './harness.ts'
import { personOnlyPlugin } from '@notrecode/runtime-contracts/person-only'

/** What a call answered, in the words of its refusal: its hint, or the person gate's reason. */
const answered = <A, E extends { readonly _tag: string; readonly hint?: string | undefined; readonly reason?: string | undefined }, R>(
  call: Effect.Effect<A, E, R>,
) =>
  call.pipe(
    Effect.as({ _tag: 'allowed', hint: '' }),
    Effect.catch(error => Effect.succeed({ _tag: String(error._tag), hint: `${error.hint ?? ''} ${error.reason ?? ''}` })),
  )

describe('applying and importing memory are a person’s', () => {
  it.live('every other caller is refused and told to ask; the person applies', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernel([personOnlyPlugin, memoryPlugin()])
      const note = yield* addNote(kernel, { scope: 'project', kind: 'project', text: 'Lint with oxlint.' })
      const proposal = yield* kernel.invoke(memoryPropose, {
        title: 'Clean',
        source: 'clean',
        items: [{ action: 'archive', notes: [note.id], reason: 'Obvious from the repository.' }],
      })
      for (const participant of callersBesides('alice')) {
        const calls = {
          apply: answered(kernel.invoke(memoryApply, { proposal: proposal.id, all: true })),
          import: answered(kernel.invoke(memoryImport, { source: 'dsh', path: '/nowhere/dsh.db', projects: {} })),
        }
        for (const [name, call] of Object.entries(calls)) {
          const refused = yield* call.pipe(withInvocation({ participant, scope: { project: 'notrecode' }, correlationId: 'not-a-person' }))
          assert.strictEqual(refused._tag, name === 'import' ? 'OperationDenied' : 'MemoryApplyRefused', `${participant.id} ${name}`)
          assert.match(refused.hint, /ask the person/iu)
        }
      }
      assert.lengthOf(yield* kernel.invoke(memoryList, {}), 1, 'a refused call changed no note')
      const applied = yield* kernel.invoke(memoryApply, { proposal: proposal.id, all: true }).pipe(withInvocation(alice('notrecode')))
      assert.strictEqual(applied.applied, 1)
    }).pipe(Effect.provide(database)),
  )
})
