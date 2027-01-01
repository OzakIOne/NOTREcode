---
readme: plugins/secret-stores/README.md
---

Store a pasted key on this machine and resolve `secret:ALIAS` from it after the environment. The environment still wins:
an installation that only exports `NOTRECODE_SECRET_<ALIAS>` behaves exactly as before. The plain file store ships on by
default because every platform has it; a keyring or vault backend registers itself when its plugin loads, and `doctor`
says which store a new key lands in.

## Use cases

1. **A provider asked for a key and there is nowhere to paste it**: `notre secrets set --for anthropic` reads the value from
   a prompt (or stdin) and answers the `secret:ANTHROPIC_API_KEY` reference to configure; `notre config set models... secret:ANTHROPIC_API_KEY`
   then works on every channel.
2. **Nothing has the key**: resolving `secret:ALIAS` fails with the one next step, `notre secrets set ALIAS` or
   `export NOTRECODE_SECRET_ALIAS`, and `notre secrets backends` says which stores are locked or missing and the command
   that makes each usable.
3. **Rotate or drop a stored key**: `notre secrets set --replace` overwrites an existing alias, `notre secrets remove <alias> --yes`
   deletes it from the store that holds it, and both refuse to guess when a store cannot be read.
4. **Check where keys would live before pasting one**: `notre doctor` has a `secrets` finding (ready store, plain file,
   locked keyring), and the settings page shows the same in the browser.

## Key settings

1. `secret-stores.order`: the backend ids to try, in order; ids it does not name follow by their own number, and the
   environment is always read first.
2. `secret-stores.writeTo`: the backend `secrets.set` writes to, or `auto` for the first ready writable one.
3. `secret-stores.cacheSeconds`: how long a value read from an OS keyring is reused in memory (default `0`, off).
