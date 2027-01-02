import { configGet, configSet } from '@notrecode/config/contracts'
import { contribute } from '@notrecode/kernel/contribution'
import { Kernel, type KernelShape } from '@notrecode/kernel/kernel-service'
import { definePlugin } from '@notrecode/kernel/plugin'
import { whenLoaded } from '@notrecode/kernel/when-loaded'
import { exposeTools } from '@notrecode/runtime-contracts/exposure'
import { Effect, Option, Result, Schema } from 'effect'
import {
  type KeyBinding,
  KeyBindingList,
  type ShortcutLayer,
  ShortcutFailed as ShortcutFailedError,
  ShortcutRefused as ShortcutRefusedError,
  type ShortcutRefusal as Refusal,
  shortcutsCheck,
  shortcutsList,
  shortcutsRemove,
  shortcutsSet,
  operations,
} from './contracts.ts'
import { shortcutsExposures } from './exposures.ts'
import { strokeRefusal } from './strokes.ts'

const bindingsKey = 'shortcuts.bindings'
const maxAttempts = 8

const decodeBindings = Schema.decodeUnknownOption(KeyBindingList)
const decodeProfiles = Schema.decodeUnknownOption(Schema.Struct({ active: Schema.NullOr(Schema.Struct({ source: Schema.String })) }))

const ErrorFields = Schema.Struct({
  message: Schema.optionalKey(Schema.String),
  hint: Schema.optionalKey(Schema.String),
  reason: Schema.optionalKey(Schema.String),
  _tag: Schema.optionalKey(Schema.String),
})
const decodeErrorFields = Schema.decodeUnknownOption(ErrorFields)

const fieldOf = (error: unknown, name: 'message' | 'hint' | 'reason' | '_tag'): string | undefined => {
  const decoded = decodeErrorFields(error)
  return Option.isSome(decoded) ? decoded.value[name] : undefined
}

/**
 * What the caller reads. A guard of the installation refused the write (`OperationDenied`, its reason naming who may set
 * it): that is a refusal, not a failure, and it keeps the reason. Everything else is refused when the value itself was
 * refused, and failed otherwise.
 */
const errorOf = (error: unknown, fallback: string, hint: string): ShortcutFailedError | ShortcutRefusedError => {
  const tag = fieldOf(error, '_tag') ?? ''
  if (tag === 'OperationDenied') {
    const reason = fieldOf(error, 'reason') ?? fallback
    return new ShortcutRefusedError({
      message: reason,
      hint: 'The shortcuts of the installation are set by an owner or an admin of the organization: ask one of them to change it.',
    })
  }
  const message = fieldOf(error, 'message') ?? fallback
  const next = fieldOf(error, 'hint') ?? hint
  if (tag === 'ConfigValueInvalid' || tag === 'ConfigScopeRefused' || tag === 'ConfigKeyUnknown') return new ShortcutRefusedError({ message, hint: next })
  return new ShortcutFailedError({ message, hint: next })
}

interface ReadState {
  readonly bindings: KeyBindingList
  readonly raw: Schema.Json
  readonly layer: ShortcutLayer
  readonly hasProfile: boolean
  readonly expected: Schema.Json | null
}

const readState = Effect.fn('shortcuts read')(function* (kernel: KernelShape): Effect.fn.Return<ReadState, ShortcutFailedError | ShortcutRefusedError> {
  const read = yield* kernel
    .invoke(configGet, { key: bindingsKey })
    .pipe(Effect.mapError(error => errorOf(error, 'reading shortcuts failed', 'Check `notre config get shortcuts.bindings`, then retry.')))
  const setting = read.settings[0]
  if (setting === undefined)
    return yield* new ShortcutFailedError({
      message: 'shortcuts.bindings is not registered, so the list cannot be read',
      hint: 'Load the config built-in and enable shortcuts, then retry.',
    })
  const decoded = decodeBindings(setting.value)
  if (Option.isNone(decoded) && setting.value !== null)
    return yield* new ShortcutFailedError({
      message: 'the stored shortcuts.bindings cannot be read',
      hint: 'Repair it with `notre config set shortcuts.bindings <value>`, or reset it in Settings › Keyboard shortcuts.',
    })
  const bindings: KeyBindingList = Option.isSome(decoded) ? decoded.value : []
  const layer: ShortcutLayer = setting.source === 'profile' ? 'profile' : 'installation'
  const expected: Schema.Json | null = setting.source === 'profile' || setting.source === 'installation' ? setting.value : null
  const hasProfile = yield* kernel.invokeEncoded('profiles.list', {}).pipe(
    Effect.map(encoded => {
      const profiles = decodeProfiles(encoded)
      return Option.isSome(profiles) && profiles.value.active?.source === 'home'
    }),
    Effect.orElseSucceed(() => false),
  )

  return { bindings, raw: setting.value, layer, hasProfile, expected }
})

