# @notrecode/design

The notrecode design tokens as a YumCSS preset, shared by the web shell (`apps/web`) and every package that draws UI
(`plugins/docklayout`). The rules and the reasons behind each value are in [apps/web/DESIGN.md](../../apps/web/DESIGN.md);
this package holds the values.

## Entry points

| Import                     | What                                                                                                                    |
| -------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `@notrecode/design`        | `css` (the one `createCss` instance, `tokenVariableNames: 'authored'`)                                                  |
| `@notrecode/design/css`    | `css` alone, for a view module                                                                                          |
| `@notrecode/design/preset` | `notrecodePreset`, and `semanticColors` (each semantic color as `light` / `dark` hex) for checks and the gallery        |
| `@notrecode/design/theme`  | `ThemeColors`: a contributed theme's dshfiles roles as semantic colors fitted to AA, and the CSS that paints them       |
| `@notrecode/design/tokens` | the raw values and the semantic color table as plain data, with no YumCSS import: what another renderer (the TUI) reads |

## Contract

1. **`--notre-*` custom properties.** The preset publishes authored names (`--notre-color-fg`, `--notre-space-2`,
   `--notre-radius-md`, `--notre-text-sm`, `--notre-duration-fast`, `--notre-ease-out`, `--notre-elevation-popover`, …). A
   runtime-installed plugin's own CSS reads them, so renaming one is a breaking change; the list is in
   [apps/web/README.md](../../apps/web/README.md) ("Styling a plugin view") and `apps/web/test/styles.test.ts` fails
   when one goes missing.
2. **Semantic names only in views.** Raw ramps (`$tone-*`, `$tone-dark-*`, `$indigo-*`, status ramps) exist only here;
   views use `fg`, `bg-raised`, `accent-ink`, … which follow `prefers-color-scheme` (`_osDark`, scoped to
   `:root:not([data-scheme])`) until the page sets `data-scheme` (`_dark`), and a named theme's values under
   `data-theme` (`_warm`, `_warmDark`, `_contrast`, `_contrastDark`).
3. **Themes are data.** `themeNames` (`default`, `warm`, `contrast`) and each semantic color as a `[light, dark]` pair
   per theme; `semanticColors.themes` exposes what each paints for checks. A new theme is one more record and two
   conditions.
4. **Side-effect free** (`"sideEffects": false`): once every `css()` call is folded by the extractor, nothing of the
   preset stays in a page chunk (`plugins/docklayout` and `apps/web` bundle budgets rely on it).

## Tests

`pnpm exec vitest run packages/design` (`test/preset.test.ts`, unit):

1. Every text role reaches 4.5:1 on each surface it sits on, in every theme and both schemes; the high-contrast theme
   keeps 7:1 for `fg`, `fg-muted` and `fg-subtle` (`fg`, `fg-muted`, `fg-subtle` on the five
   surfaces; each `*-ink` on `bg`, `bg-raised` and its `*-subtle`; `fg-inverse` on `bg-inverse`; `accent-fg` on
   `accent`).
2. The focus ring reaches 3:1 on every surface (WCAG 1.4.11).
3. The color table of apps/web/DESIGN.md names the hex values the preset paints (it caught `fg-muted` / `fg-subtle`
   drifting from the document).

Computed colors in the running page (translucent hovers, composited backgrounds) are checked by
`apps/web/test/redesign.system.test.ts`.

## Density

Global compact density switching is built via `densityCompact` (`:root[data-density="compact"] &`) in `src/preset.ts`, driven by `web.density` (`apps/web/DESIGN.md`).
