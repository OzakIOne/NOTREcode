import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'
import type { CodeIntelSettings } from '../src/contracts.ts'
import { codeRenamePreview } from '../src/index.ts'
import { makeLspClient, type LspClient } from '../src/lsp/client.ts'
import { WorkspacePaths } from '../src/workspace.ts'
import { testWorkspace } from './harness.ts'

/**
 * The two halves of a language client's lifecycle that [plans/17](../../../plans/17-verification-debt.md) row L3 left
 * unproven: a document that leaves the client's working set is closed on the server, and a rename is asked about with
 * `textDocument/prepareRename` before it is requested. Both are proven on what the server actually received, recorded
 * by a server this test writes; the last case repeats the refusal on the real TypeScript native server.
 */

/**
 * A language server that records every document lifecycle message it receives plus the rename questions asked at it, in
 * the order they arrive, and answers from env switches: `RECORD_LSP_LOG` is the file it appends to, `RECORD_LSP_PREPARE`
 * picks the `prepareRename` answer (`range`, `null` or `error`, the refusal the TypeScript native server gives).
 */
const recorderSource = `
import * as NodeFileSystem from '@effect/platform-node/NodeFileSystem'
import * as Effect from 'effect/Effect'
import * as FileSystem from 'effect/FileSystem'

const logPath = process.env.RECORD_LSP_LOG
const prepare = process.env.RECORD_LSP_PREPARE ?? 'range'
const runFs = effect =>
  Effect.runPromise(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      return yield* effect(fs)
    }).pipe(Effect.provide(NodeFileSystem.layer)),
  )
/** One line per message the server received, appended in arrival order: the record these tests assert against. */
const record = line => (logPath === undefined ? Promise.resolve() : runFs(fs => fs.writeFileString(logPath, line + '\\n', { flag: 'a' })))

const docs = new Map()
const send = message => {
  const body = Buffer.from(JSON.stringify(message), 'utf8')
  process.stdout.write(Buffer.concat([Buffer.from('Content-Length: ' + body.length + '\\r\\n\\r\\n'), body]))
}
const respond = (id, result) => send({ jsonrpc: '2.0', id, result })
const greetRange = { start: { line: 0, character: 10 }, end: { line: 0, character: 15 } }
const handle = async message => {
  const uri = message.params?.textDocument?.uri
  switch (message.method) {
    case 'initialize':
      return respond(message.id, { capabilities: { textDocumentSync: 1, renameProvider: { prepareProvider: true } } })
    case 'initialized':
      return
    case 'shutdown':
      return respond(message.id, null)
    case 'exit':
      process.exit(0)
    case 'textDocument/didOpen': {
      docs.set(uri, { text: message.params.textDocument.text, version: message.params.textDocument.version })
      return record('didOpen ' + uri)
    }
    case 'textDocument/didChange': {
      const doc = message.params.textDocument
      docs.set(uri, { text: message.params.contentChanges[0]?.text ?? '', version: doc.version })
      return record('didChange ' + uri)
    }
    case 'textDocument/didClose': {
      docs.delete(uri)
      return record('didClose ' + uri)
    }
    case 'textDocument/prepareRename': {
      await record('prepareRename ' + uri)
      if (prepare === 'null') return respond(message.id, null)
      if (prepare === 'error') return send({ jsonrpc: '2.0', id: message.id, error: { code: -32803, message: 'You cannot rename this element.' } })
      return respond(message.id, { range: greetRange, placeholder: 'greet' })
    }
    case 'textDocument/rename': {
      await record('rename ' + uri)
      return respond(message.id, { changes: { [uri]: [{ range: greetRange, newText: message.params.newName }] } })
    }
    default:
      return
  }
}
let chain = Promise.resolve()
const enqueue = message => {
  chain = chain.then(() => handle(message)).catch(() => {})
}
let buffer = Buffer.alloc(0)
process.stdin.on('data', chunk => {
  buffer = Buffer.concat([buffer, chunk])
  while (true) {
    const headerEnd = buffer.indexOf('\\r\\n\\r\\n')
    if (headerEnd === -1) return
    const header = buffer.subarray(0, headerEnd).toString('utf8')
    const match = /Content-Length:\\s*(\\d+)/iu.exec(header)
    if (!match) {
      buffer = buffer.subarray(headerEnd + 4)
      continue
    }
    const length = Number(match[1])
    const start = headerEnd + 4
    if (buffer.length < start + length) return
    const body = buffer.subarray(start, start + length).toString('utf8')
    buffer = buffer.subarray(start + length)
    let message
    try {
      message = JSON.parse(body)
    } catch {
      continue
    }
    enqueue(message)
  }
})
`

