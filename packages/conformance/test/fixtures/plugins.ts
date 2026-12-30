import { contribute } from '@notrecode/kernel/contribution'
import { invoke } from '@notrecode/kernel/kernel-service'
import { type AnyOperation, defineOperation, PlainOptIn } from '@notrecode/kernel/operation'
import { definePlugin } from '@notrecode/kernel/plugin'
import { exposeTools } from '@notrecode/runtime-contracts/exposure'
import { Effect, Schema } from 'effect'

class NoteNotFound extends Schema.TaggedError<NoteNotFound>()('NoteNotFound', { id: Schema.String, hint: Schema.String }) {}
class Bare extends Schema.TaggedError<Bare>()('Bare', { id: Schema.String }) {}

const Note = Schema.Struct({ id: Schema.String, text: Schema.String })

const notesList = defineOperation({
  id: 'notes.list',
  kind: 'query',
  description: 'Every note.',
  input: Schema.Struct({}),
  output: Schema.Array(Note),
})

const notesAdd = defineOperation({
  id: 'notes.add',
  kind: 'mutation',
  description: 'Adds a note. Runs only when the user asked.',
  input: Schema.Struct({ text: Schema.String }),
  output: Note,
})

const notesRemove = defineOperation({
  id: 'notes.remove',
  kind: 'mutation',
  description: 'Removes a note. Destructive: requires confirm: true. Runs only when the user asked.',
  input: Schema.Struct({ id: Schema.String, confirm: Schema.Literal(true) }),
  output: Schema.Struct({ removed: Schema.Boolean }),
  error: NoteNotFound,
})

/** A conforming plugin: every check passes. */
export const goodPlugin = definePlugin({
  id: 'notes',
  version: '1.0.0',
  operations: [notesList, notesAdd, notesRemove],
  setup: Effect.sync(() => {
    const notes: Array<typeof Note.Type> = []
    return [
      contribute(notesList).impl({ name: 'memory', run: () => Effect.succeed([...notes]) }),
      contribute(notesAdd).impl({
        name: 'memory',
        run: input =>
          Effect.sync(() => {
            const note = { id: String(notes.length + 1), text: input.text }
            notes.push(note)
            return note
          }),
      }),
      contribute(notesRemove).impl({
        name: 'memory',
        run: input => {
          const index = notes.findIndex(note => note.id === input.id)
          if (index === -1) return Effect.fail(new NoteNotFound({ id: input.id, hint: 'List the notes with notes.list and pass one of their ids.' }))
          notes.splice(index, 1)
          return Effect.succeed({ removed: true })
        },
      }),
      exposeTools({
        name: 'notes',
        entries: [
          { _tag: 'Tool', operation: 'notes.list' },
          { _tag: 'Tool', operation: 'notes.add' },
          { _tag: 'Tool', operation: 'notes.remove', destructive: true },
        ],
      }),
    ]
  }),
})

const silentWrite = defineOperation({ id: 'bad.write', kind: 'mutation', description: 'Writes something.', input: Schema.Struct({}), output: Schema.Void })
const wipe = defineOperation({
  id: 'bad.wipe',
  kind: 'mutation',
  description: 'Wipes. Runs only when the user asked.',
  input: Schema.Struct({}),
  output: Schema.Void,
})
const hintless = defineOperation({ id: 'bad.find', kind: 'query', description: 'Finds.', input: Schema.Struct({}), output: Schema.Void, error: Bare })
const unclassified = defineOperation({ id: 'bad.hidden', kind: 'query', description: 'Nobody exposes it.', input: Schema.Struct({}), output: Schema.Void })
const unserializable = defineOperation({
  id: 'bad.opaque',
  kind: 'query',
  description: 'Takes a value with no JSON form.',
  input: Schema.declare((value: unknown): value is symbol => typeof value === 'symbol'),
  output: Schema.Void,
})

/** One operation per contract check, each breaking exactly that check. */
export const badContractsPlugin = definePlugin({
  id: 'bad',
  version: '1.0.0',
  operations: [silentWrite, wipe, hintless, unclassified, unserializable],
  setup: Effect.succeed([
    contribute(silentWrite).impl({ name: 'noop', run: () => Effect.void }),
    contribute(wipe).impl({ name: 'noop', run: () => Effect.void }),
    contribute(hintless).impl({ name: 'noop', run: () => Effect.void }),
    contribute(unclassified).impl({ name: 'noop', run: () => Effect.void }),
    contribute(unserializable).impl({ name: 'noop', run: () => Effect.void }),
    exposeTools({
      name: 'bad',
      entries: [
        { _tag: 'Tool', operation: 'bad.write' },
        { _tag: 'Tool', operation: 'bad.wipe', destructive: true },
        { _tag: 'Tool', operation: 'bad.find' },
        { _tag: 'Internal', operation: 'bad.opaque', reason: 'fixture' },
      ],
    }),
  ]),
})

/**
 * A third-party plugin written before M72 (D170): its destructive opt-in is a `true`-only field under another name, not
 * declared `ConfirmOptIn`. It is still an explicit opt-in nobody sets by leaving a field out, so it passes with a warning
 * that `--yes` no longer sets it; a declared plain opt-in (`unredacted`) is no confirmation, so `legacy.ship` fails.
 */
