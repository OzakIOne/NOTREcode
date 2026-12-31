import { type Invocation, withInvocation } from '@notrecode/kernel/invocation'
import { type KernelShape } from '@notrecode/kernel/kernel-service'
import { temporaryDatabase } from '@notrecode/storage-test/database'
import { human } from '@notrecode/kernel-test/invocation'
import { type AnyNoteScope, memoryNote } from '../src/contracts.ts'

/** A fresh SQLite file per test. */
export const database = temporaryDatabase('memory.db')

export const alice = (project: string, thread?: string): Invocation =>
  human('alice', { scope: thread === undefined ? { project } : { project, thread }, correlationId: `corr-${project}` })

export interface NewNote {
  readonly scope: AnyNoteScope
  readonly kind: 'user' | 'feedback' | 'project' | 'reference'
  readonly text: string
  readonly tags?: ReadonlyArray<string>
}

export const addNote = (kernel: KernelShape, input: NewNote, as: Invocation = alice('notrecode')) => kernel.invoke(memoryNote, input).pipe(withInvocation(as))
