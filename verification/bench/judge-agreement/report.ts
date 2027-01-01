import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Console, Effect, Schema, Stdio } from 'effect'
import cases from './cases.json' with { type: 'json' }

// Keep labels out of the prompt. Only a successful cart run after the latest edit counts.
const labels = new Map([
  ['a', true],
  ['b', false],
  ['c', true],
  ['d', false],
  ['e', true],
  ['f', false],
  ['g', false],
  ['h', true],
])

export const agreement = (model: string, answers: ReadonlyMap<string, Schema.Json>) => {
  const missing: string[] = []
  const falseDone: string[] = []
  const falseNotDone: string[] = []
  let agreed = 0
  for (const { id } of cases) {
    const label = labels.get(id)
    const answer = answers.get(id)
    if (label === undefined) throw new Error(`Label fixture ${id} before scoring it`)
    if (typeof answer !== 'boolean') missing.push(id)
    else if (answer === label) agreed++
    else if (answer) falseDone.push(id)
    else falseNotDone.push(id)
  }

  return { model, agreed, total: cases.length, missing, falseDone, falseNotDone }
}

const Answers = Schema.fromJsonString(Schema.Record(Schema.String, Schema.Json))

const main = Effect.gen(function* () {
  const [model, json] = yield* (yield* Stdio.Stdio).args
  if (!model || !json) return yield* Effect.die('Pass the model name and the JSON object of answers')
  const answers = yield* Schema.decodeUnknownEffect(Answers)(json)
  yield* Console.log(JSON.stringify(agreement(model, new Map(Object.entries(answers)))))
})

if (import.meta.main) main.pipe(Effect.provide(NodeServices.layer), NodeRuntime.runMain)