export const shortcutsPlugin = () =>
  definePlugin({
    id: 'shortcuts',
    version: '0.1.0',
    operations,
    setup: Effect.sync(() => {
      const list = Effect.gen(function* () {
        const kernel = yield* Kernel
        const state = yield* readState(kernel)

        return { bindings: state.bindings.map(binding => ({ ...binding, layer: state.layer })), hasProfile: state.hasProfile }
      })

      const check = (input: { readonly keys: ReadonlyArray<string>; readonly exceptId?: string | undefined }) =>
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const state = yield* readState(kernel)
          const holders = state.bindings.filter(binding => binding.id !== input.exceptId && binding.keys.some(key => input.keys.includes(key)))
          const refusal: Refusal | null = input.keys.map(strokeRefusal).find(each => each !== undefined) ?? null

          return { keys: [...input.keys], holders, refusal }
        })

      const set = (binding: KeyBinding) =>
        Effect.gen(function* () {
          const kernel = yield* Kernel
          for (let attempt = 0; attempt < maxAttempts; attempt++) {
            const state = yield* readState(kernel)
            const index = state.bindings.findIndex(each => each.id === binding.id)
            const next: KeyBindingList = index === -1 ? [...state.bindings, binding] : state.bindings.map((each, at) => (at === index ? binding : each))
            const attempted = yield* Effect.result(kernel.invoke(configSet, { key: bindingsKey, value: next, expected: state.expected }))
            if (Result.isFailure(attempted)) {
              if (fieldOf(attempted.failure, '_tag') === 'ConfigChanged') continue
              return yield* errorOf(attempted.failure, 'saving the shortcut failed', 'Check `notre config get shortcuts.bindings`, then retry.')
            }
            return {
              binding,
              bindings: next,
              layer: attempted.success.scope === 'profile' ? ('profile' as const) : ('installation' as const),
              generation: attempted.success.live?.generation ?? null,
            }
          }
          return yield* new ShortcutFailedError({
            message: 'shortcuts changed while this one was being saved',
            hint: 'Try again; another change kept writing the list.',
          })
        })

      const remove = (id: string) =>
        Effect.gen(function* () {
          const kernel = yield* Kernel
          for (let attempt = 0; attempt < maxAttempts; attempt++) {
            const state = yield* readState(kernel)
            if (!state.bindings.some(each => each.id === id)) return { id, removed: false, bindings: state.bindings, layer: state.layer, generation: null }
            const remaining = state.bindings.filter(each => each.id !== id)
            const attempted = yield* Effect.result(kernel.invoke(configSet, { key: bindingsKey, value: remaining, expected: state.expected }))
            if (Result.isFailure(attempted)) {
              if (fieldOf(attempted.failure, '_tag') === 'ConfigChanged') continue
              return yield* errorOf(attempted.failure, 'removing the shortcut failed', 'Check `notre config get shortcuts.bindings`, then retry.')
            }
            return {
              id,
              removed: true,
              bindings: remaining,
              layer: attempted.success.scope === 'profile' ? ('profile' as const) : ('installation' as const),
              generation: attempted.success.live?.generation ?? null,
            }
          }
          return yield* new ShortcutFailedError({
            message: 'shortcuts changed while this one was being removed',
            hint: 'Try again; another change kept writing the list.',
          })
        })

      return [
        contribute(shortcutsList).impl({ name: 'config', run: () => list }),
        contribute(shortcutsCheck).impl({ name: 'config', run: input => check(input) }),
        contribute(shortcutsSet).impl({ name: 'config', run: input => set(input.binding) }),
        contribute(shortcutsRemove).impl({ name: 'config', run: input => remove(input.id) }),
        whenLoaded(exposeTools({ name: 'shortcuts', entries: shortcutsExposures })),
      ]
    }),
  })
