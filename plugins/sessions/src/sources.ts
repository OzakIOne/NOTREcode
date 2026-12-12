import { InstallationDirectories } from '@notrecode/runtime-contracts/installation-directories'
import { Effect, FileSystem, Option, Path } from 'effect'
import type { SessionSource } from './contracts.ts'
import { type ParsedSession, SessionFormats } from './formats.ts'

/** One session on disk: where it is, what decides whether it changed, and how to read it. */
export interface Candidate {
  readonly path: string
  /** Modification time and size (and, for opencode, its message directory's): a change means read it again. */
  readonly fingerprint: string
  /** Epoch milliseconds of the file's modification time: the newest sessions are picked without reading them. */
  readonly modifiedAt: number
  readonly load: Effect.Effect<ParsedSession | undefined, { readonly message: string }>
}

export interface Discovered {
  readonly candidates: ReadonlyArray<Candidate>
  /** Files this plugin cannot read (compressed Codex rollouts). */
  readonly unsupported: number
}

export type FileSource = Exclude<SessionSource, 'notrecode'>

/** A file larger than this is skipped with a reason instead of being read whole into memory. */
const maxSessionFileBytes = 64 * 1024 * 1024

/** No candidates, typed: a source that reads nothing contributes none. */
const noCandidates: ReadonlyArray<Candidate> = []

/**
 * Claude Code keeps a subagent's side chain under `<project>/<session>/subagents/agent-*.jsonl`, and every one repeats
 * its parent's `sessionId`: indexed like a session, each would fight the parent for the one `claude:<sessionId>` row and
 * the loser would be read again on every run. The parent session holds the user-visible turns; the side chains are
 * skipped (see `plugins/sessions/README.md`).
 */
const isSubagentSidechain = (path: Path.Path) => (file: string) => file.split(path.sep).includes('subagents')

/**
 * The directories each source reads under a user home (or an AI-account profile home), as the tools lay them out:
 * Claude Code `projects/`, Codex `sessions/` and `archived_sessions/`, opencode `storage/` (its platform data directory),
 * pi `sessions/`, DSH's session projection cache (its other storages keep per-session records that are not conversations).
 * Every one of those homes comes from the one resolver, so a user who moved theirs with an official variable is read where
 * it lives, and a directory another product owns is never assumed here.
 */
export const defaultRoots = (input: { readonly env: Readonly<Record<string, string | undefined>>; readonly platform: string; readonly path: Path.Path }) => {
  const homes = InstallationDirectories.harnessesOf(input)
  const under = (home: string | undefined, ...segments: ReadonlyArray<string>) => (home === undefined ? [] : [input.path.join(home, ...segments)])
  return {
    claude: under(homes.claude, 'projects'),
    codex: [...under(homes.codex, 'sessions'), ...under(homes.codex, 'archived_sessions')],
    opencode: under(homes.opencode, 'storage'),
    pi: under(homes.pi, 'agent', 'sessions'),
    dsh: under(homes.dsh, 'storages', 'session_projcache', 'sessions'),
  } satisfies Readonly<Record<FileSource, ReadonlyArray<string>>>
}

/** Where an AI account's own profile keeps the sessions of its CLI (`CLAUDE_CONFIG_DIR`, `CODEX_HOME`, XDG dirs). */
export const profileRoots = (input: {
  readonly kind: string
  readonly profileDir: string
  readonly path: Path.Path
}): ReadonlyArray<{ readonly source: FileSource; readonly root: string }> => {
  if (input.kind === 'claude') return [{ source: 'claude', root: input.path.join(input.profileDir, 'projects') }]
  if (input.kind === 'codex')
    return [
      { source: 'codex', root: input.path.join(input.profileDir, 'sessions') },
      { source: 'codex', root: input.path.join(input.profileDir, 'archived_sessions') },
    ]
  if (input.kind === 'opencode') return [{ source: 'opencode', root: input.path.join(input.profileDir, 'data', 'opencode', 'storage') }]
  return []
}

