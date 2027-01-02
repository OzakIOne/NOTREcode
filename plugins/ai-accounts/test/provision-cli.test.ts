import { assert, describe, it } from '@effect/vitest'
import * as NodeServices from '@effect/platform-node/NodeServices'
import {
  Caller,
  type CallerShape,
  type CliCommand,
  CliFailure,
  CliSettings,
  type CliSettingsShape,
  Confirm,
  type ConfirmOptions,
  failure,
  Output,
  type OutputShape,
  Server,
  type ServerShape,
} from '@notrecode/cli-plugin'
import { contribute } from '@notrecode/kernel/contribution'
import { WireError } from '@notrecode/kernel/errors'
import { type Invocation, withInvocation } from '@notrecode/kernel/invocation'
import { type KernelShape } from '@notrecode/kernel/kernel-service'
import { definePlugin } from '@notrecode/kernel/plugin'
import { devicesList } from '@notrecode/relay/contracts'
import { Config, Effect, FileSystem, Path, Ref, Schema, Stream } from 'effect'
import { accountsAdd } from '../src/contracts.ts'
import { accountsProvisionList } from '../src/provision-contracts.ts'
import { approveCommand, listCommand, planCommand, revokeCommand, sendCommand } from '../src/cli/provision.ts'
import { sentinel, accountsKernel } from './harness.ts'

/** The installation owner is the local participant; an agent reaches the same installation as itself. */
const as = (id: string, kind: 'human' | 'agent' = 'human'): Invocation => ({ participant: { id, kind }, scope: {}, correlationId: `corr-${id}` })
const owner = as('local')
const agent = as('claude', 'agent')

/** A paired machine, as the pairing registry reports one. */
const laptop = { id: 'device-laptop', name: 'Work laptop', confirmedAt: 1_000 }

/**
 * The machines `devices.list` answers with. It stands in for the relay, which needs a live WebSocket to pair a real
 * device; everything else runs against the real kernel, SQLite, account store and provisioning store.
 */
const pairingRegistry = definePlugin({
  id: 'test-pairing-registry',
  version: '0.0.0',
  operations: [devicesList],
  setup: Effect.succeed([
    contribute(devicesList).impl({
      name: 'fixture',
      run: () =>
        Effect.succeed({
          devices: [laptop].map(machine => ({
            id: machine.id,
            did: `did:key:${machine.id}`,
            name: machine.name,
            expose: ['@default'],
            expiresAt: null,
            approve: false,
            owner: false,
            ownerGrantedAt: null,
            ownerGrantedBy: null,
            confirmedAt: machine.confirmedAt,
            sas: null,
            createdAt: 1,
            lastSeenAt: null,
            revokedAt: null,
          })),
        }),
    }),
  ]),
})

/** A kernel with the accounts plugin, the machine above, and one Mistral API-key account holding `sentinel`. */
const provisionKernel = Effect.gen(function* () {
  const built = yield* accountsKernel({ plugins: [pairingRegistry] })
  const account = yield* built.kernel.invoke(accountsAdd, { kind: 'api', provider: 'mistral', secret: 'secret:PROVISION_TEST_KEY' })

  return { kernel: built.kernel, account: account.id }
})

/** What a call may fail with: a refusal this plugin's operations answer, or one the command renders. */
const MessageOf = Schema.decodeUnknownOption(Schema.Struct({ message: Schema.String, hint: Schema.String }))

/** The `CliFailure` the CLI prints, from whatever the operation answered: its own message and hint, never a code. */
const rendered = (error: unknown): CliFailure => {
  const decoded = MessageOf(error)
  return decoded._tag === 'Some' ? failure(decoded.value.message, decoded.value.hint) : failure('the call failed', 'Run `notre doctor`, then try again.')
}

const never = failure('the command opens nothing here', 'None.')

