import { Effect, Option } from 'effect'
import { AnimationModel, type SourceInfo } from './animation-model.ts'
import { boundedInputArgs, type FfmpegFailed, type RunFfmpeg } from './ffmpeg.ts'

/**
 * The probe `animations.frames` and `animations.save` both run: ffmpeg reads the container without decoding a frame, so
 * one pass answers the size, the duration, the frame rate and the codec. Shared here so the two answers never disagree.
 */

/** Probe arguments for a local file only (no stdin, no network input, the decoder budgets of `boundedInputArgs`). */
const videoProbeArgs = (file: string) => [
  ...boundedInputArgs({ inputPath: file, startSeconds: 0, logLevel: 'info' }),
  '-map',
  '0:v:0',
  '-frames:v',
  '0',
  '-f',
  'null',
  '-',
]

/**
 * What ffmpeg read: the source, or nothing when it printed no parseable header, plus the diagnostics a caller uses to
 * tell "no video stream" from "unreadable". A failed run is the caller's to name: a missing ffmpeg and a file it cannot
 * open are different next steps.
 */
export const probeSource = (
  runFfmpeg: RunFfmpeg,
  file: string,
): Effect.Effect<{ readonly source: Option.Option<SourceInfo>; readonly stderr: string }, FfmpegFailed> =>
  runFfmpeg({ args: videoProbeArgs(file), maxOutputBytes: 1_000 }).pipe(
    Effect.map(result => ({ source: Option.fromNullishOr(AnimationModel.parseProbe(result.stderr)), stderr: result.stderr })),
  )
