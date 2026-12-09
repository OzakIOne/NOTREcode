import { type ApprovalButton, ApprovalQuestions, approvalButtons } from '@maocode/runtime-contracts/approval-buttons'
import type { ApprovalView } from '@maocode/runtime-contracts/ui'

/**
 * The answers a run waiting on a tool offers instead of Approve and Reject (`ApprovalView`), filled from the run. The
 * shell names where the views come from once at boot (`page-registry.ts`); with none, every wait keeps its approval
 * buttons.
 */

let source = (): ReadonlyArray<ApprovalView> => []

export const pageApprovalViews = {
  buttons: (facts: { readonly tool: string | undefined; readonly runId: string; readonly threadId: string }): ReadonlyArray<ApprovalButton> | undefined =>
    approvalButtons({ views: source(), ...facts }),
  asksQuestion: (tool: string | undefined): boolean => ApprovalQuestions.asks({ views: source(), tool }),
  provide: (views: () => ReadonlyArray<ApprovalView>): void => {
    source = views
  },
}
