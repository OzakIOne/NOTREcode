import * as NodeServices from '@effect/platform-node/NodeServices'
import { contribute } from '@notrecode/kernel/contribution'
import type { GenerationRejected } from '@notrecode/kernel/errors'
import { makeKernel } from '@notrecode/kernel/kernel'
import type { KernelShape } from '@notrecode/kernel/kernel-service'
import { defineOperation } from '@notrecode/kernel/operation'
import { definePlugin } from '@notrecode/kernel/plugin'
import { Base64 } from 'effect/encoding'
import { ChildProcessSpawner } from 'effect/process'
import { Effect, FileSystem, Path, Ref, Schema, type Scope } from 'effect'
import { approvedCommandPlugin } from '../src/plugin.ts'
import type { ApprovedCommandPrograms } from '../src/programs.ts'

/**
 * The stand-ins these tests talk to: a shell script where ssh would be, another where the approval window would be, and a
 * `config.set` that remembers what was saved. They speak the same lines the real programs do, so the plugin's own state
 * machine is what is tested, on a real kernel and real processes.
 */

const platform = NodeServices.layer

/** One live test: everything scoped, on the real Node services. */
export const live = <A, E>(body: Effect.Effect<A, E, FileSystem.FileSystem | Path.Path | ChildProcessSpawner.ChildProcessSpawner | Scope.Scope>) =>
  Effect.scoped(body).pipe(Effect.provide(platform))

/** A folder of this test's own, removed when the test ends. */
export const scratch = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const root = yield* fs.makeTempDirectoryScoped({ prefix: 'approved-command-test-' })

  return {
    root,
    path: (name: string) => `${root}/${name}`,
  }
})
export type Scratch = Effect.Success<typeof scratch>

/** One executable shell script, by absolute path: the stand-in for a program this plugin starts. */
export const script = (dir: Scratch, name: string, body: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const file = dir.path(name)
    yield* fs.writeFileString(file, `#!/bin/sh\n${body}\n`)
    yield* fs.chmod(file, 0o755)

    return file
  })

/** One POSIX shell word: single-quoted, with embedded quotes closed and escaped. */
export const word = (value: string) => `'${value.replaceAll("'", `'"'"'`)}'`

/** Every program and folder this plugin reads, all inside the test's folder. Nothing touches a real home. */
export const programsOf = (dir: Scratch, over: Partial<ApprovedCommandPrograms> = {}): ApprovedCommandPrograms => ({
  ssh: dir.path('ssh'),
  sh: '/bin/sh',
  hash: ['/usr/bin/shasum', '-a', '256'],
  platform: 'darwin',
  arch: 'arm64',
  data: dir.root,
  support: dir.path('support'),
  sources: dir.path('sources'),
  go: null,
  nix: null,
  connectSeconds: 5,
  exchangeMs: 20_000,
  ...over,
})

/**
 * The bytes the helper signs, exactly as `native/README.md` writes them: the header, then `name: value` lines ending in a
 * newline, the arguments in the order the helper builds them.
 */
export const signedRequest = (input: { readonly machine: string; readonly service: string; readonly number?: string; readonly seconds?: number }) => {
  const lines = [
    'notrecode-approved-command 1',
    `machine: ${input.machine}`,
    `machine-key: ${'ab'.repeat(32)}`,
    'run-as: root',
    'folder: /',
    'argument: /usr/bin/systemctl',
    'argument: --no-ask-password',
    'argument: --no-pager',
    'argument: restart',
    'argument: --',
    `argument: ${input.service}`,
    'asked-by-uid: 1000',
    `number: ${input.number ?? 'cd'.repeat(32)}`,
    `seconds: ${input.seconds ?? 120}`,
  ]
  return Base64.encode(`${lines.join('\n')}\n`)
}

/** The helper's `pending` line, as the plugin receives it from `connect`. */
export const pendingLine = (input: { readonly signed: string; readonly reason?: string }) =>
  JSON.stringify({ op: 'pending', request: input.signed, helperSignature: 'c2lnbmF0dXJl', reason: input.reason ?? 'the deploy needs it' })

/**
 * The helper's half of the talk in one script: it logs the request line, sends `pending`, logs the answer it gets, then
 * says whatever `say` holds — a `started`/`output`/`exit` run, a refusal, an unsupported field, or nothing at all.
 * `after` holds shell lines that print nothing (`sleep 20` keeps the connection open).
 */
export const helperScript = (input: {
  readonly log: string
  readonly pending: string
  readonly say: ReadonlyArray<string>
  readonly after?: ReadonlyArray<string>
}) =>
  [
    'read -r request',
    `printf '%s\\n' "$request" >> ${word(input.log)}`,
    `printf '%s\\n' ${word(input.pending)}`,
    'read -r answer',
    `printf '%s\\n' "$answer" >> ${word(input.log)}`,
    ...input.say.map(line => `printf '%s\\n' ${word(line)}`),
    ...(input.after ?? []),
  ].join('\n')

/** The approval window's half: it logs the pending line it was given and answers once. */
export const windowScript = (input: { readonly log: string; readonly answer: string }) =>
  ['read -r given', `printf '%s\\n' "$given" > ${word(input.log)}`, `printf '%s\\n' ${word(input.answer)}`].join('\n')

/** What `config.set` was given, so a test can see that a machine was saved — or that nothing was written. */
export interface ConfigWrite {
  readonly key: string
  readonly value: Schema.Json
}

const configSet = defineOperation({
  id: 'config.set',
  kind: 'mutation',
  description: 'test: remembers what the settings would hold',
  input: Schema.Struct({ key: Schema.String, value: Schema.Json }),
  output: Schema.Json,
})

const configStandIn = (writes: Ref.Ref<ReadonlyArray<ConfigWrite>>) =>
  definePlugin({
    id: 'config-stand-in',
    version: '1.0.0',
    operations: [configSet],
    setup: Effect.succeed([
      contribute(configSet).impl({
        name: 'stand-in',
        run: input => Ref.update(writes, all => [...all, { key: input.key, value: input.value }]).pipe(Effect.as(null)),
      }),
    ]),
  })

/** One kernel per test: the plugin under test and whatever it needs to reach the settings. */
export const boot = (input: {
  readonly dir: Scratch
  readonly programs: ApprovedCommandPrograms
  readonly machines: Readonly<Record<string, { readonly ssh: string }>>
  readonly writes?: Ref.Ref<ReadonlyArray<ConfigWrite>>
}): Effect.Effect<KernelShape, GenerationRejected, FileSystem.FileSystem | Path.Path | ChildProcessSpawner.ChildProcessSpawner | Scope.Scope> =>
  Effect.gen(function* () {
    const extras = input.writes === undefined ? [] : [configStandIn(input.writes)]
    return yield* makeKernel([approvedCommandPlugin({ machines: input.machines }, input.programs), ...extras])
  })
