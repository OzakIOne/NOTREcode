/**
 * The SDK's local mode as a script uses it: `connectLocal()`, one call, close. Prints the time from process start to
 * the first call's answer (`performance.now()` counts from the process time origin). `NOTRECODE_HOME` names the home.
 */
import { connectLocal } from '../../../packages/sdk/src/index.ts'

const maocode = connectLocal({ project: null })
const listed = await maocode.threads.list({})
const firstCallMs = performance.now()
await maocode.close()
console.log(JSON.stringify({ firstCallMs, threads: listed.threads.length }))
