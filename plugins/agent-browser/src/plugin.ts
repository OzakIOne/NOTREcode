import { contribute, Verdict } from '@notrecode/kernel/contribution'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { definePlugin } from '@notrecode/kernel/plugin'
import { whenLoaded } from '@notrecode/kernel/when-loaded'
import { exposeTools, type ToolExposure } from '@notrecode/runtime-contracts/exposure'
import { threadsArchive, threadsPurge } from '@notrecode/threads/contracts'
import { Effect, Schema } from 'effect'
import { webHostOf } from './address.ts'
import {
  BrowserRefused,
  browserClick,
  browserOffMessage,
  browserClose,
  browserConsole,
  browserFill,
  browserNavigate,
  browserNetwork,
  browserScreenshot,
  browserSnapshot,
  browserStatus,
  operations,
} from './contracts.ts'
import { makeSidecarDriver } from './driver.ts'
import { browserPanelUi } from './ui-metadata.ts'

/**
 * A worker-local browser per thread: a Playwright sidecar process this machine starts for a thread, in a profile it
 * makes, that agents inspect (snapshot, screenshot, console, network) and drive (navigate, click, fill) through typed
 * operations, and that closes with the thread.
 *
 * Off by default, because it spends a browser process and machine time, and because no test yet proves the isolation the
 * plan owes (OS sandbox, egress and portal grants). Turned on, it never falls back to the user's signed-in browser:
 * a browser it cannot start is a refusal that names the fix.
 *
 * The installation reaches it through the `agent-browser` built-in entry (`src/builtin.ts`), which owns the switch a
 * person flips (`notre plugins enable agent-browser`). The plugin exposes its nine operations on every channel from one
 * declaration and closes a thread's browser when that thread is archived or purged. It keeps its own `enabled` option
 * for an embedder that loads it directly.
 */
export const BrowserOptions = Schema.Struct({
  enabled: Schema.optionalKey(Schema.Boolean),
  adapter: Schema.optionalKey(Schema.Literal('playwright')),
  profileRoot: Schema.optionalKey(Schema.String),
})
export type BrowserOptions = typeof BrowserOptions.Type

/** A thread id positional that falls back to the thread of the agent turn the command runs in. */
const threadArgument = { field: 'threadId', env: 'NOTRE_THREAD_ID' }

/**
 * The nine browser operations on every channel from one declaration: agent tool, MCP tool, generated `notre browser …`
 * command with flags from the Schemas, and a web palette action. A snapshot prints the page title and its URL, so an
 * agent reads what it is looking at before it clicks a ref.
 */
const browserExposures: ReadonlyArray<ToolExposure> = [
  {
    _tag: 'Tool',
    operation: 'browser.navigate',
    cli: { capabilities: [], path: ['browser', 'navigate'], positional: [threadArgument, 'url'] },
    render: { _tag: 'Text', lines: ['opened {threadId}'] },
  },
  {
    _tag: 'Tool',
    operation: 'browser.status',
    cli: { capabilities: [], path: ['browser', 'status'], positional: [threadArgument] },
    render: { _tag: 'Text', lines: ['browser open: {open}'] },
  },
  {
    _tag: 'Tool',
    operation: 'browser.snapshot',
    cli: { capabilities: [], path: ['browser', 'snapshot'], positional: [threadArgument] },
    render: {
      _tag: 'Text',
      lines: ['{url}', { each: 'nodes', lines: ['{ref}  {role}  {name|head:80}'] }],
    },
  },
  {
    _tag: 'Tool',
    operation: 'browser.click',
    cli: { capabilities: [], path: ['browser', 'click'], positional: [threadArgument, 'ref'] },
    render: { _tag: 'Text', lines: ['clicked {ref} in {threadId}'] },
  },
  {
    _tag: 'Tool',
    operation: 'browser.fill',
    cli: { capabilities: [], path: ['browser', 'fill'], positional: [threadArgument, 'ref', 'value'] },
    render: { _tag: 'Text', lines: ['filled {ref} in {threadId}'] },
  },
  {
    _tag: 'Tool',
    operation: 'browser.screenshot',
    cli: { capabilities: [], path: ['browser', 'screenshot'], positional: [threadArgument] },
    render: { _tag: 'Text', lines: ['{base64|head:40}… (PNG, base64)'] },
  },
  {
    _tag: 'Tool',
    operation: 'browser.console',
    cli: { capabilities: [], path: ['browser', 'console'], positional: [threadArgument] },
    render: { _tag: 'Text', lines: [{ each: 'entries', lines: ['{kind}  {text|firstLine|head:120}'], empty: 'the page logged nothing' }] },
  },
  {
    _tag: 'Tool',
    operation: 'browser.network',
    cli: { capabilities: [], path: ['browser', 'network'], positional: [threadArgument] },
    render: { _tag: 'Text', lines: [{ each: 'entries', lines: ['{method}  {status}  {url|head:120}'], empty: 'the page requested nothing' }] },
  },
  {
    _tag: 'Tool',
    operation: 'browser.close',
    cli: { capabilities: [], path: ['browser', 'close'], positional: [threadArgument] },
    render: { _tag: 'Text', lines: ['closed the browser of {threadId}'] },
  },
]