/**
 * Writes the recorder into `root`, with a `node_modules` link to this checkout: the script is spawned from a temporary
 * directory, and Node resolves its imports from where the file sits, not from the test process.
 */
const writeRecorder = (root: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    yield* fs.writeFileString(path.join(root, 'recorder-lsp.mjs'), recorderSource)
    const linked = yield* fs.exists(path.join(root, 'node_modules')).pipe(Effect.orElseSucceed(() => false))
    if (!linked) yield* fs.symlink(path.join(globalThis.process.cwd(), 'node_modules'), path.join(root, 'node_modules'))
  })

/** The messages the recorder server received, in arrival order, read back from its log. */
const received = (fs: FileSystem.FileSystem, log: string) =>
  Effect.map(fs.readFileString(log).pipe(Effect.orElseSucceed(() => '')), text =>
    text
      .split('\n')
      .map(line => line.trim())
      .filter(line => line !== ''),
  )

interface RecorderRun<A> {
  readonly environment?: Readonly<Record<string, string>>
  readonly openDocumentLimit?: number
  readonly use: (input: { readonly client: LspClient; readonly root: string; readonly log: string }) => Effect.Effect<A, unknown>
}

/** A spawned recorder server under a client whose scope the caller closes, so a stop can be observed after it returns. */
const withRecorder =
  <A>(run: RecorderRun<A>) =>
  (log: string) =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const root = yield* fs.makeTempDirectoryScoped({ prefix: 'code-intel-lifecycle-' })
        yield* writeRecorder(root)
        const script = path.join(root, 'recorder-lsp.mjs')
        const options = {
          language: 'typescript',
          root,
          rootUri: yield* WorkspacePaths.uriOf({ path, absolute: root }),
          command: [globalThis.process.execPath, script],
          environment: { RECORD_LSP_LOG: log, ...run.environment },
          initializationOptions: null,
          startTimeoutMs: 4_000,
        }
        const client = yield* makeLspClient(run.openDocumentLimit === undefined ? options : { ...options, openDocumentLimit: run.openDocumentLimit })
        return yield* run.use({ client, root, log })
      }),
    ).pipe(Effect.orDie)

const recorderSettings =
  (prepare: string) =>
  (scripts: { readonly execPath: string; readonly root: string }): CodeIntelSettings => ({
    formatting: { enabled: false },
    diagnostics: { timeoutMs: 2_000, startTimeoutMs: 6_000 },
    servers: [
      {
        language: 'typescript',
        extensions: ['.ts'],
        command: [scripts.execPath, `${scripts.root}/recorder-lsp.mjs`],
        environment: { RECORD_LSP_LOG: `${scripts.root}/record.log`, RECORD_LSP_PREPARE: prepare },
      },
    ],
  })

const nativeServer = await Effect.runPromise(
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const candidate = path.join(globalThis.process.cwd(), 'node_modules', '.bin', 'tsrs')
    const exists = yield* fs.exists(candidate).pipe(Effect.orElseSucceed(() => false))
    return exists ? candidate : undefined
  }).pipe(Effect.provide(NodeServices.layer)),
)

const nativeSettings = (server: string): CodeIntelSettings => ({
  formatting: { enabled: false },
  diagnostics: { timeoutMs: 20_000, startTimeoutMs: 25_000 },
  servers: [{ language: 'typescript', extensions: ['.ts'], command: [server, '--lsp', '--stdio'] }],
})

