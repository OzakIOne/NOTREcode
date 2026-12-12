#!/usr/bin/env node
import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Clock, Config, Console, Effect, Layer, Runtime, Schema } from 'effect'
import { SecureRandom, Signature } from 'effect/crypto'
import { type Entry, type Signer, Stores } from './store.ts'

/**
 * The CI writer's one step: prove the signing key this job was given can sign, without printing it.
 *
 * CI holds its key in the CI secret store, never in the repository and never in a file the job writes: the two variables
 * `NOTRECODE_CACHE_SIGNER` (the name `trusted-keys.json` lists) and `NOTRECODE_CACHE_SIGNING_KEY` (the base64 Ed25519 seed)
 * are the whole interface, and this script is the check a workflow runs before the gates so a missing or malformed secret
 * fails as itself instead of leaving unsigned results nobody can accept. `tooling/cache/main.ts` signs the passes a gate
 * stores with the same two variables.
 *
 * The one manual step is the owner's: generate the key once with `node tooling/cache/main.ts keygen --name <ci> --write`
 * on a machine that keeps it, put the printed seed in the CI secret named `NOTRECODE_CACHE_SIGNING_KEY` (and the name in
 * `NOTRECODE_CACHE_SIGNER`), and commit its public key to `tooling/cache/trusted-keys.json`.
 */

const usage = `node tooling/cache/ci-sign.ts

Checks the CI signing key this job was given and signs a probe entry with it, so a workflow fails on a missing secret
before it stores anything. Reads NOTRECODE_CACHE_SIGNER and NOTRECODE_CACHE_SIGNING_KEY from the environment only;
neither value is echoed, and the seed is never written anywhere.`

class CiSignFailure extends Schema.TaggedError<CiSignFailure>()('CiSignFailure', { message: Schema.String, hint: Schema.String }) {
  override readonly [Runtime.errorExitCode] = 1
  override readonly [Runtime.errorReported] = false
}

const environment = Config.all({
  signer: Config.String('NOTRECODE_CACHE_SIGNER').pipe(Config.withDefault('')),
  seed: Config.String('NOTRECODE_CACHE_SIGNING_KEY').pipe(Config.withDefault('')),
})

const signerName = Schema.String.check(Schema.isPattern(/^[a-z0-9][a-z0-9._-]{0,63}$/u))

const missingKey = () =>
  new CiSignFailure({
    message: 'this job has no cache signing key, so any pass it stored would be signed by nothing and no gate could accept it',
    hint: 'Add the CI secret `NOTRECODE_CACHE_SIGNING_KEY` (the base64 seed from `node tooling/cache/main.ts keygen --name <ci> --write`) and `NOTRECODE_CACHE_SIGNER` (that name), and commit its public key to tooling/cache/trusted-keys.json.',
  })

/** A headless writer: the name and seed arrive from the environment, so no file and no prompt is involved. */
const signerOf = (input: { readonly signer: string; readonly seed: string }) =>
  Effect.gen(function* () {
    if (input.signer === '' || input.seed === '') return yield* missingKey()
    const name = yield* Schema.decodeUnknownEffect(signerName)(input.signer).pipe(
      Effect.mapError(
        () =>
          new CiSignFailure({
            message: `NOTRECODE_CACHE_SIGNER is not a machine name: ${input.signer.slice(0, 64)}`,
            hint: 'Use lowercase letters, digits, dot, dash and underscore, at most 64 characters: the name trusted-keys.json lists.',
          }),
      ),
    )
    if (!/^[A-Za-z0-9+/]+={0,2}$/u.test(input.seed))
      return yield* new CiSignFailure({
        message: 'NOTRECODE_CACHE_SIGNING_KEY is not the base64 seed a keygen wrote',
        hint: 'Store the `seed` field of the signer file verbatim: `node tooling/cache/main.ts keygen --name <ci> --write` prints a file whose `seed` is that value.',
      })
    return { name, seed: Uint8Array.from(atob(input.seed), character => character.charCodeAt(0)) } satisfies Signer
  })

/** The entry that is signed: a real one, shaped like the pass a gate would store, with a value no cache would keep. */
const probe = Effect.map(Clock.currentTimeMillis, millis => {
  const entry: Entry = {
    version: 1,
    key: 'ci-sign-probe',
    task: 'ci-sign',
    ok: true,
    millis: 0,
    at: new Date(millis).toISOString(),
    log: 'the CI signing key works',
  }
  return entry
})

const crypto = Signature.layerWebCrypto.pipe(Layer.provide(SecureRandom.layerWebCrypto))

const program = Effect.gen(function* () {
  const config = yield* environment
  const signer = yield* signerOf(config)
  const entry = yield* probe
  const signed = yield* Stores.sign({ entry, signer }).pipe(
    Effect.provide(crypto),
    Effect.mapError(
      cause =>
        new CiSignFailure({
          message: `the CI signing key could not sign: ${cause.message}`,
          hint: 'Regenerate the key with `node tooling/cache/main.ts keygen --name <ci> --write`, replace the CI secret and the committed public key in the same commit.',
        }),
    ),
  )
  // One JSON line per step, the way `tooling/cache/main.ts` reports: the name and the fact, never the key or the signature.
  yield* Console.log(JSON.stringify({ signer: signed.signer, task: signed.task, signed: signed.signature !== undefined }))
}).pipe(
  Effect.catchTag('CiSignFailure', failure =>
    Effect.gen(function* () {
      yield* Console.error(`${failure.message}\n  fix: ${failure.hint}\n\n${usage}`)
      return yield* Effect.fail(failure)
    }),
  ),
)

NodeRuntime.runMain(program.pipe(Effect.provide(NodeServices.layer)))
