import { accountsList } from '@notrecode/ai-accounts/contracts'
import { harnessVersions } from '@notrecode/ai-accounts/version-contract'
import { contribute, Verdict } from '@notrecode/kernel/contribution'
import { CallerGrant, callerRootedAtOwner, CurrentInvocation } from '@notrecode/kernel/invocation'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { definePlugin } from '@notrecode/kernel/plugin'
import { whenLoaded } from '@notrecode/kernel/when-loaded'
import { exposeTools } from '@notrecode/runtime-contracts/exposure'
import { PersonGate, type PersonGateStep } from '@notrecode/runtime-contracts/person-only'
import { orNoFolder } from '@notrecode/tools-core/contracts'
import { insideRoot, makeResolver } from '@notrecode/tools-core/workspace'
import { makeGit } from '@notrecode/workspace/git'
import { migrate } from '@notrecode/storage'
import { Effect, Fiber, FileSystem, Path, Schema } from 'effect'
import { ChildProcessSpawner } from 'effect/process'
import { SqlClient } from 'effect/sql'
import { accessFor, checkPublished } from './access.ts'
import { parseClaudeSession } from './claude-id.ts'
import { claudeAs, runClaude } from './claude-send.ts'
import { readCodeState } from './code-state.ts'
import { checkFlags, codexAs, codexCommand, runCodex } from './codex-launch.ts'
import {
  cloudAdd,
  cloudCheck,
  CloudPreviewFailed,
  cloudPlaces,
  cloudPreview,
  type CloudProvider,
  cloudSend,
  type CloudSession,
  CloudSessionRefused,
  cloudSessions,
  cloudStart,
  cloudStop,
} from './contracts.ts'
import { accountProblem, nextStep } from './next-step.ts'
import { placeOf } from './places.ts'
import { previewOf } from './providers.ts'
import { makeCloudRecords, migrations } from './records.ts'
import { chooseAccount, sendPlan, startPlan } from './send-plan.ts'

/** Naming a folder outside the workspace: the owner's own step, which the owner's agent in full access takes too. */
const readFolderStep: PersonGateStep = {
  operation: cloudPreview.id,
  step: 'run `notre cloud preview --path <absolute folder>`',
  undo: 'nothing to undo: reading a folder changes nothing',
}

/** A `confirm` of what is sent to a provider: a person's step, never the owner's agent in full access. */
const confirmStep = (operation: string, command: string): PersonGateStep => ({
  operation,
  step: `run \`${command}\``,
  undo: 'what was sent stays with the provider: the session record keeps what was sent',
  stays: 'leaves-machine',
})

const sessionLines = [
  '{id} · {provider} · {state} · account {account}[[ · {origin.host}/{origin.repository}]][[ · {branch}]]',
  { status: '[[  session {remote}]][[ · message {message}]]' },
  { status: '[[  {detail}]]' },
  { status: '  {usage|missing:tokens unknown}[[{usage.inputTokens} tokens in, {usage.outputTokens} out]]' },
  '[[  {answer}]]',
  '  next: {next}',
]

const sentLines = [
  '{sent|yes:Sent|no:Nothing was sent yet} · account {plan.account}[[ · environment {plan.environment}]]',
  '  works on {plan.works}',
  { each: 'plan.leaves', lines: ['leaves this machine: {.}'] },
  { each: 'plan.warnings', lines: ['! {.}'] },
  '[[{session.id} · {session.state}]][[ · session {session.remote}]]',
  { status: '[[{session.detail}]]' },
  '[[{session.answer}]]',
  'next: {plan.next}',
]