const legacyPurge = defineOperation({
  id: 'legacy.purge',
  kind: 'mutation',
  description: 'Purges the cache; without `apply: true` it only previews. Runs only when the user asked.',
  input: Schema.Struct({ apply: Schema.optionalKey(Schema.Literal(true)) }),
  output: Schema.Void,
})
const legacyShip = defineOperation({
  id: 'legacy.ship',
  kind: 'mutation',
  description: 'Ships the archive away. Runs only when the user asked.',
  input: Schema.Struct({ unredacted: Schema.optionalKey(PlainOptIn) }),
  output: Schema.Void,
})

export const legacyOptInPlugin = definePlugin({
  id: 'legacy',
  version: '1.0.0',
  operations: [legacyPurge, legacyShip],
  setup: Effect.succeed([
    contribute(legacyPurge).impl({ name: 'noop', run: () => Effect.void }),
    contribute(legacyShip).impl({ name: 'noop', run: () => Effect.void }),
    exposeTools({
      name: 'legacy',
      entries: [
        { _tag: 'Tool', operation: 'legacy.purge', destructive: true },
        { _tag: 'Tool', operation: 'legacy.ship', destructive: true },
      ],
    }),
  ]),
})

/**
 * Each closes a device and powers it off only with a field true. Only `power.close` leaves that to the caller: the others
 * fill the field in themselves, announce a default, name a field the input lacks, or never tie the question to it.
 */
const powersOff = (id: string, options: { readonly input: Schema.Codec<unknown, unknown>; readonly asksAs?: NonNullable<AnyOperation['asksAs']> }) =>
  defineOperation({
    id: `power.${id}`,
    kind: 'mutation',
    asksAs: { does: 'powers a device off', onlyWith: ['shutdown'] },
    description: 'Closes a device. Runs only when the user asked.',
    output: Schema.Void,
    ...options,
  })
const optedIn = Schema.Struct({ shutdown: Schema.optionalKey(Schema.Boolean) })
const powerOperations = [
  powersOff('close', { input: optedIn }),
  powersOff('decodedDefault', { input: Schema.Struct({ shutdown: Schema.Boolean.pipe(Schema.withDecodingDefaultKey(Effect.succeed(true))) }) }),
  powersOff('builtDefault', { input: Schema.Struct({ shutdown: Schema.Boolean.pipe(Schema.withConstructorDefault(Effect.succeed(true))) }) }),
  powersOff('announcedDefault', { input: Schema.Struct({ shutdown: Schema.optionalKey(Schema.Boolean.annotate({ default: true })) }) }),
  powersOff('unknownField', { input: Schema.Struct({ powerOff: Schema.optionalKey(Schema.Boolean) }) }),
  powersOff('oneOfTwo', { input: optedIn, asksAs: { does: 'powers a device off', onlyWith: ['shutdown', 'force'] } }),
  powersOff('alwaysAsks', { input: optedIn, asksAs: 'closes a device' }),
  powersOff('asksUnless', { input: optedIn, asksAs: { does: 'powers a device off', unless: 'shutdown' } }),
]

export const powerPlugin = definePlugin({
  id: 'power',
  version: '1.0.0',
  operations: powerOperations,
  setup: Effect.succeed([
    ...powerOperations.map(operation => contribute(operation).impl({ name: 'noop', run: () => Effect.void })),
    exposeTools({ name: 'power', entries: powerOperations.map(({ id }) => ({ _tag: 'Tool' as const, operation: id, destructive: true })) }),
  ]),
})

const ping = defineOperation({ id: 'flaky.ping', kind: 'query', description: 'Pings.', input: Schema.Struct({}), output: Schema.String })

/** Keeps a registry outside its setup: the second load collides with what the first left behind. */
const registered = new Set<string>()
export const reloadUnsafePlugin = definePlugin({
  id: 'flaky',
  version: '1.0.0',
  operations: [ping],
  setup: Effect.gen(function* () {
    if (registered.has('flaky')) return yield* Effect.fail(new Error('flaky is already registered'))

    registered.add('flaky')
    return [
      contribute(ping).impl({ name: 'ping', run: () => Effect.succeed('pong') }),
      exposeTools({ name: 'flaky', entries: [{ _tag: 'Tool', operation: 'flaky.ping' }] }),
    ]
  }),
})

const needs = defineOperation({ id: 'needy.count', kind: 'query', description: 'Counts the notes.', input: Schema.Struct({}), output: Schema.Number })

/** Calls `notes.list` from its implementation: it works only when the notes plugin is loaded beside it. */
export const needsNotesPlugin = definePlugin({
  id: 'needy',
  version: '1.0.0',
  operations: [needs],
  setup: Effect.succeed([
    contribute(needs).impl({ name: 'count', run: () => Effect.map(invoke(notesList, {}), notes => notes.length) }),
    exposeTools({ name: 'needy', entries: [{ _tag: 'Tool', operation: 'needy.count' }] }),
  ]),
})
