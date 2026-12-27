import type { Request as WorkerRequest, Response as WorkerResponse } from '@cloudflare/workers-types'
import type { WorkServiceEnv } from './object.ts'

export { WorkServiceObject } from './object.ts'

declare const Response: typeof WorkerResponse

/** One Durable Object per workspace. The Worker only routes: the free plan gives it 10 ms, the object far more. */
const route = /^\/workspaces\/([a-z0-9][a-z0-9-]{0,62})\/(command|list)$/u

export default {
  fetch: async (request: WorkerRequest, env: WorkServiceEnv): Promise<WorkerResponse> => {
    const url = new URL(request.url)
    const [, workspace, action] = route.exec(url.pathname) ?? []
    // Only the workspace the host named: a guessed name must not create an object.
    if (workspace === undefined || action === undefined || workspace !== env.WORKSPACE)
      return Response.json({ message: 'No such workspace.', hint: 'Check the address the maintainer gave you.' }, { status: 404 })
    url.pathname = `/${action}`

    return env.WORK.get(env.WORK.idFromName(workspace)).fetch(url.toString(), request)
  },
}