const exposures = exposeTools({
  name: 'cloud-sessions',
  entries: [
    {
      _tag: 'Tool',
      operation: cloudPreview.id,
      title: 'Preview a cloud session',
      readOnly: true,
      cli: { path: ['cloud', 'preview'], capabilities: ['ai-accounts'] },
      render: {
        _tag: 'Text',
        lines: [
          '{code.root}[[ · {code.branch}]][[ · {code.commit}]]',
          { status: '{code.unpushedCommits} commit(s) not pushed · {code.changed.total} file(s) not committed · nothing was started or uploaded' },
          { each: 'code.changed.files', lines: ['  {path}{untracked|yes: · new, not in git}{looksSecret|yes: · looks like a key}'] },
          { status: '[[  and {code.changed.more} more not committed]]' },
          { status: '{code.trackedSecrets.total} file(s) in git look like a key · {code.branches.total} branch(es)' },
          { each: 'code.trackedSecrets.names', lines: ['  {.} · in git, looks like a key'] },
          { status: '[[  and {code.trackedSecrets.more} more in git that look like a key]]' },
          {
            each: 'providers',
            lines: [
              '',
              '{provider}[[ {cli.version}]] · cloud flags: {cli.supports} · upload of the repository: {upload}',
              { status: '{cli.detail}' },
              'Works on: {works}',
              { each: 'accounts', lines: ['account {account} · signed in: {signedIn}[[ · plan {plan}]] · plan listed for cloud: {planListed}'] },
              { status: '[[{accountsDetail}]]' },
              {
                each: 'leaves',
                lines: [
                  'leaves this machine ({when}): {what}[[ ({names.total})]]',
                  { each: 'names.names', lines: ['  {.}'] },
                  { status: '[[  and {names.more} more]]' },
                ],
              },
              { each: 'warnings', lines: ['! {.}'] },
              { each: 'unknown', lines: ['? {.}'] },
              { each: 'actions', lines: [{ status: '{action} ({how}): {detail}' }] },
            ],
          },
        ],
      },
    },
    {
      _tag: 'Tool',
      operation: cloudPlaces.id,
      title: 'Where a cloud session runs',
      readOnly: true,
      cli: { path: ['cloud', 'places'], capabilities: ['ai-accounts'] },
      render: {
        _tag: 'Text',
        lines: [
          {
            each: 'places',
            lines: ['{label} · {consequence} · {state}[[ · account {account}]]', { status: '  {reason}' }, { status: '  fix: {fix.label} ({fix.command})' }],
            empty: 'No place to run a cloud session is listed here.',
          },
        ],
      },
    },
    {
      _tag: 'Tool',
      operation: cloudSessions.id,
      title: 'Cloud sessions',
      readOnly: true,
      cli: { path: ['cloud', 'sessions'], capabilities: ['ai-accounts'] },
      render: { _tag: 'Text', lines: [{ each: 'sessions', lines: sessionLines, empty: 'No cloud session is recorded here.' }] },
    },
    {
      _tag: 'Tool',
      operation: cloudAdd.id,
      title: 'Add a Claude Code cloud session',
      cli: { path: ['cloud', 'add'], positional: ['session'], capabilities: ['ai-accounts'] },
      render: { _tag: 'Text', lines: sessionLines },
    },
    {
      _tag: 'Tool',
      operation: cloudCheck.id,
      title: 'Say what a cloud session shows',
      cli: { path: ['cloud', 'check'], positional: ['session'], capabilities: ['ai-accounts'] },
      render: { _tag: 'Text', lines: sessionLines },
    },
    {
      _tag: 'Tool',
      operation: cloudStart.id,
      title: 'Start a cloud session',
      cli: { path: ['cloud', 'start'], positional: ['message'], capabilities: ['ai-accounts'] },
      render: { _tag: 'Text', lines: sentLines },
    },
    {
      _tag: 'Tool',
      operation: cloudSend.id,
      title: 'Send to a cloud session',
      cli: { path: ['cloud', 'send'], positional: ['session', 'message'], capabilities: ['ai-accounts'] },
      render: { _tag: 'Text', lines: sentLines },
    },
    {
      _tag: 'Tool',
      operation: cloudStop.id,
      title: 'Ask a cloud session to stop',
      cli: { path: ['cloud', 'stop'], positional: ['session'], capabilities: ['ai-accounts'] },
      render: { _tag: 'Text', lines: sessionLines },
    },
  ],
})

const seen = { running: 'sawRunning', ended: 'sawEnded', 'not-there': 'sawNothing' } as const

