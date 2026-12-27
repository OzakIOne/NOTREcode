import type { Kernel } from '@notrecode/kernel/kernel-service'
import { Clock, Deferred, Effect, FileSystem, Option, Path, PubSub, Schema, Stream } from 'effect'
import { Base64, Hex } from 'effect/encoding'
import type { Browse, BrowseTool, Gone } from './browse.ts'
import { ChromeRefused, type ChromeSession } from './contracts.ts'
import { ChromeNotices, type ChromeWait } from './notification.ts'
import { browseVersion } from './version.ts'

type Answer = 'yes' | 'no' | 'stopped'

/** One thread's tab. `answer` is there only while the person is asked. */
interface Held {
  readonly tab: string
  readonly shown: Exclude<ChromeSession, { readonly _tag: 'None' }>
  readonly answer?: Deferred.Deferred<Answer>
}

const Tabs = Schema.fromJsonString(
  Schema.Struct({ tabs: Schema.Array(Schema.Struct({ id: Schema.optionalKey(Schema.String), url: Schema.String, title: Schema.String })) }),
)
const HandedBack = Schema.fromJsonString(Schema.Struct({ outcome: Schema.String }))

/** Two minutes: long enough to read a question on a phone, short enough that a yes still fits the page. */
const answerWithin = '2 minutes'

/** A password, card or one-time-code field someone can see. Browse waits for it 1 ms, so this only looks. */
const privateField = 'input[type=password]:visible, input[autocomplete^=cc-]:visible, input[autocomplete=one-time-code]:visible >> nth=0'

/** The same by its label, for a field the selector cannot reach (a payment frame). A best effort, in English and French. */
const privateLabel =
  /passwor|passphrase|mot de passe|\bpin\b|one.?time|\b2fa\b|\botp\b|(?:security|verification|authentication) code|code de (?:s[eé]curit[eé]|v[eé]rification)|card number|num[eé]ro de carte|\bcv[cv]\b|expir|\biban\b/iu

const refused = (code: ChromeRefused['code'], message: string, hint: string) => new ChromeRefused({ code, message, hint })

const noSession = () => refused('no-session', 'This thread has no tab in the person’s Chrome.', 'Open a page with `chrome.open`; they are asked first.')
const stopped = (reason: string) =>
  refused(
    'stopped',
    `The person’s Chrome is closed to this thread: ${reason}.`,
    'Go on without it. Only the person can lift this, with “Let it ask again” above the message box of this thread.',
  )
const waiting = () => refused('waiting', 'This thread already waits for the person.', 'Wait for the action that asked them, then go on.')
const noAnswer = () => refused('no-answer', 'The person did not answer in time, which is a no.', 'Tell them what you wanted to do, and go on without it.')
const saidNo = () => refused('refused', 'The person said no.', 'Do not try the same thing another way. Ask them in the thread how to go on.')
const isPrivate = () =>
  refused(
    'private-field',
    'This page shows a password, code or card field, which is for the person alone.',
    'Give them the tab with `chrome.handOver`, and say what to do there.',
  )

/**
 * An element as Browse draws it: `- button "Save" [ref=e12]`, or `[ref=e4 selected="Small" 3 options]` with its state.
 * Read from the start of the line, with Browse's own escapes: a page may name its link `x [ref=e12]`.
 */
const elementLine = /^- ([a-z-]+) "((?:[^"\\]|\\.)*)" \[ref=(e\d+)([\] ].*)/u

/**
 * What the page wrote, on one line and between quotes it cannot close itself, before it goes into a question to the
 * person. A cut is shown: a page may put the words that matter at the end.
 */
const quoted = (text: string) => {
  const line = text.replaceAll(/\s+/gu, ' ').replaceAll(/[“”]/gu, '"').trim()
  return `“${line.length > 120 ? `${line.slice(0, 120)}…` : line}”`
}

/** An element in words for the person: what it is, its name, and its state. Only its number goes. */
const elementOf = (line: string) => {
  const [, role = 'element', name = '', , rest = ''] = elementLine.exec(line) ?? []
  const state = rest.startsWith(' ') ? ` [${rest.trim()}` : ''
  const words = `${name.replaceAll(/\\(["\\])/gu, '$1')}${state}`

  return { role, name, shown: words.trim() === '' ? `${role} without a name` : `${role} ${quoted(words)}` }
}