/** The CLI's caller over this process's kernel, as the owner or as an agent shell would reach it. */
const callerFor = (kernel: KernelShape, who: Invocation): CallerShape => ({
  remote: false,
  invoke: (operation, input) => kernel.invoke(operation, input).pipe(withInvocation(who), Effect.mapError(rendered)),
  // The operation's own refusal stays typed, as the CLI's caller keeps it: only the kernel's own errors are rendered.
  invokeTyped: (operation, input) =>
    kernel.invoke(operation, input).pipe(
      withInvocation(who),
      Effect.mapError(error => (Schema.is(WireError)(error) ? rendered(error) : error)),
    ),
  invokeEncoded: () => Effect.fail(never),
  stream: () => Stream.fail(never),
  streamEncoded: () => Stream.fail(never),
})

/** stdout as a test collects it: status and diagnostics carry the same `!` marker the other recorded commands use. */
const capture = Effect.gen(function* () {
  const lines = yield* Ref.make<ReadonlyArray<string>>([])

  const push = (text: string) => Ref.update(lines, current => [...current, text])
  const shape: OutputShape = {
    write: text => push(text),
    line: (text = '') => push(text),
    status: (text = '') => push(`! ${text}`),
    diagnostic: text => push(`! ${text}`),
  }
  return { shape, lines: Ref.get(lines), text: Ref.get(lines).pipe(Effect.map(all => all.join('\n'))) }
})

type Captured = Effect.Success<typeof capture>

/** The invocation's rendering settings: a pipe measures no width, a terminal does. */
const settingsOf = (options: { readonly json: boolean; readonly width?: number | undefined }): CliSettingsShape => {
  const settings = { json: options.json, quiet: false, verbose: false, color: false }
  return options.width === undefined ? settings : { ...settings, width: options.width }
}

/** `asks nobody`: a command that needs a person's answer is driven by its `--confirm` flag, never by a prompt here. */
const asked: (options: ConfirmOptions) => Effect.Effect<boolean, CliFailure> = () => Effect.fail(never)
const noServer: ServerShape = { invoke: () => Effect.fail(never) }

/** One command's run over `caller`, with stdout collected and `--json` off unless the test asks for it. */
const run = (options: {
  readonly command: CliCommand
  readonly caller: CallerShape
  readonly out: Captured
  readonly args?: unknown
  readonly flags?: unknown
  readonly json?: boolean
  /** Columns the human layout may use; omitted is what a pipe reports (nothing measured). */
  readonly width?: number
}) =>
  options.command
    .run({ args: options.args ?? {}, flags: options.flags ?? {}, usage: 'notre accounts provision', prepared: undefined })
    .pipe(
      Effect.provideService(Caller, options.caller),
      Effect.provideService(Output, options.out.shape),
      Effect.provideService(Confirm, asked),
      Effect.provideService(Server, noServer),
      Effect.provideService(CliSettings, settingsOf({ json: options.json === true, width: options.width })),
      Effect.scoped,
      Effect.provide(NodeServices.layer),
      Effect.asVoid,
    )

/**
 * Where a recording would otherwise keep a value only this run had, it keeps a placeholder of the same length instead:
 * a receipt and a digest are columns in the table, so a shorter placeholder would move every cell after it.
 */
const scrubbed = { receipt: `prv_${'0'.repeat(16)}`, digest: '0'.repeat(64) }

/** Puts such a placeholder in the text. */
const replace = (text: string, from: string | undefined, to: string) => (from === undefined || from === '' ? text : text.split(from).join(to))

/** Every receipt this installation holds, read the way the owner reads them: newest first. */
const receiptsOf = (kernel: KernelShape) => kernel.invoke(accountsProvisionList, {}).pipe(withInvocation(owner))

