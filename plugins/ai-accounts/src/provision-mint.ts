import { Duration, Effect, PlatformError, Redacted, Schema, Stream } from 'effect'
import { ChildProcess, type ChildProcessSpawner } from 'effect/process'

/**
 * Minting the one token Claude's own CLI hands out for `CLAUDE_CODE_OAUTH_TOKEN`, so a machine that runs turns can hold
 * a subscription credential without a browser and without a login file this installation reads. The command is
 * `claude setup-token` and nothing else: no login directory, no keychain entry, no ambient token, no shell
 * (`plugins/ai-accounts/README.md`).
 *
 * The value stays `Redacted` from here to the sealed copy that carries it to its machine, and the CLI's own output never
 * leaves this module: not into a message, not into a hint, not onto the terminal the mint was started from.
 */

/** The Claude Code release whose `setup-token` output this module reads, and the shape it prints. */
const cliVersion = '2.1.299'
const tokenPrefix = 'sk-ant-oat01-'
/** One complete token: the documented prefix and 32 or more base64url characters, never a cut one. */
const tokenShape = new RegExp(`^${tokenPrefix}[A-Za-z0-9_-]{32,}$`, 'u')
/** Every token-looking run in the output, however the release lays it out around prose. */
const tokenRun = new RegExp(`${tokenPrefix}[A-Za-z0-9_-]+`, 'gu')

export const claudeMintShape = { cliVersion, tokenPrefix, token: tokenShape }

/** 64 KiB per stream: one token is a short line, and the CLI has no reason to say more than a screen. */
const maxStreamBytes = 64 * 1024

/** The bound of one mint: the owner approves in a browser while the command waits for nothing but that. */
const mintDeadline = Duration.minutes(15)

/**
 * Environment names that would authenticate the CLI another way — a bearer token, an API key, or a token inherited from
 * the shell — all of which rank above the subscription login. They are removed from the child's environment, never
 * merely replaced, so a mint can never test against someone else's credential.
 */
const overriddenNames = ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN'] as const

/** Why one mint produced no token. A message names the step; the CLI's output is never part of one. */
class ClaudeMintFailed extends Schema.TaggedError<ClaudeMintFailed>()('ClaudeMintFailed', {
  reason: Schema.Literals(['unavailable', 'nonzero', 'unreadable', 'ambiguous', 'oversized', 'timed-out']),
  message: Schema.String,
  hint: Schema.String,
}) {}

/**
 * What a private process cannot do for the CLI: approve a browser sign-in. The recovery is the command a person runs in
 * their own terminal, and the value goes to its destination by secret reference, never back through a conversation.
 */
const terminalStep =
  'Run `claude setup-token` yourself in a terminal: it opens a browser sign-in and needs a person there, which this mint cannot provide. Keep the value it prints as secret:ALIAS and let the account profile read it, or set CLAUDE_CODE_OAUTH_TOKEN on the machine that runs the turns.'

const failed = (reason: (typeof ClaudeMintFailed.Type)['reason'], message: string, hint: string) => new ClaudeMintFailed({ reason, message, hint })

const decoder = new TextDecoder()

/** A stream that breaks while it is read is the CLI going away mid-mint, reported as such and never as raw platform. */
const readFailure = (error: ClaudeMintFailed | PlatformError.PlatformError): ClaudeMintFailed =>
  error._tag === 'ClaudeMintFailed'
    ? error
    : failed('unavailable', 'the CLI stopped answering while its output was read', `${terminalStep} If it crashed instead, run it once by hand to see why.`)

/** One stream, kept until it passes its bound: an over-long answer is refused, never truncated into a plausible one. */
const collect = (stream: Stream.Stream<Uint8Array, PlatformError.PlatformError>) =>
  stream.pipe(
    Stream.runFoldEffect(
      () => ({ text: '', bytes: 0 }),
      (state, chunk) => {
        const bytes = state.bytes + chunk.length
        return bytes > maxStreamBytes
          ? Effect.fail(
              failed(
                'oversized',
                'the CLI wrote more than 64 KiB while minting, so its output is not the token it should have printed',
                `${terminalStep} If the CLI started a long non-interactive report instead, this mint needs the release named in its shape note.`,
              ),
            )
          : Effect.succeed({ text: state.text + decoder.decode(chunk), bytes })
      },
    ),
  )

