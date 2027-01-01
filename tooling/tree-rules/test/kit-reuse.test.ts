import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'

/**
 * A view draws the kit's shape and its elements instead of copying them (owner: "are there components that should be part
 * of the ui kit?"; ask 0p97w6zs: "we always re-use components whenever we can rather than inventing new ones"). Seven
 * status-bar chips each re-declared the same 20 px segment because each copied the last chip; a comment box, a menu, a
 * tab strip, a search field, a dialog, a close × and an "3m ago" each looked hand-drawn in a view that never copied a
 * single class. This test names the kit module a copied shape or a hand-drawn element belongs to, so the next one fails
 * here instead of in a review (audit 2027-01-01, `.tmp/component-reuse/2027-01-01/report.md`).
 */
interface KitShape {
  readonly name: string
  readonly use: string
  /** The class's key, when the shape is only a copy under that name (a centred `empty`). */
  readonly key?: RegExp
  readonly signature: ReadonlyArray<RegExp>
}

const shapes: ReadonlyArray<KitShape> = [
  {
    name: 'status-bar chip',
    use: "statusChip.chip from '@notrecode/web-plugin/status-chip'",
    signature: [/height: '20px'/u, /paddingInline: 0\.5\b/u, /borderWidth: 0\b/u],
  },
  {
    name: 'board lane',
    use: "boardLane.lane from '@notrecode/web-plugin/board-lane'",
    signature: [/scrollSnapType: 'x proximity'/u, /scrollPaddingInline: '16px'/u],
  },
  {
    name: 'board column',
    use: "boardLane.column from '@notrecode/web-plugin/board-lane'",
    signature: [/scrollSnapAlign: 'start'/u, /maxHeight: '100%'/u],
  },
  {
    name: 'panel empty state',
    use: "PanelParts.empty from '@notrecode/web-plugin/panel'",
    key: /\bempty(State)?\s*:\s*$/u,
    signature: [/flexDirection: 'column'/u, /alignItems: 'center'/u, /textAlign: 'center'/u],
  },
]

/** Copies that predate this test, each with why it stays: the list only shrinks. */
const known: ReadonlyArray<string> = [
  // Its empty state carries the board's ids (`#backlog-empty`, `#backlog-add-empty`) and a primary New, which PanelParts.empty has no slot for.
  'panel empty state: plugins/backlog/src/ui/board.ts',
  // The accounts panel's "Select an account" pane, a second column, not a lane.
  'panel empty state: plugins/ai-accounts/src/ui/panel-styles.ts',
]

/**
 * One element a view draws by hand, and the kit mark that element's own builder chain (or the file, or the 300 characters
 * around it) must carry. `element` finds the element — usually its tag, sometimes the attribute that names the shape —
 * and `only` narrows the rule to the chains it is about, so a plain `textarea` is left alone while a comment box is not.
 */
interface ElementRule {
  /** What the `known` entries start with, and how a failure names the shape. */
  readonly name: string
  /** The kit module the view draws instead, as the failure's advice. */
  readonly use: string
  readonly element: RegExp
  readonly only?: ReadonlyArray<RegExp>
  readonly mark: RegExp
  /** Where the mark may sit: the element's chain (the default), its whole file, or 300 characters around the element. */
  readonly where?: 'chain' | 'file' | 'nearby'
  readonly known: ReadonlyArray<string>
}

