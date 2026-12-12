# build artifacts

`node tooling/cache/build-bundle.ts <web|cli> --out-dir <new-directory>` restores a built web UI or Node CLI bundle
from the artifact cache when a trusted key signed one for exactly this tree, and otherwise builds it once and publishes
it. It is the artifact half of the remote cache (chunk 8): the task cache stores verdicts, this stores the bytes a task
would have written.

```sh
node tooling/cache/build-bundle.ts web --out-dir /tmp/web-build   # the UI, from the same builder `node apps/cli/build.ts` embeds
node tooling/cache/build-bundle.ts cli --out-dir /tmp/cli-build   # mao.mjs + isolation/ + the embedded web, setup and plugin UI
```

`--out-dir` must not exist yet: a restore renames a complete directory into place, so half a bundle is never visible.
`--no-read` builds and publishes without reading, the same baseline flag the task cache takes.

## What a bundle is

A built directory is not one document, so it travels the REAPI way — an action result plus a content-addressed store:

1. **Blobs** are keyed by the sha256 of their bytes, under `<store>/v8/artifacts/<digest>`. Uploading the same file twice
   costs one write.
2. **One signed manifest** names the artifact: `{version, epoch, lane, key, source, stamp?, files: [{path, size, digest}]}`.
   It is an ordinary cache `Entry` (`store.ts`), so the writer enrols the same Ed25519 key the task cache already uses and
   the reader trusts the same `trusted-keys.json`; the manifest rides in the entry's `log`, which the signature covers.
3. The wire is the existing Turborepo `/v8/artifacts/:hash` API in front of R2 — no new service, no new credential type.
   Manifests are stored under `bundle-v1-<lane>-<hex>` and blobs by digest, so an artifact never collides with a verdict.

Everything lives in a distinct namespace: `<NOTRECODE_CACHE_DIR>/bundle` (`~/.cache/maocode/task-cache/bundle` by default),
manifests under `<aa>/<key>.json` and blobs under `blobs/<aa>/<digest>.bin`, or the remote the task cache already reads.

## The key

`bundleKey` is `taskKey` (argv, Node version, platform-arch, the installed dependency tree, the environment allowlist and
every tracked file) framed again with:

| Part                                        | Why                                                                                                                                |
| ------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `artifactEpoch` (`bundle-v1`)               | a builder that changes what it writes without moving the tree or the argv busts every artifact at once                             |
| lane (`web` / `cli`)                        | the two lanes never share a key                                                                                                    |
| full source commit (`git rev-parse HEAD`)   | a manifest never describes another tree, and a tarball export is refused                                                           |
| each generated input's bytes or its absence | `docs/site/src/generated/catalog-projection.json` is generated and often absent; `catalog absent` is as much an input as its bytes |

Every top-level directory of a tracked file is a root, so the whole tracked tree is an input. An edit anywhere in it, a
reinstalled dependency tree or a different Node moves the key and the artifact misses.

## Publishing is refused, not guessed

A miss builds in a staging sibling of the destination and publishes only when all of these hold; otherwise the build
still lands where it was asked to, with a note saying what refused the upload:

- the builder exited 0,
- the key computed before and after the build is the same (an agent editing the tree mid-build cannot publish),
- the output is ordinary files only (a link, socket or device has no bytes a manifest can name),
- no user Vite env file (`apps/web/.env`, `.env.local`, `.env.production`, `.env.production.local`, …) exists in the
  checkout or the web app: Vite would read it and no key hashes it,
- this machine holds a signing key.

Blobs are uploaded first and the manifest last, so a stored manifest never points at a blob that is not there.

## Restoring is verified, then renamed

A hit verifies, in this order: the signature against `trusted-keys.json`, the entry's key and task, the manifest's key,
lane, epoch, source and file list (relative paths only, unique, no `..`, no absolute path, no path that is a file in the
same manifest, sha256 digests, whole byte counts inside the caps below, and the entry's log inside its cap). Then every
blob is downloaded, checked against its declared size and re-hashed, and written into a staging sibling; only then is the
complete directory renamed into the absent destination. Any refusal removes the sibling and leaves the destination
untouched, so a rejected manifest is not a hit — the build runs instead, and the note says why.

## Limits

| Cap                | Value   | Checked                                                |
| ------------------ | ------- | ------------------------------------------------------ |
| files per artifact | 4096    | while collecting, and while parsing a manifest         |
| one file           | 128 MiB | while collecting, while parsing, and while downloading |
| one artifact       | 1 GiB   | ditto                                                  |
| manifest document  | 8 MiB   | before decoding                                        |

A body is bounded **while it streams**: a server that answers with an unbounded body is cut off at the cap rather than
buffered. No archive is ever extracted and no manifest can name a path outside its own directory.

## The build environment

The builder runs with a controlled environment: `VITE_*`, `NOTRECODE_CACHE_*` (the cache token and the signing key),
`NODE_OPTIONS` and `NODE_ENV` are not inherited, and nothing else is removed. A build therefore never depends on a value
no key hashes or carries a credential into a child process.

## Measured

Cold (build and publish) and warm (verify, download, rename; no builder) on **vibe-linux**, Linux x86_64, AMD Ryzen 7
3800X, 16 cores, Node 24.22.3, commit `2cb894e3c4cc`, through a loopback `/v8/artifacts` server with two separate homes
(a writer's local store plus the wire, then a reader's empty local store plus the wire):

| Lane  | Cold      | Warm     | Files | Bytes restored | Same hashes |
| ----- | --------- | -------- | ----- | -------------- | ----------- |
| `web` | 6 522 ms  | 509 ms   | 257   | 3 595 110      | yes         |
| `cli` | 11 130 ms | 1 060 ms | 546   | 12 405 379     | yes         |

The `cli` lane's cold run includes the web build it embeds. Every file hash matched, including `chunks/` and
`isolation/`, and the restored `.source-commit` is the original `2cb894e3c4cc9ea6c4dcf18dc990e78f2542d5bc`. The restored
bundle answers `--version` with its original build stamp (`mao 0.0.2 (source 2cb894e3c4cc)`) and, booted once on
`serve --port 0`, answers `GET /` with `200` and its embedded page (4322 B) — a cached build is never re-stamped or
promoted as newly built.

These are the numbers on that machine on that day, not a promise: the warm side pays the network for every byte it
restores, so a slow link can be slower than a local build and the lane is opt-in.

## What is not here

- No CI or release wiring, no boot-time read: a release still runs `node apps/cli/build.ts --targets …` itself.
- No release signing: a bundle is a cache entry, never an install artifact, and no binary is ever published.
- No bundle cache for other tasks: a task whose outputs matter is a lane or an extension of the table in the module.
- Cross-platform artifacts: the key carries platform and architecture, so a Linux bundle never serves a Mac.
