import { TakeInput, HandInInput } from '@notrecode/work-service-contract/contract'
import { isWorkServiceAddress, makeWorkService } from '@notrecode/work-service-contract/client'
import { Effect, FileSystem, Path, Schema, Redacted } from 'effect'
import { type Preview, Connection, type SharedRole, SharedWorkFailure } from './contracts.ts'

const failure = () => new SharedWorkFailure({ message: 'Cannot read shared work.', hint: 'Check the address, workspace and secret alias, then connect again.' })
/** Nothing came back at all: the kept address, workspace and alias may be right, so the reason says only that. */
const unanswered = () =>
  new SharedWorkFailure({ message: 'The shared work service did not answer.', hint: 'Check that it is running and reachable, then try again.' })

/**
 * What `shared-work.json` keeps: where the workspace is, the token's `secret:` reference, and who this installation is
 * there. `name` stays null for a connection made with a token, since the service names a person only when they join;
 * `role` is asked once, on the first read, and never guessed again. A file that names neither — one written before the
 * page knew who the person is — still opens: its role is asked for the way every connection's is.
 */
const Kept = Schema.Struct({
  address: Connection.fields.address,
  workspace: Connection.fields.workspace,
  alias: Connection.fields.alias,
  name: Schema.optionalKey(Schema.NullOr(Schema.String)),
  role: Schema.optionalKey(Schema.Literals(['maintainer', 'contributor'])),
})

