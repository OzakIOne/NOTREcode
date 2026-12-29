import { ByteSize, Effect } from 'effect'
import { HttpIncomingMessage, type HttpServerError, type HttpServerRequest } from 'effect/http'

/**
 * The largest request body a server reads; `makeNodeListener` provides it around every app, because Effect reads a body
 * of any size unless told. A route that carries more (webhooks, thread moves, operation inputs) raises it for its own
 * reads with `withBodyLimit`.
 */
export const defaultBodyLimit = ByteSize.mebibytes(1)

export const withBodyLimit =
  (limit: ByteSize.ByteSize) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
    Effect.provideService(effect, HttpIncomingMessage.MaxBodySize, limit)

const isBodyTooLarge = (error: HttpServerError.HttpServerError) => error.reason._tag === 'RequestParseError' && error.reason.reason === 'BodyTooLarge'

/**
 * The body as text, `''` when it could not be read (the client left mid-way). A body over the limit still fails: the
 * server answers it 413 unless the route maps it to its own refusal.
 */
export const bodyText = (request: HttpServerRequest.HttpServerRequest) =>
  request.text.pipe(
    Effect.catchIf(
      error => !isBodyTooLarge(error),
      () => Effect.succeed(''),
    ),
  )
