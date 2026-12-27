import { CurrentApproval } from '@notrecode/kernel/approval'
import { Verdict } from '@notrecode/kernel/contribution'
import { callerIsPerson, CurrentInvocation, type Participant } from '@notrecode/kernel/invocation'
import type { PersonOnlyStays } from '@notrecode/kernel/operation'
import { PersonGate, type PersonGateStep } from '@notrecode/runtime-contracts/person-only'
import { runtimeSettings } from '@notrecode/runtime-contracts/settings'
import { ConfigStoreFailure, type ConfigStoreShape, type ConfigTarget, type JsonObject } from '@notrecode/runtime-contracts/services'
import { Effect, Equal, Option, Record, type Schema } from 'effect'
import { SettingsRehearsal } from '@notrecode/runtime-contracts/settings-rehearsal'
import { ApprovedSetting } from './approved-setting.ts'
import type { BuiltinPlugin } from './builtins.ts'
import { profileSettings } from './config.ts'
import { HomeSettingsRules, type HomeSettings } from './shared-profile.ts'
import { UserProfiles } from './user-profiles.ts'

/**
 * The settings only a person changes, because they decide what a person is asked: each is marked where it is declared
 * (`RuntimeSetting.person`, `BuiltinPlugin.personSettings`, `BuiltinPlugin.personLoosens`), and every write of a configuration document compares the
 * marked ones before and after. A new setting is covered by its mark, and a new way to write one by the store it goes through.
 * The owner's own agent in full access changes them too, and the owner is told (`PersonGate`), unless the setting
 * `stays` a person's (`RuntimeSetting.stays`, `BuiltinPlugin.personStays`).
 */
type Marked = Pick<BuiltinPlugin, 'id' | 'personSettings' | 'personAsks' | 'personStays' | 'personLoosens' | 'asksWhile' | 'homeSettings'>

const isObject = (value: Schema.Json | undefined): value is JsonObject => typeof value === 'object' && value !== null && !Array.isArray(value)

const at = (document: JsonObject, path: ReadonlyArray<string>) =>
  path.reduce<Schema.Json | undefined>((value, segment) => (isObject(value) ? value[segment] : undefined), document)

/** The marked keys and where each sits in a configuration document. */
const paths = (catalog: ReadonlyArray<Marked>): ReadonlyArray<{ readonly key: string; readonly path: ReadonlyArray<string> }> => [
  ...Object.entries(runtimeSettings).flatMap(([key, setting]) => (setting.person === true ? [{ key, path: key.split('.') }] : [])),
  ...catalog.flatMap(entry =>
    (entry.personSettings ?? []).map(field => ({
      key: `${entry.id}.${field}`,
      path: ['plugins', 'builtin', entry.id, ...(field === 'enabled' ? [field] : ['config', field])],
    })),
  ),
]

/** The first field one document sets looser than the other, among those anyone may tighten. */
const loosened = (catalog: ReadonlyArray<Marked>, value: (path: ReadonlyArray<string>) => readonly [Schema.Json | undefined, Schema.Json | undefined]) =>
  catalog
    .flatMap(entry => Object.entries(entry.personLoosens ?? {}).map(([field, loosens]) => ({ id: entry.id, field, loosens })))
    .find(({ id, field, loosens }) => {
      const [before, after] = value(['plugins', 'builtin', id, 'config', field])
      return !Equal.equals(before, after) && loosens(before, after)
    })

/** What a profile takes from others: changing it in an existing profile changes what a person already chose. */
const composition = ['extends', 'use', 'imports']

/** The first marked setting two versions of one document disagree on. `profile`: the settings sit under `config`. */
const changed = (options: {
  readonly catalog: ReadonlyArray<Marked>
  readonly profile: boolean
  readonly before: JsonObject | undefined
  readonly after: JsonObject
  /** Marked settings already let through: the next one that differs is asked for. */
  readonly except?: ReadonlySet<string>
}): string | undefined => {
  const { before, after } = options
  const skipped = (key: string) => options.except?.has(key) === true
  const prefix = options.profile ? ['config'] : []
  const values = (path: ReadonlyArray<string>) => [at(before ?? {}, path), at(after, path)] as const
  const differs = (path: ReadonlyArray<string>) => !Equal.equals(...values(path))
  const looser = loosened(
    options.catalog.map(entry => ({
      ...entry,
      personLoosens: Record.filter(entry.personLoosens ?? {}, (_, field) => !skipped(`${entry.id}.${field}`)),
    })),
    path => values([...prefix, ...path]),
  )
  const setting =
    paths(options.catalog).find(({ key, path }) => !skipped(key) && differs([...prefix, ...path]))?.key ?? (looser && `${looser.id}.${looser.field}`)
  if (setting !== undefined || !options.profile || before === undefined || skipped('profile.default')) return setting

  return composition.some(field => differs([field])) ? 'profile.default' : undefined
}

