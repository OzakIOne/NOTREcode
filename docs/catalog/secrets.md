---
readme: packages/runtime/README.md
---

List every `secret:ALIAS` reference the installation writes and whether its variable is set on the server. The answer names aliases, variables and paths only: never a value, its length or a hash, so it is safe to read, paste or export.

## Use cases

1. **A plugin says a secret is missing**: `mao secrets` names the alias, the variable to export (`NOTRECODE_SECRET_VAPID`, or the variable the `secrets` mapping names for it) and every place the reference is written.
2. **Rotate or drop a credential**: an alias the mapping declares but nothing references shows with no use, so the mapping entry can go; one referenced from several layers lists each path.
3. **Check a server before sharing its configuration**: the list shows which aliases an installation depends on, so a copied config can be completed with the variables its new server needs.
