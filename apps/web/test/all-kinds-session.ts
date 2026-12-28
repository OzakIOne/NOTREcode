import type { Page } from '@playwright/test'
import { Effect, FileSystem, Path, Schema } from 'effect'
import { ChildProcess } from 'effect/process'
import { notreCli } from '@notrecode/web-testing'

/** What the tests that open every panel kind share: the plugins to turn on, a project, and when a body is drawn. */

const Plugins = Schema.Array(Schema.Struct({ id: Schema.String, status: Schema.String }))

const Kind = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  params: Schema.Array(Schema.String),
  instanceKey: Schema.NullOr(Schema.String),
})
const State = Schema.Struct({
  kinds: Schema.Array(Kind),
  layout: Schema.Struct({
    groups: Schema.Array(Schema.Struct({ panels: Schema.Array(Schema.Struct({ id: Schema.String, kind: Schema.String })) })),
  }),
})
export const Created = Schema.Struct({ id: Schema.String })

export const stateOf = (answer: { readonly structuredContent: unknown }) => Schema.decodeUnknownSync(State)(answer.structuredContent)
export const panelsOf = (state: typeof State.Type) => state.layout.groups.flatMap(group => group.panels)

/** The plugins a fresh installation leaves off: the session turns every one of them on, so no view is missing. */
export const pluginsOffByDefault = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const home = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-panels-list-' })
  const listed = Schema.decodeUnknownSync(Schema.fromJsonString(Plugins))(yield* notreCli(home, ['plugins', 'list', '--json']))

  return listed.flatMap(plugin => (plugin.status === 'disabled' ? [plugin.id] : []))
})

/** jj needs an identity in a scratch repository, for the test's own commands and for the runtime's workspace commands. */
export const jjIdentity = { JJ_USER: 'Notrecode Test', JJ_EMAIL: 'test@notrecode.local' }

/**
 * The project the session opens, as an owner's always has one: without it the views of a project (checkpoints, approval
 * mode, the review) answer that their operations are missing, which is the fixture, not the view.
 */
export const makeProject = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-panels-project-' })
  // A thread workspace defaults to the sibling `<root>-threads`, which the scoped temporary directory does not cover.
  yield* Effect.addFinalizer(() => fs.remove(`${root}-threads`, { recursive: true, force: true }).pipe(Effect.ignore))
  const jj = (args: ReadonlyArray<string>) =>
    Effect.gen(function* () {
      const child = yield* ChildProcess.make('jj', ['--no-pager', '--color', 'never', ...args], { cwd: root, env: jjIdentity, extendEnv: true })
      const code = yield* child.exitCode
      if (Number(code) !== 0) return yield* Effect.die(new Error(`jj ${args.join(' ')} exited ${Number(code)}`))
    }).pipe(Effect.scoped)
  yield* jj(['git', 'init'])
  yield* fs.writeFileString(path.join(root, 'README.md'), 'base\n')
  yield* jj(['describe', '-m', 'base'])
  yield* jj(['bookmark', 'create', 'main', '-r', '@'])
  yield* jj(['new'])

  return root
})

/**
 * A body that drew its view: past the layout's "Loading…" line and a view's own "Loading…" or "Reading…" lines, with
 * text a person can read. A refusal a person cannot act on (an operation the page may not call, a view that could not
 * load) is a broken view, not a drawn one.
 */
export const drawn = (page: Page, panel: string) =>
  Effect.promise(() =>
    page
      .waitForFunction(
        id => {
          const body = document.querySelector(`[data-wb-body="${id}"]`)
          if (!(body instanceof HTMLElement)) return false
          if (body.querySelector('iframe') !== null) return 'frame'
          const text = body.innerText.trim()
          if (/is not exposed by this server|could not load|is not granted to this view/u.test(text)) return `refused: ${text.slice(0, 200)}`
          if (text === '' || /^\s*(Loading|Reading)\b[^\n]*…\s*$/mu.test(text) || body.querySelector('[aria-busy="true"]') !== null) return false
          return 'text'
        },
        panel,
        { timeout: 30_000 },
      )
      .then(
        handle => handle.jsonValue().then(String),
        () => 'blank',
      ),
  )

/** What a body that never drew still waits for: its busy elements, or its Loading/Reading line. */
export const waitsFor = (page: Page, panel: string) =>
  Effect.promise(() =>
    page.evaluate((id: string) => {
      const body = document.querySelector(`[data-wb-body="${id}"]`)
      if (!(body instanceof HTMLElement)) return 'no body'
      const busy = [...body.querySelectorAll('[aria-busy="true"]')].map(element => {
        const attrs = [...element.attributes]
          .filter(attribute => attribute.name === 'id' || attribute.name.startsWith('data-'))
          .map(attribute => `${attribute.name}=${attribute.value}`)
        const text = element instanceof HTMLElement ? element.innerText.trim().slice(0, 60) : ''
        return `<${element.localName}${attrs.length > 0 ? ` ${attrs.join(' ')}` : ''}> "${text}"`
      })
      if (busy.length > 0) return busy.join(' | ')
      const waiting = body.innerText.match(/^\s*(Loading|Reading)\b[^\n]*…\s*$/mu)
      return waiting === null ? 'nothing marked busy' : waiting[0]
    }, panel),
  )
