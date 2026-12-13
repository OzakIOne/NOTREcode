import { resolveSlot } from '@notrecode/docklayout/order'
import { createRegistry, slotItemKey } from '@notrecode/docklayout/ui/body'
import { slotWhenHolds } from '@notrecode/runtime-contracts/slot-when'
import { pageMenuItems } from '@notrecode/web-plugin/menu-items'
import { pagePanels } from '@notrecode/web-plugin/page-panels'
import { pageApprovalViews } from '@notrecode/web-plugin/approval-views'
import { pageCodeBlockActions } from '@notrecode/web-plugin/code-block-actions'
import { pagePathOpeners } from '@notrecode/web-plugin/path-openers'
import { pageOperations, pageSlots, pageThemeDecorations, pageTurns, type SlotSource } from '@notrecode/web-plugin/page-sources'
import { Effect, Stream, Struct } from 'effect'
import { registerSettingPickers } from './setting-pickers.ts'
import { ShellLayout, shellKinds, type ShellRegistry } from './shell-layout.ts'

/**
 * The page's one registry of panel kinds and slot items: the shell's own kinds, the islands that open as panels, and
 * what plugins contribute once connected. The entry mounts the root on it; the shell actions and the WebMCP glue read
 * the kinds it holds when they list them.
 */
export const pageRegistry: ShellRegistry = createRegistry()
ShellLayout.registerKinds(pageRegistry)
// The shell's IdPicker, the default setting control for the kinds it names, registered as a plugin's would be: a plugin
// replaces it with `replace: settingControls.pickerId(kind)` or draws first with a lower `rank`.
registerSettingPickers(pageRegistry)

// What a plugin's view may offer to open (the new tab's launcher): every kind but the new-tab one, a thread tab as New
// thread. A kind whose params name a thread shows one thread, and one that needs a param opens only bound to it. The shell's descriptions
// load with the list, never with the first paint.
pagePanels.provide(() =>
  import('./view-descriptions.ts').then(({ viewDescriptions }) =>
    pageRegistry.kinds().flatMap(kind =>
      kind.newTab === true
        ? []
        : [
            {
              kind: kind.id,
              title: kind.id === shellKinds.thread ? 'New thread' : kind.title,
              ...Struct.pick(kind, ['icon', 'plugin', 'badge']),
              description: kind.description ?? viewDescriptions.get(kind.id),
              bound: (kind.params ?? []).includes('threadId') || (kind.needs ?? []).length > 0,
            },
          ],
    ),
  ),
)

/**
 * The page's slots as a view reads them, built over one registry: an item draws for `params` when its `when` holds and an
 * enabled plugin serves every operation it `requires`; `declared` answers them all, so a view that supplies its own
 * fallback (the settings form) reads what a kind declares. One implementation for the shell and the tests that drive a
 * form.
 */
export const pageSlotSource = (registry: ShellRegistry): SlotSource => {
  /** The slot's items that hold for `params`, in their declared order, whether or not their operations are served. */
  const settled = (slot: string, params: Readonly<Record<string, string>>) =>
    resolveSlot(registry.slotItems(slot))
      .ordered.filter(item => slotWhenHolds({ when: item.when, params }))
      .map(item => ({ id: item.id, requires: item.requires, fallback: item.fallback }))
  return {
    ordered: (slot, params) => settled(slot, params).filter(item => pageOperations.serves(item.requires)),
    declared: settled,
    load: (slot, id) => registry.load(slotItemKey({ slot, id })),
    version: registry.version,
    subscribe: registry.subscribe,
  }
}

pageSlots.provide(pageSlotSource(pageRegistry))

// The entries plugins add to a context menu, which a plugin's own menu (a thread row's) lists after its entries.
pageMenuItems.provide(pageRegistry.menuItems)

// What opens a workspace file an answer links to: the plugins' openers, highest priority first.
pagePathOpeners.provide(pageRegistry.pathOpeners)

// The buttons plugins put in a fenced code block's bar, by the block's language.
pageCodeBlockActions.provide(pageRegistry.codeBlockActions)

// The answers a run waiting on a tool offers in place of Approve and Reject, by the tool it waits on.
pageApprovalViews.provide({ views: pageRegistry.approvalViews, subscribe: pageRegistry.subscribe })

// The turns a plugin's thread list follows, read from `agent.events` only once a view subscribes.
pageTurns.provide(() => Stream.unwrap(Effect.promise(() => import('./turn-steps.ts')).pipe(Effect.map(module => module.turnSteps))))

// The theme cards' previews read the generated decorations table, which only the shell carries.
pageThemeDecorations.provide(() => import('../theme-decorations.gen.ts').then(module => module.themeDecorations))
