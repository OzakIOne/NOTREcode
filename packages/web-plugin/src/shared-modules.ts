/**
 * The modules the page lends a prebuilt plugin island (`UiSource.Island` with a `path`): a view written against the
 * page's own `effect`, `@effect/ui`, `@notrecode/web-plugin` and `@notrecode/design` must run on the same instances, or its
 * `KernelClient`, `IslandParams` and Schema classes would not be the page's. `@notrecode/web/island-build` leaves these
 * imports out of the island and reads them from the page at load time; the page's table of them is generated from this
 * one (`tooling/plugin-islands`, `apps/web/src/web/plugin-web-api.gen.ts` and `lent-members.gen.ts`).
 *
 * A lent module keeps every export it lends in the page's first load, so a module is lent whole (`'module'`) only when
 * that costs nothing; otherwise by named export, and a costly namespace by member: the `effect` barrel doubled the vendor
 * chunk (131 kB → 286 kB gzip) and `Stream` alone is 13.6 kB, measured 2026-12-08, while `Effect` and `Option` cost
 * nothing (the Module API already hands them over) and `Schema` is lent from a copy of its own (`module-schema.ts`). Every
 * `effect` namespace is lent from a copy of its own for the same reason (`pluginModuleEffect`, apps/web/src/vite-config.ts):
 * a module the page already loads is in one chunk with every export any chunk asks for, so a namespace an island reads as a
 * whole ships all of it in the page's first load (+25 649 B gz measured 2027-01-02). `@notrecode/design/css` is never lent:
 * the island build folds every `css()` call into class names, and lending it would put the runtime `css()` back in the
 * page. A name the page's own views already import is lent at no cost (it is in the page's graph); anything else grows with
 * what a view needs and its measured cost, and the page pays it before its first draw, so a name no view reaches is not
 * here. This table is what the two built-in views the page builds as islands reach (`src/ui/files.ts`,
 * `src/ui/thread-list.ts`, and the workspace packages they import): measured with the first-load budget
 * (`apps/web/test/bundle-budget.test.ts`), and `@notrecode/web/island-build` refuses an island that uses anything else.
 */
const lent = {
  // What a view written against the page's runtime uses: each namespace comes from a copy of its own (`pluginModuleEffect`,
  // apps/web/src/vite-config.ts), so what an island borrows of it arrives with the island, whatever the page's own code
  // keeps of that module.
  effect: {
    Array: 'all',
    Clock: 'all',
    Context: 'all',
    Deferred: 'all',
    Duration: ['Duration', 'Input', 'format', 'fromInputUnsafe', 'millis', 'min', 'minutes', 'seconds', 'sum', 'times', 'toMillis'],
    Effect: 'all',
    Equal: 'all',
    Exit: 'all',
    Fiber: 'all',
    FiberHandle: 'all',
    Latch: 'all',
    Layer: 'all',
    Match: 'all',
    Option: 'all',
    Predicate: 'all',
    Queue: ['clear', 'end', 'endUnsafe', 'failCauseUnsafe', 'into', 'offer', 'offerUnsafe', 'shutdown', 'sliding', 'take', 'unbounded'],
    Record: 'all',
    Redacted: 'all',
    Ref: 'all',
    Result: 'all',
    Schedule: 'all',
    Schema: 'all',
    SchemaGetter: 'all',
    Scope: 'all',
    Semaphore: 'all',
    Stream: [
      'Stream',
      'as',
      'callback',
      'catch',
      'catchCause',
      'changes',
      'changesWith',
      'concat',
      'debounce',
      'drain',
      'drop',
      'empty',
      'ensuring',
      'filter',
      'filterEffect',
      'flatMap',
      'flattenIterable',
      'fromEffect',
      'fromEffectDrain',
      'fromEffectRepeat',
      'fromEventListener',
      'fromIterable',
      'fromQueue',
      'make',
      'map',
      'mapEffect',
      'merge',
      'mergeAll',
      'never',
      'onFirst',
      'orElseIfEmpty',
      'paginate',
      'prepend',
      'provideService',
      'retry',
      'runDrain',
      'runForEach',
      'runHead',
      'succeed',
      'suspend',
      'switchMap',
      'take',
      'takeUntil',
      'tap',
      'tick',
      'toQueue',
      'unwrap',
      'zipLatest',
    ],
    Struct: 'all',
    SubscriptionRef: 'all',
  },
  '@effect/ui': 'module',
  '@effect/ui/html': 'module',
  // The page's own buttons, menus and cards: a panel that draws one reads the page's, not a second copy of the component.
  '@effect/ui-kit': {
    Button: 'all',
    Dialog: 'all',
    ListNavigation: 'all',
    Menu: 'all',
    MenuEvents: 'all',
    MenuProps: 'all',
    MenuTrigger: 'all',
    Popover: 'all',
    PreviewCard: 'all',
  },
  'effect/encoding': { Base64: 'all' },
  // A view's own contracts define its operations and read the page's contract helpers.
  '@notrecode/kernel/operation': { ConfirmOptIn: 'all', defineOperation: 'all' },
  '@notrecode/runtime-contracts/page-commands': { PageCommands: 'all' },
  '@notrecode/runtime-contracts/redacted-string': { RedactedString: 'all' },
  // One clock style per page: an island's clock times read the page's `TextKit.setClockStyle`, not its own copy at 9:05.
  '@notrecode/runtime-contracts/text': { ClockStyle: 'all', TextKit: 'all', wallSeconds: 'all' },
  // The thread list's own reads and helpers, for a view that redraws the list (a layout plugin's channels).
  '@notrecode/threads/contracts': { Quotes: 'all', messagesList: 'all', threadsReplay: 'all', threadsWatch: 'all' },
  '@notrecode/threads/facts': { ThreadCounts: 'all', threadsCounts: 'all' },
  '@notrecode/threads/list-url': { ListUrl: 'all', ThreadFilter: 'all' },
  '@notrecode/threads/project-picker': { ProjectPicker: 'all' },
  '@notrecode/threads/projects': { byPlacement: 'all', projectsList: 'all', projectsMove: 'all' },
  '@notrecode/threads/thread-list-helpers': { ThreadRow: 'all' },
  // The page's own connection: a copy inside an island would hold a second socket, and the panel would talk to the
  // server twice. Of it, a bundled view reads only these two: the reference a read carries and the encoder a request's
  // id goes through, both the page's instances. Lending the module whole would give the page a second entry for a
  // connection it already loads.
  '@notrecode/transport/client': { ReadsLetGo: 'all', encodedOperation: 'all' },
  // The island's own services (`IslandParams`, `KernelClient`) and the page's shared parts (panel, buttons, icons, fields).
  '@notrecode/web-plugin': 'module',
  '@notrecode/web-plugin/button-classes': 'module',
  '@notrecode/web-plugin/client': 'module',
  '@notrecode/web-plugin/count-badge': { CountBadge: 'all' },
  '@notrecode/web-plugin/design': {
    classes: 'all',
    inlineError: 'all',
    menuSheet: 'all',
    phoneTargets: 'all',
    popupHeight: 'all',
    popupMaxHeight: 'all',
    srOnly: 'all',
    truncate: 'all',
  },
  '@notrecode/web-plugin/dialog-chrome': { closeButton: 'all', closeGlyph: 'all', dialogClasses: 'all' },
  '@notrecode/web-plugin/errors': 'module',
  // A line that names a command (`notre plugins enable …`) gets its button in an installed plugin's panel too.
  '@notrecode/web-plugin/hint-actions': { HintActions: 'all' },
  '@notrecode/web-plugin/highlight': 'module',
  '@notrecode/web-plugin/highlight-tones': 'module',
  '@notrecode/web-plugin/icons': 'module',
  '@notrecode/web-plugin/page-sources': { pageOperations: 'all', pageSlots: 'all', pageTurns: 'all' },
  '@notrecode/web-plugin/panel': 'module',
  '@notrecode/web-plugin/select-field': 'module',
  // One session per page: a copy inside an island would open a second one, and two would disagree on what is saved.
  '@notrecode/web-plugin/shared-panel': 'module',
  '@notrecode/web-plugin/switch': { switchControl: 'all' },
  '@notrecode/web-plugin/viewer': { onServerMachine: 'all', viewer: 'all' },
} as const satisfies Readonly<Record<string, 'module' | Readonly<Record<string, 'all' | ReadonlyArray<string>>>>>

