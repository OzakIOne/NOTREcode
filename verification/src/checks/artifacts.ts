import { Host } from '@maocode/host'
import { Effect } from 'effect'
import { type Check, Checks } from '../check.ts'
import { Commands } from '../command.ts'

/**
 * `plugins/artifacts/README.md`: attachments reach a vision model as file parts, proven against local Anthropic and
 * OpenAI-compatible stubs in `test/model-attachments.test.ts`. AT1 asks the question only a live vision model can
 * answer: what does it see? The chart is drawn by the smoke itself (no dependency, no fixture to drift) and titled with
 * a random word, so an answer that names it read the image rather than the prompt — the prompt never contains the word.
 */
export const artifactsSmokeScript = 'plugins/artifacts/test/smoke.ts'

export const artifactsVisionLive: Check = {
  id: 'artifacts/vision-live',
  title: 'A live vision model names the title of an attached chart',
  cost: 'tokens',
  ledger: 'AT1',
  requires: { env: ['ANTHROPIC_API_KEY'], note: 'needs a real ANTHROPIC_API_KEY (one haiku turn with one image)' },
  run: context =>
    Effect.gen(function* () {
      const result = yield* Commands.run({
        command: (yield* Host).execPath,
        args: [artifactsSmokeScript],
        cwd: context.repoRoot,
        env: { NOTRECODE_SMOKE_ARTIFACTS: '1' },
        timeoutMs: 180_000,
      })
      yield* Checks.requireThat(
        result.exitCode === 0,
        `the artifacts smoke exited ${result.exitCode}`,
        `${Checks.tail(result.stdout, result.stderr)}\n→ run: NOTRECODE_SMOKE_ARTIFACTS=1 node ${artifactsSmokeScript}`,
      )
      yield* Checks.requireThat(
        result.stdout.includes('"namesWord": true'),
        'the answer did not name the chart title: the model did not read the attached image',
        Checks.quote(result.stdout, 12),
      )
      return Checks.passed('a live vision model named the random title of an attached PNG chart', Checks.quote(result.stdout, 8))
    }),
}