/**
 * The words of what pays or sends, in English and French. A best effort: every button is asked about anyway, but a link or
 * a choice in a list with other words is not.
 */
const paysOrSends =
  /\b(?:pay|buy|order|purchase|check ?out|subscribe|donate|transfer|book|send|post|publish|submit|reply|share|confirm|payer|acheter|command(?:er|e)|abonner|virement|envoyer|publier|partager|valider|confirmer|soumettre)\b|\br[eé](?:gler|server|pondre)\b/iu

/** What stands out on the card when the words of the element, or of the option chosen in it, look like that. */
const sends = (...words: ReadonlyArray<string>) => (words.some(text => paysOrSends.test(text)) ? 'It looks like it pays or sends something in your name.' : '')

/** Chrome updates the extension by itself, so another version than the one tried is no refusal: the person decides, knowing it. */
const untried = (extension: string | null) =>
  extension === browseVersion
    ? ''
    : `${
        extension === null
          ? 'The version of the Browse extension in your Chrome is unknown'
          : `The Browse extension in your Chrome is version ${extension.slice(0, 40)}`
      }, and this plugin was tried with ${browseVersion}.`

/** What the card asks: the question itself, what to know first (or nothing), what a yes covers and the words on its button. */
type Question = Pick<Extract<ChromeSession, { readonly _tag: 'Asking' }>, 'question' | 'warning' | 'detail' | 'scope' | 'yes' | 'begins'>

/** After as many yeses lost to a changing page, the person is not asked again there. */
const yesesLostInARow = 2

const originOf = (url: string) => (URL.canParse(url) ? new URL(url).origin : undefined)

/** The site as a person reads it: `shop.example`. Never cut, or a long name could pass for another. */
const siteOf = (url: string) => (URL.canParse(url) ? new URL(url).host : 'an unknown site')

/**
 * What each thread does in the person's Chrome. Kept in memory: after a restart no thread has a tab, and the first page
 * asks the person again. Every rule is here, because Browse itself lets its caller do anything on an allowed site.
 */
