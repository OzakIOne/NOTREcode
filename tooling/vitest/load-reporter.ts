import type { Reporter, SerializedError, TestCase, TestModule } from 'vitest/node'
import type { EvidenceInput } from './failure-load.ts'

/**
 * The reporter `vitest.config.ts` appends to the default one: one JSON line on stderr per red case, naming the project,
 * the repo-relative file, the bounded test id, how it failed, when, and the host load at that moment.
 *
 * It samples only when something already failed — the success path reads nothing, writes nothing, and does not even load
 * the sampler's module — and it never changes the run: no extra process, no assertion, and the exit status stays Vitest's
 * own. Whatever a reporter cannot read is recorded as unknown (`outcome`), because a green-looking zero on a loaded
 * machine is a lie.
 *
 * Two things override it, both on purpose. `NOTRECODE_TEST_LOAD_REPORT=0` opts out (the config appends no reporter), and an
 * explicit `--reporter` on the command line replaces the config's list entirely, so a run that names its reporters gets
 * exactly those; to keep the evidence, name this one too
 * (`--reporter=default --reporter=./tooling/vitest/load-reporter.ts`). This file is appended by the root config only: a
 * project with its own reporter list, or a config that builds its own, records nothing unless it appends this reporter.
 * A platform without `/proc` records `unavailable` rather than an invented zero.
 */

/** A failure before the sample joins it: the messages Vitest reported are what its kind is read from. */
interface Failure {
  readonly event: 'failed-case' | 'failed-suite' | 'failed-run'
  readonly project: string
  readonly file: string
  readonly test: string
  readonly messages: ReadonlyArray<string>
}

const messagesOf = (errors: ReadonlyArray<SerializedError>): ReadonlyArray<string> => errors.map(error => error.message)

export default class FailureLoadReporter implements Reporter {
  private recorded = 0
  private dropped = 0
  /** The files that already produced a failed case, so a suite is never reported twice for the same failure. */
  private readonly failedFiles = new Set<string>()

  /**
   * The sampler's module, loaded on the first failure and never on a green run: its imports (Effect and the Node
   * platform layers) are a cost the success path must not pay.
   */
  private sampler: Promise<typeof import('./failure-load.ts')> | undefined

  private load(): Promise<typeof import('./failure-load.ts')> {
    this.sampler ??= import('./failure-load.ts')
    return this.sampler
  }

  async onTestCaseResult(test: TestCase): Promise<void> {
    const result = test.result()
    // A retried-and-passed case, a skipped one, and every green case leave nothing behind: only the final state counts.
    if (result.state !== 'failed') return
    this.failedFiles.add(test.module.relativeModuleId)
    await this.record({
      event: 'failed-case',
      project: test.project.name,
      file: test.module.relativeModuleId,
      test: test.fullName,
      messages: messagesOf(result.errors),
    })
  }

  async onTestModuleEnd(module: TestModule): Promise<void> {
    // A file can fail without a failed case: a collecting error, or a `beforeAll` that throws. One line for that.
    if (module.state() !== 'failed' || this.failedFiles.has(module.relativeModuleId)) return
    await this.record({
      event: 'failed-suite',
      project: module.project.name,
      file: module.relativeModuleId,
      test: module.relativeModuleId,
      messages: [],
    })
  }

  async onTestRunEnd(_modules: ReadonlyArray<TestModule>, unhandledErrors: ReadonlyArray<SerializedError>): Promise<void> {
    // An unhandled rejection or a crashed worker: no case owns it, and the run still went red.
    if (unhandledErrors.length > 0) {
      await this.record({
        event: 'failed-run',
        project: '',
        file: '',
        test: '',
        messages: messagesOf(unhandledErrors),
      })
    }
    if (this.dropped > 0) {
      const { FailureLoad } = await this.load()
      await FailureLoad.dropped(this.dropped)
    }
  }

  /** The one place a sample is taken: at the cap, a failure is counted instead, and the run is never slowed further. */
  private async record(entry: Failure): Promise<void> {
    const { FailureLoad } = await this.load()
    if (this.recorded >= FailureLoad.cappedAt) {
      this.dropped += 1
      return
    }
    this.recorded += 1
    await FailureLoad.record({
      event: entry.event,
      project: entry.project,
      file: entry.file,
      test: entry.test,
      kind: FailureLoad.kind(entry.messages),
    } satisfies EvidenceInput)
  }
}
