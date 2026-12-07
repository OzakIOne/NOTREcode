---
readme: plugins/dsh-compat/README.md
recordings: apps/cli/artifacts/dsh-inspect.txt, apps/cli/artifacts/dsh-import.txt, apps/cli/artifacts/dsh-sync.txt
---

Load existing DSH/Cordis plugins unmodified, each isolated in its own process, their tools exposed as maocode operations; map DSH profiles. Off by default.

## Use cases

1. **Bring your DSH plugins along**: `mao dsh import` runs a DSH plugin isolated; its tools appear on every channel.
2. **Check compatibility first**: `mao dsh inspect` says what would work and what is unsupported.
3. **Move a DSH profile over**: `mao dsh profile` maps a DSH profile's plugins to their maocode equivalents and names the ones with none.

## Key settings

1. `dsh-compat.pluginsDir`: where `@dshfiles/<name>` packages live (no default; `mao dsh profile` names it when unset), so `mao dsh profile` can map a DSH profile to native equivalents.
