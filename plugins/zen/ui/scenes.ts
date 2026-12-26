import { defineScenes } from '@notrecode/ui-scenes/contracts'

const at = 1_796_490_000_000

const projects = {
  projects: [
    { path: '/repo/notrecode', name: 'notrecode', addedAt: at - 86_400_000, lastUsedAt: at - 60_000, threads: 3, position: 0, image: null, imageSource: null },
    {
      path: '/repo/mobile-app',
      name: 'mobile-app',
      addedAt: at - 172_800_000,
      lastUsedAt: at - 3_600_000,
      threads: 1,
      position: 1,
      image: null,
      imageSource: null,
    },
  ],
}

const threads = {
  threads: [
    {
      id: 't1',
      title: 'Zen mobile UI status',
      project: '/repo/notrecode',
      createdBy: { id: 'local', kind: 'human', installation: null },
      createdAt: at - 120_000,
      updatedAt: at - 60_000,
      archivedAt: null,
      forkedFrom: null,
      importedFrom: null,
    },
  ],
  next: null,
  empty: [],
}

const baseFixtures = [
  { operation: 'projects.list', reply: { ok: true as const, output: projects } },
  { operation: 'threads.list', reply: { ok: true as const, output: threads } },
]

export default defineScenes({
  plugin: 'zen',
  scenes: [
    {
      id: 'zen-empty',
      label: 'Zen new thread empty state with project chips and starter prompts on phone',
      state: 'empty',
      viewport: 'phone',
      fixtures: baseFixtures,
    },
    { id: 'zen-loading', label: 'Zen loading projects and threads on first open on phone', state: 'loading', viewport: 'phone', fixtures: [] },
    {
      id: 'zen-error',
      label: 'Zen error banner when threads cannot be loaded on phone',
      state: 'error',
      viewport: 'phone',
      fixtures: [{ operation: 'threads.list', reply: { ok: false, error: 'ThreadsStorageFailure: database is unavailable' } }],
    },
    { id: 'zen-populated', label: 'Zen thread view on a 390 px phone', state: 'populated', viewport: 'phone', fixtures: baseFixtures },
    { id: 'zen-phone', label: 'Zen tabs dock and thread list on a 390 px phone', state: 'phone', viewport: 'phone', fixtures: baseFixtures },
  ],
})