/** How an agent asks a person for a marked setting instead, when its plugin has a card for it. */
const asks = (catalog: ReadonlyArray<Marked>, key: string): string | undefined =>
  catalog.find(entry => key.startsWith(`${entry.id}.`))?.personAsks?.[key.slice(key.indexOf('.') + 1)]

/** Why the owner's own agent in full access may not change a marked setting either, if it may not. */
const stays = (catalog: ReadonlyArray<Marked>, key: string): PersonOnlyStays | undefined => {
  const runtime = runtimeSettings[key]
  if (runtime !== undefined) return runtime.stays
  const entry = catalog.find(({ id }) => key.startsWith(`${id}.`))

  return entry?.personStays?.[key.slice(entry.id.length + 1)]
}

/** A marked setting as a person's step the gate decides, with the words of the owner's notice. */
const settingStep = (key: string, stayed?: PersonOnlyStays): PersonGateStep => ({
  operation: key,
  step: `change ${key}`,
  undo: `set ${key} back in Settings, or with \`notre config set ${key}\``,
  ...(stayed === undefined ? {} : { stays: stayed }),
})

/** The one next step a refusal names. */
const nextStep = (key: string, ask: string | undefined) => {
  if (ask !== undefined) return ask
  if (key.startsWith('profile.')) return 'Ask the person to do it themselves: `notre profiles use <name>` chooses a profile.'
  if (key.endsWith('.enabled')) return `Ask the person to switch it themselves: \`notre plugins enable|disable ${key.slice(0, -'.enabled'.length)}\`.`
  return `Ask the person to run \`notre config set ${key} …\` themselves.`
}

interface PersonRefusal {
  readonly message: string
  readonly hint: string
}

/**
 * Why the caller may not change `key`, or `undefined` for a person (and the process itself) and for the owner's own agent
 * in full access when the setting does not `stays` a person's.
 */
const refusal: (key: string, ask?: string, stayed?: PersonOnlyStays) => Effect.Effect<PersonRefusal | undefined> = Effect.fn('person setting check')(function* (
  key: string,
  ask?: string,
  stayed?: PersonOnlyStays,
) {
  if (yield* PersonGate.allows(settingStep(key, stayed))) return undefined
  const { participant } = yield* CurrentInvocation
  const also = stayed === undefined || (yield* PersonGate.decides) !== 'full-access' ? '' : ' It stays a person’s also in full access.'

  return yield* SettingsRehearsal.refuse({
    message: `${participant.kind} "${participant.id}" cannot change ${key}`,
    hint: `Only a person changes what they are asked and which profile applies.${also} ${nextStep(key, ask)}`,
  })
})

/**
 * Every marked setting a write changes, asked for one by one: the first refusal, or the settings the gate let through.
 * `except`: settings already let through, not asked again nor returned.
 */
const refusalOfChanges = Effect.fn('person settings changes check')(function* (options: {
  readonly catalog: ReadonlyArray<Marked>
  readonly profile: boolean
  readonly before: JsonObject | undefined
  readonly after: JsonObject
  readonly except?: ReadonlySet<string>
}) {
  const seen = new Set<string>(options.except)
  const passed: Array<string> = []
  for (let key = changed({ ...options, except: seen }); key !== undefined; key = changed({ ...options, except: seen })) {
    const refused = yield* refusal(key, asks(options.catalog, key), stays(options.catalog, key))
    if (refused !== undefined) return { refused, passed: [] }
    seen.add(key)
    passed.push(key)
  }

  return { refused: undefined, passed }
})

/** After the write: tells the owner their agent in full access changed these settings. A person's write tells nobody. */
const tellChanged = (keys: ReadonlyArray<string>) => Effect.forEach(keys, key => PersonGate.tell(settingStep(key)), { discard: true })

