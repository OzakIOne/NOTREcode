import {
  type ApprovalIssuerShape,
  CallerGrant,
  type Invocation,
  type KernelShape,
  type Participant,
  type ScopeChain,
  WireError,
  PlainError,
  withApproval,
  withInvocation,
} from '@maocode/kernel'
import { Authenticate, type Authenticated } from '@maocode/transport'
import { Cause, Context, Effect, Layer, Option, Schema, Stream } from 'effect'
import { McpProtocol, McpSchema, McpServer } from 'effect/ai'
import { type Headers, HttpRouter, HttpServerRequest, HttpServerResponse } from 'effect/http'
import { approvalIssuerFor } from './approval-issuer.ts'
import { type ResourceDescriptor, type ToolDescriptor, toolsCall, toolsList, toolsSurface } from './contracts.ts'

export interface McpServeOptions {
  readonly kernel: KernelShape
  /**
   * Who an MCP client acts for when the transport carries no credentials (stdio): the installation's participant. The
   * caller itself is `{ kind: 'mcp', id: 'mcp:<client name>' }` on behalf of it, so guards treat it like an agent.
   */
  readonly onBehalfOf: Participant
  readonly scope?: ScopeChain
  /** Extra operation ids or `prefix.*` patterns to serve beyond the marked ones (`mao mcp serve --expose`). */
  readonly include?: ReadonlyArray<string>
  readonly exclude?: ReadonlyArray<string>
  /** On an `Ask` verdict: `elicit` asks the client's user when it supports elicitation (default); `deny` always returns the hint. */
  readonly approvals?: 'elicit' | 'deny'
  /**
   * Mints the grant an elicited approval re-runs the call with. Default: the issuer the kernel gave the mcp plugin (when
   * the kernel lists it in `approvalIssuers`); without one, an `Ask` is returned to the client as with `deny`.
   */
  readonly approvalIssuer?: ApprovalIssuerShape
  /** Maps bearer tokens to participants (the HTTP endpoint). Without it a request carrying a token is refused. */
  readonly authenticate?: Authenticate['Service']
}

/** The HTTP request headers of the current MCP request (empty on stdio), placed by a global MCP middleware. */
const CallerHeaders = Context.Reference<Headers.Headers | undefined>('maocode/mcp/CallerHeaders', { defaultValue: () => undefined })

const callerOf = (options: McpServeOptions, client: McpSchema.Implementation | undefined): Participant => ({
  id: `mcp:${client?.name ?? 'client'}`,
  kind: 'mcp',
  onBehalfOf: options.onBehalfOf,
})

const bearer = (header: string | undefined) => (header?.startsWith('Bearer ') ? header.slice('Bearer '.length) : undefined)

/** The invocation one MCP request runs as: the bearer token's participant over HTTP, the stdio caller otherwise. */
const invocationOf = (options: McpServeOptions) =>
  Effect.gen(function* () {
    const context = yield* McpSchema.McpRequestContext
    const headers = yield* CallerHeaders
    const token = bearer(headers?.['authorization'])
    const correlationId = `mcp:${crypto.randomUUID()}`
    if (token === undefined)
      return { invocation: { participant: callerOf(options, context.clientInfo), scope: options.scope ?? {}, correlationId }, granted: undefined }
    const authenticate = options.authenticate
    if (authenticate === undefined) return yield* new McpSchema.InvalidParams({ message: 'this MCP endpoint does not accept bearer tokens' })
    const authenticated: Authenticated = yield* authenticate
      .authenticate(token)
      .pipe(Effect.mapError(error => new McpSchema.InvalidParams({ message: `${error.reason}` })))
    return {
      invocation: { participant: authenticated.participant, scope: authenticated.scope, correlationId },
      // The token's grant travels with the call: an operation that starts work on the owner's behalf (runs.start) checks it.
      granted: authenticated.granted,
    }
  })

