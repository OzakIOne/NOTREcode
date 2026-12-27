/**
 * The rail's tile groups, in order: the views pinned to the rail, then each job a view serves (`PanelKind.category`).
 * Kept out of the lazy rail-popover chunk so the shell reads the list without loading it.
 */
type RailTileCategory = 'pinned' | 'agents' | 'work' | 'code' | 'system' | 'people'

interface RailTileCategoryEntry {
  readonly id: RailTileCategory
  readonly label: string
}

export const railTileCategories: ReadonlyArray<RailTileCategoryEntry> = [
  { id: 'pinned', label: 'Pinned' },
  { id: 'agents', label: 'Agents' },
  { id: 'work', label: 'Work' },
  { id: 'code', label: 'Code' },
  { id: 'system', label: 'System' },
  { id: 'people', label: 'People & access' },
]
