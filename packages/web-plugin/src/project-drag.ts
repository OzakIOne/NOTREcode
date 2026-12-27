/* oxlint-disable antislop/no-export-bag -- the C2 project-drag contract names its exports directly (`projectDragType`, `projectDragData`, `projectDropTarget`, `readProjectDrop`, `projectTargetAttribute`); plugins import them by name and a namespace class would put a hop between every plugin and the contract. */
import { Option, Schema } from 'effect'

/**
 * The one drag contract for "these projects" (C2): a source carries project paths, a target decides what a drop means.
 * The payload names only paths and never who the source is; a target never branches on the source, and no plugin
 * names another. Any plugin importing this module can be both a source and a target of the others.
 *
 * Non-drag equivalents: touch fires no HTML drag events, so a plugin may add a project drop target only where the same
 * act already exists by keyboard and touch (its own picker or filter). Drag is a shortcut, never the only path.
 */

/** The one drag type for "these projects": the string the bubbles use. */
export const projectDragType = 'application/x-notrecode-project'

/** Payload: the project paths, in order. No `from`: a target never branches on who the source is. */
export const ProjectDrag = Schema.Struct({ paths: Schema.NonEmptyArray(Schema.NonEmptyString) })
export type ProjectDrag = typeof ProjectDrag.Type

const decodeProjectDrag = Schema.decodeUnknownOption(Schema.fromJsonString(ProjectDrag))

/** `.draggable(projectDragData(d), projectDragSource)`: JSON of ProjectDrag under projectDragType, nothing else. */
export const projectDragData: (drag: ProjectDrag) => Record<string, string> = drag => ({
  [projectDragType]: JSON.stringify(drag),
})

/** A project source allows copy and move, so both a choose target and a reorder target take it. */
export const projectDragSource = { effectAllowed: 'copyMove' as const }

/** `.dropTarget(projectDropTarget())`; `'copy'` = "choose/add these projects", `'move'` = reorder inside one list. */
export const projectDropTarget: (dropEffect?: 'copy' | 'move') => { accepts: [typeof projectDragType]; dropEffect: 'copy' | 'move' } = (
  dropEffect = 'copy',
) => ({ accepts: [projectDragType], dropEffect })

/** Decode a drop's `data`; `undefined` when absent or malformed (never throws). */
export const readProjectDrop: (drop: { readonly data: Readonly<Record<string, string>> }) => ProjectDrag | undefined = drop =>
  Option.getOrUndefined(decodeProjectDrag(drop.data[projectDragType]))

/** Readable state: a target sets `data-project-target="<what a drop does>"` (e.g. `"choose"`, `"add"`) on its element. */
export const projectTargetAttribute = 'data-project-target'
