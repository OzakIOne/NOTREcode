# Composer attachment thumbnails (owner item 3)

Two images attached on a scratch instance (scripted model, --port 0): small-chart.png (120x90 PNG, 872 B) and
wide-panorama-of-the-build-dashboard.jpg (1600x400 JPEG, 274 KB). Captured at 2x DPR.

| Viewport | Before (main@origin 610c59c2) | After (l-composer-thumbs) |
| -------- | ----------------------------- | ------------------------- |
| 1280x800 | before-desktop.png            | after-desktop.png         |
| 390x844  | before-phone.png              | after-phone.png           |

On main@origin the tray already drew 64 px squares with "Image N" captions under them; the "tall, cropped slivers"
did not reproduce at 1280 or 390 on that build.

## DSH reference (source, not a capture: no DSH instance was running)

~/dev/dshfiles/plugins/@dshfiles/attachment-gallery/src:

1. ComposerAttachments.tsx + .module.css: an image is a bare 64x64 tile (object-fit cover, 0.5 px border, xl radius),
   × at top-right (18 px, hover or focus-visible, always shown on pointer: coarse); no name, no size.
2. FileCard.tsx + .module.css: a non-image file is a 240x64 card: 28 px icon, name (14/500, ellipsis) over meta
   (12 px tertiary, size), × at top-right, lg radius.
3. AttachmentRail: one row with 10 px gap that scrolls sideways, paged by 24 px edge arrows.

Taken: the FileCard geometry (64 px card, name over size, ellipsis, quiet border) for every attachment, with the
image's 56 px cover preview where the icon sat; the cover crop; the remove × per card.
Changed: cards wrap onto the next line instead of a sideways rail with arrows (owner's ask; every card stays visible
and Tab-reachable); the × is always visible in the card's own column (28 px, 44 px on phone/touch) rather than a
hover-only overlay; radius md/sm (6/4 px) per maocode's DSH-minus-one scale; the meta keeps "Image N" because a message
refers to images by that number (owner round 33).
