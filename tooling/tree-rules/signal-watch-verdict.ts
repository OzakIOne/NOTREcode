import { Effect } from 'effect'
import { signalWatches } from './rules/signal-watches.ts'
import type { TreeVerdict } from './verdict.ts'

const marksFile = 'tooling/tree-rules/rules/signal-watches.ts'

type Follows = { readonly direct: number; readonly unmarked: ReadonlyArray<string> }

/** The unmarked watches, and the files that follow a watch directly which only signals. */
export const judgeSignalWatches = (found: ReadonlyMap<string, Follows>) =>
  [...found].flatMap(([file, { direct, unmarked }]) => [
    ...unmarked.map(watch => ({
      file,
      message: `${file} follows ${watch}, which nobody marked: say in ${marksFile} whether it sends its state first ('state') or only what changes next ('signals')`,
    })),
    ...(direct === 0
      ? []
      : [
          {
            file,
            message: `${file} follows ${direct} watch(es) that only signal: a change during a lost connection would stay unseen. Follow changeSignals (@notrecode/web-plugin/change-signals) instead`,
          },
        ]),
  ])

export const signalWatchVerdict: TreeVerdict = {
  id: signalWatches.id,
  title: 'a view reads again after a lost connection: it follows no watch directly that only signals',
  judge: ({ tree }) => Effect.sync(() => judgeSignalWatches(tree.factsOf(signalWatches))),
}