/**
 * `refusal` for a writer that saves through the guarded store: the one write a person's yes covers passes here, because
 * the store holds it to the value they were shown.
 */
const refusalBeforeStore = (key: string, ask?: string, stayed?: PersonOnlyStays): Effect.Effect<PersonRefusal | undefined> =>
  Effect.flatMap(ApprovedSetting.current, allowed => (allowed !== undefined && allowed.key === key ? Effect.succeed(undefined) : refusal(key, ask, stayed)))

/** Where a setting an entry relies on sits in a configuration document. */
const reliedPath = (catalog: ReadonlyArray<Marked>, key: string): ReadonlyArray<string> => {
  const [entry = '', ...field] = key.split('.')
  if (!catalog.some(({ id }) => id === entry)) return key.split('.')

  return ['plugins', 'builtin', entry, ...(field[0] === 'enabled' ? field : ['config', ...field])]
}

/** What is read of the running configuration: each entry's own config. */
interface Running {
  readonly plugins: { readonly builtin: { readonly [id: string]: { readonly config?: Schema.Json } } }
}

interface Relied {
  readonly key: string
  readonly because: string
}

/** The settings entries rely on now, read from the running configuration: a change never decides whether it is asked about. */
const relied = (catalog: ReadonlyArray<Marked>, running: Running): ReadonlyArray<Relied> =>
  catalog.flatMap(({ id, asksWhile }) =>
    asksWhile === undefined || !asksWhile.when(running.plugins.builtin[id]?.config ?? {})
      ? []
      : asksWhile.settings.map(key => ({ key, because: asksWhile.because })),
  )

/** The first setting an entry relies on that two versions of one document disagree on. */
const changedRelied = (options: {
  readonly catalog: ReadonlyArray<Marked>
  readonly running: Running
  readonly profile: boolean
  readonly before: JsonObject | undefined
  readonly after: JsonObject
}): Relied | undefined => {
  const prefix = options.profile ? ['config'] : []

  return relied(options.catalog, options.running).find(({ key }) => {
    const path = [...prefix, ...reliedPath(options.catalog, key)]
    return !Equal.equals(at(options.before ?? {}, path), at(options.after, path))
  })
}

/** A person, and a server's own job nobody is there to answer for, are not asked; whoever acts for an agent is, as the agent. */
const isAsked = ({ kind, onBehalfOf }: Participant): boolean => {
  if (kind === 'human') return onBehalfOf !== undefined
  if (kind === 'service' || kind === 'webhook' || kind === 'worker') return onBehalfOf !== undefined && isAsked(onBehalfOf)
  if (kind === 'automation') return onBehalfOf === undefined || isAsked(onBehalfOf)

  return true
}

/** The question a change of `relied` asks first; none for a caller nobody is asked about, or once a person said yes. */
const question = Effect.fn('relied setting question')(function* (relied: Relied | undefined) {
  if (relied === undefined || (yield* CurrentApproval) !== undefined) return undefined
  const { participant } = yield* CurrentInvocation

  return isAsked(participant) ? `${participant.kind} "${participant.id}" wants to change ${relied.key} ${relied.because}` : undefined
})

/** Lets a change of a relied setting through once a person said yes; a guard that follows the change asks them instead. */
const questionBeforeStore = Effect.fn('relied setting check')(function* (relied: Relied | undefined) {
  const asked = yield* question(relied)
  if (asked === undefined || (yield* SettingsRehearsal.ask(asked))) return undefined
  const refused: PersonRefusal = {
    message: `${asked}, and nobody was asked`,
    hint: 'Make this change in a call of its own (`config.set`, `plugins.configure`), which asks the person first.',
  }

  return refused
})