export const sharedClient = (directory: string, resolve: (alias: string) => Effect.Effect<Redacted.Redacted<string>, unknown>) => {
  const file = Effect.gen(function* () {
    const path = yield* Path.Path

    return path.join(directory, 'shared-work.json')
  })
  /**
   * What the file keeps, in one place: the address, workspace and alias, and who this installation is there. `role` is
   * absent until it is known: connecting reads the list alone, and the first read asks who the person is.
   */
  type KeptFile = { address: string; workspace: string; alias: string; name: string | null; role?: SharedRole | undefined }
  const save = (kept: KeptFile) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      yield* fs.makeDirectory(directory, { recursive: true })
      yield* fs.writeFileString(yield* file, JSON.stringify(kept), { mode: 0o600 })
    })
  const open = <
    C extends Pick<typeof Connection.Type, 'address' | 'workspace' | 'alias'> & {
      readonly name?: string | null | undefined
      readonly role?: SharedRole | undefined
    },
  >(
    connection: C,
  ) =>
    Effect.gen(function* () {
      const { address, workspace, alias } = connection
      if (!isWorkServiceAddress(address) || new URL(address).origin !== address) return yield* Effect.fail(failure())
      const token = yield* resolve(alias)
      const service = yield* makeWorkService({ url: address + '/workspaces/' + workspace, token })
      // A failure with no status is one no answer came back for; a status is the service refusing what was kept.
      const result = yield* service.list().pipe(Effect.mapError(error => (error.status === undefined ? unanswered() : failure())))
      if (result._tag !== 'List') return yield* Effect.fail(failure())

      return { kept: { address, workspace, alias, name: connection.name ?? null, role: connection.role }, service, result }
    })
  const current = Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* file
    if (!(yield* fs.exists(path)))
      return yield* new SharedWorkFailure({
        message: 'Not connected to shared work.',
        hint: 'Paste the invite link a maintainer sent you in Workstreams › Shared.',
        notConnected: true,
      })
    const { kept, service, result } = yield* open(yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Kept))(yield* fs.readFileString(path)))
    // Who may share and invite here: the service answers `People` to a maintainer alone, so a refusal is the
    // contributor's own answer, and one that comes back with nothing to read leaves the page without the maintainer's
    // verbs rather than failing a read that worked. Connecting reads the list once, so the role is asked for here, on
    // the first read of a connection that does not name one yet, and kept: never twice in its life.
    if (kept.role !== undefined) return { connection: { ...kept, role: kept.role }, service, result }
    // SAFETY: `maintainer` and `contributor` are `SharedRole`'s own members, and `People` is the one answer the
    // contract gives a maintainer, so the tag below decides the role.
    const asked = yield* service.send({ _tag: 'People' }).pipe(
      Effect.match({
        onSuccess: answer => ({ role: answer._tag === 'People' ? ('maintainer' as SharedRole) : ('contributor' as SharedRole), answered: true }),
        // Only the refusal a contributor gets (403, the service's maintainer-only answer) says who this person is. The
        // client sets a status on every reply but 200, so an outage (500, 502, 503, 429) or no reply at all is no answer:
        // that read says contributor and writes nothing down, so the next read asks again. A guess kept for the life of the
        // file would hide a maintainer's `Choose tasks` and `Invite` after one outage.
        onFailure: (error: { readonly status?: number | undefined }) => ({ role: 'contributor' as SharedRole, answered: error.status === 403 }),
      }),
    )
    if (!asked.answered) return { connection: { ...kept, role: asked.role }, service, result }
    const remembered = { ...kept, role: asked.role }
    yield* save(remembered).pipe(Effect.ignore)

    return { connection: remembered, service, result }
  }).pipe(Effect.mapError(error => (error instanceof SharedWorkFailure ? error : failure())))
  return {
    /** Whether this installation joined under a name, from the kept file alone: nothing is asked of the service. */
    joined: Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const kept = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Kept))(yield* fs.readFileString(yield* file))

      return typeof kept.name === 'string'
    }).pipe(Effect.orElseSucceed(() => false)),
    take: (input: typeof TakeInput.Type) =>
      current.pipe(
        Effect.flatMap(({ service }) => service.send({ ...input, _tag: 'Take' })),
        Effect.mapError(
          () => new SharedWorkFailure({ message: 'Could not confirm the claim.', hint: 'Refresh shared work and retry with the same operation id.' }),
        ),
      ),
    handIn: (input: typeof HandInInput.Type) =>
      Schema.decodeUnknownEffect(HandInInput)(input).pipe(
        Effect.flatMap(valid => current.pipe(Effect.flatMap(({ service }) => service.send({ ...valid, _tag: 'HandIn' })))),
        Effect.mapError(
          () =>
            new SharedWorkFailure({
              message: 'Could not confirm hand-in.',
              hint: 'Check the claim and positive pull request number, then refresh shared work.',
            }),
        ),
      ),
    /**
     * One contributor invitation, with its link as a redacted value: the page puts it in a masked field once, and nothing
     * else holds it — no settings, no URL, no command input, no error.
     */
    invite: (name: string) =>
      Effect.gen(function* () {
        const { connection, service } = yield* current
        const answer = yield* service.send({ _tag: 'Invite', role: 'contributor', name })
        if (answer._tag !== 'Invited') return yield* failure()

        return { name, endsAt: answer.endsAt, link: Redacted.make(connection.address + '/workspaces/' + connection.workspace + '#' + answer.invitation) }
      }).pipe(Effect.mapError(() => new SharedWorkFailure({ message: 'Invitation unavailable.', hint: 'Check the sign-in and your maintainer connection.' }))),
    join: <R>(link: Redacted.Redacted<string>, store: (value: Redacted.Redacted<string>) => Effect.Effect<string, unknown, R>) =>
      Effect.gen(function* () {
        const url = URL.parse(Redacted.value(link))
        if (!url || !isWorkServiceAddress(url.origin) || url.username || url.password || url.search || !/^#work-invitation-[a-f0-9]{64}$/u.test(url.hash))
          return yield* failure()
        const workspace = /^\/workspaces\/([a-z0-9][a-z0-9-]{0,62})$/u.exec(url.pathname)?.[1]
        if (!workspace) return yield* failure()
        const guest = yield* makeWorkService({ url: url.origin + url.pathname })
        const joined = yield* guest.send({ _tag: 'Join', invitation: url.hash.slice(1) })
        // The token goes straight to the secret store: the field takes the link, never gives one back.
        const alias = yield* store(Redacted.make(joined.token))
        // Joining answers who this installation is and what it may do, so the list needs no second question.
        yield* save({ address: url.origin, workspace, alias, name: joined.name, role: joined.role })

        return { workspace, name: joined.name }
      }).pipe(
        Effect.mapError(
          () =>
            new SharedWorkFailure({
              message: 'Could not finish joining shared work.',
              hint: 'Check your secret store and ask the maintainer for a fresh invitation.',
            }),
        ),
      ),
    share: (review: typeof Preview.Type, items: typeof Preview.Type.publicItems) =>
      Effect.gen(function* () {
        const { result, connection, service } = yield* current
        const stale = new SharedWorkFailure({
          message: 'This review no longer matches the shared work.',
          hint: 'Open the preview again and check the public text before sharing.',
        })
        if (
          !items.length ||
          connection.address !== review.address ||
          connection.workspace !== review.workspace ||
          result.version !== review.version ||
          result.epoch !== review.epoch ||
          items.length !== review.publicItems.length ||
          items.some(({ id, title, text }, index) => {
            const approved = review.publicItems[index]
            return approved?.id !== id || approved.title !== title || approved.text !== text
          })
        )
          return yield* stale
        const merged = new Map(result.items.map(({ id, title, text }) => [id, { id, title, text }]))
        for (const item of items) merged.set(item.id, item)
        const answer = yield* service
          .send({ _tag: 'Publish', replaces: review.version, items: [...merged.values()] })
          .pipe(
            Effect.mapError(
              () => new SharedWorkFailure({ message: 'Could not confirm publication.', hint: 'Refresh the shared list and review your selection again.' }),
            ),
          )
        if (answer._tag === 'Moved') return yield* stale

        return { version: answer.version }
      }),
    preview: current.pipe(
      Effect.map(({ connection, result }) => ({ address: connection.address, workspace: connection.workspace, version: result.version, epoch: result.epoch })),
    ),
    list: current.pipe(
      Effect.map(({ connection, result }) => ({
        ...result,
        workspace: connection.workspace,
        me: { name: connection.name, role: connection.role },
        items: result.items.map(item => ({
          ...item,
          canTake: !item.done && item.claim === null,
          avatarInitial: item.claim?.holder.slice(0, 1).toUpperCase() ?? null,
        })),
      })),
    ),
    connect: (connection: typeof Connection.Type) =>
      Effect.gen(function* () {
        const { kept, result } = yield* open(connection)
        // A token never names the person holding it, and connecting reads the list alone: the name stays unknown until
        // they take a task or join, and the role until the first read asks for it.
        yield* save({ ...kept, name: null })

        return { workspace: kept.workspace, count: result.items.length }
      }).pipe(Effect.mapError(error => (error instanceof SharedWorkFailure ? error : failure()))),
    disconnect: Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      yield* fs.remove(yield* file, { force: true })

      return { connected: false as const }
    }).pipe(Effect.mapError(failure)),
  }
}