/** What the page lends of one module: all of it, its named exports (each whole or by member), or nothing. */
type Lent = 'module' | ReadonlyMap<string, 'all' | ReadonlyArray<string>>

const lentBySpecifier = new Map<string, Lent>(
  Object.entries(lent).map(([specifier, lends]) => [
    specifier,
    lends === 'module' ? 'module' : new Map<string, 'all' | ReadonlyArray<string>>(Object.entries(lends)),
  ]),
)

/**
 * The global the page's loaders sit on while a prebuilt island loads: `load(specifier)` answers the page's namespace.
 * The server's plugin files read the host's modules the same way (`globalThis.__notrecodePluginApi`).
 */
const lentGlobal = '__notrecodeWebApi'

/** What `globalThis.__notrecodeWebApi` holds: the page's namespace of one lent module, loaded on first use. */
interface LentModulesApi {
  readonly load: (specifier: string) => Promise<object>
}

declare global {
  // oxlint-disable-next-line no-var -- the global a prebuilt island reads by name; no module may own it
  var __notrecodeWebApi: LentModulesApi | undefined
}

/**
 * Installs the page's lent modules once: `loaders` is the page's generated table. A specifier outside it is refused
 * naming the list, so an island built against a newer `@notrecode/web-plugin` says what to update.
 */
const lendModules = (loaders: Readonly<Record<string, () => Promise<object>>>): void => {
  globalThis.__notrecodeWebApi ??= {
    load: specifier => {
      const load = Object.hasOwn(loaders, specifier) ? loaders[specifier] : undefined
      return load === undefined
        ? Promise.reject(
            new Error(
              `this page does not lend ${specifier} to plugin islands (see @notrecode/web-plugin/shared-modules); update the web app or rebuild the island against it`,
            ),
          )
        : load()
    },
  }
}

/** What the page lends prebuilt plugin islands, and how it lends it. */
export const LentModules = {
  /** Every lent specifier and what of it is lent, as declared. */
  table: lent,
  /** What the page lends of `specifier`, or `undefined` when it lends nothing of it (an island bundles it). */
  of: (specifier: string): Lent | undefined => lentBySpecifier.get(specifier),
  isLent: (specifier: string): boolean => lentBySpecifier.has(specifier),
  global: lentGlobal,
  lend: lendModules,
}
