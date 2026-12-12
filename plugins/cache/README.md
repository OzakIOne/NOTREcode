# @maocode/cache

A shared result cache on this installation: the entries `tooling/cache` earns for a check or a test file, stored once and
read by every machine on the fleet.

Off by default (`mao plugins enable cache`). A machine that earns its own passes reads its local directory store; sharing
them with the fleet is a server's decision, because the server is where other machines read from.

## The wire API is Turborepo's

`mao serve` mounts `GET`/`HEAD`/`PUT /v8/artifacts/<key>` beside the transport, which is the same API the R2 Worker in
`deploy/` serves. `tooling/cache`'s one HTTP store speaks it, so a machine with no R2 credentials shares results over the
tailnet exactly as it would through the bucket. Nothing about the client changes; only `NOTRECODE_CACHE_URL` and its token.

An entry is the prototype's JSON document, stored byte for byte (a signature covers those bytes, so a store never
re-encodes one). The path is a key, never a file: letters, digits, dot, dash and underscore, so nothing can escape the row
space.

## Tokens

| What  | Where                                | Default                       |
| ----- | ------------------------------------ | ----------------------------- |
| Write | `cache.writeToken`, a `secret:ALIAS` | unset: every write is refused |
| Read  | `cache.readToken`, a `secret:ALIAS`  | unset: reads are open         |

Neither value ever appears in a response, a log line or an error: the route compares them and names the alias only.

A writer's key belongs to the installation, never to the owner. `secret:SERVER_OWNER` is the credential `mao serve` mints
for the owner and it carries `@ui` and `@admin`, so a machine that only fills the cache has no business holding it, and
this route never accepts it. With no `cache.writeToken` every `PUT` is refused (`500`) with the two commands that fix it:

```sh
mao secrets set CACHE_WRITE_TOKEN                          # paste or pipe a long random key: it stays on this machine
mao config set cache.writeToken 'secret:CACHE_WRITE_TOKEN'  # point the cache at it; a running mao serve re-reads it
```

## Operations

| Operation      | Kind     | What                                                      |
| -------------- | -------- | --------------------------------------------------------- |
| `cache.get`    | query    | One entry by key, or `null` for a miss.                   |
| `cache.put`    | mutation | Store one entry (a pass only: a failure is never stored). |
| `cache.delete` | mutation | Forget one entry whose verdict was proven wrong.          |
| `cache.stats`  | query    | Entries, characters, oldest and newest key, the bound.    |
| `cache.enroll` | mutation | This machine's own signing key, and its public line.      |

## Trust does not change

The cache stores signed entries; it never decides a verdict. A writer signs with its own Ed25519 key
(`node tooling/cache/main.ts keygen`), the public half is enrolled by a commit to `tooling/cache/trusted-keys.json`,
and a reader in `--trust signed` mode accepts an entry only when a listed key signed exactly these bytes. A leaked write
token can fill the cache with garbage, but it cannot plant a green.

## Enrolling a machine

```sh
mao cache enroll vibe-linux
```

One command: it generates this machine's Ed25519 key into the installation's secret store as
`secret:CACHE_SIGNING` and prints the one line to commit —

```json
{ "name": "vibe-linux", "publicKey": "…" }
```

— under `keys` in `tooling/cache/trusted-keys.json`. A second call reuses the key and reprints the same line, so a
provisioning script can run it on every boot. The seed never comes back out of the store, and the rest of the answer holds only
the public half.

| What            | Where                                        | Notes                                                                                                                                                                                                                                               |
| --------------- | -------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The key         | `secret:CACHE_SIGNING`                       | The store's value is a signer file (`version`, `name`, `seed`, `publicKey`), the same document `tooling/cache` reads from `NOTRECODE_CACHE_SIGNER_FILE`. `NOTRECODE_CACHE_SIGNER` + `NOTRECODE_CACHE_SIGNING_KEY` are its `name` and `seed` fields. |
| The public half | this installation's `cache_signing_keys` row | Public data. A secret store answers a value only to the runtime's own resolution chain, so the row is what lets a second `mao cache enroll` reprint the line instead of rotating a key a gate already trusts.                                       |
| The commit      | `tooling/cache/trusted-keys.json`            | Reviewed like code. Removing a line revokes that machine at once, everywhere.                                                                                                                                                                       |

The alias is `CACHE_SIGNING` rather than `cache-signing` because a `secret:` alias is letters, digits and underscores
only (`secrets.set` refuses a dash).

Rotating a key is the same command with the explicit opt-in, never a silent re-enroll:

```sh
mao cache enroll vibe-linux --replace
```

It makes a new key in one call, replaces the store's key and the recorded public half, and prints the new line: commit it
and drop the old one in the same commit. A re-enroll without `--replace` keeps the enrolled key, because a gate trusts the
line already committed.

## CI signs with its own key

A CI job signs the passes it stores with a key held in the CI secret store, named by environment variable only:
`NOTRECODE_CACHE_SIGNER` (the name `trusted-keys.json` lists) and `NOTRECODE_CACHE_SIGNING_KEY` (the base64 seed). No file, no
repository secret and no owner credential is involved.

```sh
node tooling/cache/ci-sign.ts   # fails with the fix when the secret is missing or unusable
```

It signs a probe entry and prints `{"signer":"ci-runner","task":"ci-sign","signed":true}`: a workflow runs it before its
gates so a missing secret fails as itself instead of storing results no gate can accept.

**The one manual step**, done once by the owner:

1. Generate the CI key on a machine that keeps it: `node tooling/cache/main.ts keygen --name ci-runner` — it
   prints only the public half, and keeps the seed 0600 beside the local store.
2. Put the seed in the CI provider's secret named `NOTRECODE_CACHE_SIGNING_KEY` (and the name in `NOTRECODE_CACHE_SIGNER`).
   That is the only place the seed is ever written outside the store of the machine that generated it.
3. Commit the printed public key to `tooling/cache/trusted-keys.json`, as a normal reviewable commit.

## Settings (`cache.*`, `plugins.builtin.cache.config`)

| Key                  | Default   | Meaning                                                               |
| -------------------- | --------- | --------------------------------------------------------------------- |
| `maxEntries`         | `20 000`  | Entries kept; the oldest is evicted past it.                          |
| `maxEntryCharacters` | `524 288` | Characters one entry may hold: a verdict and a log tail, no artifact. |
| `writeToken`         | none      | `secret:ALIAS` for `PUT`; unset refuses every write.                  |
| `readToken`          | none      | `secret:ALIAS` for `GET`/`HEAD`; unset leaves reads open.             |

## R2 instead of the coordinator

The Worker in `deploy/wrangler.cache.jsonc` (`deploy/src/cache-worker.ts`) serves the same API over an R2 bucket under a
`cache/` prefix, reading and writing with the same two tokens. Both answer the same shapes, and a client that works
against one works against the other.
