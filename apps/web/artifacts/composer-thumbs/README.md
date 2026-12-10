# Composer attachment thumbnails (owner item 3)

The owner rejected the first pass — a preview + name + size file card per image, landed b02b5fa952b1 — as "rly ugly", and
named the target look: DSH's own composer. This is that look: an "N annotations ×" chip, then one row of 64 px square
image thumbnails (quiet hairline edge, 6 px radius, × over the top-right corner on hover or focus, always on a touch
screen, a press opening the full image), and inline `@Image N` tokens in the draft. A file with no preview keeps DSH's
FileCard (name over size).

| Viewport | At rest                         | Hovering the thumbnail     |
| -------- | ------------------------------- | -------------------------- |
| 1280x860 | retry-composer-rest-desktop.png | retry-composer-desktop.png |
| 390x844  | retry-composer-rest-phone.png   | retry-composer-phone.png   |

The same composer with the image opened at full size: `retry-full-desktop.png`, `retry-full-phone.png`.

Captured from the running dev app (scripted model, `--port 0`) by the browser test
`apps/web/test/annotations.system.test.ts` → "shows a 64px image preview with hover remove below the annotation chip"
(`MAOCODE_SCREENSHOTS=1 ./node_modules/.bin/vitest run apps/web/test/annotations.system.test.ts -t "shows a 64px image preview"`).
The test also proves the chip sits above the rail, the 64 × 64 × 6 px geometry, the hover reveal, the full image, and that
removing the thumbnail deletes its `@Image 1` token.

## The reference

`~/dev/dshfiles/plugins/@dshfiles/attachment-gallery/src/client/ComposerAttachments.tsx` + `.module.css`:

1. An image is a bare 64 × 64 tile (`object-fit: cover`, 0.5 px border, `--dsw-radius-xl`), the × an 18 px disc at the
   top-right, hidden until hover/focus, always shown under `@media (pointer: coarse)`.
2. A non-image is a 240 × 64 FileCard: a 28 px icon, the name over the size, its own ×.
3. The rail is one row with a 10 px gap; DSH scrolls it sideways with edge arrows.

Taken: the 64 px square, the 0.5 px quiet edge, the 6 px radius (maocode's `md`; DSH's `xl` is 12 px and the owner wants
DSH's visual scale one step tighter), the 18 px × revealed on hover and always on touch, a 32 px tap area around it, the
FileCard geometry for other files, and DSH's stacking (chips above, the image rail on its own line, pulled back toward
the draft as DSH's `-6px` rail margin does). Changed: the rail wraps instead of scrolling with arrows, so every image
stays visible and Tab reaches it; the × is a light badge rather than DSH's ink disc, because the owner's reference shows
no × at rest and a white badge keeps the preview the loudest thing.

## The token

The draft holds `@Image1` (what the model reads, and what `ImageDraft` matches); the field draws `@ Image 1`, as the
reference does. A token pasted at a caret lands there, carries `imageRef` through the message into the model prompt
(`@Image1: chart.png`), and removing either side removes both.

## Visual council (two Flash seats, 2026-12-11)

Round 1: 7 / 7. Round 2: 7 / (seat out of budget). Round 3: 7 / 6. They asked for the token's `@ Image` gap (in),
a lighter thumbnail × with a bigger tap area (in), a tighter chip (in), and a tighter chip-to-draft rhythm (in). They
still read the token as unspaced from the low-resolution crop; the captures above show `@ Image 1` on both widths. The
lead's Opus seat is the next vote (`opus-prompt.md` in the thread workspace).