/** The profile names something already refers to: a choice in the configuration, or another profile that builds on it. */
const referredTo = Effect.fn('profile references')(function* (options: {
  readonly store: ConfigStoreShape
  readonly project: string | null
  readonly requested: string | undefined
}) {
  const { store, project, requested } = options
  const places = project === null ? [null] : [null, project]
  const names = new Set<string>(requested === undefined ? [] : [requested])
  const add = (value: Schema.Json | undefined) => {
    if (typeof value === 'string') names.add(UserProfiles.parseExtendsEntry(value).name)
  }
  const targets: ReadonlyArray<ConfigTarget> = [{ scope: 'installation' }, ...(project === null ? [] : [{ scope: 'project' as const, project }])]
  for (const document of yield* Effect.forEach(targets, target => store.read(target))) {
    const profile = Option.getOrElse(document, (): JsonObject => ({}))['profile']
    if (!isObject(profile)) continue
    add(profile['default'])
    if (isObject(profile['projects'])) Object.values(profile['projects']).forEach(add)
  }
  const stored = yield* Effect.forEach(places, place =>
    Effect.flatMap(store.listProfiles({ project: place }), found =>
      Effect.forEach(found, name => Effect.map(store.read({ scope: 'profile', name, project: place }), document => ({ name, document }))),
    ),
  )
  for (const { name, document } of stored.flat()) {
    names.add(name)
    const { extends: parent, use } = Option.getOrElse(document, (): JsonObject => ({}))
    add(parent)
    if (Array.isArray(use)) use.forEach(add)
  }

  return names
})

/** A store that reads `document` at `target`: the configuration as a write, or a removal (`undefined`), would leave it. */
const readingAs = (store: ConfigStoreShape, target: ConfigTarget, document: JsonObject | undefined): ConfigStoreShape => ({
  ...store,
  read: each => (store.location(each) === store.location(target) ? Effect.succeed(Option.fromNullishOr(document)) : store.read(each)),
})

/** The profile each place of a configuration document chooses: `default`, and `projects.<project>` in the installation. */
const choices = (document: JsonObject | undefined): ReadonlyMap<string, string> => {
  const profile = at(document ?? {}, ['profile'])
  if (!isObject(profile)) return new Map()
  const projects = isObject(profile['projects']) ? Object.entries(profile['projects']).map(([project, name]) => [`projects.${project}`, name] as const) : []

  return new Map([['default', profile['default']] as const, ...projects].flatMap(([place, name]) => (typeof name === 'string' ? [[place, name] as const] : [])))
}

interface ProfileChange {
  readonly before: JsonObject
  readonly after: JsonObject
}

/**
 * What a write or a removal changes of the settings chosen profiles bring: one change per choice it makes differently,
 * and one for a profile whose composition it changes (a new profile counts once something refers to it). `undefined`
 * when a profile involved cannot be read.
 */
const profileChanges = Effect.fn('profile settings changes')(function* (options: {
  readonly store: ConfigStoreShape
  readonly project: string | null
  /**
   * The other projects whose profiles may load: a choice for the whole installation applies in each of them too.
   * `undefined` when which projects are trusted cannot be known.
   */
  readonly projects: Effect.Effect<ReadonlyArray<string> | undefined>
  readonly target: ConfigTarget
  readonly before: JsonObject | undefined
  readonly after: JsonObject | undefined
  readonly referred: Effect.Effect<ReadonlySet<string>, ConfigStoreFailure>
  /** Top-level config fields only the installation and a person's own profile may hold, by built-in id. */
  readonly homeSettings: HomeSettings
}) {
  const { store, target, before, after } = options
  const next = readingAs(store, target, after)
  // A profile is looked up in the project whose folder holds it: the one a `projects.<project>` choice or a project's own file names.
  const own = 'project' in target && target.project !== null ? target.project : options.project
  const settings = (over: ConfigStoreShape, name: string | undefined, project = own) =>
    profileSettings({ store: over, project, name, homeSettings: options.homeSettings })
  /**
   * The other projects that keep profiles of their own: there a home profile resolves with their copy of it, or of
   * one it builds on, beneath it. `undefined` when the projects or one of their folders cannot be listed; a folder that
   * is gone keeps none.
   */
  const keeping = Effect.fn('projects keeping profiles')(function* () {
    const projects = yield* options.projects
    if (projects === undefined) return undefined
    const others = projects.filter(project => project !== own)
    const listed = yield* Effect.forEach(others, project =>
      Effect.option(Effect.map(store.listProfiles({ project }), found => (found.length > 0 ? [project] : []))),
    )

    return listed.every(Option.isSome) ? listed.flatMap(each => Option.getOrElse(each, () => [])) : undefined
  })
  const compared: Array<readonly [Effect.Effect<JsonObject | undefined>, Effect.Effect<JsonObject | undefined>]> = []
  const unlisted = (): readonly [Effect.Effect<undefined>, Effect.Effect<undefined>] => [Effect.succeed(undefined), Effect.succeed(undefined)]
  if (target.scope === 'profile') {
    const recomposed =
      before === undefined ? (yield* options.referred).has(target.name) : composition.some(field => !Equal.equals(before[field], after?.[field]))
    const elsewhere = recomposed && target.project === null ? yield* keeping() : []
    if (recomposed) compared.push([settings(store, target.name), settings(next, target.name)])
    if (elsewhere === undefined) compared.push(unlisted())
    else for (const project of elsewhere) compared.push([settings(store, target.name, project), settings(next, target.name, project)])
  } else {
    const was = choices(before)
    const now = choices(after)
    for (const place of new Set([...was.keys(), ...now.keys()])) {
      const [from, to] = [was.get(place), now.get(place)]
      if (from === to) continue
      const project = place.startsWith('projects.') ? place.slice('projects.'.length) : own
      compared.push([settings(store, from, project), settings(store, to, project)])
      if (target.scope !== 'installation' || place !== 'default') continue
      const elsewhere = yield* keeping()
      if (elsewhere === undefined) compared.push(unlisted())
      else for (const other of elsewhere) compared.push([settings(store, from, other), settings(store, to, other)])
    }
  }
  const read = yield* Effect.forEach(compared, pair => Effect.all(pair))
  const changes = read.flatMap(([from, to]): ReadonlyArray<ProfileChange> => (from === undefined || to === undefined ? [] : [{ before: from, after: to }]))

  return changes.length === read.length ? changes : undefined
})

