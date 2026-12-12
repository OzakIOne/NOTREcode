import { Config, Effect, Option, Schedule } from 'effect'
import { Host } from './host.ts'

/**
 * The pid of the test run that owns this process, set by the leak check's global setup (`tooling/test-leaks/global.ts`)
 * in the vitest main process and inherited by every child a test spawns. Internal; no installation sets it.
 */
export const testOwnerVariable = 'NOTRECODE_TEST_OWNER_PID'

/**
 * The loss of the test run that started this server, or `None` outside a test run.
 *
 * A scoped spawn kills its child when the test's scope closes, but a run that is itself killed (a lander timeout, the
 * OOM killer, a cancelled job) runs no finalizer: its `mao serve` and dev servers were reparented to init and kept
 * gigabytes in swap for days (2026-12-10). The completed effect is the owner gone; the caller races it against its whole
 * serving scope, so the listener and the home's claim go through the same finalizers a stop signal runs.
 */
export const testOwnerLoss: Effect.Effect<Option.Option<Effect.Effect<void>>> = Effect.gen(function* () {
  const owner = yield* Config.option(Config.Int(testOwnerVariable)).pipe(Effect.orElseSucceed(() => Option.none<number>()))
  if (Option.isNone(owner) || owner.value <= 1) return Option.none<Effect.Effect<void>>()
  const host = yield* Host
  return Option.some(host.isAlive(owner.value).pipe(Effect.repeat({ schedule: Schedule.spaced('1 second'), while: alive => alive }), Effect.asVoid))
})

/**
 * The environment entry a bench or check entry point gives each server it spawns, so the server goes with the process
 * that started it however that process ends. A run that already has an owner (a bench started by a test) keeps it.
 */
export const testOwnerEnv: Effect.Effect<Readonly<Record<string, string>>> = Effect.gen(function* () {
  const host = yield* Host
  return { [testOwnerVariable]: (yield* host.env)[testOwnerVariable] ?? String(host.pid) }
})