describe('language client lifecycle', () => {
  it.live('tells the server which documents it closed when its scope ends', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const scratch = yield* fs.makeTempDirectoryScoped({ prefix: 'code-intel-lifecycle-log-' })
      const log = path.join(scratch, 'record.log')
      yield* withRecorder({
        use: ({ client, root }) =>
          Effect.gen(function* () {
            yield* client.sync({ uri: `file://${root}/a.ts`, languageId: 'typescript', text: 'const a = greet\n' })
            yield* client.sync({ uri: `file://${root}/b.ts`, languageId: 'typescript', text: 'const b = greet\n' })
          }),
      })(log)
      const lines = yield* received(fs, log)
      // Nothing closes a document today: the server keeps both until the process is killed.
      assert.strictEqual(lines.filter(line => line.startsWith('didClose')).length, 2, `expected one didClose per open document, got ${JSON.stringify(lines)}`)
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it.live('closes the least recently used document when the working set is full', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const scratch = yield* fs.makeTempDirectoryScoped({ prefix: 'code-intel-lifecycle-log-' })
      const log = path.join(scratch, 'record.log')
      const opening = yield* withRecorder({
        openDocumentLimit: 2,
        use: ({ client, root }) =>
          Effect.gen(function* () {
            const uri = (name: string) => `file://${root}/${name}.ts`
            const text = (name: string) => `const ${name} = greet\n`
            yield* client.sync({ uri: uri('a'), languageId: 'typescript', text: text('a') })
            yield* client.sync({ uri: uri('b'), languageId: 'typescript', text: text('b') })
            // Reading a again makes it the most recent, so the third document pushes b out, not a.
            yield* client.sync({ uri: uri('a'), languageId: 'typescript', text: text('a') })
            yield* client.sync({ uri: uri('c'), languageId: 'typescript', text: text('c') })
            return root
          }),
      })(log)
      const rootUrl = `file://${opening}`
      // A working set of two: the third document pushes b out (and is announced after the close, so the server never
      // holds three), and the two that stay are closed when the server stops.
      assert.deepStrictEqual(yield* received(fs, log), [
        `didOpen ${rootUrl}/a.ts`,
        `didOpen ${rootUrl}/b.ts`,
        `didClose ${rootUrl}/b.ts`,
        `didOpen ${rootUrl}/c.ts`,
        `didClose ${rootUrl}/a.ts`,
        `didClose ${rootUrl}/c.ts`,
      ])
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it.live(
    'asks prepareRename and reports the server refusal instead of guessing one',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const workspace = yield* testWorkspace({ files: { 'src/a.ts': 'const a = greet\n   \n' }, codeIntel: recorderSettings('error') })
        yield* writeRecorder(workspace.root)
        const preview = yield* workspace.kernel.invoke(codeRenamePreview, { path: 'src/a.ts', line: 2, col: 2, newName: 'hello' })
        const lines = yield* received(fs, `${workspace.root}/record.log`)
        assert.include(lines, `prepareRename file://${workspace.root}/src/a.ts`, `got ${JSON.stringify(lines)}`)
        assert.notInclude(lines, `rename file://${workspace.root}/src/a.ts`, 'a refused rename is never requested')
        assert.match(preview.note ?? '', /You cannot rename this element\./u)
        assert.isNull(preview.preview.editHash)
      }).pipe(Effect.provide(NodeServices.layer)),
    10_000,
  )

  describe.skipIf(nativeServer === undefined)('real TypeScript native server', () => {
    it.live(
      'reports tsrs own refusal for a caret that names no symbol',
      () =>
        Effect.gen(function* () {
          const workspace = yield* testWorkspace({
            files: {
              'tsconfig.json': JSON.stringify({ compilerOptions: { strict: true, noEmit: true } }),
              'a.ts': 'export const greet = (n: string) => n\n   \n',
            },
            codeIntel: nativeSettings(nativeServer ?? ''),
          })
          const preview = yield* workspace.kernel.invoke(codeRenamePreview, { path: 'a.ts', line: 2, col: 2, newName: 'hello', timeoutMs: 20_000 })
          assert.match(preview.note ?? '', /You cannot rename this element\./u)
          assert.isNull(preview.preview.editHash)
          assert.deepStrictEqual(preview.preview.files, [])
        }).pipe(Effect.provide(NodeServices.layer)),
      60_000,
    )
  })
})
