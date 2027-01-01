// Where the board's editor loads its hand-drawn fonts: the app's own copy in /excalidraw/ (license beside it). A classic script
// in the page head, so it runs before any module: Excalidraw builds its font list from this value and otherwise asks esm.sh,
// which the page's policy refuses and which would tell that company who opens a board. Pinned by
// apps/web/test/excalidraw-fonts.test.ts.
window.EXCALIDRAW_ASSET_PATH = '/excalidraw/'
