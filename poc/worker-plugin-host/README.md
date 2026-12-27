# poc/worker-plugin-host: our plugins loaded at runtime in Cloudflare Workers

Asks whether an ordinary NOTREcode plugin can be sent to a running host on Workers, updated, taken back and previewed,
each with its own database, without redeploying the host.

**Result: yes, in local workerd. `prompt-stash` and six other built-in plugins load without an edit, and the kernel needed
no change.** Read it with these four limits:

1. An update is **checked on a copy first, with a way back**. It is not our make-before-break rule: the old version is stopped
   before the new one touches the live data.
2. For `annotations` and `agent-mail`, only loading and reading are shown.
3. The cost is an estimate, and whether a call into a facet is billed as one more request is open.
4. Every timing is local. The tables are one run on a busy host. Nothing here ran on a real Cloudflare account.

The idea comes from [Fabric](https://stevekrouse.com/fabric) by Steve Krouse. No licence was found for its source, so this
proof is written from Cloudflare's documents ([Dynamic Workers](https://developers.cloudflare.com/dynamic-workers/),
[facets](https://developers.cloudflare.com/dynamic-workers/usage/durable-object-facets/)) and our own contracts; none of
Fabric's code is in it.

## Run

```sh
node --run test:remote -- run system poc/worker-plugin-host/test/worker-plugin-host.system.test.ts
```

Each measurement is one `measured …` line in the run's log. No number is asserted.

## How it works

- [`src/plugin-object.ts`](src/plugin-object.ts) turns a list of plugins into one Durable Object class: `hostedKernel` over
  the object's SQLite, answered by `makeTransportApp`. A bundle is that class in one file.
- [`src/supervisor.ts`](src/supervisor.ts) is the host: it keeps the bundles by hash and a list of versions that only grows,
  loads a bundle as a Dynamic Worker, and runs it as a facet with its own database.
- Plugin code gets no binding, no network and not the host's token.

## What is proven

| #   | Claim                                          | Result                                                                                                                 |
| --- | ---------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| 1   | A built-in plugin loads unchanged              | `prompt-stash` saves and lists from its own database                                                                   |
| 2   | An update loses nothing                        | Five updates with four callers writing without a pause: no call refused, every answered write found afterwards         |
| 2   | A bad version does not replace a good one      | Broken at once: the old one never stops. Healthy on the copy but broken on the live data: the old one is started again |
| 3   | Going back changes the code, not the data      | The first version serves again with the newer rows. Code that does not know a database step already applied is refused |
| 4   | A preview works on a copy                      | A row added in the preview is not in the live app; dropping the preview deletes the copy                               |
| 5   | A small app: one page, one query, one mutation | In Chromium at 390 px: an issue added on the page is there after a reload                                              |

Six more plugins, loaded as they are:

| Plugin                           | Loaded | Tried                                                                           |
| -------------------------------- | ------ | ------------------------------------------------------------------------------- |
| `drafts`, `spaces`, `whiteboard` | yes    | wrote a row and read it back                                                    |
| `notreui`                        | yes    | checked a card, listed saved cards                                              |
| `annotations`                    | yes    | the list answers; adding needs a thread, and `threads` was not loaded beside it |
| `agent-mail`                     | yes    | only asked for a mail that does not exist                                       |

![The small app at 390 px, with an issue added in the browser](artifacts/small-app.png)

## Why an update has a short hold

One facet runs one version of its code. Asked for new code while the old one runs, it answers with the old one; under
another name it gets another, empty database (the first test shows both). So the host starts the new version on a copy of the
data and asks for its health before it stops the old one. Only then it holds new calls, lets running ones finish (5 s at most),
stops the old version and starts the new one on the live data.

The old version has therefore stopped before the new one touches the live data. If the new one fails there, the old one is
started again.

## Numbers

Local workerd on the fleet host `emi` (WSL, shared with other jobs), 2026-12-27, one run (`56a55d8b855a2914`).

| What                                         |  Median |     p95 |     Most |
| -------------------------------------------- | ------: | ------: | -------: |
| Read, 200 calls                              | 15.7 ms | 22.5 ms |  77.9 ms |
| A call answered by the host alone, 200 calls | 13.5 ms | 20.8 ms | 100.4 ms |
| Write, 100 calls                             | 16.4 ms | 24.6 ms |    30 ms |
| First call in a new process, 5 starts        | 87.2 ms |         | 153.5 ms |

Installing `prompt-stash` took 126 ms.

**What an update costs the callers.** The old version is not stopped during the check, but in practice calls wait for most of
it: the copy is made inside the one object that also passes the calls on.

|                            Database | Check on a copy |        Hold | Slowest call meanwhile | Usual call, median |
| ----------------------------------: | --------------: | ----------: | ---------------------: | -----------------: |
| under 1 MB (`issues`, five updates) |     81 to 94 ms | 12 to 16 ms |          113 to 144 ms |            16.4 ms |
|                                1 MB |           19 ms |       17 ms |                  66 ms |            11.4 ms |
|                               50 MB |          170 ms |       23 ms |                 216 ms |            11.1 ms |
|                              200 MB |          940 ms |       58 ms |               1,017 ms |            12.3 ms |

The last three rows use a tiny module without our kernel, so they show the copy alone. Whether the other plugins of the same
host wait too was not measured; nothing in this design protects them.

A second run on a quieter host (`cachyos`, `7dc0be00b0aaab21`) took about half as long with the same shape: a read 8.3 ms, a write
7.5 ms, and the slowest call during a check 156 ms at 50 MB and 514 ms at 200 MB.

A bundle is 407 to 606 kB, because each one carries its own Effect and kernel.

**Cost, an estimate from Cloudflare's public prices, not a bill:** ten plugins and 100,000 calls a day stay inside the paid
plan's included amounts, except Durable Object requests, about $0.30 a month. Whether a call from the host into a facet
counts as one more request was not found.

## Limits

- `facets.clone` is **undocumented**: it is in Cloudflare's types and works in local workerd, but the facets page does not
  name it. The check on real data and the previews need it. Nothing outside this proof may depend on it until it is documented.
- Plugins do not publish the ids of their database steps. The proof writes `prompt-stash`'s one step down by hand
  ([`src/prompts.ts`](src/prompts.ts)); without that, `/health` accepts old code on a newer database.
- One token opens everything, and a plugin's events stay inside its own object. Plugins that call each other must be in one
  bundle.
- Not measured: cold starts and latency on Cloudflare, and memory per plugin.
