import { Effect } from 'effect'
import { commandAliases, type AliasConfig } from '../command-aliases.ts'
import { commandGroups, type CommandEntry, visibleCommands } from '../command-table.ts'
import { cliErrors } from '../errors.ts'
import { generatedFor } from '../exposed/load.ts'
import { exposedPlan } from '../exposed/plan.ts'
import { Output, render } from '../output.ts'

/** Concept chapters (BB's `guide`): what the pieces are and how they fit, not a flag reference. */
interface ChapterTexts {
  readonly [chapter: string]: string
}

export const chapters: ChapterTexts = {
  start: `Getting started, five minutes, no account needed to look around: a first message names how to connect a model.

  mao setup                          trust, a login or API key, the default model, approvals (--yes unattended)
  mao                                the REPL: type a message, press Enter
  mao chat "<prompt>"                one turn on a new thread, streamed here
  mao -p "<prompt>"                 one headless turn, then exit
  mao serve                          the web UI at its address, with a one-use login link (mao web login mints more)
  mao pair                           a phone or another device (needs a relay: relay.url and relay.appUrl)
  mao share <thread> --with <did>    another installation (needs federation enabled)

From a checkout, build the served page first: node apps/web/src/build.ts (a release binary carries it).
Full pages: docs/start/quick-start.md and docs/start/concepts.md in the checkout.`,
  overview: `First run? \`mao guide start\` walks install → setup → first turn → web UI → invite someone.

NOTREcode is a plugin-first harness. Every behavior is an operation in a registry; the CLI, the web UI, agents
and peers all call the same operations. \`mao\` is a thin boundary: it parses argv, boots a runtime profile, calls
operations and renders what comes back.

  mao                     the interactive REPL on a terminal (help otherwise)
  mao chat "<prompt>"     one turn on a new thread, streamed here
  mao -p "<prompt>"       one headless turn (text, json or stream-json)
  mao <group> <command>   one-shot commands; \`mao guide commands\` lists them all
  mao ops describe <id>   the exact input/output/error schema of any operation

Chapters: ${'start overview threads runs agents models workspaces plugins profiles ops mcp config serve page fleet federation json headless repl env completions'}.
Read one with \`mao guide <chapter>\`.`,
  profiles: `A profile is one person's saved settings and plugin switches, with a name. \`minimal\` is the defaults every
installation runs; \`full\` turns on every first-party plugin that makes sense for one person; your own (\`alex\`) is what
that person saved. Layers: defaults → installation → profile → project → thread.

  mao profiles list                    the built-in ones, yours, and what each changes
  mao profiles create alex --from-current  save what you set up as a profile
  mao profiles use alex                select it (--this-project for one project only)
  mao profiles show alex               the document, its extends chain, every setting it changes
  mao profiles export alex             a maoprofile1. string another person imports

A project can carry each collaborator's profile as a shared base under their home copy of the same name; \`extends\`
builds one profile on another.`,
  threads: `A thread is a durable conversation: messages from people, agents and tools, in order (seq). A thread belongs to
a project (the directory you ran \`mao\` in, or NOTRECODE_PROJECT). Threads survive every process: the REPL, \`mao -p\`
and the web UI read the same ones.

  mao threads list [--limit n --cursor c]   newest first, one page at a time
  mao threads new "<title>"                 create one
  mao threads show [<id>]                   one thread and its newest messages ($MAO_THREAD_ID by default)
  mao -c -p "<prompt>"                      continue the latest thread of this project
  mao -p --resume <id> "<prompt>"           continue a specific thread
  mao -r                                    pick one of this project's recent threads (arrow keys or a digit, Enter)
  mao -r <id>                               continue a given thread; a unique id prefix is enough`,
  runs: `A run is durable work with a journal: an agent turn is a run of kind agent.turn. Runs park when a tool call needs
approval (waitingApproval) and resume when someone answers, from any process. Closing a terminal never loses a run.

  mao runs list [--state s --kind k --thread t --limit n] | show <id> | watch [<id>] [--after <cursor>]
  mao runs approve <id> | reject <id> [--reason] | cancel <id> | pause <id> | resume <id> [--re-pin] | retry <id> [--re-pin]
  mao runs kinds                            the run kinds plugins registered`,
  agents: `An agent is a configured system prompt, model, tool allowlist and approval mode
(plugins.builtin.agent-loop.config.agents). The default agent always exists. Pick one with --agent (headless,
chat) or /agent in the REPL. \`mao agents list\` and \`mao agents show <id>\` show them with the tools each may call.`,
  models: `Models come from provider accounts you add with \`mao setup\` or \`mao accounts add\` (plugins.builtin.models.config.accounts; every apiKey is a
secret:ALIAS reference resolved from the environment). Pick one with --model provider/model or /model in the REPL.
\`mao models list [--provider <id>]\` shows what is available. NOTRECODE_SCRIPTED_MODEL=<file.json> replays a scripted model
(tests and demos, no API key).`,
  workspaces: `With the workspace built-in, each thread can own a JJ workspace beside the project; its file and shell
tools then resolve inside it. \`mao chat new "<text>" --workspace\` or \`mao -p --workspace\` creates one with the
thread; \`mao workspaces list\` shows them; \`mao workspaces integrate <thread>\` lands the work on its base.`,
  plugins: `Plugins contribute to operations (admit, prepare, around, impl, finalize, observe). Installation and project
*.plugin.ts files load once per command (watched by \`mao serve\`). Every loaded version is recorded:
\`mao plugins history\`, and \`mao plugins revert <id>\` serves an earlier one again.`,
  ops: `The registry is the CLI. Everything a command does is reachable directly:

  mao ops list [--kind query|mutation|stream|subscription]
  mao ops describe <id>               JSON Schema of input, output and error
  mao ops run <id> '<json>'           one call; '-' or --input - reads the JSON from stdin
  mao ops watch <id> '<json>'         a stream, one JSON line per element
  mao ops explain <id> ['<json>']     which plugin implements it, every guard and decorator, and why`,
  mcp: `\`mao mcp serve\` speaks MCP over stdio, so an MCP client starts it as a child process: the tools it serves are
the ones exposed by the installation that process runs in (its NOTRECODE_HOME, project and config), and every write an MCP
caller runs follows that installation's approval policy (plugins.builtin.mcp.config.callerWrites, approvals.mode).

  claude mcp add maocode -- mao mcp serve   register this installation with Claude Code
  mao help mcp                              the mcp commands, their flags, and the HTTP endpoint \`mao serve\` mounts
  mao tools                                 what is exposed, the same list a client sees

A client discovers tools with \`tools/list\`; when the surface is progressive some tools are deferred and reached through
\`tools.search\`, \`tools.describe\` and \`tools.call\`, so one \`tools/list\` answer need not list every exposed tool.`,
  config: `Configuration lives in $NOTRECODE_HOME/config.json (installation, default ~/.maocode) and
<project>/.maocode/config.json (project; it may tighten, never widen trust). Secrets are secret:ALIAS references,
resolved from NOTRECODE_SECRET_<ALIAS> at boot and never printed.`,
  serve: `\`mao serve [--host] [--port]\` binds the transport (WebSocket + HTTP) with the runtime's server profile. With
no server.tokens, a loopback or tailnet bind mints the owner token itself (secret:SERVER_OWNER in NOTRECODE_HOME/secrets,
mode 0600, never printed); a public bind refuses and names the fix. Plugin files are watched and hot-reloaded there.
Fleet and federation commands talk to it.`,
  page: `Driving an open web UI tab (WebMCP) starts with a person: pairing is human-confirmed, on purpose.

  1. In the NOTREcode tab you mean, click Pair WebMCP: the strip shows a pairing id (five minutes, dies with the tab).
  2. mao page tools --remote --pairing <id>                 what that tab registered
  3. mao page call page.state --remote --pairing <id>       read it; any listed tool takes --input '<json>'
  4. Revoke WebMCP in the strip, or close the tab, to end it.

--remote is this installation's running \`mao serve\`; --server <name> a paired one. Approving, sending and accepting a
review are not page tools: the person clicks them. Nobody at the browser? Use Playwright on a scratch instance (the
verify-maocode skill's shot and smoke); unattended pairing on a real profile is not offered.`,
  fleet: `fleet.enabled turns \`mao serve\` into a coordinator. \`mao fleet enroll\` prints a \`mao worker join\` line for
another machine; \`mao tests run <files…>\` shards test files across workers.`,
  federation: `federation.enabled lets installations share single threads with signed capabilities:
\`mao federation id\`, \`mao share <thread> --with <did>\`, \`mao accept '<invitation>'\`, \`mao threads remote list\`.`,
  json: `Scripting contract (schemaVersion 1):

  success   --json prints the bare operation output on stdout (no wrapper; \`mao ops describe <id>\` has the schema).
            Streams print JSONL, one element per line. --quiet drops human output, never JSON or errors.
  failure   stderr gets {"schemaVersion":1,"ok":false,"error":{"code","message","hint"}} with --json; a readable
            "error:"/"hint:" pair otherwise. stdout stays empty or holds only what succeeded before the failure.
  exit      0 ok · 1 failure · 2 usage (unknown_command, unknown_option, missing_required, unexpected_argument,
            invalid_value) · 4 not_found · 5 not_applied · 130 cancelled/interrupted`,
  headless: `\`mao -p "<prompt>"\` (or \`printf … | mao -p\`) runs one turn and exits (Claude Code's -p contract).

  --output-format text          the answer on stdout, progress on stderr
  --output-format json          one object: {type:"result", subtype, is_error, result, structured_output?,
                                session_id, threadId, runId, state, num_turns, duration_ms, usage, total_cost_usd}
  --output-format stream-json   JSONL: {type:"system",subtype:"init"} → step_start, delta, tool_call, tool_result,
                                approval, compacted, run, step_finish, turn_finish … → {type:"result"}.
                                Every line has seq (strictly increasing), at, session_id, threadId, runId.
  -c / --resume [id]            continue the latest thread here / a given thread (a unique prefix is
                                enough; no id continues the latest, and the REPL picks on a terminal)
  --agent, --model, --workspace, --permission-mode ask|auto-edit|full-auto
  --yes                         approve parked tool calls; without it a non-terminal run stops with a hint
  --json-schema '<schema>'      the final answer must be JSON matching it → structured_output
  --include-partial-messages    stream-json also carries reasoning_delta and run_activity lines
  @path in the prompt           attaches that file's content
Ctrl-C interrupts the turn (agent.interrupt), waits for it to end cancelled, and exits 130.`,
  repl: `Bare \`mao\` on a terminal opens the REPL (\`mao repl\` forces it, e.g. with piped stdin). Type a message to run a
turn; text streams as it arrives. \`mao repl -c\` continues the most recent thread, \`mao repl -r\` picks one (arrow keys or
a digit, Enter), \`mao repl -r <id>\` opens a given one. Slash commands: /new /threads /switch /model /agent /approve /reject /stop
/compact /status /help /exit, plus every command as /<command> (/runs list, /ops describe threads.list).
!<cmd> runs a shell command in the project; @path attaches a file. Ctrl-C interrupts a running turn; at the prompt,
press it twice to leave (or Ctrl-D, /exit). History lives in $NOTRECODE_HOME/history. Nothing is lost on exit: threads
and runs are durable, \`mao runs list\` shows a turn you left running.`,
  env: `Inside an agent turn, every shell command gets MAO_THREAD_ID, MAO_RUN_ID, MAO_PROJECT, MAO_WORKSPACE, MAO_HOME and
MAO_CLI, so a nested \`$MAO_CLI threads show\` targets the turn's thread without flags. Commands that take a thread or
run id default to MAO_THREAD_ID / MAO_RUN_ID, and \`mao ops run\` fills a \`thread\` a query or \`fleet.run\` leaves out (never
another mutation's); MAO_PROJECT is the project when NOTRECODE_PROJECT is unset.
NOTRECODE_HOME and NOTRECODE_PROJECT override the installation home and project.`,
  completions: `\`mao completions bash|zsh|fish\` prints a small script that asks \`mao __complete <words…>\` for candidates,
so operation ids, thread ids, run ids and enum values stay live. Install: \`mao completions zsh > ~/.zfunc/_mao\`
(zsh, with fpath), \`mao completions bash > ~/.local/share/bash-completion/completions/mao\`,
\`mao completions fish > ~/.config/fish/completions/mao.fish\`.`,
}

