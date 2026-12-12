# secret-vaults

Read `secret:ALIAS` from the vault CLIs this machine already has: the user's `secret` CLI, 1Password (`op`), Bitwarden
(`bw`), pass and Doppler. **Off by default, and read-only in v1**: the plugin detects each CLI, checks that it is
unlocked or signed in, and reads only the aliases you map to a vault item. It never writes or deletes a vault item, so
`mao secrets set` still stores a pasted key in the OS keyring or the plain 0600 file (`secret-stores`).

Enable it, then map one alias per vault item:

```sh
mao plugins enable secret-vaults
mao config set secret-vaults.op '{"items":{"ANTHROPIC_API_KEY":"op://maocode/anthropic/api-key"}}'
```

The resolution chain is still environment first: `NOTRECODE_SECRET_ANTHROPIC_API_KEY` wins over the vault, a locked
vault never blocks a key another store has, and a vault that cannot be read says which command fixes it.

## What each vault reads

| Backend id   | Detect                            | Ready when                                  | Alias → item                                          | Value read with                         |
| ------------ | --------------------------------- | ------------------------------------------- | ----------------------------------------------------- | --------------------------------------- |
| `secret-cli` | `secret` on `PATH` + `--version`  | `secret status --check` exits 0             | `names[ALIAS]`, else `ALIAS`                          | `secret get <name>`                     |
| `op`         | `op` on `PATH` + `--version`      | `op whoami` exits 0                         | `items[ALIAS]` (an `op://vault/item/field` reference) | `op read <reference>`                   |
| `bw`         | `bw` on `PATH` + `--version`      | `bw status` JSON has `"status": "unlocked"` | `names[ALIAS]`, else `ALIAS`                          | `bw get password <name>`                |
| `pass`       | `pass` on `PATH` + `--version`    | `gpg-connect-agent /bye` exits 0            | `names[ALIAS]`, else `ALIAS`, under `maocode/`        | `pass show maocode/<name>` (first line) |
| `doppler`    | `doppler` on `PATH` + `--version` | `doppler me` exits 0                        | `names[ALIAS]`, else `ALIAS`                          | `doppler secrets get <name> --plain`    |

`names` is the per-alias map for every vault; `op` uses `items` because `op read` needs a full `op://` reference.
`secret-vaults.order` (on a vault block) moves one vault in the lookup order; the default is 20 for all five, between the
OS keyring (10) and the plain file (90).

## Locked, missing, unsupported

Every row in `mao secrets backends` answers with the one command that fixes it, for this OS:

| Backend      | Unlock / sign in                                       | Install: macOS / Linux / Windows                                                                           |
| ------------ | ------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------- |
| `secret-cli` | `secret unlock`                                        | your Nix profile (`nixapply`) / same / no Windows build                                                    |
| `op`         | `eval $(op signin)` (or the 1Password app integration) | `brew install 1password-cli` / 1Password's Linux apt repository / `winget install AgileBits.1Password.CLI` |
| `bw`         | `export BW_SESSION=$(bw unlock --raw)`                 | `brew install bitwarden-cli` / `npm install -g @bitwarden/cli` / `winget install Bitwarden.CLI`            |
| `pass`       | `gpg --card-status` (or start gpg-agent)               | `brew install pass gnupg` / `sudo apt install pass gnupg` / unsupported                                    |
| `doppler`    | `doppler login`                                        | `brew install dopplerhq/cli/doppler` / Doppler install script / `winget install doppler.doppler`           |

A server that starts from a shell without the vault's session sees it **locked**, even when your interactive shell is
unlocked: start `mao serve` from the shell where the unlock command ran (`BW_SESSION` exported, `op signin` evaluated,
gpg-agent available). That is what the `next` command on each row says.

## Settings

1. `secret-vaults.op`, `secret-vaults.bw`, `secret-vaults.pass`, `secret-vaults.doppler`, `secret-vaults.secret-cli`:
   each is a block with the optional `names` per-alias map, the `items` map (`op` only) and a per-vault `order`.
2. The environment (`NOTRECODE_SECRET_<ALIAS>` or the `secrets` mapping in `models.accounts`) always wins; a vault is read
   only after it.
3. The plugin requires `secret-stores`, which owns the `secrets.backends` / `secrets.backend.*` seams. Enabled alone, it
   loads and registers nothing broken.

## Security

1. Values only arrive on a child's stdout, into `Redacted`, and never reach an argv, a log line, an operation output or
   a span. The tests assert that with a sentinel absent from every output and from the fake CLIs' argv log.
2. Vaults are read-only: `writable: false` in `secrets.backends`, `secrets.set` never targets one, and `secrets.remove`
   refuses to touch one (the vault stays the only writer).
3. Only the aliases in the config map are read; a vault is never enumerated (no dump, no `bw list`).
4. A missing or locked vault fails closed with the install or unlock command, never "nothing stored".

## Tests

`plugins/secret-vaults/test` runs against fake CLIs on a scratch `PATH`: executable `secret`, `op`, `bw`, `pass`,
`doppler` and `gpg-connect-agent` scripts that answer like the real ones (JSON `bw status`, pass's version banner,
`op://` references) and take locked/name/value from files. No real vault, network or keychain is touched; the value
never appears in argv, so the fake records what it was asked.

```sh
pnpm exec vitest run plugins/secret-vaults
```

### The live `pass` proof

One row is proven against a real backend: `pass`, with GnuPG, in a private `GNUPGHOME` and `PASSWORD_STORE_DIR` the test
creates and deletes itself. It seeds one throwaway entry through `pass insert`, resolves it as `secret:ALIAS` through
the whole chain, and checks that a name the store does not hold reports not found — without any output, log or failing
assertion carrying the value. Opt-in, because it generates a real key:

```sh
NOTRECODE_PASS_LIVE=1 pnpm exec vitest run plugins/secret-vaults/test/pass-live.system.test.ts
```

It needs `pass`, `gpg` and `gpg-connect-agent` on `PATH`; without them, without the opt-in, or on Windows it skips and
says why, so a machine with no password store loses only this lane. Nothing outside the scratch directories is read or
written: never your `~/.password-store` or `~/.gnupg`, no keyserver, no gpg setting. The gpg-agent the run starts is
stopped in its own home on the way out. `artifacts/pass-live.txt` holds one run's evidence and what it leaves open; the
other four vaults are still proven only against the fake CLIs.