const closeOn = Effect.fn('on close')(function* (threadId: string) {
  const kernel = yield* Kernel
  // A thread with no browser has nothing to close, and an archived thread must still archive: a refusal is the answer.
  yield* kernel.invokeEncoded('browser.close', { threadId }).pipe(Effect.ignore)
})

/**
 * What the plugin adds beside its operations, on or off: the exposure, and the thread's browser closing with the thread
 * (archiving or purging it leaves no Chromium and no profile behind). Each binds to another plugin's operation, so each
 * is skipped in a generation without that plugin.
 */
const channels = [
  whenLoaded(exposeTools({ name: 'agent-browser', entries: browserExposures })),
  whenLoaded(
    contribute(threadsArchive).observe({
      name: 'close-thread-browser',
      tap: event => (event._tag === 'Succeeded' ? closeOn(event.output.id) : Effect.void),
    }),
  ),
  whenLoaded(
    contribute(threadsPurge).observe({
      name: 'close-purged-thread-browsers',
      tap: event => (event._tag === 'Succeeded' ? Effect.forEach(event.output.purged, closeOn, { discard: true }) : Effect.void),
    }),
  ),
]

const off = () =>
  Effect.fail(
    new BrowserRefused({
      message: browserOffMessage,
      hint: 'Turn it on where a browser may run: `notre plugins enable agent-browser` (an embedder passing `agent-browser.enabled` does the same). It starts its own Chromium in a fresh profile and never opens the browser you are signed into.',
    }),
  )

export const browserPlugin = (options: BrowserOptions = {}) =>
  definePlugin({
    id: 'agent-browser',
    version: '0.1.0',
    operations,
    setup: Effect.gen(function* () {
      const settings = yield* Schema.decodeUnknownEffect(BrowserOptions)(options)
      if (settings.enabled !== true)
        return [
          contribute(browserNavigate).impl({ name: 'off', strength: 'default', run: off }),
          contribute(browserStatus).impl({ name: 'off', strength: 'default', run: off }),
          contribute(browserSnapshot).impl({ name: 'off', strength: 'default', run: off }),
          contribute(browserClick).impl({ name: 'off', strength: 'default', run: off }),
          contribute(browserFill).impl({ name: 'off', strength: 'default', run: off }),
          contribute(browserScreenshot).impl({ name: 'off', strength: 'default', run: off }),
          contribute(browserConsole).impl({ name: 'off', strength: 'default', run: off }),
          contribute(browserNetwork).impl({ name: 'off', strength: 'default', run: off }),
          contribute(browserClose).impl({ name: 'off', strength: 'default', run: off }),
          // Its panel either way: opened while the browser is off, it names the switch instead of showing nothing.
          browserPanelUi,
          ...channels,
        ]
      const driver = yield* makeSidecarDriver({ profileRoot: settings.profileRoot })
      yield* Effect.addFinalizer(() => driver.closeAll)

      return [
        contribute(browserNavigate).impl({
          name: 'sidecar',
          strength: 'default',
          run: input => Effect.as(driver.navigate(input), { threadId: input.threadId }),
        }),
        contribute(browserStatus).impl({
          name: 'sidecar',
          strength: 'default',
          run: input => Effect.map(driver.isOpen(input.threadId), open => ({ open })),
        }),
        contribute(browserSnapshot).impl({
          name: 'sidecar',
          strength: 'default',
          run: input => driver.snapshot(input.threadId),
        }),
        contribute(browserClick).impl({
          name: 'sidecar',
          strength: 'default',
          run: input => Effect.as(driver.click(input), { threadId: input.threadId }),
        }),
        contribute(browserFill).impl({
          name: 'sidecar',
          strength: 'default',
          run: input => Effect.as(driver.fill(input), { threadId: input.threadId }),
        }),
        contribute(browserScreenshot).impl({
          name: 'sidecar',
          strength: 'default',
          run: input => Effect.map(driver.screenshot(input.threadId), base64 => ({ base64 })),
        }),
        contribute(browserConsole).impl({
          name: 'sidecar',
          strength: 'default',
          run: input => Effect.map(driver.console(input.threadId), entries => ({ entries })),
        }),
        contribute(browserNetwork).impl({
          name: 'sidecar',
          strength: 'default',
          run: input => Effect.map(driver.network(input.threadId), entries => ({ entries })),
        }),
        contribute(browserClose).impl({
          name: 'sidecar',
          strength: 'default',
          run: input => Effect.as(driver.close(input.threadId), { threadId: input.threadId }),
        }),
        // Its panel: the frame beside the thread, its URL, and the hand-off (`src/ui/browser-panel.ts`).
        browserPanelUi,
        // Leaving loopback is leaving this machine: a person decides that once, on the call that does it. The sidecar checks
        // the address again where the page ends up (`src/sidecar.ts`).
        contribute(browserNavigate).admit({
          name: 'egress-approval',
          guard: input => {
            const host = webHostOf(input.url)
            if (host === undefined)
              return Effect.succeed(Verdict.deny(`this browser opens web addresses only, not ${input.url}: give one that starts with http:// or https://`))

            return Effect.succeed(
              host.local ? Verdict.allow : Verdict.ask(`navigating thread ${input.threadId} to ${input.url} leaves this machine; a person must approve`),
            )
          },
        }),
        ...channels,
      ]
    }),
  })