describe('notre accounts provision', () => {
  it.effect('plans an account for a paired machine and answers the digest the owner approves', () =>
    Effect.gen(function* () {
      const { kernel, account } = yield* provisionKernel
      const out = yield* capture
      yield* run({ command: planCommand, caller: callerFor(kernel, owner), out, args: { account }, flags: { to: laptop.id, as: 'MISTRAL_API_KEY' } })
      const text = yield* out.text
      const [planned] = (yield* receiptsOf(kernel)).receipts
      assert.isDefined(planned)
      assert.include(text, planned?.receipt)
      assert.include(text, planned?.digest)
      assert.include(text, 'MISTRAL_API_KEY')
      assert.include(text, laptop.name)
      // The one line a person copies to approve exactly what they read.
      assert.include(text, `notre accounts provision approve ${planned?.receipt} --digest ${planned?.digest}`)
      assert.notInclude(text, sentinel)
    }),
  )

  it.effect('lists the plan as a table and as JSON, and never prints the secret', () =>
    Effect.gen(function* () {
      const { kernel, account } = yield* provisionKernel
      const planning = yield* capture
      yield* run({ command: planCommand, caller: callerFor(kernel, owner), out: planning, args: { account }, flags: { to: laptop.id, as: 'MISTRAL_API_KEY' } })
      const [planned] = (yield* receiptsOf(kernel)).receipts

      const wide = yield* capture
      yield* run({ command: listCommand, caller: callerFor(kernel, owner), out: wide, width: 200 })
      const table = yield* wide.text
      const rows = table.split('\n')
      assert.match(rows[0] ?? '', /^RECEIPT\s+STATE\s+ACCOUNT\s+TRANSFER\s+LANDS\s+TARGET\s+EXPIRES$/u)
      assert.strictEqual(rows.filter(row => row.includes(planned?.receipt ?? '')).length, 1)
      assert.include(table, 'proposed')
      assert.notInclude(table, sentinel)

      // A terminal too narrow for the columns stacks each receipt as `label  value` instead of cutting an id.
      const narrow = yield* capture
      yield* run({ command: listCommand, caller: callerFor(kernel, owner), out: narrow })
      const stacked = yield* narrow.text
      assert.match(stacked, /^RECEIPT\s+prv_/u)
      assert.include(stacked, 'STATE    proposed')

      const json = yield* capture
      yield* run({ command: listCommand, caller: callerFor(kernel, owner), out: json, json: true })
      const listed = Schema.decodeUnknownSync(Schema.Struct({ receipts: Schema.Array(Schema.Unknown) }))(JSON.parse(yield* json.text))
      assert.lengthOf(listed.receipts, 1)
      assert.notInclude(yield* json.text, sentinel)
    }),
  )

  it.effect('refuses an approval from an agent, and names the command the person runs instead', () =>
    Effect.gen(function* () {
      const { kernel, account } = yield* provisionKernel
      const out = yield* capture
      yield* run({ command: planCommand, caller: callerFor(kernel, owner), out, args: { account }, flags: { to: laptop.id, as: 'MISTRAL_API_KEY' } })
      const [planned] = (yield* receiptsOf(kernel)).receipts
      const refused = yield* run({
        command: approveCommand,
        caller: callerFor(kernel, agent),
        out,
        args: { receipt: planned?.receipt },
        flags: { digest: planned?.digest },
      }).pipe(Effect.flip)
      const error = Schema.decodeUnknownSync(CliFailure)(refused)
      assert.match(error.message, /cannot call accounts.provision.approve: only a person may. Ask the person to approve it/u)
      assert.include(error.hint, `notre accounts provision approve ${planned?.receipt} --digest ${planned?.digest}`)
      const [still] = (yield* receiptsOf(kernel)).receipts
      assert.strictEqual(still?.state, 'proposed')
    }),
  )

  it.effect('needs --confirm to revoke, then withdraws the plan and answers it revoked', () =>
    Effect.gen(function* () {
      const { kernel, account } = yield* provisionKernel
      const out = yield* capture
      yield* run({ command: planCommand, caller: callerFor(kernel, owner), out, args: { account }, flags: { to: laptop.id, as: 'MISTRAL_API_KEY' } })
      const [planned] = (yield* receiptsOf(kernel)).receipts
      const refused = yield* run({ command: revokeCommand, caller: callerFor(kernel, owner), out, args: { receipt: planned?.receipt } }).pipe(Effect.flip)
      assert.include(Schema.decodeUnknownSync(CliFailure)(refused).hint, `--confirm`)
      const revoked = yield* capture
      yield* run({
        command: revokeCommand,
        caller: callerFor(kernel, owner),
        out: revoked,
        args: { receipt: planned?.receipt },
        flags: { confirm: true, reason: 'the machine was sold' },
      })
      assert.include(yield* revoked.text, 'revoked')
      const [after] = (yield* receiptsOf(kernel)).receipts
      assert.strictEqual(after?.state, 'revoked')
      assert.strictEqual(after?.revokedReason, 'the machine was sold')
    }),
  )

  it.effect('refuses to send a plan nobody approved, and names the approval that comes first', () =>
    Effect.gen(function* () {
      const { kernel, account } = yield* provisionKernel
      const out = yield* capture
      yield* run({ command: planCommand, caller: callerFor(kernel, owner), out, args: { account }, flags: { to: laptop.id, as: 'MISTRAL_API_KEY' } })
      const [planned] = (yield* receiptsOf(kernel)).receipts
      const refused = yield* run({ command: sendCommand, caller: callerFor(kernel, owner), out, args: { receipt: planned?.receipt } }).pipe(Effect.flip)
      const error = Schema.decodeUnknownSync(CliFailure)(refused)
      assert.match(error.message, /is proposed, not approved/u)
      assert.include(error.hint, 'accounts.provision.approve')
    }),
  )

  it.effect('records the session a person reads, with the receipt, the digest and the lifetime replaced', () =>
    Effect.gen(function* () {
      const { kernel, account } = yield* provisionKernel
      const planned = yield* capture
      const planning = { account, to: laptop.id, as: 'MISTRAL_API_KEY' }
      yield* run({ command: planCommand, caller: callerFor(kernel, owner), out: planned, args: { account }, flags: { to: laptop.id, as: 'MISTRAL_API_KEY' } })
      const [receipt] = (yield* receiptsOf(kernel)).receipts
      const listed = yield* capture
      // A person's terminal is wider than a pipe: the recording shows the table, and the narrow layout has its own test.
      yield* run({ command: listCommand, caller: callerFor(kernel, owner), out: listed, width: 120 })
      const refused = yield* capture
      const denial = yield* run({
        command: approveCommand,
        caller: callerFor(kernel, agent),
        out: refused,
        args: { receipt: receipt?.receipt },
        flags: { digest: receipt?.digest },
      }).pipe(
        Effect.flip,
        Effect.map(error => Schema.decodeUnknownSync(CliFailure)(error)),
      )
      const withdrawn = yield* capture
      yield* run({
        command: revokeCommand,
        caller: callerFor(kernel, owner),
        out: withdrawn,
        args: { receipt: receipt?.receipt },
        flags: { confirm: true },
      })

      const session = [
        [`notre accounts provision plan ${planning.account} --to ${planning.to} --as ${planning.as}`, yield* planned.text],
        ['notre accounts provision list', yield* listed.text],
        [`notre accounts provision approve ${receipt?.receipt} --digest ${receipt?.digest}`, `error: ${denial.message}\nhint: ${denial.hint}`],
        [`notre accounts provision revoke ${receipt?.receipt} --confirm`, yield* withdrawn.text],
      ] as const
      const text = replace(
        replace(session.map(([command, body]) => `$ ${command}\n${body}`).join('\n\n'), receipt?.receipt, scrubbed.receipt),
        receipt?.digest,
        scrubbed.digest,
      )

      assert.include(text, `planned ${scrubbed.receipt} (proposed)`)
      assert.include(text, 'cannot call accounts.provision.approve: only a person may')
      assert.include(text, `revoked ${scrubbed.receipt}`)
      assert.notInclude(text, sentinel)
      const enabled = yield* Config.option(Config.String('NOTRECODE_SCREENSHOTS'))
      if (enabled._tag === 'None' || enabled.value !== '1') return
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const file = path.resolve(import.meta.dirname, '..', 'artifacts', 'provision-cli.txt')
      yield* fs.makeDirectory(path.dirname(file), { recursive: true })
      yield* fs.writeFileString(file, `${text}\n`)
    }).pipe(Effect.provide(NodeServices.layer)),
  )
})
