---
readme: plugins/tweet-context/README.md
recordings: plugins/tweet-context/artifacts/tweet-context.txt, plugins/tweet-context/artifacts/animations-frames.txt
---

Three agent tools for visual references. `tweets.context` reads a public X post — text, photos, the quoted post, the author's own thread replies and stills from its video — through the FxEmbed API, so you can hand an agent a link instead of screenshots. `animations.save` reads a public page's own HTML, finds the video it plays and saves it as an artifact, so an agent can look at the whole animation rather than a few stills. `animations.frames` reads a local screen recording, video or GIF — or the artifact `animations.save` answered — and answers when each motion starts and ends, which part of the frame moves, the nearest CSS timing function and key frames, so an agent can rebuild the animation in code. Images are stored as artifacts and reach vision models automatically. Off by default: `notre plugins enable tweet-context`.

## Use cases

1. **"Build this" from a post**: paste an x.com link with a UI demo; the agent gets the text, the screenshots and stills from the video, and the author's follow-ups that explain it.
2. **Reverse engineer an animation**: record the animation you like, then `notre animations frames clip.mp4`; the agent gets the timing (`ease-out`, 0.32 s) and the frames before, during and after each motion.
3. **"Rebuild this" from a site**: `notre animations save https://example.com/demo`; the video the page plays is stored as an artifact, and `notre animations frames artifact:sha256:…` reads a whole recording of the motion instead of one still. A page that names several videos answers the list, and `pick` names one; a sign-in wall, an HLS/DASH stream or a DRM player refuses with the next step.
4. **Keep the thread, not just the first post**: up to 12 same-author follow-ups come back in order; replies from other people are left out.

## Key settings

1. `tweet-context.ffmpeg`: the command that runs ffmpeg (`["ffmpeg"]` from PATH by default; `["comma", "ffmpeg"]` runs it from nixpkgs). Video stills, saved videos and animations need it; post text, photos and the download itself do not.
2. `tweet-context.videos`: what one `animations.save` download may use — `maxBytes` (25 MB), `maxPageBytes` (2 MB), `timeoutSeconds` (60), `maxRedirects` (5), the `types` accepted (MP4 and WebM, read from the bytes) and `allowHosts` (none: public addresses only).