/** The caller's grant on one MCP call, for the operations that check what they start; a caller without one is unrestricted. */
const granted = <A, E, R>(caller: { readonly granted: ReadonlySet<string> | undefined }, effect: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
  caller.granted === undefined ? effect : Effect.provideService(effect, CallerGrant, caller.granted)

const text = (value: string) => McpSchema.TextContent.make({ type: 'text', text: value })

const toolResult = (output: unknown) =>
  new McpSchema.CallToolResult({
    content: [text(JSON.stringify(output, null, 2))],
    ...(typeof output === 'object' && output !== null && !Array.isArray(output) ? { structuredContent: output } : {}),
  })

const editDistance = (left: string, right: string): number => {
  let previous = Array.from({ length: right.length + 1 }, (_, index) => index)
  for (let row = 1; row <= left.length; row++) {
    const current = [row]
    for (let column = 1; column <= right.length; column++) {
      const cost = left[row - 1] === right[column - 1] ? 0 : 1
      current.push(Math.min((previous[column] ?? 0) + 1, (current[column - 1] ?? 0) + 1, (previous[column - 1] ?? 0) + cost))
    }
    previous = current
  }
  return previous[right.length] ?? left.length
}

/** The exposed ids a wrong one probably meant: closest first, at most three, within three edits. */
const closestIds = (wanted: string, ids: Iterable<string>): ReadonlyArray<string> =>
  [...ids]
    .map(id => ({ id, distance: editDistance(wanted, id) }))
    .filter(near => near.distance <= 3)
    .sort((left, right) => left.distance - right.distance || left.id.localeCompare(right.id))
    .slice(0, 3)
    .map(near => near.id)

/**
 * What a failed call tells the model and the user: the kernel's one plain sentence, then its one next step. The cause
 * stays on `structuredContent.error` (the encoded wire error) and on the error's own `detail`, so a model keeps the
 * whole failure without a reader ever seeing a tag, an operation id or a stack.
 */
const errorResult = (error: WireError) => {
  const view = PlainError.view(error)
  return new McpSchema.CallToolResult({
    content: [text(`${view.message}\nnext: ${view.next}`)],
    structuredContent: { error: encodeWireError(error), detail: view.detail },
    isError: true,
  })
}

const encodeWireError = Schema.encodeSync(Schema.toCodecJson(WireError))

const Approval = Schema.Struct({ approve: Schema.Boolean })

const supportsElicitation = Effect.map(McpSchema.McpRequestContext, context => context.clientCapabilities.elicitation !== undefined)

/** Calls the operation as the MCP caller; an `Ask` verdict becomes an elicitation the client's user answers. */
const callTool = (options: McpServeOptions, tool: ToolDescriptor, payload: unknown) =>
  Effect.gen(function* () {
    const caller = yield* invocationOf(options)
    const invocation = caller.invocation
    const call = granted(caller, options.kernel.invokeEncoded(tool.operation, payload ?? {})).pipe(withInvocation(invocation))
    const first = yield* Effect.result(call)
    if (first._tag === 'Success') return toolResult(first.success)
    const error = first.failure
    const issuer = options.approvalIssuer ?? approvalIssuerFor(options.kernel)
    if (error._tag !== 'ApprovalRequired' || options.approvals === 'deny' || issuer === undefined || !(yield* supportsElicitation)) return errorResult(error)
    const serverClient = yield* Effect.serviceOption(McpSchema.McpServerClient)
    if (Option.isNone(serverClient)) return errorResult(error)
    const answer = yield* McpServer.elicit({ message: `${tool.operation} asks for approval: ${error.reason}. Approve this call?`, schema: Approval }).pipe(
      Effect.provideService(McpSchema.McpServerClient, serverClient.value),
      Effect.option,
    )
    if (Option.isNone(answer) || !answer.value.approve) return errorResult(error)
    const operation = yield* options.kernel.operation(tool.operation).pipe(Effect.orDie)
    const decoded = yield* Schema.decodeUnknownEffect(Schema.toCodecJson(operation.input))(payload ?? {}).pipe(Effect.orDie)
    const by = invocation.participant.onBehalfOf?.id ?? invocation.participant.id
    const approved = yield* Effect.result(call.pipe(withApproval(issuer.issue({ operationId: tool.operation, input: decoded, by }))))
    return approved._tag === 'Success' ? toolResult(approved.success) : errorResult(approved.failure)
  }).pipe(Effect.withSpan('mcp tool serve', { attributes: { operation: tool.operation } }))

const readResource = (options: McpServeOptions, resource: ResourceDescriptor) =>
  Effect.gen(function* () {
    const invocation = yield* invocationOf(options).pipe(
      Effect.map(caller => caller.invocation),
      Effect.mapError(error => new McpSchema.InternalError({ message: error.message })),
    )
    const output = yield* options.kernel.invokeEncoded(resource.read, resource.readInput).pipe(
      withInvocation(invocation),
      Effect.mapError(error => new McpSchema.InternalError({ message: `${resource.read}: ${error._tag}` })),
    )
    return McpSchema.ReadResourceResult.make({
      contents: [McpSchema.TextResourceContents.make({ uri: resource.uri, mimeType: 'application/json', text: JSON.stringify(output, null, 2) })],
    })
  })

const MetaCall = Schema.Struct({ operation: Schema.String, input: Schema.optionalKey(Schema.Json) })
const decodeMetaCall = Schema.decodeUnknownOption(MetaCall)

/**
 * `tools.call` on MCP runs the named tool exactly as a direct `tools/call` would (same caller, elicited approval for that
 * tool and input), so a tool the progressive surface does not list behaves like one it does.
 */
const metaCall = (options: McpServeOptions, tools: ReadonlyMap<string, ToolDescriptor>, payload: unknown) =>
  Option.match(decodeMetaCall(payload), {
    onNone: () =>
      Effect.succeed(
        new McpSchema.CallToolResult({
          content: [text('tools.call needs { operation, input }.\nnext: pass {"operation": "<tool id>", "input": {}}; tools.search finds the id.')],
          isError: true,
        }),
      ),
    onSome: call => {
      const target = tools.get(call.operation)
      return target === undefined || target.operation === toolsCall.id
        ? Effect.succeed(
            new McpSchema.CallToolResult({
              content: [text(missingToolText(call.operation, tools.keys()))],
              isError: true,
            }),
          )
        : callTool(options, target, call.input ?? {})
    },
  })

/** An id that is not exposed: the closest ones that are, then the way to find one. */
const missingToolText = (wanted: string, exposed: Iterable<string>) => {
  const close = closestIds(wanted, exposed)
  const suggestion = close.length === 0 ? '' : ` Did you mean ${close.join(', ')}?`
  return `${wanted} is not an exposed tool here.${suggestion}\nnext: find one with tools.search, then read its input with tools.describe.`
}

const isObjectSchema = Schema.is(Schema.Struct({ type: Schema.Literal('object') }))

/**
 * MCP wants an object schema. An input that is an object schema is served as is; one that accepts `{}` without being
 * described as an object (`Schema.Struct({})` is "not null") is served as an empty object; anything else is not a tool.
 */
const mcpInputSchema = (kernel: KernelShape, tool: ToolDescriptor) =>
  isObjectSchema(tool.inputSchema)
    ? Effect.succeedSome(tool.inputSchema)
    : kernel.operation(tool.operation).pipe(
        Effect.map(operation =>
          Option.map(Schema.decodeUnknownOption(Schema.toCodecJson(operation.input))({}), (): Schema.Json => ({ type: 'object', properties: {} })),
        ),
        Effect.orElseSucceed(() => Option.none<Schema.Json>()),
      )

/**
 * Registers the exposed operations as MCP tools and the exposed resources, and keeps both in step with kernel
 * generations: a new, changed or removed tool sends `notifications/tools/list_changed` (additions through `addTool`,
 * removals and surface moves by the sync itself), a removed resource sends `notifications/resources/list_changed`, and
 * a removed tool answers as not found. Each watched resource sends `notifications/resources/updated` to the sessions
 * that subscribed to it.
 */
export const registrations = (options: McpServeOptions) =>
  Layer.effectDiscard(
    Effect.gen(function* () {
      const server = yield* McpServer.McpServer
      const tools = new Map<string, ToolDescriptor>()
      const resources = new Map<string, ResourceDescriptor>()
      const watching = new Set<string>()
      const serverInvocation: Invocation = {
        participant: callerOf(options, { name: 'server', version: '0' }),
        scope: options.scope ?? {},
        correlationId: 'mcp:sync',
      }

      const visible = (live: Map<string, unknown>, key: string) => Context.make(McpSchema.EnabledWhen, () => live.has(key))
      /** The progressive surface (`tools.surface`): what clients outside `flatClients` see in `tools/list`. */
      let listed: { readonly all: boolean; readonly ids: ReadonlySet<string>; readonly flatClients: ReadonlyArray<string> } = {
        all: true,
        ids: new Set(),
        flatClients: [],
      }
      const listedTo = (key: string) =>
        Context.make(
          McpSchema.EnabledWhen,
          client =>
            tools.has(key) && (listed.all || listed.ids.has(key) || (client.clientInfo !== undefined && listed.flatClients.includes(client.clientInfo.name))),
        )

      const watch = (resource: ResourceDescriptor) =>
        resource.watch === null || watching.has(resource.uri)
          ? Effect.void
          : Effect.sync(() => watching.add(resource.uri)).pipe(
              Effect.andThen(
                options.kernel.streamEncoded(resource.watch, resource.watchInput).pipe(
                  Stream.runForEach(() => server.notifications['notifications/resources/updated']({ uri: resource.uri }).pipe(Effect.ignore)),
                  withInvocation(serverInvocation),
                  Effect.catchCause(cause => Effect.logWarning(`resource ${resource.uri} stopped watching ${resource.watch}`, Cause.pretty(cause))),
                  Effect.forkScoped,
                ),
              ),
            )

      const sync = Effect.gen(function* () {
        const catalog = yield* options.kernel
          .invoke(toolsList, {
            ...(options.include === undefined ? {} : { include: options.include }),
            ...(options.exclude === undefined ? {} : { exclude: options.exclude }),
          })
          .pipe(withInvocation(serverInvocation))
        const servable = yield* Effect.forEach(catalog.tools, tool =>
          Effect.map(
            mcpInputSchema(options.kernel, tool),
            Option.map(inputSchema => ({ ...tool, inputSchema })),
          ),
        )
        const next = new Map(servable.flatMap(Option.toArray).map(tool => [tool.operation, tool]))
        const surface = yield* options.kernel
          .invoke(toolsSurface, {
            channel: 'mcp',
            ...(options.include === undefined ? {} : { include: options.include }),
            ...(options.exclude === undefined ? {} : { exclude: options.exclude }),
          })
          .pipe(withInvocation(serverInvocation), Effect.option)
        const nextListed: typeof listed = Option.match(surface, {
          // Without `tools.surface` (an older mcp plugin generation) every client gets the flat list.
          onNone: () => ({ all: true, ids: new Set<string>(), flatClients: [] }),
          onSome: chosen => ({
            all: chosen.mode === 'flat',
            ids: new Set(chosen.tools.map(tool => tool.operation)),
            flatClients: chosen.flatClients,
          }),
        })
        const removedTools = [...tools.keys()].filter(key => !next.has(key))
        for (const key of removedTools) tools.delete(key)
        const changedTools = [...next.values()].filter(tool => {
          const known = tools.get(tool.operation)
          tools.set(tool.operation, tool)
          return known === undefined || JSON.stringify(known) !== JSON.stringify(tool)
        })
        const surfaceMoved = nextListed.all !== listed.all || nextListed.ids.size !== listed.ids.size || [...nextListed.ids].some(id => !listed.ids.has(id))
        listed = nextListed
        // `addTool` announces each tool it registers; a removal or a surface move that registered nothing announces
        // itself, so a client that caches `tools/list` never keeps a list the server no longer serves.
        if (changedTools.length === 0 && (removedTools.length > 0 || surfaceMoved))
          yield* server.notifications['notifications/tools/list_changed']({}).pipe(Effect.ignore)
        yield* Effect.forEach(changedTools, tool =>
          server.addTool({
            tool: new McpSchema.Tool({
              name: tool.operation,
              ...(tool.title === undefined ? {} : { title: tool.title }),
              description: tool.description,
              inputSchema: Schema.decodeUnknownSync(McpSchema.ToolJson)(tool.inputSchema),
              annotations: McpSchema.ToolAnnotations.make({ readOnlyHint: tool.readOnly, destructiveHint: tool.destructive }),
            }),
            annotations: listedTo(tool.operation),
            handle: payload =>
              Effect.suspend(() => {
                const current = tools.get(tool.operation)
                if (current === undefined) return Effect.fail(new McpSchema.InvalidParams({ message: `Tool '${tool.operation}' not found` }))
                return current.operation === toolsCall.id ? metaCall(options, tools, payload) : callTool(options, current, payload)
              }),
          }),
        )
        const nextResources = new Map(catalog.resources.map(resource => [resource.uri, resource]))
        const removedResources = [...resources.keys()].filter(key => !nextResources.has(key))
        for (const key of removedResources) resources.delete(key)
        const changedResources = [...nextResources.values()].filter(resource => {
          const known = resources.get(resource.uri)
          resources.set(resource.uri, resource)
          return known === undefined || JSON.stringify(known) !== JSON.stringify(resource)
        })
        // `addResource` announces each resource it registers; a removal has to say so itself.
        if (changedResources.length === 0 && removedResources.length > 0)
          yield* server.notifications['notifications/resources/list_changed']({}).pipe(Effect.ignore)
        yield* Effect.forEach(nextResources.values(), watch)
        yield* Effect.forEach(changedResources, resource =>
          server.addResource({
            resource: new McpSchema.Resource({ uri: resource.uri, name: resource.name, description: resource.description, mimeType: 'application/json' }),
            annotations: visible(resources, resource.uri),
            handle: Effect.suspend(() => readResource(options, resources.get(resource.uri) ?? resource)),
          }),
        )
      }).pipe(Effect.withSpan('mcp catalog sync'))

      yield* sync
      yield* options.kernel.generations.pipe(
        Stream.drop(1),
        Stream.runForEach(() =>
          sync.pipe(Effect.catchCause(cause => Effect.logWarning('the MCP tool list could not follow a plugin reload', Cause.pretty(cause)))),
        ),
        Effect.forkScoped,
      )
    }),
  ).pipe(Layer.merge(McpServer.middleware((effect, request) => Effect.provideService(effect, CallerHeaders, request.headers), { global: true })))

const serverInfo = { name: 'maocode', version: '0.1.0', instructions: 'maocode harness operations: threads, runs, inbox and the tools plugins expose.' }

/** `mao mcp serve`: the harness as an MCP server on stdin/stdout, for a client that spawns it. */
export const layerStdio = (options: McpServeOptions) =>
  McpServer.layerStdio({ ...serverInfo, protocols: [McpProtocol.v2025_11_25], registrations: registrations(options) })

const unauthorized = (reason: string) =>
  HttpServerResponse.jsonUnsafe(
    { jsonrpc: '2.0', id: null, error: { code: -32001, message: `${reason}; send Authorization: Bearer <token> (a server.tokens entry)` } },
    { status: 401 },
  )

/**
 * The Streamable HTTP endpoint at `path`, for the server profile. Every request needs a bearer token the transport's
 * `Authenticate` accepts; the token's participant is who the tools run as. Browser origins are refused (DNS rebinding).
 */
export const makeHttpApp = Effect.fn('mcp http app')(function* (options: McpServeOptions & { readonly path: `/${string}` }) {
  const authenticate = yield* Authenticate
  const app = yield* HttpRouter.toHttpEffect(
    McpServer.layerHttp({
      ...serverInfo,
      path: options.path,
      protocols: [McpProtocol.v2025_11_25, McpProtocol.v2026_07_28],
      allowSessionTermination: true,
      registrations: registrations({ ...options, authenticate }),
    }),
  )
  return Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest
    const token = bearer(request.headers['authorization'])
    if (token === undefined) return unauthorized('missing bearer token')
    const allowed = yield* Effect.result(authenticate.authenticate(token))
    if (allowed._tag === 'Failure') return unauthorized(allowed.failure.reason)
    return yield* app
  })
})
