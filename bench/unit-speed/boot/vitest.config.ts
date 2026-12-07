import { defineConfig } from 'vitest/config'

// The boot bench is not part of the unit project (it must never run in a gate): its own config includes only itself.
export default defineConfig({
  test: {
    name: 'boot-bench',
    include: ['bench/unit-speed/boot/measure.test.ts'],
    testTimeout: 300_000,
    hookTimeout: 60_000,
    isolate: false,
    pool: 'threads',
    maxWorkers: 1,
    reporters: ['default'],
  },
})
