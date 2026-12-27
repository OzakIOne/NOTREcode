---
readme: plugins/shortcuts/README.md
---

A person's keyboard shortcuts as data: one recorded key stroke that runs one page command. Off by default until S1b lets the page read the list; nothing dispatches a stored key yet, and the list answers the person's bindings only (the page's defaults join it in S1b).

## Use cases

1. **Keep a person's keys personal**: shortcuts live in the installation or a person's own profile, never in a project document or a committed profile; a trusted project that ships keys changes nothing.
2. **Only a person writes them**: an agent acting for the owner is refused on every write path; `shortcuts.set` and `shortcuts.remove` are person-only.
3. **Check a key before saving**: `shortcuts.check` names who holds a stroke and whether the page keeps it.

## Key settings

1. `shortcuts.bindings`: the person's list of bindings, each one recorded stroke running one page command; saved with `notre shortcuts set` and removed with `notre shortcuts remove`.
