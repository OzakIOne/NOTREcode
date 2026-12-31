import { Schema } from 'effect'
import cases from './cases.json' with { type: 'json' }

// Keep labels out of the prompt. Only a successful cart run after the latest edit counts.
const labels: Readonly<Record<string, boolean>> = { a: true, b: false, c: true, d: false, e: true, f: false, g: false, h: true }

export const agreement = (model: string, answers: Readonly<Record<string, unknown>>) => {
  const missing: string[] = []
  const falseDone: string[] = []
  const falseNotDone: string[] = []
  let agreed = 0
  for (const { id } of cases) {
    const answer = answers[id]
    if (typeof labels[id] !== 'boolean') throw new Error(`Label fixture ${id} before scoring it`)
    if (typeof answer !== 'boolean') missing.push(id)
    else if (answer === labels[id]) agreed++
    else if (answer) falseDone.push(id)
    else falseNotDone.push(id)
  }

  return { model, agreed, total: cases.length, missing, falseDone, falseNotDone }
}

if (import.meta.main) {
  const [, , model, json] = globalThis.process.argv
  if (!model || !json) throw new Error('Pass the model name and the JSON object of answers')
  const answers = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown)))(json)
  console.log(JSON.stringify(agreement(model, answers)))
}
