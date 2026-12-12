import type { DurableObjectState } from '@cloudflare/workers-types'
import { promptStashPlugin } from '@maocode/prompt-stash'
import { makeWorkerApp, workerExposedOperations } from '../../src/worker-app.ts'
import type { WorkerEnv } from '../../src/worker.ts'

const expose = [...workerExposedOperations, 'messages.send', 'messages.list', 'prompts.save', 'prompts.list']
const additionalPlugins = [promptStashPlugin()]

export class HostedObject {
  readonly #state: DurableObjectState
  readonly #env: WorkerEnv
  #app: ReturnType<typeof makeWorkerApp> | undefined

  constructor(state: DurableObjectState, env: WorkerEnv) {
    this.#state = state
    this.#env = env
  }

  fetch(request: Request): Promise<Response> {
    this.#app ??= makeWorkerApp({
      storage: this.#state.storage,
      token: this.#env.NOTRECODE_TOKEN ?? '',
      participantId: this.#env.NOTRECODE_PARTICIPANT ?? 'cloudflare-worker',
      additionalPlugins,
      expose,
    })
    return this.#app.handler(request)
  }
}

export default {
  fetch: (request: Request, env: WorkerEnv): Promise<Response> =>
    env.THREADS.getByName(request.headers.get('x-maocode-installation') ?? 'default').fetch(request),
}
