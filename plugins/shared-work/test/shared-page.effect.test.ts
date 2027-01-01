import { HtmlScene } from '@effect/ui/html/testing'
import { Locator, Story } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import { endsIn } from '@notrecode/workstream/sources'
import { Effect, Redacted, Schema } from 'effect'
import SharedIsland, {
  ConnectShared,
  InviteContributor,
  JoinShared,
  HandInShared,
  ReadChoices,
  ReadShared,
  ReviewChoices,
  ShareChoices,
  SharedMessage,
  SharedWork,
  SharedWorkNoDeps,
  TakeShared,
  rowState,
} from '../src/ui/shared.ts'
import { sharedPage } from '../src/ui-metadata.ts'

/**
 * Shared, the page one step inside Workstreams: connect, the list with who holds what and until when, Take on a free
 * task and Hand in its pull request. The scenes answer the five reads and writes; the service side is
 * `shared-claim.test.ts` and the CLI path `shared-work-cli.system.test.ts`.
 */

const hour = 3_600_000
const now = 1_000 * hour

const list = {
  _tag: 'List' as const,
  tag: 'shared-list',
  version: 1,
  epoch: 'e1',
  now,
  workspace: 'my-project',
  // The person who joined: a contributor, so the chooser is not offered here (the maintainer's page is `maintained`).
  me: { name: 'me', role: 'contributor' as const },
  items: [
    { id: 'a', title: 'Fix the parser', text: 'It drops a comment.', done: false, claim: null, pullRequest: null, canTake: true, avatarInitial: null },
    {
      id: 'b',
      title: 'Write the guide',
      text: '',
      done: false,
      claim: { number: 1, holder: 'sam', state: 'taken', endsAt: now + 50 * hour },
      pullRequest: null,
      canTake: false,
      avatarInitial: 'S',
    },
    {
      id: 'c',
      title: 'Speed up boot',
      text: '',
      done: false,
      claim: { number: 2, holder: 'kim', state: 'handed-in', endsAt: now + hour },
      pullRequest: 42,
      canTake: false,
      avatarInitial: 'K',
    },
    { id: 'd', title: 'Old task', text: '', done: true, claim: null, pullRequest: 7, canTake: false, avatarInitial: null },
  ],
} as const

/** The same list on the maintainer's installation: the chooser is offered, next to the rows a contributor sees. */
const maintained = { ...list, me: { name: 'main', role: 'maintainer' as const } } as const

/** The open tasks of the project the maintainer picks from. */
const openTasks = { items: [{ id: 'e', title: 'Tidy the headers' }] } as const

/** The same chooser with two tasks picked from, each with the public text it reviews to. */
const candidates = [
  { id: 'e', title: 'Tidy the headers', text: 'Every heading says what the section holds.' },
  { id: 'f', title: 'Sort the list', text: 'Newest first, and the sort a person chose.' },
] as const
/** What the chooser is told: the id and the title the page draws, never the text it reviews to. */
const picked = candidates.map(({ id, title }) => ({ id, title }))

/** The review of one task, as `sharedWork.preview` answers it. */
const review = {
  address: 'https://work.example.com',
  workspace: 'my-project',
  version: 1,
  epoch: 'e1',
  publicItems: [{ id: 'e', title: 'Tidy the headers', text: 'Every heading says what the section holds.' }],
} as const

/** The review of exactly these tasks, in the order they were ticked: what a review command for them answers. */
const reviewOf = (...ids: ReadonlyArray<string>) => ({
  ...review,
  publicItems: ids.map(id => {
    const chosen = candidates.find(each => each.id === id)
    return { id, title: chosen?.title ?? id, text: chosen?.text ?? '' }
  }),
})

