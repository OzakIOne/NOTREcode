# What `defineTexts` costs `tsc`, on 5 000 synthetic messages

`defineTexts` reads a message's parameters at compile time, from the message itself: one function per key whose arguments
are typed by template-literal types walking `{name}`, `{n, number}`, `{n, plural, …}`, `{v, select, …}` and tag pairs
(`packages/runtime-contracts/src/texts/define.ts`). [plans/work/i18n.md](../../../plans/work/i18n.md) risk 7 is what this
bench answers before any migration: "template literal types over thousands of messages could slow `tsc` and the editor;
T0 measures it before any migration, and the fallback is a generated `.d.ts` per plugin."

T0.3's answer: 5 000 messages cost 113 ms of one typecheck — 0.02 ms per message — and nothing at startup or per render.
The fallback (a generated `.d.ts` per plugin) buys nothing at that price, so nothing changes in the plan.

## Method

```sh
node verification/bench/texts-types/measure.ts                 # 5 programs, 3 runs each
node verification/bench/texts-types/measure.ts --runs 5 --keep # more samples, fixtures kept to read
```

The bench writes five programs under `packages/runtime-contracts/node_modules/.cache/texts-types/`, so their imports
resolve exactly as the package's own files do (`effect`, `@notrecode/kernel`) with no path mapping, and nothing lands in
the tree. Each comes with its own `tsconfig.json` — the flags of `tsconfig.base.json` that read types, and `typeRoots`
over an empty directory so `@types/node` costs the same in every variant instead of hiding the difference — and is one
`tsc --noEmit -p` process (TypeScript 7 refuses a config beside files named on the command line):

| variant    | program                                                                 | what it isolates                                   |
| ---------- | ----------------------------------------------------------------------- | -------------------------------------------------- |
| `empty`    | one exported constant                                                   | starting `tsc` at all                              |
| `none`     | the 5 000 messages as one `as const` object, importing nothing          | the messages without a catalogue                   |
| `import`   | `defineTexts` imported and called with no key                           | the declaration module and its graph               |
| `parsed`   | 50 declarations of 100 keys through `defineTexts`                       | the mapped type the compiler infers                |
| `consumed` | the same, plus one type line per key reading that key's call parameters | every message read, which is what a call site pays |

`parsed` matters because it is what most of a plugin's file does: the mapped type is inferred, and a key's own message is
read only when something asks for that key's call. `consumed` is the worst case — every key asked for, as a call site or
a future `texts.check` would.

The 5 000 messages cycle through the seven shapes an author writes (a bare sentence, `{name}`, `{count, number}`, a
plural with `=0`/`one`/`other`, a plural whose branch nests a placeholder, a `select`, and a tag pair), each with its
index in the literal text and its key namespaced per declaration, so no two keys carry the same English. `min` is the
fastest of the runs: the tool is what a gate pays, and the slowest run of a shared host measures the host.

A fleet host runs this file through a test file that starts it, because `test:remote` starts named test files and nothing
else: a throwaway unit file that spawns `node verification/bench/texts-types/measure.ts` and prints what it said. That
file is transport, not evidence, so it is not kept; on any host the command above is the one to run. The numbers below
came from such a run (`node --run test:remote -- unit <that file>`, run `baefea916cfcdd10`), not from a development
machine.

## Result (2027-01-02, `darwin/arm64`, 10 cores, load 14 to 38, TypeScript 7.1.2, `--runs 3`)

| variant    | min    | runs (ms)     |
| ---------- | ------ | ------------- |
| `empty`    | 87 ms  | 163, 91, 87   |
| `none`     | 92 ms  | 93, 93, 92    |
| `import`   | 115 ms | 125, 115, 119 |
| `parsed`   | 117 ms | 122, 117, 123 |
| `consumed` | 205 ms | 209, 205, 211 |

Read as: 5 000 synthetic messages add **113 ms** to the whole typecheck when every call is asked for (`consumed` against
`none`), of which 88 ms is the parser and 25 ms the inferred mapped type of the declarations; the declaration module and
its graph add 23 ms (`import` against `none`), which a plugin that uses texts pays once. That is 0.02 ms per message.

The real tree holds about 42 000 distinct texts, so the whole migration would add roughly 1 s to a typecheck of a
repository whose whole-repository typecheck is tens of seconds, and an editor pays it per file, lazily, for the few keys
that file asks for.

## What it means

- The type-level parser stays, and the `.d.ts`-per-plugin fallback in risk 7 is not needed at this scale. If a plugin
  with a thousand messages ever feels slow in an editor, `--messages 1000` on the same bench says what it costs.
- Nothing is paid at runtime: a `Text` call reads the declaration's own key, English and hash, and formats nothing.
- The one cost an author sees every day is that `parsed` (declaring keys) is nearly free while `consumed` (calling them)
  is where the compiler works, which is the right shape: it is bounded by the keys a file actually calls.
