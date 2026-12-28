import { Command, Component, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { css } from '@notrecode/design/css'
import { IslandEvents, type IslandModule, IslandParams } from '@notrecode/web-plugin'
import { KernelClient } from '@notrecode/web-plugin/client'
import { headerChip } from '@notrecode/web-plugin/header-chip'
import { Effect, Schema } from 'effect'
import { workspacesChanges } from '../contracts.ts'
import { type PullRequestSummary, threadPullRequestList } from '../pull-request-contracts.ts'

/**
 * The pull request of a thread's branch, in its header (owner 2026-12-12, GitHub's `#412` chip beside the breadcrumb): read
 * from the workspace's own bookmark and GitHub's list for it, nothing stored. Opens the pull request. A thread with no
 * workspace, no single bookmark or no pull request draws nothing.
 */

const Pr = Schema.Struct({ number: Schema.Number, title: Schema.String, url: Schema.String, state: Schema.Literals(['open', 'closed']) })
type Pr = typeof Pr.Type

export const Message = UiSchema.TaggedEnum({ Loaded: { pr: Schema.NullOr(Pr) } })

/** The pull request the chip names: the open one first, else the newest. */
export const ThreadPullRequest = {
  of: (pullRequests: ReadonlyArray<PullRequestSummary>): Pr | null => {
    const chosen = pullRequests.find(each => each.state === 'open') ?? pullRequests.toSorted((left, right) => right.number - left.number)[0]
    return chosen === undefined ? null : { number: chosen.number, title: chosen.title, url: chosen.url, state: chosen.state }
  },
}

export class Load extends Command.Service<Load>()('workspace-thread-pr-chip/Load', { args: {}, success: Message, mode: 'switch' }) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      const thread = (yield* IslandParams).threadId ?? ''

      // Asks `workspaces.changes` at once, without waiting for `workspaces.status`: waiting added about half a second on a 150 ms round-trip line; a thread without a workspace costs one refused call.
      return () =>
        thread === ''
          ? Effect.succeed(Message.Loaded({ pr: null }))
          : client.invoke(workspacesChanges, { thread }).pipe(
              Effect.flatMap(changes =>
                changes.branch === null
                  ? Effect.succeed(null)
                  : client
                      .invoke(threadPullRequestList, { thread, head: changes.branch, state: 'all' })
                      .pipe(Effect.map(read => ThreadPullRequest.of(read.pullRequests))),
              ),
              // No workspace, no GitHub origin or no token: the header simply has no pull request to name.
              Effect.orElseSucceed(() => null),
              Effect.map(pr => Message.Loaded({ pr })),
            )
    }),
  )
}

const styles = {
  /** A pull request: two branches joining. */
  prIcon: css.class({
    maskImage: `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Ccircle cx='6' cy='6' r='2'/%3E%3Ccircle cx='6' cy='18' r='2'/%3E%3Ccircle cx='18' cy='18' r='2'/%3E%3Cpath d='M6 8v8M18 16V9a2 2 0 0 0-2-2h-4M14 5l-2 2 2 2'/%3E%3C/svg%3E")`,
  }),
  link: css.class({ textDecoration: 'none', fontVariantNumeric: 'tabular-nums' }),
}

const Model = Schema.Struct({ pr: Schema.NullOr(Pr), loaded: Schema.Boolean })

const Def = Html.component({ name: 'ThreadPrChip', model: Model, message: Message, events: IslandEvents })

export const ThreadPrChipNoDeps = Def.make({
  init: $ => $.set({ pr: null, loaded: false }).run(Load.make()),
  update: { Loaded: ($, { pr }) => $.evolve({ pr, loaded: true }) },
  view: (h, model) => {
    const pr = model.pr
    if (pr === null) return h.span.attr('data-thread-pr', model.loaded ? 'none' : 'loading').attr('hidden', '')
    return h.a
      .attr('href', pr.url)
      .attr('target', '_blank')
      .attr('rel', 'noopener noreferrer')
      .attr('data-thread-pr', String(pr.number))
      .attr('data-state', pr.state)
      .attr('aria-label', `Pull request #${String(pr.number)} (${pr.state}): ${pr.title}`)
      .attr('data-tip', pr.title)
      .attr('data-tip-side', 'bottom')
      .class(headerChip.chip, styles.link)
      .children(h.span.class(headerChip.icon, styles.prIcon).attr('aria-hidden', 'true'), h.span.class(headerChip.label).children(`#${String(pr.number)}`))
  },
})

export const ThreadPrChip = ThreadPrChipNoDeps.pipe(Component.provide([Load.layer], { local: true }))

export default { component: ThreadPrChip, events: IslandEvents } satisfies IslandModule
