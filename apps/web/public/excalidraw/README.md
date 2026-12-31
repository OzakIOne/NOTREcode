# Excalidraw's fonts, served by the app

The whiteboard's hand-drawn fonts (`fonts/`) are the ones `@excalidraw/excalidraw` ships, copied unmodified from
`dist/prod/fonts/` of the version pinned in `plugins/whiteboard/package.json` (`0.18.0-6917251`). They are served at
`/excalidraw/fonts/…` (`apps/web/public/excalidraw-boot.js` sets the path, loaded by `index.html` before any module). The
library's esm.sh fallback is removed by `patches/@excalidraw__excalidraw@0.18.0-6917251.patch`, so no request leaves for
another host.

- Licence: the fonts are under their own licences, not MIT: [fonts/LICENSES.md](fonts/LICENSES.md) names each family's licence, copyright and source (read 31 Dec 2026; Xiaolai, Comic Shanns and Excalifont are still unverified there). [LICENSE](LICENSE) is the library's MIT licence, copied from the package root.
- The test `apps/web/test/excalidraw-fonts.test.ts` fails when this folder differs from what the installed
  library ships, and when the editor names a font this folder lacks. After an upgrade of the library, copy its
  `dist/prod/fonts/` and `LICENSE` here again.
- Size: 234 woff2 files, 13 MB. Most of it is `Xiaolai`, the CJK face, which the editor uses for Chinese, Japanese and
  Korean text only.
