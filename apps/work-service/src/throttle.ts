import type { RateLimit } from '@cloudflare/workers-types'

/** What the throttle needs of a request: the address in front of the Worker, which Cloudflare puts in a header. */
export type Limiter = Pick<RateLimit, 'limit'>

/**
 * The throttle in front of an object: the one address a request is counted by, and whether that address has spent its
 * minute. A flood is answered here with one 429 and never reaches the object, so it costs a request, not a claim, a row
 * or a Durable Object's time. No bound throttle (a local run) and no address both let the request through uncounted.
 */
export class Throttle {
  /**
   * The one address a request is counted by: `cf-connecting-ip`, which Cloudflare sets and strips from what the caller
   * sent. No other header is read, so `x-forwarded-for`, `x-real-ip` or a `true-client-ip` of the caller's own cannot
   * move the count. Behind no proxy the header is absent, and an absent address is never counted.
   */
  static addressOf(request: { readonly headers: { get(name: string): string | null } }): string {
    return request.headers.get('cf-connecting-ip') ?? ''
  }

  /**
   * The key one caller is counted under: its address, or for IPv6 the /64 block it comes from. One machine holds a
   * whole block and may rotate through it, so counting single addresses would let a flood look like many callers. A
   * shape this cannot read (a mapped IPv4, anything else) is counted as it came.
   */
  static bucketOf(address: string): string {
    if (!address.includes(':')) return address
    const groups = Throttle.groupsOf(address)
    if (groups === undefined) return address

    return `${groups
      .slice(0, 4)
      .map(group => Number.parseInt(group, 16).toString(16))
      .join(':')}::/64`
  }

  static async spent(throttle: Limiter | undefined, address: string): Promise<boolean> {
    if (throttle === undefined || address === '') return false
    const { success } = await throttle.limit({ key: Throttle.bucketOf(address) })

    return !success
  }

  /** The eight groups of an IPv6 address, or undefined for anything else (`2001:db8::1`, `::1`, a mapped IPv4 is not). */
  private static groupsOf(address: string): ReadonlyArray<string> | undefined {
    const halves = address.split('::')
    if (halves.length > 2) return undefined
    const [head = '', tail] = halves
    const left = head === '' ? [] : head.split(':')
    const right = tail === undefined || tail === '' ? [] : tail.split(':')
    const groups = halves.length === 1 ? left : [...left, ...Array<string>(Math.max(0, 8 - left.length - right.length)).fill('0'), ...right]

    return groups.length === 8 && groups.every(group => /^[0-9a-f]{1,4}$/iu.test(group)) ? groups : undefined
  }
}
