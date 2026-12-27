import type { Request as WorkerRequest, Response as WorkerResponse } from '@cloudflare/workers-types'
import { type WorkServiceEnv, WorkServiceObject } from '@notrecode/work-service/object'
import worker from '@notrecode/work-service/worker'

declare const Response: typeof WorkerResponse

/** The service with a clock the test moves. It lives here, so the Worker people deploy has no way to change its time. */
export class ClockedWorkServiceObject extends WorkServiceObject {
  private ahead = 0

  protected override now(): number {
    return super.now() + this.ahead
  }

  override fetch(request: WorkerRequest): Promise<WorkerResponse> {
    const url = new URL(request.url)
    if (url.pathname !== '/clock') return super.fetch(request)
    this.ahead += Number(url.searchParams.get('ahead'))
    return Promise.resolve(Response.json({}))
  }
}

export default {
  fetch: (request: WorkerRequest, env: WorkServiceEnv): Promise<WorkerResponse> =>
    new URL(request.url).pathname === '/clock' ? env.WORK.get(env.WORK.idFromName(env.WORKSPACE ?? '')).fetch(request.url) : worker.fetch(request, env),
}
