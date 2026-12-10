import type { ApprovalView } from '@maocode/runtime-contracts/ui'

/**
 * The views of the tools a run may wait on (`ApprovalView`): the answers they offer instead of Approve and Reject, and
 * whether the wait asks a question. The shell names where the views come from once at boot (`page-registry.ts`); with
 * none, every wait keeps its approval buttons. Filling the answers (`approval-buttons.ts`) is the lazy run card's job,
 * so the page carries only the views and the question test (`apps/web/test/bundle-budget.test.ts`).
 */

interface ApprovalViewSource {
  readonly views: () => ReadonlyArray<ApprovalView>
  /** Calls back after the views may have changed (a plugin's contributions loading after the page drew); returns the stop. */
  readonly subscribe: (listener: () => void) => () => void
}

let source: ApprovalViewSource = { views: () => [], subscribe: () => () => undefined }
let detach = (): void => undefined
const listeners = new Set<() => void>()
const changed = (): void => {
  for (const listener of listeners) listener()
}

export const pageApprovalViews = {
  views: (): ReadonlyArray<ApprovalView> => source.views(),
  /** Whether the run waiting on `tool` waits on a question it asked: "Needs your answer", never "Needs approval". */
  asksQuestion: (tool: string | undefined): boolean => tool !== undefined && source.views().some(view => view.tool === tool && view.question === true),
  provide: (next: ApprovalViewSource): void => {
    detach()
    source = next
    detach = next.subscribe(changed)
    changed()
  },
  /** Calls back each time the views may have changed: a wait read before its plugin's views loaded is read again. */
  subscribe: (listener: () => void): (() => void) => {
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
    }
  },
}
