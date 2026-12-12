import { Host } from '@maocode/host'
import { Effect, FileSystem, Path, Schema } from 'effect'
import { type Check, CheckFailure, Checks } from '../check.ts'
import { Commands } from '../command.ts'

/**
 * plans/17 DOC4: "the builder's key-setting explanations are accurate". `node --run docs:check` proves every key a
 * catalog page names exists; nothing proved the *literal default* the prose states is the one the plugin applies, so a
 * setting whose default changed left its page describing the old number.
 *
 * This compares the two sources a person reads: the values stated under `## Key settings` in `docs/catalog/*.md`, and
 * the default `mao config schema --json` publishes for that key (the plugin's `config.schema` annotation, which the
 * profile builder and `mao config get` read too). Only literal values are compared — `(default 24)`, `(default on)`,
 * `(default \`web.access-request\`)`, `(default 1 000)` — because prose like "a day by default" has no value to compare.
 * A setting whose schema annotates no default (the plugin decides in code, `settings.stepTiming ?? true`) is reported as
 * unconfirmed rather than failed: there is no source to disagree with, and that gap is the ledger's (b) hand review.
 */

/** A default the prose states: a boolean as `on`/`off`, a number as digits (thousands may be spaced), a string quoted. */
type StatedLiteral = string | number | boolean

/** One literal default a catalog page states, and the page it states it on. */
export interface StatedDefault {
  readonly page: string
  readonly key: string
  readonly stated: StatedLiteral
}

/** What the setting registry publishes for one key. */
export interface RegistryDefault {
  readonly hasDefault: boolean
  readonly default: Schema.Json
}

/** A stated default the registry disagrees with: both values, so the report names what to change. */
interface WrongDefault extends StatedDefault {
  readonly schema: Schema.Json
}

/** What one run of the comparison decides. */
export interface Verdict {
  /** Every literal default the pages state, in page order. */
  readonly stated: ReadonlyArray<StatedDefault>
  /** The statements the registry answers with another default. */
  readonly wrong: ReadonlyArray<WrongDefault>
  /** The statements with no schema default to compare: the plugin decides in code. */
  readonly unconfirmed: ReadonlyArray<StatedDefault>
}

/** The `## Key settings` body of one catalog page, or none when the page has no such section. */
const keySettingsBody = (markdown: string): ReadonlyArray<string> => {
  const lines = markdown.split('\n')
  const start = lines.findIndex(line => /^## Key settings\s*$/u.test(line))
  if (start === -1) return []
  const body: Array<string> = []
  for (const line of lines.slice(start + 1)) {
    if (line.startsWith('## ')) break
    body.push(line)
  }
  return body
}

/** The literal a `(default …)` statement leads with, or `undefined` when it states no value. */
const literalOf = (text: string): StatedLiteral | undefined => {
  const stated = text.trim()
  const quoted = /^`([^`]+)`/u.exec(stated)
  if (quoted !== null && quoted[1] !== undefined) return quoted[1]
  const word = /^(on|off)(?![\w-])/u.exec(stated)
  if (word !== null && word[1] !== undefined) return word[1] === 'on'
  const digits = /^(\d{1,3}(?: \d{3})+|\d+)(?![\d])/u.exec(stated)
  if (digits !== null && digits[1] !== undefined) return Number(digits[1].replaceAll(' ', ''))
  return undefined
}

/** The defaults one page states: the first backticked key on a line, then the value its `(default …)` names. */
const statedDefaults = (page: string, markdown: string): ReadonlyArray<StatedDefault> => {
  const stated: Array<StatedDefault> = []
  for (const line of keySettingsBody(markdown)) {
    const key = /`([A-Za-z0-9-]+\.[A-Za-z0-9.-]+)`/u.exec(line)?.[1]
    if (key === undefined) continue
    const parenthesis = /\(default ([^)]*)\)/u.exec(line)?.[1]
    if (parenthesis === undefined) continue
    const literal = literalOf(parenthesis)
    if (literal === undefined) continue
    stated.push({ page, key, stated: literal })
  }
  return stated
}

/** The comparison the check and its test both run: prose against the registry, one statement at a time. */
export class DocsKeySettings {
  static stated(pages: ReadonlyArray<{ readonly page: string; readonly markdown: string }>): ReadonlyArray<StatedDefault> {
    return pages.flatMap(({ page, markdown }) => statedDefaults(page, markdown))
  }

  static judge(options: {
    readonly pages: ReadonlyArray<{ readonly page: string; readonly markdown: string }>
    readonly defaults: ReadonlyMap<string, RegistryDefault>
  }): Verdict {
    const stated = DocsKeySettings.stated(options.pages)
    const wrong: Array<WrongDefault> = []
    const unconfirmed: Array<StatedDefault> = []
    for (const each of stated) {
      const registry = options.defaults.get(each.key)
      if (registry === undefined || !registry.hasDefault) {
        unconfirmed.push(each)
        continue
      }
      if (!Object.is(each.stated, registry.default)) wrong.push({ ...each, schema: registry.default })
    }
    return { stated, wrong, unconfirmed }
  }

  /** The one line a passing run keeps: how many statements were compared, and how many had nothing to compare. */
  static line(verdict: Verdict): string {
    return `${verdict.stated.length - verdict.unconfirmed.length} of the ${verdict.stated.length} literal defaults the catalog pages state match the plugin's config.schema default; ${verdict.unconfirmed.length} name a default the schema does not annotate`
  }
}

