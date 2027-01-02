---
readme: plugins/shortcuts/README.md
---

Keyboard shortcuts as data: one list, kept in the installation or its active profile and the same for everyone who uses it, of one recorded key stroke that runs one page command. Off by default until S1b lets the page read the list; nothing dispatches a stored key yet, and the list answers the installation's list only (the page's defaults join it in S1b).

## Use cases

1. **Keep the keys where they belong**: one list of shortcuts lives in the installation or its active profile, the same for everyone who uses it, and never in a project document or a committed profile; a trusted project that ships keys changes nothing.
2. **Only a person writes them, and an owner or admin where there is an organization**: an agent acting for the owner is refused on every write path; `shortcuts.set` and `shortcuts.remove` are person-only; in an installation with an organization an owner or admin of it sets the list, and a member, a viewer and a guest are refused.
3. **Check a key before saving**: `shortcuts.check` names who holds a stroke and whether the page keeps it.

## Key settings

1. `shortcuts.bindings`: the person's list of bindings, each one recorded stroke running one page command; saved with `notre shortcuts set` and removed with `notre shortcuts remove`.
