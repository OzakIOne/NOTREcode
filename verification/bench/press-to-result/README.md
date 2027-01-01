# Press to result over a slow connection

PTR2 source only. No measurements yet. The full matrix from thread b544419f
was unavailable. This subset covers Send with a scripted reply on an idle
composer. It excludes queued sends, Stop, changing accounts and other actions.

From the repository root, with a built CLI and Playwright Chromium available,
use `node verification/bench/press-to-result/main.ts <absolute-path-to-notre.mjs> 20`.
Each attempt gets a separate TTI scratch server, scripted turn and browser.
The count applies to each of four cells. Pair order alternates by sample index.

The desktop and phone use the viewport, touch and CPU settings in
`../tti/web.ts`. Both compare unshaped loopback with the phone-4g rates.
Only WebSocket application payloads after composer setup are shaped. Each
direction on each socket has its own byte queue and half of the 150 ms RTT.
HTTP, connection setup, packet loss and protocol overhead are outside this model.

Each JSON line gives one cell. Times are milliseconds from pointerdown to
the first animation frame observing the prompt in a visible user row
(`paint`, potentially optimistic) and the scripted response in an agent row
(`confirmed`, includes model and delivery time). These are rendering proxies,
not compositor timestamps or storage acknowledgements.

`upstream` and `downstream` record time held by the relay for the first
matching prompt and reply frames. Missing markers or early delivery beyond
1 ms timer tolerance invalidate the pair of timings for that attempt.
These observations cover the relay only. Inspect the raw holds and failures
before interpreting any difference. Failed attempts retain available readings
but do not enter either nearest-rank p50 or p95. Empty percentiles are null.