/** `mao config schema --json`, narrowed to the key and default this check reads. */
const SchemaEntry = Schema.Struct({
  key: Schema.String,
  hasDefault: Schema.Boolean,
  default: Schema.optionalKey(Schema.Json),
})
const ConfigSchema = Schema.Struct({ plugins: Schema.Array(Schema.Struct({ settings: Schema.Array(SchemaEntry) })) })

const readPages = (options: { readonly repoRoot: string }) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const directory = path.join(options.repoRoot, 'docs', 'catalog')
    const names = (yield* Commands.asCheck(fs.readDirectory(directory), `cannot list ${directory}`, 'Run this from the maocode checkout.'))
      .filter(name => name.endsWith('.md'))
      .toSorted()
    return yield* Effect.forEach(
      names,
      name =>
        Effect.map(Commands.asCheck(fs.readFileString(path.join(directory, name)), `cannot read docs/catalog/${name}`), markdown => ({
          page: `docs/catalog/${name}`,
          markdown,
        })),
      { concurrency: 'unbounded' },
    )
  })

/** The defaults the registry publishes, on a fresh home so the installation's own config cannot answer for them. */
const readDefaults = (options: { readonly repoRoot: string }) =>
  Effect.gen(function* () {
    const path = yield* Path.Path
    const home = yield* Commands.tempDirectory('maocode-docs-key-settings-')
    const result = yield* Commands.run({
      command: (yield* Host).execPath,
      args: [path.join(options.repoRoot, 'apps', 'cli', 'src', 'main.ts'), 'config', 'schema', '--json'],
      cwd: home,
      env: { NOTRECODE_HOME: home, HOME: home, NO_COLOR: '1' },
      timeoutMs: 180_000,
    })
    if (result.exitCode !== 0)
      return yield* new CheckFailure({
        message: `\`mao config schema --json\` exited ${result.exitCode}`,
        hint: 'Run it in the checkout; the pages are compared against what the real CLI publishes.',
        evidence: Checks.tail(result.stdout, result.stderr),
      })
    const decoded = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(ConfigSchema))(result.stdout).pipe(
      Effect.mapError(
        error =>
          new CheckFailure({
            message: `\`mao config schema --json\` did not answer the shape this check reads: ${error.message.slice(0, 300)}`,
            hint: 'Run `node apps/cli/src/main.ts config schema --json` to see what it answers now.',
          }),
      ),
    )
    const defaults = new Map<string, RegistryDefault>()
    for (const plugin of decoded.plugins)
      for (const setting of plugin.settings) defaults.set(setting.key, { hasDefault: setting.hasDefault, default: setting.default ?? null })
    return defaults
  })

export const docsKeySettings: Check = {
  id: 'docs/key-settings',
  title: 'The defaults the catalog pages state are the defaults the plugins apply',
  cost: 'none',
  ledger: 'DOC4',
  requires: {},
  run: context =>
    Effect.gen(function* () {
      const pages = yield* readPages({ repoRoot: context.repoRoot })
      const defaults = yield* readDefaults({ repoRoot: context.repoRoot })
      const verdict = DocsKeySettings.judge({ pages, defaults })
      const disagreements = verdict.wrong.map(
        wrong => `${wrong.page}: \`${wrong.key}\` says ${JSON.stringify(wrong.stated)}, the plugin's config.schema default is ${JSON.stringify(wrong.schema)}`,
      )
      yield* Checks.requireThat(
        verdict.wrong.length === 0,
        `${verdict.wrong.length} catalog page${verdict.wrong.length === 1 ? '' : 's'} state a default the plugin disagrees with: ${disagreements.join('; ')}`,
        `→ change the page's prose, or the setting's default, so both say one value (plans/17 DOC4).`,
      )
      const evidence = verdict.stated
        .filter(each => !verdict.unconfirmed.includes(each))
        .map(each => `${each.key} = ${JSON.stringify(each.stated)}`)
        .join('\n')
      return Checks.passed(DocsKeySettings.line(verdict), evidence)
    }),
}
