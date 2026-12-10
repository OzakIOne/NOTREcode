import { type ApprovalButton, ApprovalQuestions, approvalButtons } from '@maocode/runtime-contracts/approval-buttons'
import type { ApprovalView } from '@maocode/runtime-contracts/ui'

/**
 * The answers a run waiting on a tool offers instead of Approve and Reject (`ApprovalView`), filled from the run. The
 * shell names where the views come from once at boot (`page-registry.ts`); with none, every wait keeps its approval
 * buttons.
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
  buttons: (facts: { readonly tool: string | undefined; readonly runId: string; readonly threadId: string }): ReadonlyArray<ApprovalButton> | undefined =>
    approvalButtons({ views: source.views(), ...facts }),
  asksQuestion: (tool: string | undefined): boolean => ApprovalQuestions.asks({ views: source.views(), tool }),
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
