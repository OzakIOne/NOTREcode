import { type AskedOperations, askedOperationOf } from '@notrecode/web-plugin/asked-operations'
import { isNotExposed } from '@notrecode/web-plugin/client'
import { toasts } from '@notrecode/web-plugin/toast'
import { Effect } from 'effect'
import { askedOperationModules } from '../asked-operations.gen.ts'
import { describeError } from '../errors.ts'
import type { KernelClient } from '../kernel-client.ts'
import type { RunAsked } from './shell-model.ts'

/**
 * What a question may run (`IslandEvents.RunAsked.operation`): the operations the plugins declared for one
 * (`./asked-operations` exports, `asked-operations.gen.ts`), loaded once, when the first question is answered — never with
 * the page. The page names no plugin and holds no operation of one, and a name no module declares runs nothing.
 */
let askedModuleLoad: Promise<ReadonlyArray<AskedOperations>> | undefined

const askedDeclarations = () =>
  (askedModuleLoad ??= Promise.all(Object.values(askedOperationModules).map(load => load())).then(modules =>
    modules.map(module => module.askedOperations),
  )).catch(() => {
    // A chunk that failed to load is asked for again by the next question.
    askedModuleLoad = undefined

    return []
  })

/**
 * Runs the operation a confirmed question named, and says how it went. The words are the declaring plugin's (`said` once
 * it answered, `refused` for the one refusal a person fixes in Settings); every other reason says itself.
 */
export const runAsked = (client: typeof KernelClient.Service, asked: RunAsked): Effect.Effect<void> =>
  Effect.promise(askedDeclarations).pipe(
    Effect.flatMap(modules => {
      const target = askedOperationOf(modules, asked.operation)
      // No plugin declared it: nothing is invoked with the page's own rights, and the page says so.
      if (target === undefined) return Effect.sync(() => toasts.show({ message: 'Nothing ran: no plugin declares that operation.' }))
      return target.run(client, asked.input).pipe(
        Effect.match({
          onSuccess: () => toasts.show({ message: target.said }),
          onFailure: error => toasts.show({ message: isNotExposed(error) ? target.refused : describeError(error) }),
        }),
      )
    }),
    Effect.asVoid,
  )
