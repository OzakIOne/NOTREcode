import { PathClaims } from '@maocode/task-graph'
import { Schema } from 'effect'
import { OrdersPacket, type OrdersRequest, PlansRefused } from './contracts.ts'

/**
 * Executor orders as data, not as a dispatch: `plans.previewOrders` answers a canonically encoded packet a person can
 * read and an integration queue can hold, and refuses a request whose ownership is not exact and disjoint.
 *
 * Nothing here starts an order, spawns an executor or touches the filesystem. Declared ownership is a plan, never an
 * enforcement: a landed order is still checked against the paths it actually changed, and a `hostHint` says nothing
 * about where an order will really run. The path rule itself lives in `@maocode/task-graph`, so a swarm claims its files
 * with the same code an orders packet uses.
 */

/** The one rule an orders packet adds to the shared claim rule: two orders never execute one backlog item. */
const itemRefusalOf = (request: OrdersRequest): PlansRefused | null => {
  const items = new Map<string, string>()
  for (const order of request.orders) {
    const holder = items.get(order.itemId)
    if (holder !== undefined)
      return new PlansRefused({
        message: `orders ${holder} and ${order.key} both execute backlog item ${order.itemId}`,
        hint: 'Split the item, or give one order the work and the other a new item: two executors on one item duplicate the change.',
      })
    items.set(order.itemId, order.key)
  }
  return null
}

/** Every refusal a request passes before it is previewed, in the order a planner can fix them. */
const refusalOf = (request: OrdersRequest): PlansRefused | null => {
  const identity = PathClaims.identityRefusalOf(request.orders)
  if (identity !== null) return new PlansRefused(PathClaims.describe(identity, { one: 'order', many: 'orders' }))
  const item = itemRefusalOf(request)
  if (item !== null) return item
  const ownership = PathClaims.ownershipRefusalOf(request.orders)
  return ownership === null ? null : new PlansRefused(PathClaims.describe(ownership, { one: 'order', many: 'orders' }))
}

/** The canonical JSON of a packet: one encoding, field order fixed by the Schema, so equal data is equal bytes. */
const encodeCanonical = Schema.encodeSync(Schema.toCodecJson(OrdersPacket))

/**
 * The canonical text the digest covers: the packet as the contracts encode it, with ownership already sorted and every
 * optional field resolved to null, so the same batch always digests to the same value.
 */
const canonicalTextOf = (packet: typeof OrdersPacket.Type): string => JSON.stringify(encodeCanonical(packet))

/** The canonical packet: the request with ownership sorted and every optional field resolved, ready to be digested. */
const packetOf = (request: OrdersRequest): typeof OrdersPacket.Type => ({
  version: request.version,
  title: request.title,
  landing: request.landing,
  base: request.base,
  count: request.orders.length,
  orders: request.orders.map(order => ({
    key: order.key,
    itemId: order.itemId,
    title: order.title,
    own: [...order.own].sort(),
    instructions: order.instructions,
    agent: order.agent,
    model: order.model ?? null,
    hostHint: order.hostHint ?? null,
  })),
})

/** The order rules the operation reaches: what makes ownership exact and disjoint, and the packet it becomes. */
export class PlanOrders {
  static readonly refusalOf = refusalOf
  static readonly canonicalTextOf = canonicalTextOf
  static readonly packetOf = packetOf
}