describe('Shared page', () => {
  it.effect('the module the Work page loads is the component, in the Workstreams pages slot', () =>
    Effect.sync(() => {
      assert.strictEqual(SharedIsland.component, SharedWork)
      assert.strictEqual(sharedPage.slot, 'workstream.pages')
      assert.deepStrictEqual(sharedPage.source, { _tag: 'Island', module: '@notrecode/shared-work/ui/shared' })
    }),
  )

  it.effect('a claim says when it ends in TextKit.until’s words, and each row one state', () =>
    Effect.sync(() => {
      assert.strictEqual(endsIn({ now, at: now + 50 * hour }), 'ends in 2d')
      assert.strictEqual(endsIn({ now, at: now + 5 * hour }), 'ends in 5h')
      assert.strictEqual(endsIn({ now, at: now + 60_000 }), 'ends in 1m')
      assert.strictEqual(endsIn({ now, at: now - 1 }), 'ends now')
      assert.deepStrictEqual(list.items.map(rowState), ['free', 'taken', 'handed-in', 'done'])
    }),
  )

  it.effect('scene: behind the switch, the form asks for the address, the workspace and a token reference, then connects', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(SharedWorkNoDeps, {})
      s.resolve(ReadShared, SharedMessage.NotJoined({}))
        .expect(Locator.attr('data-shared', 'away'))
        .toExist()
        .expect(Locator.attr('data-shared-error'))
        .toBeAbsent()
        .click(Locator.attr('data-shared-manual'))
        .click(Locator.attr('data-shared-connect'))
        .expect(Locator.attr('data-shared-error'))
        .toHaveText(/Fill in the address/u)
        .type(Locator.attr('data-shared-address'), 'https://work.example.com/')
        .type(Locator.attr('data-shared-workspace'), 'my-project')
        .type(Locator.attr('data-shared-alias'), 'secret:SHARED_WORK')
        .click(Locator.attr('data-shared-connect'))
        .expectExact(ConnectShared.make({ address: 'https://work.example.com', workspace: 'my-project', alias: 'secret:SHARED_WORK' }))
        .resolve(ConnectShared, SharedMessage.ConnectFailed({ message: 'The service refused the token.' }))
        .expect(Locator.attr('data-shared-error'))
        .toHaveText('The service refused the token.')
        .click(Locator.attr('data-shared-connect'))
        .resolve(ConnectShared, SharedMessage.Connected())
        .resolve(ReadShared, SharedMessage.GotList({ list }))
        .expect(Locator.attr('data-shared', 'listed'))
        .toExist()
    }),
  )

  // Planted fault: keep the link in the model after Join. The field then still holds it, and the assertion on it fails.
  it.effect('scene: not connected, the protected field takes an invite link, Join forgets it, and a refusal says why', () =>
    Effect.gen(function* () {
      const link = `https://work.example.com/workspaces/my-project#work-invitation-${'a'.repeat(64)}`
      const s = yield* HtmlScene.make(SharedWorkNoDeps, {})
      s.resolve(ReadShared, SharedMessage.NotJoined({}))
        .expect(Locator.attr('data-shared-link'))
        .toHaveAttribute('type', 'password')
        .expect(Locator.attr('data-shared-address'))
        .toBeAbsent()
        .click(Locator.attr('data-shared-join'))
        .expect(Locator.attr('data-shared-error'))
        .toHaveText(/Paste the invite link/u)
        .type(Locator.attr('data-shared-link'), link)
        .click(Locator.attr('data-shared-join'))
        .expectExact(JoinShared.make({ link }))
        .expect(Locator.attr('data-shared-link'))
        .toHaveValue('')
        .resolve(JoinShared, SharedMessage.JoinFailed({ message: 'Could not finish joining shared work.' }))
        .expect(Locator.attr('data-shared-error'))
        .toHaveText('Could not finish joining shared work.')
        .type(Locator.attr('data-shared-link'), link)
        .click(Locator.attr('data-shared-join'))
        .resolve(JoinShared, SharedMessage.Connected())
        .resolve(ReadShared, SharedMessage.GotList({ list }))
        .expect(Locator.attr('data-shared', 'listed'))
        .toExist()
    }),
  )

  it.effect('scene: a kept connection that does not answer says why, Retry reads again, and a new invite link is one press away', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(SharedWorkNoDeps, {})
      s.resolve(ReadShared, SharedMessage.ListFailed({ message: 'Cannot read shared work. Check the address, then connect again.' }))
        .expect(Locator.attr('data-shared', 'failed'))
        .toExist()
        .expect(Locator.attr('data-shared-error'))
        .toHaveText(/Cannot read shared work/u)
        .click(Locator.attr('data-shared-retry'))
        .resolve(ReadShared, SharedMessage.ListFailed({ message: 'Cannot read shared work.' }))
        .click(Locator.attr('data-shared-join-instead'))
        .expect(Locator.attr('data-shared-link'))
        .toExist()
    }),
  )

  it.effect('scene: the list says the workspace and counts, who holds a task until when, handed in and done', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(SharedWorkNoDeps, {})
      s.resolve(ReadShared, SharedMessage.GotList({ list }))
        .expect(Locator.attr('data-shared-summary'))
        .toHaveText('my-project · 4 tasks · 1 free')
        .expect(Locator.attr('data-shared-take'))
        .toHaveCount(1)
        .expect(Locator.inside(Locator.attr('data-shared-row', 'b'), Locator.attr('data-shared-holder')))
        .toHaveText(/sam · ends in 2d/u)
        .expect(Locator.inside(Locator.attr('data-shared-row', 'c'), Locator.attr('data-shared-holder')))
        .toHaveText(/kim · handed in #42/u)
        .expect(Locator.inside(Locator.attr('data-shared-row', 'd'), Locator.attr('data-shared-state')))
        .toHaveText('Done')
        .expect(Locator.attr('data-shared-hand-in'))
        .toBeAbsent()
    }),
  )

  // The entry in the Workstreams header is the same island mounted with `place: 'entry'`: it adds the free count to the
  // title and nothing else. Planted fault: draw the page inside the entry, and the header holds a second page.
  it.effect('scene: in the Workstreams entry it says the free count alone, and nothing at all before joining', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(SharedWorkNoDeps, {})
      s.resolve(ReadShared, SharedMessage.GotList({ list, place: 'entry' }))
        .expect(Locator.attr('data-shared-entry'))
        .toHaveText('· 1 free')
        .expect(Locator.attr('data-shared-summary'))
        .toBeAbsent()
        .expect(Locator.attr('data-shared-take'))
        .toBeAbsent()
        .expect(Locator.attr('data-shared-link'))
        .toBeAbsent()
      const away = yield* HtmlScene.make(SharedWorkNoDeps, {})
      away
        .resolve(ReadShared, SharedMessage.NotJoined({ place: 'entry' }))
        .expect(Locator.attr('data-shared-entry'))
        .toBeAbsent()
        .expect(Locator.attr('data-shared-link'))
        .toBeAbsent()
    }),
  )

  it.effect('scene: an empty list says how tasks get there', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(SharedWorkNoDeps, {})
      s.resolve(ReadShared, SharedMessage.GotList({ list: { ...list, items: [] } }))
        .expect(Locator.attr('data-shared-summary'))
        .toHaveText('my-project · 0 tasks · 0 free')
        .expect(Locator.attr('data-shared-empty'))
        .toHaveText(/A maintainer shares tasks/u)
    }),
  )

  // Choosing tasks to share is the maintainer's own verb. Planted fault: draw the chooser for whoever reads the page,
  // and a contributor is offered a Share the service refuses.
  it.effect('scene: a maintainer is offered Choose tasks, and a contributor is never offered it', () =>
    Effect.gen(function* () {
      const mine = yield* HtmlScene.make(SharedWorkNoDeps, {})
      mine
        .resolve(ReadShared, SharedMessage.GotList({ list: maintained }))
        .expect(Locator.attr('data-shared-choose'))
        .toExist()
        .expect(Locator.attr('data-shared-row', 'b'))
        .toExist()
        .expectExact(ReadChoices.make({}))
        .resolve(ReadChoices, SharedMessage.GotChoices({ items: openTasks.items }))
      const theirs = yield* HtmlScene.make(SharedWorkNoDeps, {})
      theirs
        .resolve(ReadShared, SharedMessage.GotList({ list }))
        .expect(Locator.attr('data-shared-choose'))
        .toBeAbsent()
        .expect(Locator.attr('data-shared-row', 'b'))
        .toExist()
    }),
  )

  it.effect('scene: the chooser offers this project\u2019s open tasks, leaves the ones already shared out, and says why a pick is refused', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(SharedWorkNoDeps, {})
      s.resolve(ReadShared, SharedMessage.GotList({ list: maintained }))
        .resolve(
          ReadChoices,
          SharedMessage.GotChoices({
            items: [
              { id: 'e', title: 'Tidy the headers' },
              { id: 'b', title: 'Write the guide' },
            ],
          }),
        )
        .expect(Locator.attr('data-shared-choice', 'e'))
        .toHaveText('Tidy the headers')
        // `b` is on the list above, so the chooser never offers it a second time.
        .expect(Locator.attr('data-shared-choice', 'b'))
        .toBeAbsent()
        .expect(Locator.attr('data-shared-share-choices'))
        .toHaveText('Choose a task to share')
        // A checkbox fires `change` with `checked` flipped, so the press lands on the field itself.
        .click(Locator.inside(Locator.attr('data-shared-choice', 'e'), Locator.tag('input')))
        .expectExact(ReviewChoices.make({ ids: ['e'] }))
        .resolve(ReviewChoices, SharedMessage.ReviewRefused({ message: 'This selection cannot be shared.' }))
        .expect(Locator.attr('data-shared-choices-error'))
        .toHaveText('This selection cannot be shared.')
        .expect(Locator.attr('data-shared-review'))
        .toBeAbsent()
    }),
  )

  // Planted fault: share without the review, and the service publishes text nobody read.
  it.effect('story: a pick shows what others will see, Share sends exactly that text, and the list reads again', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(SharedWorkNoDeps, {})
      s.resolve(ReadShared, SharedMessage.GotList({ list: maintained }))
        .resolve(ReadChoices, SharedMessage.GotChoices({ items: openTasks.items }))
        .click(Locator.inside(Locator.attr('data-shared-choice', 'e'), Locator.tag('input')))
        .expectExact(ReviewChoices.make({ ids: ['e'] }))
        .resolve(ReviewChoices, SharedMessage.Reviewed({ review }))
        .expect(Locator.attr('data-shared-review'))
        .toHaveText(/Others will seeTidy the headersEvery heading says what the section holds\./u)
        .expect(Locator.attr('data-shared-share-choices'))
        .toHaveText('Share 1 task')
        .click(Locator.attr('data-shared-share-choices'))
        .expectExact(ShareChoices.make({ review }))
        .resolve(ShareChoices, SharedMessage.SharedChoices({ notice: 'Shared 1 task · version 2' }))
        .expect(Locator.attr('data-shared-choices-notice'))
        .toHaveText('Shared 1 task · version 2')
        // The list is read again, so the shared task turns up in it, and the chooser is read again for the rest.
        .expectExact(ReadShared.make({}))
        .resolve(ReadShared, SharedMessage.GotList({ list: maintained }))
        .resolve(ReadChoices, SharedMessage.GotChoices({ items: [] }))
    }),
  )

  // A review is bound to what is ticked, not to whatever answer lands first. Planted fault: keep every answer, and a
  // late one for `e` and `f` replaces the one for `e` alone, so Share publishes `f` although it is unticked.
  it.effect('story: an answer for a selection the person has since changed is dropped, and the ticked one is kept', () =>
    Effect.gen(function* () {
      const s = yield* Story.make(SharedWorkNoDeps, {})
      s.resolve(ReadShared, SharedMessage.GotList({ list: maintained })).resolve(ReadChoices, SharedMessage.GotChoices({ items: picked }))
      // Two reviews on their way at once is the whole case: each one waits, so the person may press again before it lands.
      s.send(SharedMessage.ToggledChoice({ item: 'e' }))
        .expectExact(ReviewChoices.make({ ids: ['e'] }))
        .keepPending(ReviewChoices.make({ ids: ['e'] }))
      s.send(SharedMessage.ToggledChoice({ item: 'f' }))
        .expectHas(ReviewChoices.make({ ids: ['e', 'f'] }))
        .keepPending(ReviewChoices.make({ ids: ['e', 'f'] }))
      s.send(SharedMessage.ToggledChoice({ item: 'f' })).expectHas(ReviewChoices.make({ ids: ['e'] }))
      s.resolve(ReviewChoices, SharedMessage.Reviewed({ review: reviewOf('e', 'f') }))
      assert.strictEqual(s.model.review, null, 'the answer begun before `f` was unticked is dropped, so Share stays off')
      assert.strictEqual(s.model.reviewing, true, 'the answer for what is ticked is still on its way')
      s.resolve(ReviewChoices, SharedMessage.Reviewed({ review: reviewOf('e') }))
      assert.deepStrictEqual(
        s.model.review?.publicItems.map(item => item.id),
        ['e'],
      )
      assert.strictEqual(s.model.reviewing, false)
      // And an answer that lands after the right one does not replace it either.
      s.resolve(ReviewChoices, SharedMessage.Reviewed({ review: reviewOf('e', 'f') }))
      assert.deepStrictEqual(
        s.model.review?.publicItems.map(item => item.id),
        ['e'],
      )
    }),
  )

  // Planted fault: turn Share on for any answer, and unticking everything while a review runs still turns it on.
  it.effect('story: unticking everything while a review runs keeps Share off when the answer comes', () =>
    Effect.gen(function* () {
      const s = yield* Story.make(SharedWorkNoDeps, {})
      s.resolve(ReadShared, SharedMessage.GotList({ list: maintained })).resolve(ReadChoices, SharedMessage.GotChoices({ items: picked }))
      s.send(SharedMessage.ToggledChoice({ item: 'e' }))
        .expectExact(ReviewChoices.make({ ids: ['e'] }))
        .keepPending(ReviewChoices.make({ ids: ['e'] }))
      s.send(SharedMessage.ToggledChoice({ item: 'e' }))
      assert.deepStrictEqual(s.model.choices, [])
      s.resolve(ReviewChoices, SharedMessage.Reviewed({ review: reviewOf('e') }))
      assert.strictEqual(s.model.review, null, 'a review of what is no longer ticked turns nothing on')
      s.send(SharedMessage.PressedShareChoices())
      assert.strictEqual(s.model.sharingChoices, false, 'Share stays off: no answer matches the empty selection')
    }),
  )

  // Planted fault: take a tick while Share runs, and the text published is not the text the person approved.
  it.effect('story: a tick while Share runs is ignored, so the review it publishes is the one it sent', () =>
    Effect.gen(function* () {
      const s = yield* Story.make(SharedWorkNoDeps, {})
      s.resolve(ReadShared, SharedMessage.GotList({ list: maintained })).resolve(ReadChoices, SharedMessage.GotChoices({ items: picked }))
      s.send(SharedMessage.ToggledChoice({ item: 'e' })).expectExact(ReviewChoices.make({ ids: ['e'] }))
      s.resolve(ReviewChoices, SharedMessage.Reviewed({ review: reviewOf('e') }))
      s.send(SharedMessage.PressedShareChoices())
        .expectExact(ShareChoices.make({ review: reviewOf('e') }))
        .keepPending(ShareChoices.make({ review: reviewOf('e') }))
      assert.strictEqual(s.model.sharingChoices, true)
      s.send(SharedMessage.ToggledChoice({ item: 'f' }))
      assert.deepStrictEqual(s.model.choices, ['e'], 'a press while sharing changes nothing')
      assert.strictEqual(s.pending.filter(entry => entry.command.name === 'shared-work/ReviewChoices').length, 0, 'and asks for no review of it')
      s.resolve(ShareChoices, SharedMessage.ShareChoicesFailed({ message: 'The service refused the publication.' }))
    }),
  )

  // The invitation is the maintainer's, shown once in a field nothing else keeps. Planted fault: draw it for whoever
  // reads the page, or keep the link after a refresh, and an invitation outlives the person who was meant to get it.
  it.effect('story: a maintainer invites one contributor and reads the link once in a masked field', () =>
    Effect.gen(function* () {
      const link = 'https://work.example.com/workspaces/my-project#work-invitation-' + '0'.repeat(64)
      const s = yield* HtmlScene.make(SharedWorkNoDeps, {})
      s.resolve(ReadShared, SharedMessage.GotList({ list: maintained }))
        .resolve(ReadChoices, SharedMessage.GotChoices({ items: openTasks.items }))
        .expect(Locator.attr('data-shared-invite-section'))
        .toExist()
        .expect(Locator.attr('data-shared-invitation'))
        .toBeAbsent()
        .click(Locator.attr('data-shared-invite'))
        .expect(Locator.attr('data-shared-invite-error'))
        .toHaveText(/Type the username/u)
        .type(Locator.attr('data-shared-invitee'), 'kim')
        .click(Locator.attr('data-shared-invite'))
        .expectExact(InviteContributor.make({ name: 'kim' }))
        .resolve(InviteContributor, SharedMessage.Invited({ invitation: { link: Redacted.make(link), endsAt: now + 48 * hour } }))
        .expect(Locator.attr('data-shared-invitation-link'))
        .toHaveAttribute('type', 'password')
        .expect(Locator.attr('data-shared-invitation-link'))
        .toHaveAttribute('readonly', '')
        .expect(Locator.attr('data-shared-invitation-link'))
        .toHaveValue(link)
        .expect(Locator.inside(Locator.attr('data-shared-invitation'), Locator.text('It works once, and it ends in 2d.')))
        .toExist()
        // Masked until the person asks to read it, and masked again on a refresh: the field is the only place it lives.
        .click(Locator.attr('data-shared-invite-reveal'))
        .expect(Locator.attr('data-shared-invitation-link'))
        .toHaveAttribute('type', 'text')
    }),
  )

  // Page state is data a replay, an export or a log may hold, so the one link that joins the workspace never reaches it
  // in the clear. Planted fault: unwrap it into the message, and the model keeps an invitation anyone could use.
  it.effect('story: the invitation stays redacted in the message and in the model, and only the field reads it', () =>
    Effect.gen(function* () {
      const link = 'https://work.example.com/workspaces/my-project#work-invitation-' + '0'.repeat(64)
      const invited = SharedMessage.Invited({ invitation: { link: Redacted.make(link), endsAt: now + 48 * hour } })
      assert.notInclude(JSON.stringify(Schema.encodeSync(SharedWorkNoDeps.message)(invited)), link, 'what a message carries is the marker')
      const s = yield* Story.make(SharedWorkNoDeps, {})
      s.resolve(ReadShared, SharedMessage.NotJoined({})).send(invited)
      assert.notInclude(JSON.stringify(Schema.encodeSync(SharedWorkNoDeps.model)(s.model)), link, 'and so is what the page keeps')
      assert.strictEqual(Redacted.value(s.model.invitation?.link ?? Redacted.make('')), link, 'the field draws it from the redacted value')
    }),
  )

  // Planted fault: keep the page's state on Disconnect, and the next list a person joins shows the last one's link.
  it.effect('story: one press makes one invitation, and disconnecting forgets its link and the picks', () =>
    Effect.gen(function* () {
      const s = yield* Story.make(SharedWorkNoDeps, {})
      s.resolve(ReadShared, SharedMessage.GotList({ list: maintained })).resolve(ReadChoices, SharedMessage.GotChoices({ items: picked }))
      s.send(SharedMessage.ToggledChoice({ item: 'e' })).resolve(ReviewChoices, SharedMessage.Reviewed({ review: reviewOf('e') }))
      s.send(SharedMessage.TypedInvitee({ value: 'kim' }))
      s.send(SharedMessage.PressedInvite())
        .expectExact(InviteContributor.make({ name: 'kim' }))
        .keepPending(InviteContributor.make({ name: 'kim' }))
      s.send(SharedMessage.PressedInvite())
      assert.strictEqual(s.pending.filter(entry => entry.command.name === 'shared-work/InviteContributor').length, 1, 'Enter again asks for no second link')
      s.resolve(InviteContributor, SharedMessage.Invited({ invitation: { link: Redacted.make('the link'), endsAt: now + 48 * hour } }))
      assert.isNotNull(s.model.invitation)
      s.send(SharedMessage.Disconnected())
      assert.strictEqual(s.model.invitation, null)
      assert.deepStrictEqual(s.model.choices, [])
      assert.strictEqual(s.model.review, null)
      assert.strictEqual(s.model.candidatesRead, false, 'the next list reads its own open tasks')
    }),
  )

  it.effect('scene: a contributor is never offered the invitation field', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(SharedWorkNoDeps, {})
      s.resolve(ReadShared, SharedMessage.GotList({ list }))
        .expect(Locator.attr('data-shared-invite-section'))
        .toBeAbsent()
        .expect(Locator.attr('data-shared-invitation'))
        .toBeAbsent()
    }),
  )

  // Planted fault: drop the `taken` entry on a granted Take. The row then offers no Hand in.
  it.effect('story: Take holds one key per press, a granted claim offers Hand in, and Hand in sends its pull request', () =>
    Effect.gen(function* () {
      const s = yield* Story.make(SharedWorkNoDeps, {})
      s.resolve(ReadShared, SharedMessage.GotList({ list }))
      const intent = s.model.intent
      s.send(SharedMessage.PressedTake({ item: 'a' })).expectExact(TakeShared.make({ item: 'a', operation: intent }))
      s.resolve(TakeShared, SharedMessage.TookAnswer({ item: 'a', taken: { item: 'a', epoch: 'e1', number: 3 }, notice: '' }))
      assert.notStrictEqual(s.model.intent, intent, 'the next press gets its own key')
      const held = {
        ...list,
        items: list.items.map(row =>
          row.id === 'a'
            ? { ...row, claim: { number: 3, holder: 'me', state: 'taken' as const, endsAt: now + 5 * hour }, canTake: false, avatarInitial: 'M' }
            : row,
        ),
      }
      s.resolve(ReadShared, SharedMessage.GotList({ list: held }))
      s.send(SharedMessage.PressedHandIn({ item: 'a' }))
      assert.strictEqual(s.model.notice, 'Type the pull request number, then Hand in.')
      s.send(SharedMessage.TypedPullRequest({ item: 'a', value: '51' }))
        .send(SharedMessage.PressedHandIn({ item: 'a' }))
        .expectExact(HandInShared.make({ item: 'a', epoch: 'e1', number: 3, pullRequest: 51 }))
      s.resolve(HandInShared, SharedMessage.HandedIn({ item: 'a', notice: '' })).resolve(ReadShared, SharedMessage.GotList({ list }))
      assert.deepStrictEqual(s.model.taken, [])
    }),
  )

  it.effect('story: a task someone took first keeps the press key and says who took it', () =>
    Effect.gen(function* () {
      const s = yield* Story.make(SharedWorkNoDeps, {})
      s.resolve(ReadShared, SharedMessage.GotList({ list }))
      const intent = s.model.intent
      s.send(SharedMessage.PressedTake({ item: 'a' }))
      s.resolve(TakeShared, SharedMessage.TookAnswer({ item: 'a', taken: null, notice: 'sam took it first. Choose another task.' })).resolve(
        ReadShared,
        SharedMessage.GotList({ list }),
      )
      assert.strictEqual(s.model.intent, intent)
      assert.strictEqual(s.model.notice, 'sam took it first. Choose another task.')
      assert.deepStrictEqual(s.model.taken, [])
    }),
  )
})