/**
 * The projects whose own profiles load: those a person granted and, when every project is trusted, every project this
 * installation knows. `undefined` when every project is trusted and the known ones cannot be read.
 */
const trustedProjects = Effect.fn('trusted projects')(function* (options: {
  readonly granted: Effect.Effect<ReadonlyArray<string>>
  readonly everyProject: Effect.Effect<boolean>
  readonly known: Effect.Effect<ReadonlyArray<string> | undefined>
}) {
  const granted = yield* options.granted
  if (!(yield* options.everyProject)) return granted
  const known = yield* options.known

  return known === undefined ? undefined : [...new Set([...granted, ...known])]
})

const catalogWithout = (catalog: ReadonlyArray<Marked>, key: string): ReadonlyArray<Marked> =>
  catalog.map(entry =>
    entry.personSettings === undefined ? entry : { ...entry, personSettings: entry.personSettings.filter(field => `${entry.id}.${field}` !== key) },
  )

/** The runtime's store as plugins write through it: a caller that is not a person cannot change a marked setting. */
const guarded = (options: {
  readonly store: ConfigStoreShape
  readonly catalog: ReadonlyArray<Marked>
  readonly running: Effect.Effect<Running>
  readonly project: string | null
  /** The profile this process was started with (`NOTRECODE_PROFILE`). */
  readonly requested: string | undefined
  /** The projects a person trusted, whose own profiles load there; `undefined` when they cannot be known. None by default. */
  readonly projects?: Effect.Effect<ReadonlyArray<string> | undefined>
}): ConfigStoreShape => {
  const { store, catalog } = options
  const refuse = (target: ConfigTarget, key: string) =>
    Effect.flatMap(refusal(key, asks(catalog, key), stays(catalog, key)), refused => Effect.as(failed(target, refused), [key]))
  const failed = (target: ConfigTarget, refused: PersonRefusal | undefined) =>
    refused === undefined ? Effect.void : Effect.fail(new ConfigStoreFailure({ location: store.location(target), ...refused }))
  /** The refusal itself comes first, so a person's write reads nothing more than before. */
  const unlessPerson = <A, E>(check: Effect.Effect<A, E>) =>
    Effect.flatMap(callerIsPerson, (person): Effect.Effect<A | undefined, E> => (person ? Effect.succeed(undefined) : check))
  /** A profile the change composes cannot be read: what it would bring is unknown, so only a person makes it. */
  const unreadable = Effect.flatMap(CurrentInvocation, ({ participant }) =>
    SettingsRehearsal.refuse<PersonRefusal>({
      message: `${participant.kind} "${participant.id}" cannot change which profile applies: a profile it brings in cannot be read`,
      hint: `${nextStep('profile.default', undefined)} \`notre doctor\` names the file that cannot be read.`,
    }),
  )

  /**
   * Each marked setting a write, or a removal (`after` undefined), changes, asked for: first those the profiles it
   * chooses or recomposes would change, then its own. The owner's agent in full access passes those that do not stay.
   */
  const judge = Effect.fn('person settings write check')(function* (target: ConfigTarget, before: JsonObject | undefined, after: JsonObject | undefined) {
    const profile = target.scope === 'profile'
    const allowed = yield* ApprovedSetting.current
    const prefix = profile ? ['config'] : []
    const path = allowed === undefined ? undefined : paths(catalog).find(marked => marked.key === allowed.key)?.path
    const covered =
      allowed !== undefined &&
      path !== undefined &&
      ApprovedSetting.covers(allowed, at(before ?? {}, [...prefix, ...path]), at(after ?? {}, [...prefix, ...path]))
    // The yes covers its own setting; every other marked one still needs a person. A yes to a profile covers what it brings.
    const rest = covered ? catalogWithout(catalog, allowed.key) : catalog
    const chosen =
      covered && allowed.key.startsWith('profile.')
        ? []
        : yield* profileChanges({
            store,
            project: options.project,
            projects: options.projects ?? Effect.succeed([]),
            target,
            before,
            after,
            referred: referredTo(options),
            homeSettings: HomeSettingsRules.of(catalog),
          })
    if (chosen === undefined) return { refused: yield* unreadable, passed: [] }
    const passed: Array<string> = []
    // In order: each asks only for what the ones before it did not already let through.
    // oxlint-disable-next-line effect-antislop/no-sequential-effect-yield-in-loop
    for (const change of [...chosen.map(each => ({ ...each, profile: false })), { before, after: after ?? {}, profile }]) {
      const result = yield* refusalOfChanges({ catalog: rest, ...change, except: new Set(passed) })
      if (result.refused !== undefined) return result
      passed.push(...result.passed)
    }

    return { refused: undefined, passed }
  })

  return SettingsRehearsal.kept({
    ...store,
    write: (target, document) =>
      Effect.flatMap(
        unlessPerson(
          Effect.gen(function* () {
            const profile = target.scope === 'profile'
            const before = Option.getOrUndefined(yield* store.read(target))
            const { refused, passed } = yield* judge(target, before, document)
            yield* failed(target, refused)
            if (passed.length > 0) return passed
            if (profile && before === undefined && (yield* referredTo(options)).has(target.name)) return yield* refuse(target, 'profile.default')
            // A profile nothing refers to yet changes nothing that runs.
            if (profile && before === undefined) return
            const running = yield* options.running
            yield* failed(target, yield* questionBeforeStore(changedRelied({ catalog, running, profile, before, after: document })))
          }),
        ),
        // Only the marked settings the gate let through come back: the owner is told once they are written.
        keys => Effect.tap(SettingsRehearsal.write(store.location(target), store.write(target, document)), () => tellChanged(keys ?? [])),
      ),
    // A removal clears every setting the document holds: each marked one is asked for, else the document itself.
    remove: target =>
      Effect.flatMap(
        unlessPerson(
          Effect.gen(function* () {
            const { refused, passed } = yield* judge(target, Option.getOrUndefined(yield* store.read(target)), undefined)
            yield* failed(target, refused)

            return passed.length > 0 ? passed : yield* refuse(target, target.scope === 'profile' ? 'profile.default' : 'approvals.mode')
          }),
        ),
        keys => Effect.tap(SettingsRehearsal.write(store.location(target), store.remove(target)), () => tellChanged(keys ?? [])),
      ),
  })
}

/**
 * A refusal as the verdict of a guard: said before anyone is asked, so nobody says yes to a call that is refused after it.
 * The write itself still checks: a guard sees the call, the write sees the file.
 */
const verdict = (refused: PersonRefusal | undefined): Verdict => (refused === undefined ? Verdict.allow : Verdict.deny(`${refused.message}. ${refused.hint}`))

export class PersonSettings {
  static readonly verdict = verdict
  static readonly paths = paths
  static readonly changed = changed
  static readonly refusal = refusal
  static readonly refusalBeforeStore = refusalBeforeStore
  static readonly asks = asks
  static readonly stays = stays
  static readonly refusalOfChanges = refusalOfChanges
  static readonly tellChanged = tellChanged
  static readonly guarded = guarded
  static readonly trustedProjects = trustedProjects
  static readonly relied = relied
  static readonly changedRelied = changedRelied
  static readonly question = question
  static readonly questionBeforeStore = questionBeforeStore
}
