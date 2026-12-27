import { byPlacement, type KnownProject } from '@notrecode/threads/projects'
import type { PartValue } from './contracts.ts'

/** What a project's row reads from the three parts that decide its rank in the list. */
export interface ProjectPartValues {
  readonly threads?: PartValue | undefined
  readonly reviews?: PartValue | undefined
  readonly pullRequests?: PartValue | undefined
}

/** The project fields the list orders by; a known project satisfies it. */
export type OrderedProject = Pick<KnownProject, 'name' | 'path' | 'position'>

const rankOf = (parts: ProjectPartValues | undefined): number => {
  if (parts?.reviews?._tag === 'Reviews' && parts.reviews.waiting > 0) return 0
  if (parts?.threads?._tag === 'Threads' && (parts.threads.failed > 0 || parts.threads.waiting > 0)) return 1
  if (parts?.pullRequests?._tag === 'PullRequests' && parts.pullRequests.failing > 0) return 2
  if (parts?.threads?._tag === 'Threads' && parts.threads.working > 0) return 3
  return 4
}

/**
 * The project list's order: waiting reviews first, then failed or waiting threads, then failing pull requests, then
 * working threads, then the rest by the rail's own placement. A part that is unknown or absent ranks nothing ahead of
 * the others. Pure, no Effect.
 */
export const needsYouFirst = <Project extends OrderedProject>(
  projects: ReadonlyArray<Project>,
  parts: ReadonlyMap<string, ProjectPartValues>,
): Array<Project> => [...projects].sort((left, right) => rankOf(parts.get(left.path)) - rankOf(parts.get(right.path)) || byPlacement(left, right))