/** Cloud sessions through the official CLIs. Only `cloud.start`, `cloud.send` and `cloud.stop` reach a provider; the first two after a person confirmed. */
export const cloudSessionsPlugin = (options: { readonly expose?: boolean } = {}) =>
  definePlugin({
    id: 'cloud-sessions',
    version: '0.1.0',
    operations: [cloudPreview, cloudPlaces, cloudSessions, cloudAdd, cloudCheck, cloudStart, cloudSend, cloudStop],
    setup: Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient
      yield* migrate({ plugin: 'cloud-sessions', migrations })
      const records = makeCloudRecords(sql)
      const git = yield* makeGit()
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const files = yield* Effect.context<FileSystem.FileSystem | Path.Path | ChildProcessSpawner.ChildProcessSpawner>()
      const scope = yield* Effect.scope
      const resolveInWorkspace = yield* makeResolver

      /** Only the owner, acting for themselves, names any folder; everyone else, an MCP client included, reads the workspace. */
      const readCode = Effect.fn('cloud preview code')(function* (folder: string) {
        const trusted = (yield* PersonGate.allows(readFolderStep)) && (yield* callerRootedAtOwner)
        if (trusted && path.isAbsolute(folder)) {
          const state = yield* readCodeState(git, path.normalize(folder))
          yield* PersonGate.tell(readFolderStep)

          return state
        }

        const resolved = yield* resolveInWorkspace(folder).pipe(
          Effect.mapError(
            () =>
              new CloudPreviewFailed({
                message: `${folder} is not a folder of this workspace.`,
                hint: 'Pass a folder inside the workspace, or run `notre cloud preview --path <absolute folder>` yourself.',
              }),
          ),
        )
        const code = yield* readCodeState(git, resolved.absolute)
        if (!trusted && insideRoot(path, resolved.root, code.root) === undefined)
          return yield* new CloudPreviewFailed({
            message: 'The repository is larger than this workspace, so its files are not listed here.',
            hint: 'Ask the person to run `notre cloud preview --path <repository>`.',
          })

        return code
      })

      interface OptionalRead<A> {
        readonly value: A | null
        readonly detail: string | null
      }

      /** A plugin that is off, or a read this caller has no right to, is an unknown with its reason, never an empty list. */
      const optional = <A, E, R>(id: string, read: Effect.Effect<A, E, R>) =>
        Effect.gen(function* () {
          const grant = yield* CallerGrant
          if (grant !== undefined && !grant.has(id)) return { value: null, detail: `You have no access to \`${id}\`, so this is unknown.` }
          return yield* read.pipe(
            Effect.map((value): OptionalRead<A> => ({ value, detail: null })),
            Effect.catch(() =>
              Effect.succeed({ value: null, detail: `\`${id}\` did not answer, so this is unknown: check that the ai-accounts plugin is on.` }),
            ),
          )
        })

      /** The record names repositories and accounts of this installation: its owner and what they started read it. */
      const ownerOnly = Effect.gen(function* () {
        if (!(yield* callerRootedAtOwner))
          return yield* new CloudSessionRefused({
            message: 'Cloud sessions are shown to the owner of this installation only.',
            hint: 'Ask them to run `notre cloud sessions`.',
          })
      })

      const viewer = Effect.gen(function* () {
        const accounts = yield* optional(accountsList.id, (yield* Kernel).invoke(accountsList, {}))

        return (session: CloudSession) => ({ ...session, ...nextStep(session, accounts.value) })
      })

      const accountsNow = Effect.gen(function* () {
        const kernel = yield* Kernel

        return (yield* optional(accountsList.id, kernel.invoke(accountsList, {}))).value
      })

      /** A yes given once is not a yes for the next message, so this refuses instead of asking for an approval that could be remembered. */
      const personConfirms = (step: PersonGateStep) => (input: { readonly confirm?: true }) =>
        Effect.map(Effect.all([PersonGate.allows(step), callerRootedAtOwner]), ([person, owner]) =>
          input.confirm === undefined || (person && owner)
            ? Verdict.allow
            : Verdict.deny(
                `only the owner of this installation, acting themselves, confirms what is sent to a provider: call it without \`confirm\` to see the plan, then ask them to ${step.step}`,
              ),
        )

      /**
       * Follows in the plugin's own scope, so a caller that goes away does not cut the turn short. The caller that waits
       * is told when the record could not be written; one that does not wait finds it in the session's detail and the log.
       */
      const follow = (run: Effect.Effect<void, CloudSessionRefused, FileSystem.FileSystem | ChildProcessSpawner.ChildProcessSpawner>, wait: boolean) =>
        Effect.gen(function* () {
          const logged = Effect.tapError(run, error => Effect.logWarning(`A cloud session is not followed any more: ${error.message}`))
          const fiber = yield* Effect.forkIn(Effect.provideContext(logged, files), scope)
          if (wait) yield* Fiber.join(fiber)
        })

      const start = Effect.fn('cloud session start')(function* (input: typeof cloudStart.input.Type) {
        yield* ownerOnly
        if (!Schema.is(cloudStart.input)(input))
          return yield* new CloudSessionRefused({
            message: 'The cloud start request is invalid. Nothing was sent.',
            hint: 'Check the arguments with `notre cloud start --help`.',
          })
        const account = yield* chooseAccount(yield* accountsNow, 'codex', input.account)
        const code = yield* readCode(input.path ?? '.').pipe(
          Effect.catch(error =>
            input.path === undefined ? Effect.succeed(null) : Effect.fail(new CloudSessionRefused({ message: error.message, hint: error.hint })),
          ),
          Effect.provideContext(files),
        )
        const repository = code?.origin?.host === 'github.com' ? code.origin.repository : null
        const access = repository === null ? null : yield* accessFor(repository, input.environment, account)
        const plan = startPlan(account, input.environment, code, access?.saved === true)
        if (input.confirm === undefined) return { sent: false, plan, session: null }

        if (
          input.path === undefined ||
          !path.isAbsolute(input.path) ||
          code === null ||
          code.origin?.host !== 'github.com' ||
          code.commit === null ||
          code.branch === null ||
          access === null ||
          code.changed.total !== 0 ||
          (input.verifiedAccess === undefined ? !access.saved : input.verifiedAccess !== repository) ||
          (yield* fs.exists(path.join(code.root, '.jj')).pipe(Effect.orElseSucceed(() => true)))
        )
          return yield* new CloudSessionRefused({
            message: 'A start requires a clean disposable GitHub clone at the published branch tip and verified Codex access.',
            hint: 'Pass --path with the absolute clone path outside jj. For a new connection check GitHub App access in Codex and pass --verified-access owner/repository.',
          })

        const doubtful = (yield* records.list(200)).find(each => each.state === 'unsure' && each.account === account && each.environment === input.environment)
        if (doubtful !== undefined)
          return yield* new CloudSessionRefused({
            message: `The message of ${doubtful.id} may have arrived in this environment, so no other session is started there.`,
            hint: nextStep(doubtful, null).next,
          })
        const { scope: caller } = yield* CurrentInvocation
        const id = `cloud-${globalThis.crypto.randomUUID()}`
        const cli = yield* codexAs(account, caller.thread ?? id)
        yield* checkFlags(cli).pipe(Effect.provideContext(files))
        yield* checkPublished(git, code.root, code.branch, code.commit)
        if (!access.saved) yield* access.remember
        const session = yield* records.begin({
          id,
          provider: 'codex',
          account,
          environment: input.environment,
          origin: code?.origin ?? null,
          branch: code?.branch ?? null,
          commit: code?.commit ?? null,
          thread: caller.thread ?? null,
          run: null,
        })
        // The setup is remembered once the start was not refused by the provider, so the next start prefills it.
        const remember =
          input.path === undefined || code?.origin == null ? null : { origin: `${code.origin.host}/${code.origin.repository}`, clone: input.path }
        const started = runCodex(records, session, cli, codexCommand.start(input.environment), input.message).pipe(
          Effect.tap(() =>
            remember === null
              ? Effect.void
              : Effect.gen(function* () {
                  const done = yield* records.get(id)
                  if (done.state === 'failed' || done.state === 'not-sent') return
                  yield* records.rememberSetup(remember.origin, account, { environment: input.environment, clone: remember.clone })
                }),
          ),
        )
        yield* follow(started, input.wait !== false)
        const view = (yield* viewer)(yield* records.get(id))

        return { sent: true, plan: { ...plan, next: view.next }, session: view }
      })

      const add = Effect.fn('cloud session add')(function* (input: typeof cloudAdd.input.Type) {
        yield* ownerOnly
        if (!Schema.is(cloudAdd.input)(input))
          return yield* new CloudSessionRefused({
            message: 'The cloud add request is invalid. Nothing was recorded.',
            hint: 'Check the arguments with `notre cloud add --help`.',
          })
        const remote = parseClaudeSession(input.session)
        if (remote === null)
          return yield* new CloudSessionRefused({
            message: `${input.session} is not a Claude Code session id or link.`,
            hint: 'Pass the id that starts with `session_` or `cse_`, or its `https://claude.ai/code/<id>` link.',
          })
        const account = yield* chooseAccount(yield* accountsNow, 'claude', input.account)
        const code =
          input.path === undefined
            ? null
            : yield* readCode(input.path).pipe(
                Effect.catch(error => Effect.fail(new CloudSessionRefused({ message: error.message, hint: error.hint }))),
                Effect.provideContext(files),
              )
        const { scope: caller } = yield* CurrentInvocation
        const session = yield* records.add({
          id: `cloud-${globalThis.crypto.randomUUID()}`,
          provider: 'claude',
          account,
          remote,
          url: `https://claude.ai/code/${remote}`,
          origin: code?.origin ?? null,
          branch: code?.branch ?? null,
          commit: code?.commit ?? null,
          thread: caller.thread ?? null,
          run: null,
        })

        return (yield* viewer)(session)
      })

      const send = Effect.fn('cloud session send')(function* (input: typeof cloudSend.input.Type) {
        yield* ownerOnly
        if (!Schema.is(cloudSend.input)(input))
          return yield* new CloudSessionRefused({
            message: 'The cloud send request is invalid. Nothing was sent.',
            hint: 'Check the arguments with `notre cloud send --help`.',
          })
        const session = yield* records.get(input.session)
        const { remote } = session
        const { canSend, next } = nextStep(session, yield* accountsNow)
        if (!canSend || remote === null) return yield* new CloudSessionRefused({ message: `Nothing is sent to ${session.id} now.`, hint: next })

        if (session.provider === 'claude') {
          const plan = sendPlan(session)
          if (input.confirm === undefined) return { sent: false, plan, session: (yield* viewer)(session) }

          // The lease is proven before the message is queued: a refusal leaves the session as it was.
          const cli = yield* claudeAs(session.account, session.thread ?? session.id)
          const problem = accountProblem(session, yield* accountsNow)
          if (problem !== null) return yield* new CloudSessionRefused({ message: `Nothing is sent to ${session.id} now.`, hint: problem })
          const claimed = yield* records.claimNext(session.id)
          yield* follow(runClaude(records, claimed, cli, remote, input.message), input.wait !== false)
          const view = (yield* viewer)(yield* records.get(session.id))

          return { sent: true, plan: { ...plan, next: view.next }, session: view }
        }

        const plan = sendPlan(session)
        if (input.confirm === undefined) return { sent: false, plan, session: (yield* viewer)(session) }

        // The account is proven before the turn is claimed: a refusal leaves the session as it was.
        const cli = yield* codexAs(session.account, session.thread ?? session.id)
        yield* checkFlags(cli).pipe(Effect.provideContext(files))
        const problem = accountProblem(session, yield* accountsNow)
        if (problem !== null) return yield* new CloudSessionRefused({ message: `Nothing is sent to ${session.id} now.`, hint: problem })
        const claimed = yield* records.claimNext(session.id)
        yield* follow(runCodex(records, claimed, cli, codexCommand.send(remote), input.message), input.wait !== false)
        const view = (yield* viewer)(yield* records.get(session.id))

        return { sent: true, plan: { ...plan, next: view.next }, session: view }
      })

      const contributions = [
        contribute(cloudStart).admit({
          name: 'person-confirms',
          guard: personConfirms(confirmStep(cloudStart.id, 'notre cloud start "<message>" --environment <id> --confirm')),
        }),
        contribute(cloudStart).impl({ name: 'official-cli', run: start }),
        contribute(cloudSend).admit({
          name: 'person-confirms',
          guard: personConfirms(confirmStep(cloudSend.id, 'notre cloud send <session> "<message>" --confirm')),
        }),
        contribute(cloudSend).impl({ name: 'official-cli', run: send }),
        contribute(cloudAdd).impl({ name: 'record', run: add }),
        contribute(cloudStop).impl({
          name: 'follower',
          run: input =>
            Effect.gen(function* () {
              yield* ownerOnly
              const session = yield* records.get(input.session)
              if (session.provider === 'claude')
                return yield* new CloudSessionRefused({
                  message: `${session.id} is a Claude Code session, and notre cannot stop it.`,
                  hint: `Stop it on the session's page: ${session.url ?? 'https://claude.ai/code'}`,
                })
              const view = yield* viewer

              return view(yield* records.askStop(input.session))
            }),
        }),
        contribute(cloudPlaces).impl({
          name: 'local-reads',
          run: input =>
            Effect.gen(function* () {
              const kernel = yield* Kernel
              // A thread with no folder dies with WorkspaceRootMissing, which `catch` does not see: it is no folder of a repository.
              const code = yield* readCode(input.path ?? '.').pipe(
                Effect.catch(() => Effect.succeed(null)),
                orNoFolder(() => Effect.succeed(null)),
                Effect.provideContext(files),
              )
              const accounts = (yield* optional(accountsList.id, kernel.invoke(accountsList, {}))).value
              const places = yield* Effect.forEach(['codex', 'claude'] as const, provider =>
                Effect.gen(function* () {
                  const before = placeOf(provider, { code, accounts, setup: null })
                  if (provider !== 'codex' || before.account === null || code?.origin == null) return before
                  const setup = yield* records
                    .setupFor(`${code.origin.host}/${code.origin.repository}`, before.account)
                    .pipe(Effect.catch(() => Effect.succeed(null)))

                  return placeOf(provider, { code, accounts, setup })
                }),
              )

              return { places }
            }),
        }),
        contribute(cloudSessions).impl({
          name: 'record',
          run: input =>
            Effect.gen(function* () {
              yield* ownerOnly
              const view = yield* viewer
              const sessions = yield* records.list(input.limit ?? 50)

              return { sessions: sessions.map(view) }
            }),
        }),
        contribute(cloudCheck).impl({
          name: 'record',
          run: input =>
            Effect.gen(function* () {
              yield* ownerOnly
              const view = yield* viewer

              return view(yield* records.saw(input.session, seen[input.found]))
            }),
        }),
        contribute(cloudPreview).impl({
          name: 'local-reads',
          run: input =>
            Effect.gen(function* () {
              const kernel = yield* Kernel
              const code = yield* readCode(input.path ?? '.').pipe(
                Effect.catchTag('GitCommandFailed', error =>
                  Effect.fail(new CloudPreviewFailed({ message: `\`${error.command}\` failed.`, hint: error.hint })),
                ),
              )
              const accounts = yield* optional(accountsList.id, kernel.invoke(accountsList, {}))
              const versions = yield* optional(harnessVersions.id, kernel.invoke(harnessVersions, {}))
              const providers: ReadonlyArray<CloudProvider> = input.provider === undefined ? ['codex', 'claude'] : [input.provider]

              return {
                code,
                providers: providers.map(provider => {
                  const row = versions.value?.find(each => each.provider === provider)
                  return previewOf(provider, code, {
                    version: row?.version ?? null,
                    versionDetail: row?.hint ?? versions.detail,
                    accounts: accounts.value,
                    accountsDetail: accounts.detail,
                  })
                }),
              }
            }).pipe(Effect.provideContext(files)),
        }),
      ]
      return options.expose === false ? contributions : [...contributions, whenLoaded(exposures)]
    }),
  })
