import { afterAll } from '@effect/vitest'

const realFetch = globalThis.fetch

globalThis.fetch = input =>
  Promise.reject(new Error(`A test reached the network (${String(input)}). Tests never call a forge: use a scripted fetch or an in-memory forge strategy.`))

// Test files share a worker: the next one gets the real fetch back.
afterAll(() => {
  globalThis.fetch = realFetch
})