export const makeSessions = Effect.fn('browser-use sessions')(function* (options: { readonly browse: Browse; readonly sites: ReadonlyArray<string> }) {
  const { browse } = options
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const sites = options.sites.flatMap(site => originOf(site) ?? [])
  const changes = yield* PubSub.unbounded<{ readonly at: number }>()
  const threads = new Map<string, Held>()
  /** The yeses in a row a thread lost on one site, because the page changed under each. */
  const lostYeses = new Map<string, { readonly site: string; readonly times: number }>()
  let questions = 0

  const show = (threadId: string, held: Held | undefined) =>
    Effect.gen(function* () {
      if (held === undefined) threads.delete(threadId)
      else threads.set(threadId, held)
      yield* PubSub.publish(changes, { at: yield* Clock.currentTimeMillis })
    })

  /**
   * One word when it opens, then each change. It subscribes before that word: a card that read first and followed next
   * would never hear of a question asked between the two, and would hide Stop.
   */
  const told = Stream.unwrap(
    Effect.gen(function* () {
      const subscription = yield* PubSub.subscribe(changes)

      return Stream.concat(Stream.succeed({ at: yield* Clock.currentTimeMillis }), Stream.fromSubscription(subscription))
    }),
  )

  /** Each session's tab id is its group too, so closing the group takes the windows a page opened. */
  const close = (tab: string) => Effect.ignore(browse.tool('tabs', { action: 'close', group: tab }, { within: '10 seconds' }))

  /** Ends a session. Whoever waits for an answer is told, so nothing goes on behind a stop. */
  const end = (threadId: string, reason: string | undefined) =>
    Effect.gen(function* () {
      const held = threads.get(threadId)
      lostYeses.delete(threadId)
      yield* show(threadId, reason === undefined ? undefined : { tab: held?.tab ?? '', shown: { _tag: 'Ended', reason } })
      if (held?.answer !== undefined) yield* Deferred.succeed(held.answer, 'stopped')
      if (held !== undefined && held.shown._tag !== 'Ended') yield* close(held.tab)
    })

  yield* Effect.addFinalizer(() =>
    Effect.forEach(
      Array.from(threads.values()).filter(({ shown }) => shown._tag !== 'Ended'),
      ({ tab }) => close(tab),
      { concurrency: 4, discard: true },
    ),
  )

  /** The tab of a thread that may act now: nothing runs while the person is asked, has the tab, or stopped it. */
  const acting = (threadId: string) =>
    Effect.suspend(() => {
      const held = threads.get(threadId)
      if (held === undefined) return Effect.fail(noSession())
      if (held.shown._tag === 'Ended') return Effect.fail(stopped(held.shown.reason))
      return held.shown._tag === 'Acting' ? Effect.succeed(held.tab) : Effect.fail(waiting())
    })

  /** A person who ended the tab in Chrome stopped the thread. Browse or Chrome closing it on its own is no such order. */
  const lost = (threadId: string, tab: string, gone: Gone) =>
    Effect.gen(function* () {
      const held = threads.get(threadId)
      if (held?.shown._tag === 'Ended') return yield* stopped(held.shown.reason)
      if (held?.tab === tab) yield* end(threadId, gone.byPerson ? gone.why : undefined)
      if (gone.byPerson) return yield* stopped(gone.why)
      return yield* refused('no-session', `The tab is gone: ${gone.why}.`, 'Open the page again with `chrome.open`; the person is asked first.')
    })

  const tried = (threadId: string, name: BrowseTool, input: Schema.JsonObject, more?: Parameters<Browse['tool']>[2]) =>
    Effect.gen(function* () {
      const tab = yield* acting(threadId)
      const answer = yield* browse.tool(name, { ...input, tab }, more)

      return answer.gone === undefined ? answer : yield* lost(threadId, tab, answer.gone)
    })
  const run = (...args: Parameters<typeof tried>) =>
    Effect.flatMap(tried(...args), ({ ok, said }) => (ok ? Effect.succeed(said) : Effect.fail(browse.failed(said))))

  /** Shows on the card, in the thread list and in the inbox what waits for the person. Every way out puts back what was there before. */
  const whileShown = <A, E, R>(input: {
    readonly threadId: string
    readonly held: Held
    readonly before: Held | undefined
    readonly notice: ChromeWait
    readonly wait: Effect.Effect<A, E, R>
  }) => {
    const { threadId, held, before, notice, wait } = input

    return show(threadId, held).pipe(
      Effect.andThen(ChromeNotices.open(threadId, notice)),
      Effect.andThen(wait),
      Effect.ensuring(ChromeNotices.close(threadId)),
      Effect.ensuring(Effect.suspend(() => (threads.get(threadId) === held ? show(threadId, before) : Effect.void))),
    )
  }

  const ask = (threadId: string, tab: string, before: Held | undefined, question: Question) =>
    Effect.gen(function* () {
      const answer = yield* Deferred.make<Answer>()
      questions += 1

      return yield* whileShown({
        threadId,
        before,
        held: { tab, answer, shown: { _tag: 'Asking', id: questions, ...question } },
        notice: {
          title: question.question,
          body: [
            question.warning,
            question.detail,
            question.scope,
            'Answer on the card above the message box of the thread. No answer within two minutes is a no.',
          ]
            .filter(line => line !== '')
            .join('\n'),
          within: answerWithin,
        },
        wait: Effect.timeoutOption(Deferred.await(answer), answerWithin),
      })
    }).pipe(
      Effect.flatMap(
        Option.match({
          onNone: () => Effect.fail(noAnswer()),
          onSome: answer => {
            if (answer === 'yes') return Effect.void
            return Effect.fail(answer === 'no' ? saidNo() : stopped('you stopped it'))
          },
        }),
      ),
    )

  /** Names the site the tab is on now, on the card. A page outside the list (an error page of Chrome) is not named. */
  const seenOn = (threadId: string, tab: string, url: string) =>
    Effect.suspend(() => {
      const held = threads.get(threadId)
      const origin = originOf(url)
      const at = origin !== undefined && sites.includes(origin) ? siteOf(url) : ''
      return held?.tab === tab && held.shown._tag === 'Acting' && held.shown.site !== at
        ? show(threadId, { tab, shown: { _tag: 'Acting', site: at } })
        : Effect.void
    })

  const page = (threadId: string) =>
    Effect.gen(function* () {
      const tab = yield* acting(threadId)
      const { tabs } = yield* Schema.decodeUnknownEffect(Tabs)(yield* run(threadId, 'tabs', { action: 'list' })).pipe(
        Effect.catchTag('SchemaError', () => Effect.fail(browse.failed('The list of tabs could not be read.'))),
      )
      const found = tabs.find(({ id }) => id === tab)
      // A tab that left the list is told by the next call that uses it, with why.
      if (found === undefined) yield* run(threadId, 'snapshot', {})
      if (found === undefined) return yield* browse.failed('The tab is not in the list.')
      yield* seenOn(threadId, tab, found.url)

      return found
    })

  /** Runs what may lead to another site, then looks where the tab is. The look is for the card: the action stands without it. */
  const go = (...args: Parameters<typeof tried>) => Effect.tap(run(...args), () => Effect.ignore(page(args[0])))

  /**
   * The whole page as Browse draws it. Always the whole: Browse keeps an element's number only from its last outline, so
   * asking for one element alone would give every other a new number.
   */
  const outlineOf = (threadId: string) => run(threadId, 'snapshot', {})
  const lineOf = (outline: string, ref: string) =>
    Effect.suspend(() => {
      const line = outline
        .split('\n')
        .map(text => text.trim())
        .find(text => elementLine.exec(text)?.[3] === ref)

      return line === undefined ? Effect.fail(browse.failed(`There is no element ${ref} on the page now.`)) : Effect.succeed(line)
    })

  /** Fails closed: an answer that is neither "found" nor "timed out" counts as a private page. */
  const notPrivate = (threadId: string) =>
    Effect.gen(function* () {
      const { ok, said } = yield* tried(threadId, 'wait_for', { selector: privateField, state: 'attached', timeout: 1 })
      if (ok || !said.startsWith('Timed out')) return yield* isPrivate()
    })

  /**
   * Asks about one step on the page as `outline` shows it. The yes holds for that page alone: with another address or any
   * other word on it, nothing is done. The outline is read last, so that little can change between this look and the step.
   * A page that never stays the same ends in a refusal without a question, not in one question after another.
   */
  const askOnPage = (threadId: string, outline: string, step: string, rest: Pick<Question, 'warning' | 'scope' | 'yes'>) =>
    Effect.gen(function* () {
      const tab = yield* acting(threadId)
      const before = yield* page(threadId)
      const site = siteOf(before.url)
      const held = lostYeses.get(threadId)
      const lostHere = held?.site === site ? held.times : 0
      if (lostHere >= yesesLostInARow)
        return yield* refused(
          'changed',
          'The page keeps changing by itself, so no yes can hold on it. The person was not asked again.',
          'Give them the tab with `chrome.handOver` and say what to press.',
        )
      yield* ask(threadId, tab, threads.get(threadId), { question: `${step} on ${site}?`, detail: '', begins: false, ...rest })
      const now = yield* page(threadId)
      yield* notPrivate(threadId)
      if (now.url !== before.url || (yield* outlineOf(threadId)) !== outline) {
        lostYeses.set(threadId, { site, times: lostHere + 1 })
        return yield* refused('changed', 'The page changed while the person was asked, so nothing was done.', 'Read the page again, then ask again.')
      }
      lostYeses.delete(threadId)
    })

  const start = (threadId: string, url: string, title: string) =>
    Effect.gen(function* () {
      const { next, extension } = yield* browse.readiness
      if (next !== null) return yield* refused('not-ready', 'The person’s Chrome is not ready for agents.', next)
      // Another call of this thread may have asked while Browse was looked at.
      if (threads.has(threadId)) return yield* waiting()
      // Always a new id: Browse answers an id it knows with the old tab and its old list of sites.
      const tab = `notre-${Hex.random(8)}`
      yield* ask(threadId, tab, undefined, {
        question: `Let the agent use your Chrome on ${siteOf(url)}?`,
        warning: untried(extension),
        // The parsed address: a line break in the given one would write a line of its own here.
        detail: `For ${quoted(title)}, signed in as you, starting at ${new URL(url).href.slice(0, 200)}`,
        scope: `Yes covers ${sites.map(siteOf).join(', ')} in this thread until you stop it. You are asked again before it presses any button.`,
        begins: true,
        yes: 'Yes, allow',
      }).pipe(Effect.tapError(error => (error.code === 'refused' ? show(threadId, { tab, shown: { _tag: 'Ended', reason: 'you said no' } }) : Effect.void)))
      yield* show(threadId, { tab, shown: { _tag: 'Acting', site: siteOf(url) } })
      const opened = yield* browse
        .tool('tabs', { action: 'new', id: tab, group: tab, url, allowedOrigins: sites })
        .pipe(Effect.onError(() => end(threadId, undefined)))
      const held = threads.get(threadId)
      // Stopped while the page loaded: the stop found no tab to close yet.
      if (held?.tab !== tab || held.shown._tag === 'Ended') {
        yield* close(tab)
        return yield* stopped(held?.shown._tag === 'Ended' ? held.shown.reason : 'it was stopped')
      }
      if (opened.ok) return yield* Effect.ignore(page(threadId))
      if (opened.gone !== undefined) return yield* lost(threadId, tab, opened.gone)
      yield* end(threadId, undefined)
      return yield* browse.failed(opened.said)
    })

  const open = (threadId: string, url: string, title: Effect.Effect<string, never, Kernel>) =>
    Effect.gen(function* () {
      const held = threads.get(threadId)
      if (held?.shown._tag === 'Ended') return yield* stopped(held.shown.reason)
      if (sites.length === 0)
        return yield* refused('no-sites', 'No site is open to agents in the person’s Chrome.', 'Ask them to add the site in Settings, Plugins, Browser use.')
      const origin = originOf(url)
      if (origin === undefined || !sites.includes(origin))
        return yield* refused(
          'site-not-listed',
          `${origin ?? 'This address'} is not on the person’s list of sites.`,
          `Use one of ${sites.join(', ')}, or ask them to add it in Settings, Plugins, Browser use.`,
        )
      if (held === undefined) return yield* start(threadId, url, yield* title)
      yield* go(threadId, 'navigate', { url })
    })

  const click = (threadId: string, ref: string) =>
    Effect.gen(function* () {
      yield* notPrivate(threadId)
      const outline = yield* outlineOf(threadId)
      const { role, name, shown } = elementOf(yield* lineOf(outline, ref))
      const warning = sends(name)
      if (role !== 'link' || warning !== '')
        yield* askOnPage(threadId, outline, `${role === 'button' ? 'Press' : 'Click'} the ${shown}`, {
          warning,
          scope: 'Yes covers this one press only.',
          yes: 'Yes, press once',
        })
      yield* go(threadId, 'click', { ref })
    })

  const fill = (threadId: string, ref: string, value: string) =>
    Effect.gen(function* () {
      yield* notPrivate(threadId)
      const outline = yield* outlineOf(threadId)
      const line = yield* lineOf(outline, ref)
      if (privateLabel.test(line)) return yield* isPrivate()
      // Browse may type a line break as Enter, which sends in many message boxes.
      if (/[\r\n]/u.test(value))
        yield* askOnPage(threadId, outline, `Type several lines into the ${elementOf(line).shown}`, {
          warning: 'Some pages send several lines at once, in your name.',
          scope: 'Yes covers this one text only.',
          yes: 'Yes, type it',
        })
      yield* run(threadId, 'fill', { ref, value })
    })

  const press = (threadId: string, key: string) =>
    Effect.gen(function* () {
      yield* notPrivate(threadId)
      if (key === 'Enter' || key === 'Space')
        yield* askOnPage(threadId, yield* outlineOf(threadId), `Press ${key}`, {
          warning: 'It can send a form in your name.',
          scope: 'Yes covers this one press only.',
          yes: 'Yes, press once',
        })
      yield* go(threadId, 'press', { key })
    })

  const choose = (threadId: string, ref: string, value: string) =>
    Effect.gen(function* () {
      yield* notPrivate(threadId)
      const outline = yield* outlineOf(threadId)
      const { name, shown } = elementOf(yield* lineOf(outline, ref))
      const warning = sends(name, value)
      if (warning !== '')
        yield* askOnPage(threadId, outline, `Choose ${quoted(value)} in the ${shown}`, {
          warning,
          scope: 'Yes covers this one choice only.',
          yes: 'Yes, choose it',
        })
      yield* go(threadId, 'select', { ref, values: value })
    })

  const read = (threadId: string, find: string | undefined) =>
    Effect.gen(function* () {
      const outline = yield* run(threadId, 'snapshot', find === undefined ? {} : { find })
      const { url, title } = yield* page(threadId)

      return { url, title, outline }
    })

  const wait = (threadId: string, text: string) =>
    Effect.gen(function* () {
      const { ok, said } = yield* tried(threadId, 'wait_for', { text, timeout: 10_000 })
      if (!ok && !said.startsWith('Timed out')) return yield* browse.failed(said)

      return { found: ok }
    })

  const picture = (threadId: string) =>
    Effect.gen(function* () {
      yield* notPrivate(threadId)
      const folder = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-chrome-' })
      const file = path.join(folder, 'page.png')
      yield* run(threadId, 'screenshot', {}, { output: file })

      return { base64: Base64.encode(yield* fs.readFile(file)) }
    }).pipe(
      Effect.scoped,
      Effect.catchTag('PlatformError', () => Effect.fail(browse.failed('The picture could not be read.'))),
    )

  const handOver = (threadId: string, reason: string) =>
    Effect.gen(function* () {
      const tab = yield* acting(threadId)
      const answer = yield* whileShown({
        threadId,
        before: threads.get(threadId),
        held: { tab, shown: { _tag: 'HandedOver', reason } },
        notice: { title: 'An agent gave you a tab in your Chrome', body: `${reason}\nPress Continue in Chrome when you are done.`, within: '10 minutes' },
        wait: browse.tool('handoff', { tab, message: reason, timeoutSeconds: 600 }, { within: '11 minutes' }),
      })
      if (answer.gone !== undefined) return yield* lost(threadId, tab, answer.gone)
      // Stopped meanwhile, or the tab was closed under the card: the next look says which.
      yield* acting(threadId)
      const outcome = Option.match(Schema.decodeUnknownOption(HandedBack)(answer.said), { onNone: () => '', onSome: ({ outcome: is }) => is })
      // The person did the step the page never held still for: the next question starts afresh.
      if (outcome === 'continued') return void lostYeses.delete(threadId)
      if (outcome === 'timeout') return yield* noAnswer()
      yield* run(threadId, 'snapshot', {})
      return yield* outcome === 'cancelled' ? saidNo() : browse.failed(answer.said)
    })

  /**
   * An agent's own stop leaves a person's stop as it is. It first looks at the tab, or an agent could turn a Cancel in
   * Chrome it did not notice yet into a new question.
   */
  const stop = (threadId: string, byPerson: boolean) =>
    Effect.gen(function* () {
      if (byPerson) return yield* end(threadId, 'you stopped it')
      const held = threads.get(threadId)
      if (held === undefined || held.shown._tag === 'Ended') return
      const closed = yield* browse.tool('tabs', { action: 'close', tab: held.tab }, { within: '10 seconds' }).pipe(Effect.option)
      const gone = Option.getOrUndefined(closed)?.gone
      if (threads.get(threadId)?.shown._tag !== 'Ended') yield* end(threadId, gone?.byPerson === true ? gone.why : undefined)
    })

  return {
    sites,
    changes: told,
    /** The threads that wait for the person: for an answer, or for a step in the tab they were given. */
    waiting: () => Array.from(threads).flatMap(([threadId, { shown }]) => (shown._tag === 'Asking' || shown._tag === 'HandedOver' ? [threadId] : [])),
    session: (threadId: string): ChromeSession => threads.get(threadId)?.shown ?? { _tag: 'None' },
    answer: (threadId: string, id: number, answer: 'yes' | 'no') =>
      Effect.suspend(() => {
        const held = threads.get(threadId)
        return held?.answer !== undefined && held.shown._tag === 'Asking' && held.shown.id === id
          ? Effect.asVoid(Deferred.succeed(held.answer, answer))
          : Effect.fail(refused('no-answer', 'That question is no longer open.', 'Nothing was done. The agent asks again when it still needs you.'))
      }),
    goOn: (threadId: string) => Effect.suspend(() => (threads.get(threadId)?.shown._tag === 'Ended' ? show(threadId, undefined) : Effect.void)),
    open,
    read,
    click,
    fill,
    press,
    choose,
    wait,
    picture,
    handOver,
    stop,
    scroll: (threadId: string, by: number) => run(threadId, 'scroll', { deltaY: by }),
    back: (threadId: string) => go(threadId, 'navigate', { action: 'back' }),
  }
})
