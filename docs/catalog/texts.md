---
readme: plugins/texts/README.md
---

Every text NOTREcode or a plugin shows, in one layered catalogue: the English in the plugin's code, the catalogues beside it, a language pack, then this installation's overrides. `texts.list` and `texts.check` read and audit the catalogues, `texts.set` and `texts.unset` change one text in one language for people, and `texts.setForModels` changes the English a model reads — a person's decision, which the owner's own agent takes in full access and is told how to undo. On by default.

## Use cases

1. **Change a wording here, without touching code**: `notre texts set --key keep-awake.holders --language fr --message '{count, plural, one {# fil garde} other {# fils gardent}} cette machine éveillée`. The override is the `texts.overrides` setting, so it survives the plugin reloading, `notre config get` lists it as what differs from the defaults, and `notre config export` carries it to another machine. It belongs to the installation or a person's own profile: a project's own configuration never supplies one.
2. **See what a language says, and what has drifted**: `notre texts --json` lists every key with its English and each language; a translation written from an older English is marked stale instead of disappearing, and `notre texts check` names it with the step that fixes it.
3. **Add a language as one file**: a plugin ships `texts/fr.json` (or any language) beside it and contributes it with `contributeTexts`; a language pack carries one language for many plugins.
4. **Keep agent prompts stable**: a person's override never reaches a model, and `texts.set` refuses to write over an English text a person marked for models, so a reworded label cannot change what an agent does or invalidate its prompt cache; `notre texts set-for-models --key … --message …` is the one way to change what a model reads. An ordinary agent is refused it with the step to ask a person for; the owner's own agent in full access runs it and the owner is told how to undo it.
5. **Reset to what the plugin wrote**: `notre texts unset --key keep-awake.holders --language fr`. It drops an override of a key no plugin declares any more too, which is what `notre texts check` tells you to run when a plugin goes away.
6. **Find a key two plugins claim**: `notre texts check` names both plugins instead of failing, and the reads that cannot answer name both in their hint.