const elementRules: ReadonlyArray<ElementRule> = [
  {
    name: 'comment field',
    use: "PluginComposer.Editor from '@notrecode/web-plugin/composer'",
    element: /h\.textarea\b/u,
    only: [/(?:\baria-label\b|\bplaceholder\b)[^\n]*\b(?:comment|reply|answer|note|ask|message|why)s?\b(?![.\w])/iu],
    mark: /PluginComposer\.Editor/u,
    known: [
      'comment field: plugins/agent-loop/src/ui/mockup.ts', // to fix: m5gt9hc7
      'comment field: plugins/agent-loop/src/ui/visual-review.ts', // to fix: m5gt9hc7
      'comment field: plugins/agents/src/ui/agents.ts', // an agent's instructions form row, not a reply box
      'comment field: plugins/annotations/src/ui/annotation-list.ts', // to fix: r6wp2ks8
      'comment field: plugins/code-viewer/src/ui/viewer.ts', // to fix: r6wp2ks8
      'comment field: plugins/comments/src/ui/message.ts', // to fix: c3vn8rt4
      'comment field: plugins/memory/src/ui/memory.ts', // the memory panel's note, a form field beside its Kind picker
      'comment field: plugins/plans/src/ui/plans.ts', // to fix: r6wp2ks8
      'comment field: plugins/reviews/src/ui/review-card.ts', // to fix: r6wp2ks8
      'comment field: plugins/side-chat/src/ui/side-chat.ts', // to fix: e7nc4vb9
      'comment field: plugins/team/src/ui/team.ts', // to fix: r6wp2ks8
      'comment field: plugins/tools-core/src/ui/files.ts', // to fix: r6wp2ks8
    ],
  },
  {
    name: 'menu list',
    use: "the menu from '@notrecode/web-plugin/menu', or a Menu from '@effect/ui-kit'",
    element: /\.attr\('role', 'menu'\)/u,
    mark: /import \{[^}]*\bMenu\b[^}]*\} from '@effect\/ui-kit'|from '@notrecode\/web-plugin\/menu'/su,
    where: 'file',
    known: [
      'menu list: apps/web/src/web/shell/phone-nav.ts', // the phone nav's sheet list; the shell imports no kit Menu
      'menu list: plugins/device-cockpit/src/ui/device/device-workspace-view.ts', // to fix: f8wk3pd5
      'menu list: plugins/docklayout/src/ui/view.ts', // to fix: f8wk3pd5
      'menu list: plugins/pr-cockpit/src/ui/pull-request-conversation/conversation-toolbar.ts', // the conversation toolbar's own … list
    ],
  },
  {
    name: 'tab strip',
    use: "tabStrip from '@notrecode/web-plugin/tab-strip', cardTabs from '@notrecode/web-plugin/card-tabs', or PanelParts.segmented from '@notrecode/web-plugin/panel'",
    element: /\.attr\('role', 'tablist'\)/u,
    mark: /tabStrip|cardTabs|PanelParts\.segmented/u,
    known: [
      'tab strip: plugins/config/src/ui/settings-sections-component.ts', // the settings fold, a vertical tablist over its own group rows
      'tab strip: plugins/docklayout/src/ui/view.ts', // the dock strips and the rail: drag-aware tab rows of its own
      'tab strip: plugins/memory/src/ui/memory.ts', // the memory panel's own tab row
      'tab strip: plugins/plugin-manager/src/ui/discover/steps.ts', // to fix: b3mt6ys8
      'tab strip: plugins/pr-cockpit/src/ui/pull-request-review/writing-field.ts', // to fix: b3mt6ys8
    ],
  },
  {
    name: 'search field',
    use: "searchField from '@notrecode/web-plugin/search-field', or panelClasses.search from '@notrecode/web-plugin/panel'",
    element: /\.attr\('type', 'search'\)/u,
    mark: /searchField|panelClasses\.search/u,
    known: [
      'search field: apps/web/src/web/views/shortcuts-component.ts', // to fix: h8sb3nq7
      'search field: apps/web/src/web/views/sync-inspector.ts', // to fix: h8sb3nq7
      'search field: plugins/agent-loop/src/ui/questions.ts', // to fix: h8sb3nq7
      'search field: plugins/ai-accounts/src/ui/panel-models.ts', // to fix: h8sb3nq7
      'search field: plugins/ai-accounts/src/ui/panel.ts', // to fix: h8sb3nq7
      'search field: plugins/artifacts/src/ui/deliverables.ts', // to fix: h8sb3nq7
      'search field: plugins/backlog/src/ui/board.ts', // to fix: h8sb3nq7
      'search field: plugins/code-viewer/src/ui/viewer.ts', // to fix: h8sb3nq7
      'search field: plugins/config/src/ui/history.ts', // to fix: h8sb3nq7
      'search field: plugins/config/src/ui/settings-sections-component.ts', // to fix: h8sb3nq7
      'search field: plugins/config/src/ui/settings-sections-part.ts', // to fix: h8sb3nq7
      'search field: plugins/decide/src/ui/decisions.ts', // to fix: h8sb3nq7
      'search field: plugins/docklayout/src/ui/rail-popovers.ts', // to fix: h8sb3nq7
      'search field: plugins/leftovers/src/ui/panel.ts', // to fix: h8sb3nq7
      'search field: plugins/mcp/src/ui/servers.ts', // to fix: h8sb3nq7
      'search field: plugins/plugin-manager/src/ui/manager.ts', // to fix: h8sb3nq7
      'search field: plugins/pr-cockpit/src/ui/pull-request-labels/labels-view.ts', // to fix: h8sb3nq7
      'search field: plugins/pr-cockpit/src/ui/pull-request-review/reviewer-picker-dialog.ts', // to fix: h8sb3nq7
      'search field: plugins/pr-cockpit/src/ui/pull-requests/filter-picker-dialog.ts', // to fix: h8sb3nq7
      'search field: plugins/reviews/src/ui/review.ts', // to fix: h8sb3nq7
      'search field: plugins/secret-stores/src/ui/secrets.ts', // to fix: h8sb3nq7
      'search field: plugins/threads/src/ui/find-bar-component.ts', // to fix: h8sb3nq7
      'search field: plugins/threads/src/ui/message-list-component.ts', // to fix: h8sb3nq7
      'search field: plugins/tools-core/src/ui/files.ts', // to fix: h8sb3nq7
      'search field: plugins/ui-kit/src/ui/kit.ts', // the kit gallery's own filter over panelClasses.input
      'search field: plugins/usage/src/ui/usage-tabs.ts', // to fix: h8sb3nq7
      'search field: plugins/workspace/src/ui/vcs-history.ts', // to fix: h8sb3nq7
    ],
  },
  {
    name: 'hand-made dialog',
    use: "Dialog or Popover from '@effect/ui-kit', or anchoredPanel from '@notrecode/web-plugin/anchored-panel'",
    element: /h\.div\b/u,
    only: [/\.attr\('role', 'dialog'\)/u],
    mark: /\bDialog\b|\bPopover\b|anchoredPanel/u,
    known: [
      'hand-made dialog: apps/web/src/web/shell/palette-frame.ts', // the palette sheet, drawn by the shell around its own panel class
      'hand-made dialog: apps/web/src/web/shell/search-screen.ts', // the search sheet, drawn by the shell around its own panel class
      'hand-made dialog: apps/web/src/web/shell/settings-dialog.ts', // the popup under the kit Dialog: its own popup class
      'hand-made dialog: apps/web/src/web/views/context-column-component.ts', // the context peek and sheet panels
      'hand-made dialog: apps/web/src/web/views/shortcuts-component.ts', // the sheet under the kit Dialog: its own panel class
      'hand-made dialog: plugins/ai-accounts/src/ui/route-chip.ts', // the route chip's own sheet
      'hand-made dialog: plugins/annotations/src/ui/drafts-view.ts', // the drafts popover, positioned by its own card
      'hand-made dialog: plugins/annotations/src/ui/layer.ts', // the annotate popovers, positioned by their own cards
      'hand-made dialog: plugins/artifacts/src/ui/render-card.ts', // the artifact fullscreen panel
      'hand-made dialog: plugins/backlog/src/ui/board.ts', // the display options popover
      'hand-made dialog: plugins/branch-map/src/ui/branch-map.ts', // the branch finder dialog
      'hand-made dialog: plugins/code-viewer/src/ui/viewer.ts', // the viewer's sheets
      'hand-made dialog: plugins/device-cockpit/src/ui/device/device-setup-view.ts', // the device setup dialog
      'hand-made dialog: plugins/inbox/src/ui/bell.ts', // the inbox sheet
      'hand-made dialog: plugins/inspect/src/ui/inspector.ts', // the inspector dialog
      'hand-made dialog: plugins/plugin-manager/src/ui/discover/discover.ts', // the discover sheet
      'hand-made dialog: plugins/pr-cockpit/src/ui/pull-request-reactors/reactor-view.ts', // the reactors sheet
      'hand-made dialog: plugins/skills/src/ui/skills.ts', // the skills dialog
      'hand-made dialog: plugins/workstream/src/ui/work.ts', // the work sheet
    ],
  },
  {
    name: 'close button',
    use: "closeButton from '@notrecode/web-plugin/dialog-chrome'",
    element: /h\.button\b/u,
    only: [/\baria-label\b[^\n]*['"`]Close/u, /iconMasks\.close/u],
    mark: /\bcloseButton\b/u,
    known: [
      // The kit Dialog's own `.close(...)` slot holds a square sized as `buttonClasses.icon` to match Expand and Open as tab beside it.
      'close button: apps/web/src/web/shell/settings-dialog.ts',
      // The sheet's × holds a ref (`SheetCloseButton`) for its focus return, a slot closeButton has none for.
      'close button: apps/web/src/web/views/context-column-component.ts',
      // One × for the search field: it clears the query or closes the screen, whichever the field holds (`#search-screen-close`).
      'close button: apps/web/src/web/views/palette-component.ts',
      // A full-screen viewer's × sits on the inverted backdrop, where the ghost's fg-muted reaches 2.3:1: it keeps its 36 px square in fg-inverse, as the image gallery's close does.
      'close button: plugins/artifacts/src/ui/deliverables.ts',
      'close button: plugins/artifacts/src/ui/media.ts',
      // The item sheet's close and the picks' cancel ×; a second pass over the closes this one did not reach (ask 0p97w6zs).
      'close button: plugins/backlog/src/ui/board.ts',
      // Its sheets' × comes from a helper of the file's own (ghostSm in the viewer's icon square), and a filter chip's × removes a token.
      'close button: plugins/code-viewer/src/ui/viewer.ts',
      // A pill beside the floating preview's open-in-panel pill, a class closeButton has no slot for.
      'close button: plugins/device-cockpit/src/ui/device-floating.ts',
      // Its × disables while setup is busy, a slot closeButton lacks.
      'close button: plugins/device-cockpit/src/ui/device/device-setup-view.ts',
      // The find bar's × keeps `styles.button`, its seat in the bar's row.
      'close button: plugins/threads/src/ui/find-bar-component.ts',
      // Its × tells a finger from a key (`pointerType`); closeButton's onPress takes a message, not the event.
      'close button: plugins/threads/src/ui/message-list-component.ts',
      // The peek, browse and find closes, and a draft comment's remove ×; a second pass over the closes this one did not reach (ask 0p97w6zs).
      'close button: plugins/tools-core/src/ui/files.ts',
    ],
  },
  {
    name: 'relative age',
    use: "TextKit.age from '@notrecode/runtime-contracts/text'",
    element: /['"`][^'"`\n]*\bago['"`]/u,
    only: [/\/ (?:60_000|3_600_000)\b/u],
    mark: /TextKit\.age/u,
    where: 'nearby',
    known: [
      'relative age: apps/web/src/web/shell/hot-indicator.ts', // to fix: w3yk8fm2
      'relative age: plugins/presence/src/ui/recently-left.ts', // to fix: w3yk8fm2
    ],
  },
  {
    name: 'clipboard copy',
    use: "copyText or copyRich from '@notrecode/web-plugin/clipboard', the one helper that also works over plain HTTP",
    element: /\bnavigator\.clipboard\b/u,
    mark: /\bcopyText\b|\bcopyRich\b/u,
    where: 'nearby',
    known: [
      'clipboard copy: plugins/pr-cockpit/src/ui/components/copy-to-clipboard.ts', // to fix: k4vm9cz3
      'clipboard copy: plugins/threads/src/ui/image-actions.ts', // to fix: k4vm9cz3
      'clipboard copy: plugins/threads/src/ui/timeline-component.ts', // to fix: k4vm9cz3
    ],
  },
]

/**
 * How many class blocks still re-declare the ghost button's recipe; the cap only goes down, like
 * `tooling/knip/caps.json`. A new copy fails at once, the old ones are worked off one by one.
 */
const ghostCap = { measured: 105, day: '2027-01-01' } as const

/** The three declarations that make a button the ghost one, each written out instead of drawn. */
const ghostSignature: ReadonlyArray<RegExp> = [/backgroundColor: 'transparent'/u, /cursor: 'pointer'/u, /_hover: \{ backgroundColor: 'bg-hover' \}/u]

/** Every `css.class({ … })` object literal in a source, with the text just before it (its key). */
const classBlocks = (source: string): ReadonlyArray<{ readonly before: string; readonly body: string }> => {
  const blocks: Array<{ readonly before: string; readonly body: string }> = []
  for (const match of source.matchAll(/css\.class\(\s*\{/gu)) {
    const open = match.index + match[0].length - 1
    let depth = 0
    for (let index = open; index < source.length; index++) {
      if (source[index] === '{') depth++
      if (source[index] === '}') depth--
      if (depth === 0) {
        blocks.push({ before: source.slice(Math.max(0, match.index - 40), match.index), body: source.slice(open, index + 1) })
        break
      }
    }
  }
  return blocks
}

/** Where the element a match sits in starts: the nearest `h.<tag>` before it, its own builder's head. */
const elementStart = (source: string, at: number): number => {
  let start = 0
  for (const match of source.slice(0, at + 3).matchAll(/\bh\.[a-z]/gu)) start = match.index
  return start
}

/** The element's own builder chain: from its `h.<tag>` to the next element's line, which is where its chain stops. */
const chainAt = (source: string, at: number): string => {
  const start = elementStart(source, at)
  const next = source.slice(start + 1).search(/\n[\t ]*h\.[a-z]/u)
  const end = next === -1 ? source.length : start + 1 + next
  return source.slice(start, Math.max(end, at + 1))
}

/** The text a rule looks in: the element's chain, its whole file, or the 300 characters around the element. */
const scopeAt = (rule: ElementRule, source: string, at: number): string => {
  if (rule.where === 'file') return source
  if (rule.where === 'nearby') return source.slice(Math.max(0, at - 300), at + 300)
  return chainAt(source, at)
}

/** Every source a rule reads: `apps/web/src` and each plugin's `src/ui`, tests and kit entries aside. */
const viewFiles = (root: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const walk = (directory: string): Effect.Effect<ReadonlyArray<string>, unknown, FileSystem.FileSystem> =>
      Effect.gen(function* () {
        if (!(yield* fs.exists(directory))) return []
        const entries = yield* fs.readDirectory(directory)
        const nested = yield* Effect.forEach(entries, entry =>
          Effect.gen(function* () {
            const full = path.join(directory, entry)
            const stat = yield* fs.stat(full)
            if (stat.type === 'Directory') return entry === 'node_modules' ? [] : yield* walk(full)

            return entry.endsWith('.ts') && !/\.(test|kit)\.ts$/u.test(entry) ? [full] : []
          }),
        )

        return nested.flat()
      })
    const plugins = yield* fs.readDirectory(path.join(root, 'plugins'))
    const roots = [path.join(root, 'apps/web/src'), ...plugins.map(plugin => path.join(root, 'plugins', plugin, 'src/ui'))]
    const found = yield* Effect.forEach(roots, walk)

    return found.flat()
  })

describe('views draw the kit, not a copy of it', () => {
  it.effect('no view re-declares a kit shape', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const root = path.resolve(import.meta.dirname, '..', '..', '..')
      const files = yield* viewFiles(root)
      const found = new Set<string>()
      for (const file of files) {
        const blocks = classBlocks(yield* fs.readFileString(file))
        for (const shape of shapes)
          if (blocks.some(block => (shape.key === undefined || shape.key.test(block.before)) && shape.signature.every(part => part.test(block.body))))
            found.add(`${shape.name}: ${path.relative(root, file)}`)
      }
      const copies = [...found].filter(entry => !known.includes(entry))
      const stale = known.filter(entry => !found.has(entry))
      const advice = shapes.map(shape => `${shape.name} → ${shape.use}`).join('; ')
      assert.deepStrictEqual(copies, [], `draw the kit's component instead of copying its classes (${advice})`)
      assert.deepStrictEqual(stale, [], 'a known copy is gone: drop it from `known`')
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it.effect('no view draws by hand an element the kit already draws', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const root = path.resolve(import.meta.dirname, '..', '..', '..')
      const files = yield* viewFiles(root)
      const found = new Set<string>()
      for (const file of files) {
        const source = yield* fs.readFileString(file)
        for (const rule of elementRules) {
          const element = new RegExp(rule.element.source, `${rule.element.flags.replace(/g/u, '')}g`)
          for (const match of source.matchAll(element)) {
            const scope = scopeAt(rule, source, match.index)
            if ((rule.only ?? []).some(about => !about.test(scope))) continue
            if (rule.mark.test(scope)) continue
            found.add(`${rule.name}: ${path.relative(root, file)}`)
          }
        }
      }
      const exceptions = new Set(elementRules.flatMap(rule => rule.known))
      const violations = [...found].filter(entry => !exceptions.has(entry))
      const stale = elementRules.flatMap(rule => rule.known.filter(entry => !found.has(entry)))
      const advice = elementRules.map(rule => `${rule.name} → ${rule.use}`).join('; ')
      assert.deepStrictEqual(violations, [], `draw the kit's element instead of your own (${advice})`)
      assert.deepStrictEqual(stale, [], "a known hand-drawn element is gone: drop it from that rule's `known`")
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it.effect('the ghost buttons the views write out stay at their cap', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const root = path.resolve(import.meta.dirname, '..', '..', '..')
      const files = yield* viewFiles(root)
      let count = 0
      for (const file of files)
        for (const block of classBlocks(yield* fs.readFileString(file))) if (ghostSignature.every(part => part.test(block.body))) count++
      if (count > ghostCap.measured)
        assert.fail(
          `a new ghost button: ${count} in the views, the cap is ${ghostCap.measured} measured ${ghostCap.day}; draw buttonClasses from '@notrecode/web-plugin/button-classes'`,
        )
      if (count < ghostCap.measured) assert.fail(`the ghost buttons dropped to ${count}: lower the cap to ${count}`)
    }).pipe(Effect.provide(NodeServices.layer)),
  )
})
