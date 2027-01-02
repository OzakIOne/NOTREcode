# texts

Every text NOTREcode or a plugin shows, in one layered catalogue: a plugin's English, the catalogues beside it, a language
pack, and what this installation says instead. Change a text in a line, add a language as one file, and keep what a model
reads English unless a person decides otherwise.

## What it holds

A text is a key (`<plugin>.<name>`) and the English its plugin writes, declared once next to the code it belongs to:

```ts
import { defineTexts } from '@notrecode/runtime-contracts/texts/define'

const texts = defineTexts('keep-awake', {
  holders: '{count, plural, one {# thread keeps} other {# threads keep}} this machine awake',
})

texts.holders({ count: 2 }) // a Text, rendered where its reader is known
```

A call answers a `Text` (`{ key, params, en, h }`), never a finished string: the surface that shows it renders the reader's
language, and a log, a model or a surface with no catalogue reads the `en` it carries. The message syntax is a strict
subset of ICU MessageFormat 1 — `{name}`, `{n, number}`, `{n, plural, …}` with `#`, `{v, select, …}` — so translation
tools read it and the formatter can be swapped later without touching a catalogue.

## The chain

The last layer that names a key wins, per language:

1. **The plugin's English**, in its own code (`defineTexts`). Always the source: what a model, a log and a surface with no
   catalogue read.
2. **The plugin's own catalogues**, `texts/<language>.json` beside it, contributed with
   `contributeTexts({ texts, catalogues })`. Each entry may name the hash of the English it was written from; when that
   English moves, the translation stays readable and is marked stale.
3. **A language pack**: another plugin contributing `pack`, messages for other plugins' keys, as VS Code's language packs
   do.
4. **The installation's overrides**: the `texts.overrides` setting, by language then key. One text, one language,
   changed here by `texts.set` — and kept when the plugin that declares it reloads, because it is a setting, not part of
   the plugin's generation.

## Operations

| Operation            | Kind     | What it does                                                                                                                             |
| -------------------- | -------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `texts.list`         | query    | Every key with its English, each language's message, the layer that wrote it and whether it is stale                                     |
| `texts.catalogue`    | query    | What a surface renders from; `forModels: true` answers what a model reads instead                                                        |
| `texts.check`        | query    | The catalogues' problems: an unknown key, a key two plugins claim, a message outside the subset, a stale translation, each with its step |
| `texts.set`          | mutation | Change one text in one language, as this installation's override                                                                         |
| `texts.unset`        | mutation | Drop that override so the next layer speaks again — also for a key no plugin declares any more                                           |
| `texts.setForModels` | mutation | Change the English a model reads                                                                                                         |

Every one of them lands on every channel from one declaration (`src/exposures.ts`): `notre texts`, `notre texts check`,
`notre texts set`, the palette rows, the agent tool and the MCP tool. `texts.declarations` stays internal: it is the query
the other plugins contribute to.

## Who may call what

`texts.list`, `texts.catalogue` and `texts.check` are reads: every caller gets them, an agent as much as a person.
The three writes are a person's step, through the core person gate (`packages/runtime-contracts/src/person-only.ts`):

- an ordinary agent is refused, with the step to ask the person for;
- the owner's own agent in full access runs the call, and the owner gets one notice naming what it did and how to undo it;
- a per-person setting of the same name (`config set texts.overrides`) is that same step, so it opens to the same agent
  and no `stays` mark refuses the write the gate let through.

```console
$ notre texts --json
$ notre texts set --key keep-awake.holders --language fr --message '{count, plural, one {# fil} other {# fils}} …'
$ notre texts check
```

## What a model reads

A person's override is for people. What a model reads stays the source English a plugin wrote, unless a person marked an
English override with `texts.setForModels`: otherwise a language pack would be a prompt-injection path, and a changed tool
text would silently move an agent's behaviour and its prompt cache. `texts.set` refuses the field, and refuses to write
over an English key a person already marked for models — the same key and language would change what a model reads by the
way — so the only step that moves it is `texts.setForModels`, in English, with the source's own placeholders.

## Where the overrides live

In the `texts.overrides` setting, by language then key: `texts.set` writes it through `config.set`, `texts.unset` drops one
entry and takes the setting back when nothing is overridden any more, and the setting is read on every call, so another
window's edit or a hot reload of the plugin that declares the text shows at once. Because it is a setting, "what differs
from the defaults" lists it and `config.export`/`import` carry it to another machine.

The overrides belong to the installation or a person's own profile: the field is `homeSettings`, so a project document
neither supplies nor erases them. A write that loses a race with another writer reads the setting again and adds its key
instead of replacing the document, so two changes made at once both survive.

## Tests

`node --run test:remote -- unit plugins/texts/test/texts.test.ts` runs them on a real runtime and a scratch home: a plugin
dropped into the installation, its French, a person's override surviving the plugin's next generation, a changed English
marking the French stale in `texts.list` and `texts.check`, a model reading the source English, an ordinary agent refused
each of the three writes while the owner's agent in full access runs them with one notice each, a project's own value for
the setting ignored, two writes at once both kept, an override of a key no plugin declares dropped again, a key two
plugins claim reported by `texts.check` instead of failing, and a message for a model naming a placeholder its source does
not have refused.

The format itself lives in `@notrecode/runtime-contracts/texts/*` (`format.ts`, `text.ts`, `define.ts`, `declarations.ts`),
which is what a plugin outside this repository imports.
