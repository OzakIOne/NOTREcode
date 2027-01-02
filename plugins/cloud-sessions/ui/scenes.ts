import { defineScenes } from '@notrecode/ui-scenes/contracts'

/**
 * The Runs on menu and the Claude Code cloud sheet as scenes (`plugins/threads/src/ui/start-bar-component.ts` and
 * `packages/web-plugin/src/cloud-sheet.ts`, drawn by the real components in `apps/web/sandbox/islands.ts`). Every name,
 * path and account is invented: a scene never reads a real folder, account or provider.
 *
 * The menu scenes answer the four reads the start bar makes: the paired servers, the fleet's machines, the folder's start
 * options and `cloud.places`. `cloud-sessions-populated` is the one the where-runs feature proves: This machine checked,
 * Codex cloud unavailable with its reason, and Claude Code cloud ready with its plan note. The entry states (empty,
 * loading, error) are the ones every interactive plugin UI declares. The sheet takes no answer on open: its Claude Code
 * body only shows the message, the two steps and who pays.
 */

const folder = '/srv/notes'

const startOptions = {
  project: folder,
  vcs: 'git',
  bases: [{ base: 'main', name: 'main', remote: 'origin/main', date: 1_796_400_000_000, author: 'ada', description: 'Add the reading list' }],
  workspaces: [],
  base: 'main',
  mode: 'folder',
}

const places = [
  {
    provider: 'codex',
    label: 'Codex cloud…',
    consequence: 'sends to OpenAI',
    state: 'unavailable',
    reason: 'No Codex account is turned on',
    fix: { label: 'Turn on the Codex account codex-demo', command: 'notre accounts enable --verify codex-demo' },
    account: null,
    setup: null,
  },
  {
    provider: 'claude',
    label: 'Claude Code cloud…',
    consequence: 'starts on claude.ai',
    state: 'ready',
    reason: "The account's plan is unknown, so claude.ai may refuse the session.",
    fix: null,
    account: 'claude-work',
    setup: null,
  },
]

const menuFixtures = [
  { operation: 'web.servers', reply: { ok: true, output: { servers: [] } } },
  { operation: 'fleet.machines', reply: { ok: true, output: { hosts: [] } } },
  { operation: 'workspaces.startOptions', input: { project: folder }, reply: { ok: true, output: startOptions } },
  { operation: 'cloud.places', input: { path: folder }, reply: { ok: true, output: { places } } },
] as const

export default defineScenes({
  plugin: 'cloud-sessions',
  scenes: [
    {
      id: 'cloud-sessions-empty',
      label: 'Runs on with no folder: both provider clouds are listed and unavailable',
      state: 'empty',
      viewport: 'desktop',
      fixtures: [
        { operation: 'web.servers', reply: { ok: true, output: { servers: [] } } },
        { operation: 'fleet.machines', reply: { ok: true, output: { hosts: [] } } },
        {
          operation: 'cloud.places',
          input: {},
          reply: {
            ok: true,
            output: {
              places: places.map(place => ({
                ...place,
                state: 'unavailable',
                reason: 'This thread has no folder of a git repository to start from.',
                fix: null,
                account: null,
              })),
            },
          },
        },
      ],
    },
    { id: 'cloud-sessions-loading', label: 'Runs on while the provider clouds are read', state: 'loading', viewport: 'desktop', fixtures: [] },
    {
      id: 'cloud-sessions-error',
      label: 'Runs on when cloud.places fails: the menu shows no provider cloud',
      state: 'error',
      viewport: 'desktop',
      fixtures: [
        { operation: 'web.servers', reply: { ok: true, output: { servers: [] } } },
        { operation: 'fleet.machines', reply: { ok: true, output: { hosts: [] } } },
        { operation: 'workspaces.startOptions', input: { project: folder }, reply: { ok: true, output: startOptions } },
        { operation: 'cloud.places', input: { path: folder }, reply: { ok: false, error: 'CloudPlacesFailure: the accounts could not be read.' } },
      ],
    },
    {
      id: 'cloud-sessions-populated',
      label: 'Runs on with a folder: This machine checked, Codex cloud unavailable with its reason, Claude Code cloud ready',
      state: 'populated',
      viewport: 'desktop',
      fixtures: menuFixtures,
    },
    {
      id: 'cloud-sessions-populated-sheet',
      label: 'The Claude Code cloud sheet: the message, the two steps and who pays',
      state: 'populated',
      viewport: 'desktop',
      fixtures: [],
    },
  ],
})