export const chapterNames = ['commands', ...Object.keys(chapters)]

const groupOf = (entry: CommandEntry) => entry.path.split(' ')[0] ?? ''

/** `mao guide commands [group]`: every command with what it calls and what --json prints; `--json` is the table itself. */
const commands = (group: string | undefined) =>
  Effect.gen(function* () {
    const out = yield* Output
    // The generated commands too: exposure is part of the command table.
    const generated = yield* generatedFor.current
    // The one-letter shorthands, from the same table help and completion read (`mao t l` is `mao threads list`), with this
    // installation's `cli.aliases` laid over the declarations so the page names the letters it actually accepts.
    const config = yield* commandAliases.readConfig().pipe(
      Effect.catch(() =>
        Effect.succeed<AliasConfig>({
          configured: undefined,
          barePrompt: 'explicit',
          problem: 'this home\u2019s config.json cannot be read; the declared aliases run',
        }),
      ),
    )
    const aliases = commandAliases.table({ generated, config })
    const all = [...visibleCommands, ...exposedPlan.entries(generated.commands)]
    // The shorthand each command answers to rides with its row, so `--json` (the docs page) lists it too.
    const rows = all.map(entry => {
      const shorthand = aliases.shorthand(entry.path)
      return shorthand === undefined ? entry : { ...entry, shorthand }
    })
    const entries = rows.filter(entry => group === undefined || groupOf(entry) === group)
    if (entries.length === 0)
      return yield* cliErrors.failure(
        `no command group named ${group}`,
        `Groups: ${[...new Set(all.map(groupOf).filter(name => name.length > 0))].join(', ')}.`,
        'not_found',
      )
    yield* render(
      entries,
      Effect.forEach(
        entries,
        entry =>
          Effect.gen(function* () {
            const calls =
              entry.target.kind === 'operations'
                ? entry.target.operations.join(', ')
                : entry.target.kind === 'local'
                  ? `(local: ${entry.target.action})`
                  : '(any operation)'
            const shorthand = 'shorthand' in entry && typeof entry.shorthand === 'string' ? entry.shorthand : undefined
            yield* out.line(shorthand === undefined ? `mao ${entry.path}`.trimEnd() : `mao ${entry.path}  (${shorthand})`.trimEnd())
            yield* out.line(`  ${entry.summary}`)
            yield* out.line(`  calls: ${calls}`)
            yield* out.line(`  --json: ${entry.json}`)
          }),
        { discard: true },
      ),
    )
  })

export const runGuide = (options: { readonly chapter: string | undefined; readonly group: string | undefined }) =>
  Effect.gen(function* () {
    const out = yield* Output
    if (options.chapter === 'commands') return yield* commands(options.group)
    const name = options.chapter ?? 'overview'
    const text = Object.hasOwn(chapters, name) ? chapters[name] : undefined
    if (text === undefined) return yield* cliErrors.failure(`no guide chapter named ${name}`, `Chapters: ${chapterNames.join(', ')}.`, 'not_found')
    const group = commandGroups[name]
    yield* render({ chapter: name, text }, out.line(group === undefined ? text : `${text}\n\nSee also: mao guide commands ${name}`))
  })
