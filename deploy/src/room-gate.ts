import type { RateLimit } from '@cloudflare/workers-types'
import { Throttle } from '@notrecode/work-service/throttle'

type Limiter = Pick<RateLimit, 'limit'> | undefined
type Headed = { readonly headers: { get(name: string): string | null } }

/**
 * A per-address limit in front of a Durable Object: the same throttle the work service puts in front of its objects,
 * counted by the caller's address (IPv6 by its /64). A caller over its minute gets one 429 and the object is never
 * reached; a request with no address, or a deployment with no limiter bound, is let through uncounted.
 */
const addressGate =
  (message: string, hint: string) =>
  async (request: Headed, limiter: Limiter): Promise<Response | undefined> => {
    if (!(await Throttle.spent(limiter, Throttle.addressOf(request)))) return undefined

    return new Response(JSON.stringify({ message, hint }), { status: 429, headers: { 'content-type': 'application/json' } })
  }

/** In front of a relay room (`/v1/rendezvous/<id>`). */
export const roomGate = addressGate('Too many connections from this address.', 'Wait a minute, then pair again.')

/** In front of an installation's object: every other route, `/health` included, before the object is woken. */
export const requestGate = addressGate('Too many requests from this address.', 'Wait a minute, then try again.')
