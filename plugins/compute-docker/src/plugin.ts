import { type ComputeAdapter, notConfigured, registerAdapter } from '@maocode/compute/adapter'
import { ComputeNotConfigured, type ComputeSpec, type ProviderInfo } from '@maocode/compute/contracts'
import { Shell } from '@maocode/compute/shell'
import { definePlugin } from '@maocode/kernel'
import { Effect, type Redacted } from 'effect'
import type { DockerComputeOptions } from './options.ts'
import type { ChildProcessSpawner } from 'effect/process'

const configHint =
  'Set fleet.compute.docker: { "enabled": true, "dockerPath": "/usr/local/bin/docker", "image": "<image with mao>" } (mao config edit), then retry.'

const describeInfo = (options: DockerComputeOptions, configured: boolean, hint: string | null): ProviderInfo => ({
  provider: 'docker',
  description: 'A container per machine on the local docker daemon, running the fleet worker; destroy removes the container.',
  configured,
  hint,
  costMicrosPerHour: options.costMicrosPerHour ?? 0,
  supports: ['cpu', 'memoryMb', 'image', 'labels', 'idleTtlMs'],
})

const containerName = (machineId: string) => `maocode-compute-${machineId}`

/** What `Shell.run` answers: the exit code and the two streams. A non-zero exit is a result, not an error. */
type CliOutcome = Effect.Success<ReturnType<typeof Shell.run>>

/**
 * The docker CLI's own answer when the container named on the command line does not exist, with or without the daemon's
 * `Error response from daemon: ` prefix. Nothing else counts: an unreachable daemon, a permission error or a timeout
 * leaves the container's fate unknown, so it is a failed removal.
 */
const absentAnswer = (outcome: CliOutcome, name: string) => {
  const diagnostic = outcome.stderr.trim()
  return diagnostic === `No such container: ${name}` || diagnostic === `Error response from daemon: No such container: ${name}`
}

/** Rewrites a loopback coordinator URL to the alias containers resolve to this host. */
const containerUrl = (url: string, alias: string | null) =>
  alias === null ? url : url.replace(/^(wss?:\/\/)(127\.0\.0\.1|0\.0\.0\.0|localhost|\[::1\])(?=[:/]|$)/, `$1${alias}`)

/** `docker run` arguments for one machine (`Shell.containerRun`: the token travels by name only). */
const runArguments = (input: {
  readonly machineId: string
  readonly spec: ComputeSpec
  readonly url: string
  readonly options: DockerComputeOptions
  readonly image: string
}) => {
  const alias = input.options.hostAlias === undefined ? 'host.docker.internal' : input.options.hostAlias
  const url = containerUrl(input.url, alias)
  return Shell.containerRun({
    name: containerName(input.machineId),
    machineId: input.machineId,
    cpu: input.spec.cpu,
    memoryMb: input.spec.memoryMb,
    extra: [...(alias === null || url === input.url ? [] : ['--add-host', `${alias}:host-gateway`]), ...(input.options.runArgs ?? [])],
    image: input.image,
    command: Shell.withUrl(input.options.command ?? ['mao', 'worker', 'join', '{url}'], url),
    flags: Shell.workerFlags({
      machineId: input.machineId,
      home: input.options.workerHome ?? '/tmp/maocode-worker',
      slots: input.spec.cpu ?? 1,
      tools: input.options.tools ?? ['node'],
      labels: input.spec.labels,
    }),
  })
}

/** How a machine maps to docker: its container name, the URL it dials, its `docker run` arguments. */
export const DockerArgs = { containerName, containerUrl, runArguments }

/**
 * Provider `docker`: a machine is a container on the local docker daemon running the worker. The CLI is called by
 * absolute path with an argument list (no shell). Without an image (`image` option or `spec.image`) provisioning fails
 * with a hint instead of guessing one.
 */
export const dockerComputePlugin = (options: DockerComputeOptions = {}) =>
  definePlugin({
    id: 'compute-docker',
    version: '1.0.0',
    setup: Effect.gen(function* () {
      const dockerPath = options.dockerPath
      if (dockerPath === undefined || !dockerPath.startsWith('/'))
        return registerAdapter(
          notConfigured(describeInfo(options, false, `dockerPath must be an absolute path (got ${dockerPath ?? 'nothing'}). ${configHint}`)),
        )
      const services = yield* Effect.context<ChildProcessSpawner.ChildProcessSpawner>()
      const docker = (args: ReadonlyArray<string>, what: string, env?: Record<string, Redacted.Redacted<string>>) =>
        Shell.run({
          command: dockerPath,
          args,
          env,
          timeoutMs: 120_000,
          what: `docker ${what}`,
          hint: `Check that \`${dockerPath} info\` reaches the daemon (start Docker or OrbStack), then retry.`,
        }).pipe(Effect.provideContext(services))
      const remove = (machineId: string) =>
        Effect.gen(function* () {
          const name = containerName(machineId)
          const outcome = yield* docker(['rm', '--force', name], `remove ${name}`)
          if (outcome.exitCode === 0 || absentAnswer(outcome, name)) return
          // A removal that failed says nothing about the container: `start` must not run a replacement over it, and
          // `destroy` must not report the machine gone while its container may still be up.
          yield* Effect.asVoid(
            Shell.requireSuccess(
              outcome,
              `docker rm --force ${name}`,
              `Check that \`${dockerPath} info\` reaches the daemon (start Docker or OrbStack) and that \`${dockerPath} inspect ${name}\` finds the container with exactly that name, then retry.`,
            ),
          )
        })

      const adapter: ComputeAdapter = {
        info: describeInfo(options, true, null),
        create: input =>
          Effect.gen(function* () {
            const image = input.spec.image ?? options.image
            if (image === undefined)
              return yield* new ComputeNotConfigured({
                provider: 'docker',
                message: 'no image to run',
                hint: `Pass spec.image, or set the image option. ${configHint}`,
              })
            return containerName(input.machineId)
          }),
        start: input =>
          Effect.gen(function* () {
            // A resumed provisioning replaces the previous container of this machine; `rm --force` of a missing one is fine.
            yield* remove(input.machineId)
            const outcome = yield* docker(
              DockerArgs.runArguments({
                machineId: input.machineId,
                spec: input.spec,
                url: input.coordinatorUrl,
                options,
                image: input.spec.image ?? options.image ?? '',
              }),
              `run ${containerName(input.machineId)}`,
              { NOTRECODE_ENROLLMENT_TOKEN: input.token },
            )
            yield* Shell.requireSuccess(
              outcome,
              `docker run ${containerName(input.machineId)}`,
              `Run \`${dockerPath} logs ${containerName(input.machineId)}\` and check the image has the worker command.`,
            )
          }),
        destroy: input => remove(input.machineId),
      }
      return registerAdapter(adapter)
    }),
  })