export const makeDiscovery = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path

  const statOf = (file: string) =>
    fs.stat(file).pipe(
      Effect.map(info => ({
        mtime: Option.match(info.mtime, { onNone: () => 0, onSome: date => date.getTime() }),
        size: Number(info.size),
        directory: info.type === 'Directory',
      })),
      Effect.option,
    )

  /** Every file under `root` (relative names joined back to absolute paths); a missing root has none. */
  const walk = (root: string) =>
    fs.readDirectory(root, { recursive: true }).pipe(
      Effect.map(entries => entries.map(entry => path.join(root, entry))),
      Effect.orElseSucceed((): ReadonlyArray<string> => []),
    )

  const readText = (file: string, size: number) =>
    size > maxSessionFileBytes
      ? Effect.fail({ message: `${file} is ${size} bytes, over the ${maxSessionFileBytes}-byte limit for one session file` })
      : fs.readFileString(file).pipe(Effect.mapError(error => ({ message: error.message })))

  const lineFiles = (
    roots: ReadonlyArray<string>,
    parse: (raw: string, fallbackId: string) => ParsedSession | undefined,
    skip: (file: string) => boolean = () => false,
    extension = '.jsonl',
  ) =>
    Effect.gen(function* () {
      const files = (yield* Effect.forEach(roots, walk, { concurrency: 4 })).flat()
      const unsupported = files.filter(file => file.endsWith('.jsonl.zst')).length
      const found = yield* Effect.forEach(
        files.filter(file => file.endsWith(extension) && !skip(file)),
        file =>
          Effect.map(statOf(file), (info): ReadonlyArray<Candidate> => {
            if (Option.isNone(info) || info.value.directory) return []
            const stat = info.value
            const fallbackId = path.basename(file, extension)
            return [
              {
                path: file,
                fingerprint: `${stat.mtime}:${stat.size}`,
                modifiedAt: stat.mtime,
                load: Effect.map(readText(file, stat.size), raw => parse(raw, fallbackId)),
              },
            ]
          }),
        { concurrency: 16 },
      )
      return { candidates: found.flat(), unsupported } satisfies Discovered
    })

  /** One opencode session: its file, its message directory (whose time and file count are part of the fingerprint). */
  const opencodeSession = (root: string, file: string) =>
    Effect.gen(function* () {
      const info = yield* statOf(file)
      if (Option.isNone(info) || info.value.directory) return noCandidates
      const id = path.basename(file, '.json')
      const messagesDir = path.join(root, 'message', id)
      const messageFiles = (yield* walk(messagesDir)).filter(entry => entry.endsWith('.json')).sort()
      const directoryTime = Option.match(yield* statOf(messagesDir), { onNone: () => 0, onSome: value => value.mtime })
      const stat = info.value
      const candidate: Candidate = {
        path: file,
        fingerprint: `${stat.mtime}:${stat.size}:${directoryTime}:${messageFiles.length}`,
        modifiedAt: stat.mtime,
        load: Effect.gen(function* () {
          const session = yield* readText(file, stat.size)
          const messages = yield* Effect.forEach(messageFiles, messageFile =>
            Effect.gen(function* () {
              const message = yield* fs.readFileString(messageFile).pipe(Effect.mapError(error => ({ message: error.message })))
              const partFiles = (yield* walk(path.join(root, 'part', path.basename(messageFile, '.json')))).filter(entry => entry.endsWith('.json')).sort()
              const parts = yield* Effect.forEach(partFiles, part => fs.readFileString(part).pipe(Effect.orElseSucceed(() => '')))
              return { message, parts }
            }),
          )
          return SessionFormats.opencode({ session, messages }, id)
        }),
      }
      return [candidate]
    })

  const opencode = (roots: ReadonlyArray<string>) =>
    Effect.gen(function* () {
      const found = yield* Effect.forEach(
        roots,
        root =>
          Effect.flatMap(walk(path.join(root, 'session')), files =>
            Effect.forEach(
              files.filter(file => file.endsWith('.json')),
              file => opencodeSession(root, file),
              { concurrency: 8 },
            ),
          ),
        { concurrency: 4 },
      )
      return { candidates: found.flat(2), unsupported: 0 } satisfies Discovered
    })

  const discover = (source: FileSource, roots: ReadonlyArray<string>): Effect.Effect<Discovered> => {
    switch (source) {
      case 'claude':
        return lineFiles(roots, SessionFormats.claude, isSubagentSidechain(path))
      case 'codex':
        return lineFiles(roots, SessionFormats.codex)
      case 'pi':
        return lineFiles(roots, SessionFormats.pi)
      case 'dsh':
        // One JSON document per session, `session-<id>.json`.
        return lineFiles(roots, SessionFormats.dsh, file => !path.basename(file).startsWith('session-'), '.json')
      case 'opencode':
        return opencode(roots)
    }
  }

  /** Reads one indexed session again from its raw file, for `sessions.show` and `sessions.import`. */
  const loadOne = (source: FileSource, file: string): Effect.Effect<ParsedSession | undefined, { readonly message: string }> =>
    Effect.gen(function* () {
      if (source === 'opencode') {
        // <storage>/session/<project>/<id>.json
        const root = path.dirname(path.dirname(path.dirname(file)))
        const found = (yield* opencode([root])).candidates.find(candidate => candidate.path === file)
        return found === undefined ? undefined : yield* found.load
      }
      const info = yield* statOf(file)
      if (Option.isNone(info)) return yield* Effect.fail({ message: `${file} is gone` })
      const raw = yield* readText(file, info.value.size)
      if (source === 'dsh') return SessionFormats.dsh(raw, path.basename(file, '.json'))
      const fallbackId = path.basename(file, '.jsonl')
      return source === 'claude'
        ? SessionFormats.claude(raw, fallbackId)
        : source === 'codex'
          ? SessionFormats.codex(raw, fallbackId)
          : SessionFormats.pi(raw, fallbackId)
    })

  return { discover, loadOne }
})
