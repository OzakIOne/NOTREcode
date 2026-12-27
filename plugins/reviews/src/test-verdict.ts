import type { CommandRun } from './contracts.ts'

/** What the run's test commands ended on: each command once, judged by its last run (a red one fixed since is green). */
export const testsOf = (commands: ReadonlyArray<CommandRun>) => {
  const exits = [...new Map(commands.flatMap(run => (run.isTest ? [[run.command, run.exitCode] as const] : []))).values()]
  if (exits.some(exit => exit !== null && exit !== 0)) return { count: exits.length, passed: false }
  return { count: exits.length, passed: exits.length === 0 || exits.includes(null) ? null : true }
}
