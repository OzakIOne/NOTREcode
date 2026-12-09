import { type DagRefusal, DagLayers } from '@maocode/task-graph'
import { Effect } from 'effect'
import { WorkflowInvalid, type WorkflowStep } from './contracts.ts'

/** One layer of steps that can run together: every step of a layer waits only for the layers before it. */
export interface WorkflowPlan {
  readonly layers: ReadonlyArray<ReadonlyArray<WorkflowStep>>
}

/** `{{steps.<id>.answer}}`: the only thing a prompt may embed, and only for a step it dependsOn. */
const answerPlaceholder = /\{\{steps\.([A-Za-z0-9][A-Za-z0-9_-]*)\.answer\}\}/gu

const placeholdersOf = (prompt: string): ReadonlyArray<string> => [...prompt.matchAll(answerPlaceholder)].map(match => match[1] ?? '')

const invalid = (message: string, hint: string) => new WorkflowInvalid({ message, hint })

/** The workflow's wording of a DAG refusal the shared planner reported (duplicate id, unknown step, cycle). */
const invalidOf = (refusal: DagRefusal): WorkflowInvalid => {
  switch (refusal._tag) {
    case 'DuplicateId':
      return invalid(`two steps share the id ${refusal.id}`, 'Give every step its own id: dependsOn and {{steps.<id>.answer}} name it.')
    case 'UnknownDependency':
      return invalid(
        `step ${refusal.id} depends on ${refusal.dependency}, which is not a step of this workflow`,
        `Name a step id from steps, or drop ${refusal.dependency} from ${refusal.id}’s dependsOn.`,
      )
    case 'Cycle':
      return invalid(
        `workflow steps form a cycle: ${refusal.path.join(' → ')}`,
        'Remove one dependsOn, so every step can start once the steps before it finished.',
      )
  }
}

/** The step's own rule: a prompt only reads an answer it declared a dependency on. */
const embedProblemOf = (steps: ReadonlyArray<WorkflowStep>): WorkflowInvalid | undefined => {
  for (const step of steps)
    for (const embedded of placeholdersOf(step.prompt))
      if (!(step.dependsOn ?? []).includes(embedded))
        return invalid(
          `step ${step.id} embeds {{steps.${embedded}.answer}} but does not depend on ${embedded}`,
          `Add ${embedded} to ${step.id}’s dependsOn, so its answer exists before ${step.id} starts.`,
        )
  return undefined
}

/**
 * The workflow as layers: shared ids, known dependencies, a prompt that reads only what it waits for, and no cycle. A
 * plan that cannot finish is a `WorkflowInvalid`, so the caller never starts a workflow that would stall. The DAG rules
 * themselves live in `@maocode/task-graph`, so a swarm plans its tasks with the same code.
 */
const planOf = (steps: ReadonlyArray<WorkflowStep>): WorkflowPlan | WorkflowInvalid => {
  const shape = DagLayers.shapeRefusalOf(steps)
  if (shape !== undefined) return invalidOf(shape)
  const embed = embedProblemOf(steps)
  if (embed !== undefined) return embed
  const cycle = DagLayers.cycleRefusalOf(steps)
  if (cycle !== undefined) return invalidOf(cycle)
  return { layers: DagLayers.layersOf(steps) }
}

export const plan = (input: { readonly steps: ReadonlyArray<WorkflowStep> }): Effect.Effect<WorkflowPlan, WorkflowInvalid> => {
  const planned = planOf(input.steps)
  return planned instanceof WorkflowInvalid ? Effect.fail(planned) : Effect.succeed(planned)
}

/** The step's prompt with every `{{steps.<id>.answer}}` replaced by that step's answer (empty when it left none). */
export const renderPrompt = (step: WorkflowStep, answers: ReadonlyMap<string, string>): string =>
  step.prompt.replace(answerPlaceholder, (_match: string, id: string) => answers.get(id) ?? '')
