# @notrecode/ui-kit

The UI kit panel: every shared component of the web UI in its variants and states, and every design token, searchable,
without a Storybook build. Off by default (`notre plugins enable ui-kit`); once on, **UI kit** opens from the palette and the
rail's `+`, and `kit.catalog` joins the tool list.

## Declaring a component

A component declares its examples as data beside itself (golden rule 16), in `<component>.kit.ts`, typed by
`@notrecode/web-plugin/kit`:

```ts
export const switchKit: KitEntry = {
  id: 'switch',
  title: 'Switch',
  group: 'Forms',
  source: "import { switchControl } from '@notrecode/web-plugin/switch'",
  covers: ['@notrecode/web-plugin/switch'],
  description: '…',
  usage: 'switchControl(h, { … })',
  examples: [{ id: 'on-off', label: 'On and off', states: ['default'], code: '…', render: (h, act) => switchControl(h, { …, onToggle: act('Toggled') }) }],
}
```

A package lists its entries in one `./kit-entries` export (`export const kitEntries: ReadonlyArray<KitEntry>`). `node
--run regen` writes `src/kit-sources.gen.ts` from every package and plugin that exports one, so a plugin adds its own
components by exporting `./kit-entries` and depending on nothing here. `render` draws with the viewer's own `h`; `act`
is the message a control sends, logged at the foot of the panel.

`test/coverage.test.ts` fails when a shared component has no example: every `@effect/ui-kit` component a view imports
and every export of `@notrecode/web-plugin` and `@notrecode/docklayout`, unless the test lists it with the reason it draws
nothing of its own.

## The panel

| Region  | What it holds                                                                                                        |
| ------- | -------------------------------------------------------------------------------------------------------------------- |
| Sidebar | Search (title, group, import, keywords, token name, variable, value), Overview, token groups, components by group    |
| Toolbar | Scheme (Page, Light, Dark), Theme (every built-in), Width (Fill, 390 px): repaints and narrows the previews          |
| Item    | A component's import, each example live with its states, Code and Copy, its usage and props; a token group's samples |
| Foot    | The last actions the examples fired                                                                                  |

Search, selection, scheme, theme and width live in the address per panel; a phone shows the list, then one item with
**← All**. The scheme switch repaints by setting the semantic `--notre-*` variables on the preview, so a popover or dialog
an example opens in the top layer keeps the page's scheme, and 390 px narrows the preview without the page's phone media
rules (Ladle's choice: the browser's device mode shows those).

## Operations

| Operation     | Kind  | What it does                                                                                                      |
| ------------- | ----- | ----------------------------------------------------------------------------------------------------------------- |
| `kit.catalog` | query | Components (group, import, props, usage, examples and their states) and tokens (variable, value, per-theme paint) |

References: Panda Studio (token pages, swatch per condition), shadcn/ui docs (preview, code, usage, props), Ladle
(toolbar switches in the URL, actions log), Radix Themes playground (one page repainted per theme). What none of them
do: components declare examples as data next to themselves (a check fails when a shared component has none), the
catalog is an operation an agent can query, and a plugin adds components by exporting `./kit-entries`. Live props
controls wait for a Schema per component's props; `/?gallery` stays until the shell's parts move to
`@notrecode/web-plugin`.
