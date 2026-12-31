import { Context, Effect, Layer, PubSub } from 'effect'
import type { SignedHostRecord } from './contracts.ts'
import type { KeyIdentity } from '@notrecode/runtime-contracts/key-identity'

/** What one installation provides to its plugins once: its key and the address peers reach it at. */
export class LocalInstallation extends Context.Service<LocalInstallation, { readonly identity: KeyIdentity; readonly url: string }>()(
  'notrecode/federation/LocalInstallation',
) {}

/**
 * In-process change feed of owner-signed host records. A watch opened on a locally hosted resource ends when its
 * thread moves, and the peer-facing watch response carries `Moved { host }` so the watcher can follow the redirect.
 * Keyed by the entry point so a plugin reload keeps the feed, like the threads plugin keeps its own.
 */
export class FederationEvents extends Context.Service<FederationEvents, { readonly moved: PubSub.PubSub<SignedHostRecord> }>()(
  'notrecode/federation/FederationEvents',
) {}

export const layerFederationEvents: Layer.Layer<FederationEvents> = Layer.effect(
  FederationEvents,
  // audit-justified unbounded-queue: one record per owner-signed thread move; rare by construction
  Effect.map(PubSub.unbounded<SignedHostRecord>(), moved => FederationEvents.of({ moved })),
)
