import type { InstructionMatch, InstructionReason } from './contracts.ts'
import { TextKit } from '@maocode/runtime-contracts/text'

/** Where a document was found, in the words the reason's tag asks for. */
const baseOf = (reason: InstructionReason): string => {
  switch (reason._tag) {
    case 'GlobalRoot':
      return `global instructions in ${reason.root}`
    case 'Ancestor':
      return `project instructions in ${reason.directory}, on the way from the workspace root to ${reason.cwd}`
    case 'Nested':
      return `directory instructions in ${reason.directory}, for touched path ${reason.touched}`
    case 'UserFile':
      return `your own global instructions, named in instructions.userFiles: ${reason.file}`
    case 'Imported':
      return `imported by ${reason.by} (${TextKit.plural({ count: reason.depth, one: 'hop' })})`
  }
}

/** One line saying why a document loaded, for `explain`-style views and agent-facing context headers. */
export const describeReason = (document: { readonly reason: InstructionReason; readonly matched?: InstructionMatch }): string => {
  const base = baseOf(document.reason)
  return document.matched === undefined ? base : `${base}; applyTo ${document.matched.pattern} matched ${document.matched.path}`
}