/**
 * The one token the output carries: exactly one complete value, whichever line or prose the release puts it on. Two
 * different runs mean the answer is ambiguous; a single run that is not a complete token means it was cut.
 */
const readToken = Effect.fn('claude setup token read')(function* (stdout: string) {
  const runs = [...new Set(stdout.match(tokenRun) ?? [])]
  if (runs.length === 0)
    return yield* failed(
      'unreadable',
      'the CLI exited cleanly without printing a token',
      `${terminalStep} The shape this mint reads is the one Claude Code ${cliVersion} prints; if the CLI was updated, notrecode needs that release's shape.`,
    )
  if (runs.length > 1)
    return yield* failed(
      'ambiguous',
      `the CLI printed ${runs.length} different tokens, so this mint cannot tell which one the approval made`,
      `${terminalStep} Mint again into one profile: a second token in one answer means two runs share this configuration directory.`,
    )
  const [only] = runs
  if (only === undefined || !tokenShape.test(only))
    return yield* failed(
      'unreadable',
      'the CLI printed a token that is cut short, so it is not the value its approval produced',
      `${terminalStep} A token cut at the pipe is usually a terminal reading it back: mint into a file or a secret store instead.`,
    )

  return Redacted.make(only)
})

interface ClaudeMintOptions {
  /** The trusted `claude` this installation configured, by absolute path: never a name resolved from the shell. */
  readonly binary: string
  /** The profile directory this mint pins, so the approval lands in that account and nowhere else. */
  readonly configDir: string
  readonly spawner: ChildProcessSpawner.ChildProcessSpawner['Service']
  /** The bound of this attempt; the fixed fifteen minutes unless a test drives a shorter one. */
  readonly deadline?: Duration.Input
}

/**
 * Mints one token, from `claude setup-token` to a `Redacted` value, under the pinned configuration directory and with the
 * overriding credentials scrubbed. A deadline, an interrupt or a scope close kills the child rather than leaving it
 * waiting for an approval nobody will give.
 */
export const mintClaudeToken = Effect.fn('claude setup token mint')(function* (options: ClaudeMintOptions) {
  return yield* Effect.scoped(
    Effect.gen(function* () {
      const handle = yield* options.spawner
        .spawn(
          ChildProcess.make(options.binary, ['setup-token'], {
            // Exactly one subcommand and no shell: the binary is the trusted configured one and the argument list is what
            // the documentation names.
            env: {
              ...Object.fromEntries(overriddenNames.map(name => [name, undefined] as const)),
              CLAUDE_CONFIG_DIR: options.configDir,
            },
            extendEnv: true,
            // The token is printed to stdout and this process keeps it: no stream is inherited, so nothing the CLI says
            // reaches a terminal, and nothing it asks can be answered.
            stdin: 'ignore',
            stdout: 'pipe',
            stderr: 'pipe',
            forceKillAfter: '1 second',
          }),
        )
        .pipe(
          Effect.mapError(() =>
            failed(
              'unavailable',
              `could not start ${options.binary}`,
              `Install Claude Code and point the plugin's claude binary option at it, then run the mint again.`,
            ),
          ),
        )
      const [exitCode, stdout] = yield* Effect.all([handle.exitCode, collect(handle.stdout), collect(handle.stderr)], {
        concurrency: 'unbounded',
      }).pipe(Effect.mapError(readFailure))
      if (Number(exitCode) !== 0)
        return yield* failed(
          'nonzero',
          `${options.binary} setup-token exited ${Number(exitCode)} without minting a token`,
          `${terminalStep} A non-zero exit here is the CLI saying it could not approve anything, and its own output stays with it.`,
        )
      return yield* readToken(stdout.text)
    }),
  ).pipe(
    Effect.timeoutOrElse({
      duration: options.deadline ?? mintDeadline,
      orElse: () =>
        Effect.fail(
          failed(
            'timed-out',
            `the CLI did not mint a token within ${Duration.format(Duration.fromInputUnsafe(options.deadline ?? mintDeadline))}`,
            `${terminalStep} A command that waits this long is usually an approval nobody started.`,
          ),
        ),
    }),
  )
})
