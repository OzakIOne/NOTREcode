# Discover as a store (2026-12-06)

Owner round 34 asked for Discover to read as a real store: screenshots on the cards, a plugin page that reads like a
product page, counted filters, view modes, Enable / Disable wording and a confirmation with Undo. This note extends
[marketplace-2026-12-05.md](marketplace-2026-12-05.md) with what the store leaders do on exactly those points.

## References

1. **Apple App Store** — a product page leads with the name, the subtitle and Get, then a horizontal strip of
   screenshots (up to 10; up to three already show in search results), then the description truncated after three
   lines behind "more", What's New, and an **Information** section (size, category, compatibility, languages) at the
   bottom. A screenshot opens full screen and swipes. Sources:
   [Creating your product page](https://developer.apple.com/app-store/product-page/),
   [Asset best practices](https://developer.apple.com/app-store/asset-best-practices/).
2. **Steam store** _(recall)_ — every result and every grid tile leads with the capsule art; the store page puts a
   media strip under the title (thumbnails, the big one above them, a click opens it full screen), a short summary beside
   it, tags as links that filter the store, then the long "About this game" below. Faceted filters in the sidebar show a
   count per tag that follows the other filters.
3. **VS Code Marketplace and Extensions view** — a list (sidebar) or a grid (web) of icon, name, publisher, one line;
   the page has tabs: Details (the README), **Feature Contributions** (settings, commands, keybindings), Changelog,
   Dependencies. Install / Enable / Disable are the verbs on the row and the page. Source:
   [Extension Marketplace](https://code.visualstudio.com/docs/configure/extensions/extension-marketplace).
4. **Raycast Store** — cards of icon, name, one line, author; a page with the description, a screenshot strip
   (taken with Raycast's own Capture Window), the commands it adds, and Install. Source:
   [Prepare an extension for the Store](https://developers.raycast.com/basics/prepare-an-extension-for-store).
5. **Obsidian community plugins** _(recall)_ — a searchable list with Installed / Enabled state, Enable and Disable as
   the verbs (a toggle once installed), the README as the page.

## Element table

| Element                         | Best at it                                                                              | notrecode before                                 | Verdict                                                                                                   |
| ------------------------------- | --------------------------------------------------------------------------------------- | ------------------------------------------------ | --------------------------------------------------------------------------------------------------------- |
| Screenshot on the card          | Steam (capsule), App Store (search results)                                             | a letter tile                                    | **Copy**: first desktop screenshot, 16:9, cropped top left; the letter when there is none                 |
| Whole card opens the page       | App Store, Steam, Raycast                                                               | title link only, stretched hit area not reliable | **Copy**: the title's hit area covers the card, the button stays a button above it                        |
| Verbs                           | VS Code, Obsidian (Enable / Disable)                                                    | Turn on / Turn off                               | **Copy** Enable / Disable, Enabling… / Disabling…                                                         |
| Totals per state                | Obsidian (Installed count), VS Code (Installed / Enabled / Disabled sections)           | none                                             | **Adapt**: the state segment says All N · Enabled N · Disabled N                                          |
| Facet counts follow the filters | Steam, Algolia-style stores                                                             | fixed counts                                     | **Copy**: each chip counts what the search and state leave; chips keep their order and stay in place at 0 |
| Badges as filters               | Steam (tags are links), VS Code (`@builtin`, `@enabled` queries)                        | Core shown, not filterable                       | **Adapt**: Core and the signature verdicts are chips after the categories                                 |
| Grid / list / grouped           | VS Code (list, grouped Installed / Recommended), App Store (grid), Steam (list or grid) | grid only                                        | **Adapt**: grid or list, grouped by nothing, category or state, all in the URL                            |
| Confirmation after a write      | Linear, Gmail (toast with Undo)                                                         | a banner with the config path and generation     | **Copy**: a toast naming the plugin and what it added, with Undo; never a path                            |
| Page layout                     | App Store (summary, strip, more, Information folded)                                    | long feature paragraphs with raw backticks       | **Copy**: summary, screenshot strip, key features as short bullets, setup, then technical details folded  |
| Screenshot opens full screen    | App Store, Steam                                                                        | none                                             | **Reuse** the thread's image gallery (`image-gallery-component.ts`), ← → and the strip                    |

## What none of them do that notrecode needs

1. A plugin can be core (cannot be disabled): the card shows Core instead of a button, and Core is a filter.
2. Disabling can take other plugins with it: the page says so before the press (`plugins.impact`), the toast's Undo
   puts the plugin back.
