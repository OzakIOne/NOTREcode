// The secrets plugin's one list of every `secret:ALIAS`, drawn two ways from one module so both read and act the same:
//
// - Settings › Secrets (no `setting` param): dshfiles' secret-catalog table. Name (sortable) with the variable, scope and
//   store under it, where it is used and when, a masked value revealed on demand, and copy, edit and delete per row;
//   above it the machine (this one or a paired server), the project folder, the scope (All, Project, Global, Local) and
//   a filter. Reveal and Copy call `secrets.reveal`, which only the owner, as a person, reaches; a revealed value hides
//   itself after `revealSeconds`, on Escape, or on the next reveal, and Copy never draws it.
// - A `secret:ALIAS` field of any plugin's settings (`setting` param, the `secret-ref` SettingControl): Raycast's and
//   Linear's picker — one trigger, a filterable list under it, arrow keys and Enter, the create row last.
//
// 1Password's and Vercel's rule for both: a value is typed once into a password field and never drawn again.
export default api => effectUi(api)

/** The page sets `--mao-touch-target` to 44 px under a finger or on a phone; inline styles have no media query. */
const target = 'var(--mao-touch-target, 32px)'

/** How long a revealed value stays on screen (dshfiles hides on blur; maocode also on a timer). */
const revealSeconds = 15

const mono = { fontFamily: 'var(--mao-font-mono, ui-monospace, monospace)' }

const control = {
  minHeight: target,
  padding: '0 10px',
  border: '1px solid var(--mao-color-border)',
  borderRadius: 'var(--mao-radius-md, 4px)',
  background: 'var(--mao-color-bg-raised, transparent)',
  color: 'inherit',
  font: 'inherit',
  fontSize: '0.875em',
  cursor: 'pointer',
}

const field = {
  minHeight: target,
  minWidth: '0',
  boxSizing: 'border-box',
  padding: '0 10px',
  border: '1px solid var(--mao-color-border)',
  borderRadius: 'var(--mao-radius-md, 4px)',
  background: 'var(--mao-color-bg, transparent)',
  color: 'inherit',
  font: 'inherit',
}

/** A 24-unit stroked outline as a CSS mask filled by `currentColor`: the page's own icons (`@maocode/web-plugin/icons`). */
const glyph = body => ({
  display: 'inline-flex',
  flex: 'none',
  width: '16px',
  height: '16px',
  backgroundColor: 'currentColor',
  maskRepeat: 'no-repeat',
  maskPosition: 'center',
  maskSize: 'contain',
  maskImage: `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='1.75' stroke-linecap='round' stroke-linejoin='round'%3E${body}%3C/svg%3E")`,
})

const icons = {
  copy: glyph("%3Crect x='9' y='9' width='11' height='11' rx='2'/%3E%3Cpath d='M5 15V6a2 2 0 0 1 2-2h9'/%3E"),
  pencil: glyph("%3Cpath d='M21.17 6.81a1 1 0 0 0-3.99-3.99L3.84 16.17a2 2 0 0 0-.5.83l-1.32 4.35a.5.5 0 0 0 .62.62l4.35-1.32a2 2 0 0 0 .83-.5z'/%3E"),
  trash: glyph("%3Cpath d='M4 7h16'/%3E%3Cpath d='M6 7l1 13h10l1-13'/%3E%3Cpath d='M9 7V4h6v3'/%3E"),
  eye: glyph("%3Cpath d='M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z'/%3E%3Ccircle cx='12' cy='12' r='3'/%3E"),
  folder: glyph("%3Cpath d='M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z'/%3E"),
  monitor: glyph("%3Cpath d='M4 5h16v11H4z'/%3E%3Cpath d='M9 20h6'/%3E%3Cpath d='M12 16v4'/%3E"),
  chevronDown: glyph("%3Cpath d='M6 9l6 6 6-6'/%3E"),
  plus: glyph("%3Cpath d='M12 5v14'/%3E%3Cpath d='M5 12h14'/%3E"),
  search: glyph("%3Ccircle cx='11' cy='11' r='7'/%3E%3Cpath d='M16 16l4 4'/%3E"),
  refresh: glyph("%3Cpath d='M20 11a8 8 0 1 0-2.3 5.7'/%3E%3Cpath d='M20 4v7h-7'/%3E"),
  up: glyph("%3Cpath d='M12 19V5'/%3E%3Cpath d='M6 11l6-6 6 6'/%3E"),
  down: glyph("%3Cpath d='M12 5v14'/%3E%3Cpath d='M6 13l6 6 6-6'/%3E"),
}

/** Name, used-by, value and actions: the header row shares these, so it lines up and its extra cells wrap out of view. */
const columns = {
  name: { flex: '3 1 166px', minWidth: '0' },
  used: { flex: '2 1 190px', minWidth: '0' },
  value: { flex: '0 0 136px', minWidth: '0' },
  actions: { flex: `0 0 calc(3 * ${target} + 4px)`, display: 'flex', gap: '2px', justifyContent: 'flex-end', marginLeft: 'auto' },
}

const styles = {
  section: { display: 'flex', flexDirection: 'column', gap: '8px', color: 'var(--mao-color-fg)' },
  toolbar: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '6px' },
  menuWrap: { position: 'relative', display: 'flex', flex: '1 1 160px', minWidth: '0' },
  menuTrigger: { ...control, display: 'flex', alignItems: 'center', gap: '6px', width: '100%', textAlign: 'start' },
  menuLabel: { flex: '1 1 auto', minWidth: '0', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
  menuPanel: {
    position: 'absolute',
    top: 'calc(100% + 4px)',
    left: '0',
    zIndex: '20',
    minWidth: '100%',
    maxWidth: 'min(420px, 90vw)',
    maxHeight: '280px',
    overflowY: 'auto',
    margin: '0',
    padding: '4px',
    listStyle: 'none',
    border: '1px solid var(--mao-color-border)',
    borderRadius: 'var(--mao-radius-lg, 6px)',
    background: 'var(--mao-color-bg-raised, var(--mao-color-bg))',
    boxShadow: '0 6px 20px rgb(0 0 0 / 0.12)',
  },
  segmented: {
    display: 'inline-flex',
    flex: 'none',
    padding: '0',
    gap: '2px',
    overflow: 'hidden',
    border: '1px solid var(--mao-color-border)',
    borderRadius: 'var(--mao-radius-md, 4px)',
  },
  segment: pressed => ({
    minHeight: target,
    minWidth: target,
    padding: '0 10px',
    border: 'none',
    borderRadius: 'var(--mao-radius-sm, 3px)',
    background: pressed ? 'var(--mao-color-bg-active, var(--mao-color-bg-muted, transparent))' : 'transparent',
    color: pressed ? 'var(--mao-color-fg)' : 'var(--mao-color-fg-muted)',
    font: 'inherit',
    fontSize: '0.875em',
    fontWeight: pressed ? '600' : '400',
    cursor: 'pointer',
  }),
  filterWrap: { ...field, display: 'flex', alignItems: 'center', gap: '8px', width: '100%', color: 'var(--mao-color-fg-muted)' },
  filterInput: {
    flex: '1 1 auto',
    minWidth: '0',
    minHeight: target,
    border: 'none',
    background: 'transparent',
    color: 'var(--mao-color-fg)',
    font: 'inherit',
    outline: 'none',
  },
  table: { border: '1px solid var(--mao-color-border)', borderRadius: 'var(--mao-radius-md, 4px)', overflow: 'hidden' },
  // A phone's narrow header keeps only Name: the cells that wrap fall below this height and out of view.
  headerRow: {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    columnGap: '12px',
    padding: '0 12px',
    height: '36px',
    overflow: 'hidden',
    background: 'var(--mao-color-bg-muted, transparent)',
    color: 'var(--mao-color-fg-muted)',
    fontSize: '0.8125em',
    fontWeight: '500',
  },
  headerCell: { display: 'flex', alignItems: 'center', height: '36px' },
  sort: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: '4px',
    padding: '0',
    border: 'none',
    background: 'transparent',
    color: 'inherit',
    font: 'inherit',
    cursor: 'pointer',
  },
  list: { listStyle: 'none', margin: '0', padding: '0' },
  row: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '6px 12px', padding: '8px 12px', borderTop: '1px solid var(--mao-color-border)' },
  stack: { display: 'flex', flexDirection: 'column', gap: '2px', minWidth: '0' },
  head: { display: 'flex', alignItems: 'center', gap: '8px', minWidth: '0', flexWrap: 'wrap' },
  alias: { ...mono, fontWeight: '600', fontSize: '0.875em', overflowWrap: 'anywhere' },
  meta: { color: 'var(--mao-color-fg-muted)', fontSize: '0.75rem', overflowWrap: 'anywhere' },
  line: { color: 'var(--mao-color-fg-muted)', fontSize: '0.75rem', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
  used: { fontSize: '0.8125em', overflowWrap: 'anywhere' },
  status: { display: 'inline-flex', alignItems: 'center', gap: '6px', fontSize: '0.75rem', color: 'var(--mao-color-fg-muted)' },
  dot: tone => ({ width: '6px', height: '6px', borderRadius: '3px', background: tone, flex: 'none' }),
  store: {
    ...mono,
    padding: '0 4px',
    borderRadius: 'var(--mao-radius-sm, 3px)',
    background: 'var(--mao-color-bg-muted, transparent)',
    color: 'var(--mao-color-fg-muted)',
    fontSize: '0.75rem',
    flex: 'none',
  },
  mask: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: '6px',
    maxWidth: '100%',
    minHeight: target,
    padding: '0 8px',
    border: 'none',
    borderRadius: 'var(--mao-radius-sm, 3px)',
    background: 'transparent',
    color: 'var(--mao-color-fg-muted)',
    font: 'inherit',
    cursor: 'pointer',
  },
  dots: { ...mono, letterSpacing: '0.2em', fontSize: '0.75rem' },
  revealed: {
    ...mono,
    display: 'block',
    maxWidth: '100%',
    padding: '4px 8px',
    borderRadius: 'var(--mao-radius-sm, 3px)',
    background: 'var(--mao-color-bg-muted, transparent)',
    fontSize: '0.75rem',
    wordBreak: 'break-all',
    userSelect: 'all',
  },
  iconButton: disabled => ({
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    width: target,
    height: target,
    padding: '0',
    border: 'none',
    borderRadius: 'var(--mao-radius-sm, 3px)',
    background: 'transparent',
    color: 'var(--mao-color-fg-muted)',
    opacity: disabled ? '0.4' : '1',
    cursor: disabled ? 'default' : 'pointer',
  }),
  button: control,
  primary: {
    ...control,
    borderColor: 'var(--mao-color-accent, var(--mao-color-border))',
    background: 'var(--mao-color-accent, transparent)',
    color: 'var(--mao-color-accent-fg, var(--mao-color-fg))',
  },
  danger: { ...control, color: 'var(--mao-color-danger, var(--mao-color-fg))' },
  withIcon: { display: 'inline-flex', alignItems: 'center', gap: '6px' },
  form: { display: 'flex', flexWrap: 'wrap', gap: '6px', alignItems: 'center', flex: '1 1 100%' },
  name: { ...field, ...mono, flex: '0 1 200px', textTransform: 'uppercase' },
  value: { ...field, ...mono, flex: '1 1 200px' },
  question: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '8px', flex: '1 1 100%' },
  questionText: { margin: '0', flex: '1 1 240px', fontSize: '0.875em' },
  empty: {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: '8px',
    margin: '0',
    padding: '12px',
    color: 'var(--mao-color-fg-muted)',
    fontSize: '0.875em',
  },
  alert: { margin: '0', color: 'var(--mao-color-danger, var(--mao-color-fg))', fontSize: '0.875em' },
  footer: { display: 'flex', gap: '6px' },
  split: { position: 'relative', display: 'inline-flex' },
  splitMain: { borderTopRightRadius: '0', borderBottomRightRadius: '0' },
  splitMore: {
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    minWidth: target,
    padding: '0 6px',
    marginLeft: '-1px',
    borderTopLeftRadius: '0',
    borderBottomLeftRadius: '0',
  },
  tone: {
    set: 'var(--mao-color-success, var(--mao-color-fg))',
    missing: 'var(--mao-color-warning, var(--mao-color-fg))',
  },
  // The field picker.
  pickerRoot: { display: 'flex', flexDirection: 'column', gap: '6px', minWidth: '0', width: '100%', color: 'var(--mao-color-fg)' },
  trigger: { ...control, display: 'flex', alignItems: 'center', gap: '8px', width: '100%', boxSizing: 'border-box', textAlign: 'start' },
  triggerAlias: { ...mono, flex: '1 1 auto', minWidth: '0', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
  placeholder: { flex: '1 1 auto', color: 'var(--mao-color-fg-muted)' },
  panel: {
    display: 'flex',
    flexDirection: 'column',
    border: '1px solid var(--mao-color-border)',
    borderRadius: 'var(--mao-radius-lg, 6px)',
    background: 'var(--mao-color-bg-raised, var(--mao-color-bg))',
    overflow: 'hidden',
  },
  pickerFilter: {
    minHeight: target,
    border: 'none',
    borderBottom: '1px solid var(--mao-color-border)',
    padding: '0 10px',
    background: 'transparent',
    color: 'inherit',
    font: 'inherit',
  },
  options: { listStyle: 'none', margin: '0', padding: '4px', maxHeight: '240px', overflowY: 'auto' },
  option: (selected, active) => ({
    display: 'flex',
    alignItems: 'center',
    gap: '8px',
    width: '100%',
    minHeight: target,
    padding: '4px 8px',
    border: 'none',
    borderRadius: 'var(--mao-radius-sm, 3px)',
    background: selected || active ? 'var(--mao-color-bg-active, var(--mao-color-bg-muted, transparent))' : 'transparent',
    outline: active ? '1px solid var(--mao-color-border)' : 'none',
    color: 'inherit',
    font: 'inherit',
    fontSize: '0.875em',
    textAlign: 'start',
    cursor: 'pointer',
  }),
  muted: { color: 'var(--mao-color-fg-muted)' },
}

/** The Add menu sits at the foot of the list: it opens upward. */
const upPanel = { ...styles.menuPanel, top: 'auto', bottom: 'calc(100% + 4px)', minWidth: 'min(320px, 90vw)' }

/** What `secrets.set` takes as an alias: letters, digits and underscores, not starting with a digit. */
const aliasPattern = /^[A-Za-z_][A-Za-z0-9_]*$/

const scopeLabels = { all: 'All', project: 'Project', global: 'Global', local: 'Local' }

/** An entry from a server that predates scopes is the installation's. */
const scopesOf = entry => entry.scopes ?? ['global']

/** The name a new secret starts from: the setting's own last word as a variable (`webPush.vapidKey` → `VAPID_KEY`). */
const suggestedName = setting =>
  (setting.split('.').pop() ?? '')
    .replace(/([a-z0-9])([A-Z])/gu, '$1_$2')
    .replace(/[^A-Za-z0-9_]/gu, '_')
    .toUpperCase()

const baseName = folder =>
  folder
    .replace(/[\\/]+$/u, '')
    .split(/[\\/]/u)
    .pop() ?? folder

const placeText = place => `${place.source}: ${place.where}`

/** A config path as the setting a person knows: `plugins.builtin.decide.config.jev.credential` is `decide.jev.credential`. */
const settingText = where => where.replace(/^plugins\.[^.]+\.([^.]+)\.config\./u, '$1.')

/** Where an alias is used, in one line: the first place, and how many more the tooltip names. */
const usedText = entry =>
  entry.uses.length === 0
    ? 'Not used by a setting'
    : entry.uses.length === 1
      ? `Used by ${settingText(entry.uses[0].where)}`
      : `Used by ${settingText(entry.uses[0].where)} and ${entry.uses.length - 1} more`

/** A past time as GitHub's and Vercel's lists say it: `5m ago`, `2h ago`, `40d ago`, `3mo ago`, `2y ago`. */
const ago = (at, now) => {
  const minutes = Math.max(0, Math.floor((now - at) / 60_000))
  if (minutes < 1) return 'just now'
  if (minutes < 60) return `${minutes}m ago`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours}h ago`
  const days = Math.floor(hours / 24)
  if (days < 60) return `${days}d ago`
  return days < 730 ? `${Math.floor(days / 30)}mo ago` : `${Math.floor(days / 365)}y ago`
}

/** The exact time behind an `ago`, for its tooltip: `2026-12-05 11:55 UTC`. */
const exact = at => `${new Date(at).toISOString().slice(0, 16).replace('T', ' ')} UTC`

/**
 * When the key was stored, replaced and last resolved: `Created 3d ago · Updated 2h ago · Used 5m ago`. Created and
 * Updated are the stored key's (none for a value only the environment holds); a key never resolved says so.
 */
const timeParts = (entry, now) => [
  ...(entry.createdAt === null ? [] : [{ label: `Created ${ago(entry.createdAt, now)}`, title: `Created ${exact(entry.createdAt)}` }]),
  ...(entry.updatedAt === null || entry.updatedAt === entry.createdAt
    ? []
    : [{ label: `Updated ${ago(entry.updatedAt, now)}`, title: `Updated ${exact(entry.updatedAt)}` }]),
  entry.lastUsedAt === null
    ? { label: 'Never used', title: 'Nothing resolved it since maocode started recording' }
    : { label: `Used ${ago(entry.lastUsedAt, now)}`, title: `Last resolved ${exact(entry.lastUsedAt)}` },
]

/** The filter matches the alias, its variable, or a setting that uses it. */
const matches = (entry, query) => {
  const needle = query.trim().toLowerCase()
  return (
    needle === '' ||
    entry.alias.toLowerCase().includes(needle) ||
    entry.variable.toLowerCase().includes(needle) ||
    entry.uses.some(place => placeText(place).toLowerCase().includes(needle) || settingText(place.where).toLowerCase().includes(needle))
  )
}

/** An operation's refusal in a person's words: its message (or a transport refusal's reason), then its hint. */
const failure = (error, fallback) => `${error?.message || error?.reason || fallback}. ${error?.hint || 'Retry in a moment.'}`

const effectUi = api => {
  const { Schema, Effect } = api
  const Place = Schema.Struct({ source: Schema.String, where: Schema.String })
  const Scope = Schema.Literals(['global', 'project', 'local'])
  const Entry = Schema.Struct({
    alias: Schema.String,
    variable: Schema.String,
    state: Schema.Literals(['set', 'missing']),
    store: Schema.NullOr(Schema.String),
    scopes: Schema.optionalKey(Schema.Array(Scope)),
    uses: Schema.Array(Place),
    createdAt: Schema.NullOr(Schema.Number),
    updatedAt: Schema.NullOr(Schema.Number),
    lastUsedAt: Schema.NullOr(Schema.Number),
  })
  const Problem = Schema.Struct({ source: Schema.String, problem: Schema.String, hint: Schema.String })
  const decodeReport = Schema.decodeUnknownOption(Schema.Struct({ secrets: Schema.Array(Entry), problems: Schema.Array(Problem) }))
  const decodeServers = Schema.decodeUnknownOption(Schema.Struct({ servers: Schema.Array(Schema.Struct({ name: Schema.String })) }))
  const Folder = Schema.Struct({ path: Schema.String, name: Schema.String })
  const decodeProjects = Schema.decodeUnknownOption(Schema.Struct({ projects: Schema.Array(Folder) }))
  const decodeInfo = Schema.decodeUnknownOption(Schema.Struct({ project: Schema.NullOr(Schema.String) }))
  const decodeRevealed = Schema.decodeUnknownOption(Schema.Struct({ alias: Schema.String, value: Schema.String }))
  /** A provider that reads a key, and the variable it conventionally reads it from (`models.providers`). */
  const Provider = Schema.Struct({ id: Schema.String, label: Schema.String, keyVariable: Schema.String })
  const decodeProviders = Schema.decodeUnknownOption(
    Schema.Array(Schema.Struct({ id: Schema.String, label: Schema.String, keyVariable: Schema.optionalKey(Schema.NullOr(Schema.String)) })),
  )
  const MenuId = Schema.Literals(['', 'host', 'project', 'add', 'provider'])
  /** The field's value as the form hands it (JSON text): a reference names its alias; anything else names none. */
  const decodeAlias = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.String.check(Schema.isPattern(/^secret:[A-Za-z0-9_]+$/))))
  const aliasOf = text => {
    const reference = decodeAlias(text)
    return reference._tag === 'Some' ? reference.value.slice('secret:'.length) : ''
  }
  const ScopeFilter = Schema.Literals(['all', 'global', 'project', 'local'])
  const Form = Schema.Struct({
    alias: Schema.String,
    value: Schema.String,
    adding: Schema.Boolean,
    replace: Schema.Boolean,
    error: Schema.NullOr(Schema.String),
  })
  const State = Schema.Struct({
    /** The setting a field picker stands for; `''` draws Settings › Secrets. */
    setting: Schema.String,
    label: Schema.String,
    /** The alias the field holds, `''` when it holds none. */
    alias: Schema.String,
    entries: Schema.NullOr(Schema.Array(Entry)),
    problems: Schema.Array(Problem),
    /** When the list was read: every "3d ago" is drawn against it, so a redraw never moves a time. */
    now: Schema.Number,
    busy: Schema.Boolean,
    error: Schema.NullOr(Schema.String),
    /** The filter typed above the list; matches the alias, its variable and where it is used. */
    query: Schema.String,
    /** The value being typed; it lives here only until it is sent, and the form closes on the answer. */
    form: Schema.NullOr(Form),
    /** The alias whose removal is being asked about: nothing is deleted until a person confirms it. */
    pending: Schema.NullOr(Schema.String),
    /** The paired server the list is read from; `''` is this machine. Reveal, copy and edits work here only. */
    host: Schema.String,
    hosts: Schema.Array(Schema.String),
    /** The project folder whose config layer is read; `''` is the server's own. */
    project: Schema.String,
    projects: Schema.Array(Folder),
    /** The project the server itself runs in, read with the folders; `''` when it has none. */
    current: Schema.String,
    menu: MenuId,
    /** The providers Add for a provider… offers, read when the Add menu first opens; `null` until then. */
    providers: Schema.NullOr(Schema.Array(Provider)),
    scope: ScopeFilter,
    descending: Schema.Boolean,
    /**
     * The alias on screen and its reveal: only that reveal's timer hides it. The value is not here: the model is what
     * WebMCP and DevTools read, so it lives in `onScreen` and its DOM node only.
     */
    revealed: Schema.NullOr(Schema.Struct({ alias: Schema.String, seq: Schema.Number })),
    revealing: Schema.NullOr(Schema.String),
    /** The field picker's list, and the row the arrow keys moved to; Enter picks it. */
    open: Schema.Boolean,
    active: Schema.Number,
  })
  const Message = api.ui.UiSchema.TaggedEnum({
    Configured: { setting: Schema.String, label: Schema.String, alias: Schema.String },
    Loaded: { entries: Schema.Array(Entry), problems: Schema.Array(Problem), now: Schema.Number },
    Failed: { error: Schema.String },
    Refreshed: {},
    HostsLoaded: { hosts: Schema.Array(Schema.String) },
    /** The folders registered there, and the server's own project (`''` for none). */
    ProjectsLoaded: { projects: Schema.Array(Folder), current: Schema.String },
    MenuToggled: { menu: MenuId },
    ProvidersLoaded: { providers: Schema.Array(Provider) },
    /** Add for a provider… picked one: a new secret named after its variable, or that row's form when it exists. */
    AddingFor: { alias: Schema.String },
    HostPicked: { host: Schema.String },
    ProjectPicked: { project: Schema.String },
    Scoped: { scope: ScopeFilter },
    Sorted: {},
    Filtered: { query: Schema.String },
    Cleared: {},
    /** A removal was asked for: the row draws the question until a person confirms it or keeps the key. */
    Asked: { alias: Schema.String },
    Kept: {},
    Confirmed: { alias: Schema.String },
    Removed: {},
    Denied: { error: Schema.String },
    /** A form opened: `alias` empty adds a new secret, else it sets (or, `replace`, replaces) that row's value. */
    Opened: { alias: Schema.String, replace: Schema.Boolean },
    Named: { alias: Schema.String },
    Typed: { value: Schema.String },
    FormClosed: {},
    Submitted: {},
    Stored: { alias: Schema.String },
    Refused: { error: Schema.String },
    RevealAsked: { alias: Schema.String },
    Revealed: { alias: Schema.String, seq: Schema.Number },
    Hidden: { seq: Schema.Number },
    CopyAsked: { alias: Schema.String },
    Copied: { alias: Schema.String },
    // The field picker.
    Toggled: {},
    PickerClosed: {},
    Moved: { by: Schema.Number },
    Entered: {},
    Picked: { alias: Schema.String },
    Unset: {},
    Creating: {},
  })
  const Events = api.ui.UiSchema.TaggedEnum({ SettingChanged: { value: Schema.Json } })

  /** Revealed values by reveal, outside the model and the message log; each leaves when its reveal hides. */
  const onScreen = new Map()
  let reveals = 0

  /** One call on the machine the list is read from: this server for `''`, else a paired server through `web.serverInvoke`. */
  const call = (host, operation, input) => (host === '' ? api.invoke(operation, input) : api.invoke('web.serverInvoke', { server: host, operation, input }))

  /** The value, once, for the owner's page; a failure says why with its hint. */
  const reveal = alias =>
    Effect.flatMap(api.invoke('secrets.reveal', { alias }), output => {
      const shown = decodeRevealed(output)
      return shown._tag === 'Some'
        ? Effect.succeed(shown.value.value)
        : Effect.fail({ message: 'secrets.reveal answered an unexpected shape', hint: 'Reload the page.' })
    })

  const clipboard = value =>
    Effect.tryPromise({
      try: () => globalThis.navigator.clipboard.writeText(value),
      catch: () => ({ message: 'This page cannot write the clipboard', hint: 'Reveal the value and copy it by hand.' }),
    })

  class Configure extends api.ui.Command.Service()('secrets/Configure', { args: {}, success: Message }) {}
  class Read extends api.ui.Command.Service()('secrets/Read', { args: { host: Schema.String, project: Schema.String }, success: Message }) {}
  class LoadHosts extends api.ui.Command.Service()('secrets/Hosts', { args: {}, success: Message }) {}
  class LoadProjects extends api.ui.Command.Service()('secrets/Projects', { args: { host: Schema.String }, success: Message }) {}
  class LoadProviders extends api.ui.Command.Service()('secrets/Providers', { args: {}, success: Message }) {}
  class Forget extends api.ui.Command.Service()('secrets/Forget', { args: { alias: Schema.String }, success: Message }) {}
  class Store extends api.ui.Command.Service()('secrets/Store', {
    args: { alias: Schema.String, value: Schema.String, replace: Schema.Boolean },
    success: Message,
  }) {}
  class Reveal extends api.ui.Command.Service()('secrets/Reveal', { args: { alias: Schema.String }, success: Message }) {}
  class Hide extends api.ui.Command.Service()('secrets/Hide', { args: { seq: Schema.Number }, success: Message }) {}
  class Copy extends api.ui.Command.Service()('secrets/Copy', { args: { alias: Schema.String }, success: Message }) {}
  const services = [
    Configure.toLayer(
      Effect.succeed(() =>
        api.params === undefined
          ? Effect.succeed(Message.Configured({ setting: '', label: '', alias: '' }))
          : api.params.use(params =>
              Effect.succeed(
                Message.Configured({ setting: params.setting ?? '', label: params.label ?? params.setting ?? '', alias: aliasOf(params.value ?? 'null') }),
              ),
            ),
      ),
    ),
    Read.toLayer(
      Effect.succeed(({ host, project }) =>
        Effect.match(
          Effect.zip(
            call(host, 'secrets.list', project === '' ? {} : { project }),
            Effect.clockWith(clock => clock.currentTimeMillis),
          ),
          {
            onSuccess: ([output, now]) => {
              const report = decodeReport(output)
              return report._tag === 'Some'
                ? Message.Loaded({ entries: report.value.secrets, problems: report.value.problems, now })
                : Message.Failed({ error: 'secrets.list answered an unexpected shape; reload the page.' })
            },
            onFailure: error => Message.Failed({ error: failure(error, 'The secrets could not be read') }),
          },
        ),
      ),
    ),
    LoadHosts.toLayer(
      Effect.succeed(() =>
        Effect.match(api.invoke('web.servers', {}), {
          onSuccess: output => {
            const answer = decodeServers(output)
            return Message.HostsLoaded({ hosts: answer._tag === 'Some' ? answer.value.servers.map(server => server.name) : [] })
          },
          // No web-app plugin, or no server paired: this machine is the only one.
          onFailure: () => Message.HostsLoaded({ hosts: [] }),
        }),
      ),
    ),
    LoadProjects.toLayer(
      Effect.succeed(({ host }) =>
        Effect.map(
          Effect.all([
            Effect.match(call(host, 'projects.list', {}), {
              onSuccess: output => {
                const answer = decodeProjects(output)
                return answer._tag === 'Some' ? answer.value.projects.map(folder => ({ path: folder.path, name: folder.name })) : []
              },
              onFailure: () => [],
            }),
            Effect.match(call(host, 'runtime.info', {}), {
              onSuccess: output => {
                const info = decodeInfo(output)
                return info._tag === 'Some' ? (info.value.project ?? '') : ''
              },
              onFailure: () => '',
            }),
          ]),
          ([projects, current]) => Message.ProjectsLoaded({ projects, current }),
        ),
      ),
    ),
    LoadProviders.toLayer(
      Effect.succeed(() =>
        Effect.match(api.invoke('models.providers', {}), {
          onSuccess: output => {
            const answer = decodeProviders(output)
            const providers = answer._tag === 'Some' ? answer.value : []
            return Message.ProvidersLoaded({
              providers: providers.flatMap(each =>
                typeof each.keyVariable === 'string' ? [{ id: each.id, label: each.label, keyVariable: each.keyVariable }] : [],
              ),
            })
          },
          // No models plugin: no provider to offer, and a plain Add secret still works.
          onFailure: () => Message.ProvidersLoaded({ providers: [] }),
        }),
      ),
    ),
    Forget.toLayer(
      Effect.succeed(({ alias }) =>
        Effect.match(api.invoke('secrets.remove', { alias, confirm: true }), {
          onSuccess: () => Message.Removed(),
          onFailure: error => Message.Denied({ error: failure(error, 'The key could not be removed') }),
        }),
      ),
    ),
    Store.toLayer(
      Effect.succeed(({ alias, value, replace }) =>
        Effect.match(api.invoke('secrets.set', replace ? { alias, value, replace: true } : { alias, value }), {
          onSuccess: () => Message.Stored({ alias }),
          onFailure: error => Message.Refused({ error: failure(error, 'The value could not be stored') }),
        }),
      ),
    ),
    Reveal.toLayer(
      Effect.succeed(({ alias }) =>
        Effect.match(reveal(alias), {
          onSuccess: value => {
            reveals += 1
            onScreen.set(reveals, value)
            return Message.Revealed({ alias, seq: reveals })
          },
          onFailure: error => Message.Denied({ error: failure(error, `secret:${alias} could not be revealed`) }),
        }),
      ),
    ),
    Hide.toLayer(Effect.succeed(({ seq }) => Effect.as(Effect.sleep(`${revealSeconds} seconds`), Message.Hidden({ seq })))),
    Copy.toLayer(
      Effect.succeed(({ alias }) =>
        Effect.match(
          Effect.flatMap(reveal(alias), clipboard).pipe(Effect.tap(() => Effect.sync(() => api.toast?.({ message: `Copied the value of secret:${alias}` })))),
          {
            onSuccess: () => Message.Copied({ alias }),
            onFailure: error => Message.Denied({ error: failure(error, `secret:${alias} could not be copied`) }),
          },
        ),
      ),
    ),
  ]

  const reading = model => Read.make({ host: model.host, project: model.project })

  const shownOf = model => {
    const kept = (model.entries ?? []).filter(entry => matches(entry, model.query) && (model.scope === 'all' || scopesOf(entry).includes(model.scope)))
    return model.descending ? kept.toReversed() : kept
  }

  /** The picker's rows: the filter only. */
  const pickableOf = model => (model.entries ?? []).filter(entry => matches(entry, model.query))

  const formProblem = form =>
    !aliasPattern.test(form.alias)
      ? 'A name is letters, digits and underscores, not starting with a digit.'
      : form.value === ''
        ? 'Paste the value to store.'
        : null

  const picked = ($, alias) =>
    $.evolve({ open: false, query: '', active: 0, alias }).emit(Events.SettingChanged({ value: alias === '' ? null : `secret:${alias}` }))

  const Secrets = api.html.Html.component({ name: 'Secrets', model: State, message: Message, events: Events }).make({
    init: $ =>
      $.set({
        setting: '',
        label: '',
        alias: '',
        entries: null,
        problems: [],
        now: 0,
        busy: true,
        error: null,
        query: '',
        form: null,
        pending: null,
        host: '',
        hosts: [],
        project: '',
        projects: [],
        current: '',
        menu: '',
        providers: null,
        scope: 'all',
        descending: false,
        revealed: null,
        revealing: null,
        open: false,
        active: 0,
      }).run(Configure.make({})),
    update: {
      Configured: ($, { setting, label, alias }) => {
        const next = $.evolve({ setting, label, alias }).run(Read.make({ host: '', project: '' }))
        return setting === '' ? next.run(LoadHosts.make({}), LoadProjects.make({ host: '' })) : next
      },
      Loaded: ($, { entries, problems, now }) => $.evolve({ entries, problems, now, busy: false, error: null }),
      Failed: ($, { error }) => $.evolve({ busy: false, error }),
      Refreshed: $ => ($.model.busy ? $ : $.evolve({ busy: true, error: null }).run(reading($.model))),
      HostsLoaded: ($, { hosts }) => $.evolve({ hosts }),
      ProjectsLoaded: ($, { projects, current }) => $.evolve({ projects, current }),
      MenuToggled: ($, { menu }) => {
        const next = $.evolve({ menu: $.model.menu === menu ? '' : menu })
        return menu === 'add' && $.model.providers === null ? next.run(LoadProviders.make({})) : next
      },
      ProvidersLoaded: ($, { providers }) => $.evolve({ providers }),
      AddingFor: ($, { alias }) => {
        const entry = ($.model.entries ?? []).find(each => each.alias === alias)
        const form =
          entry === undefined
            ? { alias, value: '', adding: true, replace: false, error: null }
            : { alias, value: '', adding: false, replace: entry.state === 'set', error: null }
        return $.evolve({ menu: '', pending: null, form })
      },
      HostPicked: ($, { host }) => {
        if ($.model.revealed !== null) onScreen.delete($.model.revealed.seq)
        const next = { ...$.model, host, project: '', projects: [], current: '', menu: '', busy: true, error: null, revealed: null, form: null, pending: null }
        return $.evolve(next).run(reading(next), LoadProjects.make({ host }))
      },
      ProjectPicked: ($, { project }) => {
        const next = { ...$.model, project, menu: '', busy: true, error: null }
        return $.evolve(next).run(reading(next))
      },
      Scoped: ($, { scope }) => $.evolve({ scope }),
      Sorted: $ => $.evolve({ descending: !$.model.descending }),
      Filtered: ($, { query }) => $.evolve({ query, active: 0 }),
      Cleared: $ => $.evolve({ query: '', scope: 'all' }),
      Asked: ($, { alias }) => $.evolve({ pending: alias, form: null }),
      Kept: $ => $.evolve({ pending: null }),
      Confirmed: ($, { alias }) => $.evolve({ pending: null, busy: true, error: null }).run(Forget.make({ alias })),
      Removed: $ => $.evolve({ busy: true, error: null }).run(reading($.model)),
      Denied: ($, { error }) => $.evolve({ busy: false, revealing: null, error }),
      Opened: ($, { alias, replace }) => $.evolve({ pending: null, form: { alias, value: '', adding: alias === '', replace, error: null } }),
      Named: ($, { alias }) => ($.model.form === null ? $ : $.evolve({ form: { ...$.model.form, alias: alias.toUpperCase(), error: null } })),
      Typed: ($, { value }) => ($.model.form === null ? $ : $.evolve({ form: { ...$.model.form, value, error: null } })),
      FormClosed: $ => $.evolve({ form: null }),
      Submitted: $ => {
        const form = $.model.form
        if (form === null || ($.model.setting !== '' && $.model.busy)) return $
        const problem = formProblem(form)
        if (problem !== null) return $.evolve({ form: { ...form, error: problem } })
        return $.evolve({ busy: true, error: null }).run(Store.make({ alias: form.alias, value: form.value, replace: form.replace }))
      },
      Stored: ($, { alias }) => {
        if ($.model.setting === '') return $.evolve({ form: null, busy: true, error: null }).run(reading($.model))
        const kept = ($.model.entries ?? []).filter(entry => entry.alias !== alias)
        const added = {
          alias,
          variable: `NOTRECODE_SECRET_${alias}`,
          state: 'set',
          store: null,
          uses: [],
          createdAt: $.model.now,
          updatedAt: $.model.now,
          lastUsedAt: null,
        }
        return picked($.evolve({ busy: false, form: null, entries: [...kept, added] }), alias)
      },
      Refused: ($, { error }) => $.evolve({ busy: false, form: $.model.form === null ? null : { ...$.model.form, error } }),
      RevealAsked: ($, { alias }) =>
        $.model.host !== '' || $.model.revealing !== null ? $ : $.evolve({ revealing: alias, revealed: null, error: null }).run(Reveal.make({ alias })),
      Revealed: ($, { alias, seq }) => {
        if ($.model.revealed !== null) onScreen.delete($.model.revealed.seq)
        return $.evolve({ revealing: null, revealed: { alias, seq } }).run(Hide.make({ seq }))
      },
      Hidden: ($, { seq }) => {
        if ($.model.revealed?.seq !== seq) return $
        onScreen.delete(seq)
        return $.evolve({ revealed: null })
      },
      CopyAsked: ($, { alias }) => ($.model.host !== '' ? $ : $.evolve({ error: null }).run(Copy.make({ alias }))),
      Copied: $ => $,
      Toggled: $ => $.evolve({ open: !$.model.open, query: '', active: 0, form: null }),
      PickerClosed: $ => $.evolve({ open: false, query: '', active: 0, form: null, error: null }),
      Moved: ($, { by }) => {
        const count = pickableOf($.model).length
        return count === 0 ? $ : $.evolve({ active: ((($.model.active + by) % count) + count) % count })
      },
      Entered: $ => {
        const entry = pickableOf($.model)[$.model.active]
        return entry === undefined ? $ : picked($, entry.alias)
      },
      Picked: ($, { alias }) => picked($, alias),
      Unset: $ => picked($, ''),
      Creating: $ => {
        const typed = $.model.query.trim().toUpperCase()
        return $.evolve({
          form: { alias: aliasPattern.test(typed) ? typed : suggestedName($.model.setting), value: '', adding: true, replace: false, error: null },
          error: null,
        })
      },
    },
    view: (h, state) => (state.setting === '' ? sectionView(h, state) : pickerView(h, state)),
  })

  const button = (h, style, attrs, children, message) =>
    Object.entries(attrs)
      .reduce((element, [name, text]) => element.attr(name, text), h.button.attr('type', 'button'))
      .style(style)
      .on('click', message)
      .children(...children)

  const icon = (h, name) => h.span.attr('aria-hidden', 'true').style(icons[name])

  /** An icon-only row action; disabled ones keep their name and say why in the tooltip (dshfiles' blocked hint). */
  const iconButton = (h, options) =>
    Object.entries(options.attrs)
      .reduce((element, [name, text]) => element.attr(name, text), h.button.attr('type', 'button'))
      .attr('aria-label', options.label)
      .attr('title', options.why ?? options.label)
      .attr('disabled', options.why === undefined ? undefined : '')
      .style(styles.iconButton(options.why !== undefined))
      .on('click', options.message)
      .children(icon(h, options.icon))

  const status = (h, state) =>
    h.span.style(styles.status).children(h.span.attr('aria-hidden', 'true').style(styles.dot(styles.tone[state])), state === 'set' ? 'Set' : 'Missing')

  /** The alias, whether it is set and the store that holds it: the first line of a row in both layouts. */
  const head = (h, entry) =>
    h.span
      .style(styles.head)
      .children(
        h.span.style(styles.alias).children(entry.alias),
        status(h, entry.state),
        entry.store === null ? [] : h.span.attr('title', `Resolved from ${entry.store}`).style(styles.store).children(entry.store),
      )

  const usesLine = (h, entry, style) =>
    h.span.attr('data-secret-uses', '').attr('title', entry.uses.map(placeText).join('\n')).style(style).children(usedText(entry))

  const timesLine = (h, entry, now) =>
    h.span
      .attr('data-secret-times', '')
      .style(styles.meta)
      .children(...timeParts(entry, now).flatMap((part, index) => [index === 0 ? [] : ' · ', h.span.attr('title', part.title).children(part.label)]))

  /** Vercel's and GitHub's secret forms: a name (when adding), the value as a password field, Save and Cancel. */
  const formView = (h, state) => {
    const form = state.form
    return h.form
      .attr('data-secret-form', form.adding ? '' : form.alias)
      .style(styles.form)
      .on('submit', Message.Submitted())
      .children(
        form.adding
          ? h.input
              .attr('data-secret-name', '')
              .attr('aria-label', 'Name')
              .attr('placeholder', 'NAME')
              .attr('autocomplete', 'off')
              .attr('spellcheck', 'false')
              .style(styles.name)
              .value(form.alias)
              .on('input', ({ value }) => Message.Named({ alias: value }))
          : [],
        h.input
          .attr('type', 'password')
          .attr('data-secret-value', '')
          .attr('aria-label', `Value of ${form.adding ? 'the new secret' : `secret:${form.alias}`}`)
          .attr('placeholder', 'Value')
          .attr('autocomplete', 'new-password')
          .style(styles.value)
          .value(form.value)
          .on('input', ({ value }) => Message.Typed({ value })),
        button(h, styles.primary, { 'data-secret-save': form.alias }, [state.busy && state.setting !== '' ? 'Saving…' : 'Save'], Message.Submitted()),
        button(h, styles.button, { 'data-secret-cancel': form.alias }, ['Cancel'], Message.FormClosed()),
        form.error === null
          ? []
          : h.p
              .attr('role', 'alert')
              .style({ ...styles.alert, flex: '1 1 100%' })
              .children(form.error),
      )
  }

  /** A toolbar menu (dshfiles' machine select and folder picker): a trigger, and the choices under it while open. */
  const menu = (h, state, options) =>
    h.div.style(styles.menuWrap).children(
      button(
        h,
        styles.menuTrigger,
        {
          [`data-secrets-${options.id}`]: options.current,
          'aria-haspopup': 'listbox',
          'aria-expanded': String(state.menu === options.id),
          'aria-label': options.label,
          title: options.title,
        },
        [icon(h, options.icon), h.span.style(styles.menuLabel).children(options.text), icon(h, 'chevronDown')],
        Message.MenuToggled({ menu: options.id }),
      ),
      state.menu !== options.id
        ? []
        : h.ul
            .attr('role', 'listbox')
            .attr('aria-label', options.label)
            .style(styles.menuPanel)
            .children(
              ...options.choices.map(choice =>
                h.li.key(choice.value).children(
                  button(
                    h,
                    styles.option(choice.value === options.current, false),
                    {
                      role: 'option',
                      'aria-selected': String(choice.value === options.current),
                      [`data-secrets-${options.id}-option`]: choice.value,
                      title: choice.title ?? choice.label,
                    },
                    [h.span.style(styles.menuLabel).children(choice.label)],
                    options.pick(choice.value),
                  ),
                ),
              ),
            ),
    )

  const toolbar = (h, state) => {
    const folder = state.projects.find(each => each.path === state.project)
    return h.div.style(styles.toolbar).children(
      menu(h, state, {
        id: 'host',
        icon: 'monitor',
        label: 'Machine',
        title: 'The machine whose secrets are listed: this one, or a paired server',
        current: state.host,
        text: state.host === '' ? 'This machine' : state.host,
        choices: [{ value: '', label: 'This machine' }, ...state.hosts.map(host => ({ value: host, label: host }))],
        pick: host => Message.HostPicked({ host }),
      }),
      menu(h, state, {
        id: 'project',
        icon: 'folder',
        label: 'Project folder',
        title: folder?.path ?? 'The project whose config layer is read',
        current: state.project,
        text:
          folder?.name ?? (state.project !== '' ? state.project : state.current === '' ? 'Choose a project folder…' : `${baseName(state.current)} (server’s)`),
        choices: [
          {
            value: '',
            label: state.current === '' ? 'No project' : `${baseName(state.current)} (server’s)`,
            title: state.current === '' ? 'Global and local secrets only' : state.current,
          },
          ...state.projects.filter(each => each.path !== state.current).map(each => ({ value: each.path, label: each.name, title: each.path })),
        ],
        pick: project => Message.ProjectPicked({ project }),
      }),
      h.div
        .attr('role', 'group')
        .attr('aria-label', 'Scope')
        .style(styles.segmented)
        .children(
          ...Object.entries(scopeLabels).map(([scope, label]) =>
            button(
              h,
              styles.segment(state.scope === scope),
              { 'data-secrets-scope': scope, 'aria-pressed': String(state.scope === scope) },
              [label],
              Message.Scoped({ scope }),
            ),
          ),
        ),
      iconButton(h, { icon: 'refresh', label: state.busy ? 'Refreshing…' : 'Refresh', attrs: { 'data-secrets-refresh': '' }, message: Message.Refreshed() }),
    )
  }

  const valueCell = (h, entry, state) => {
    const revealed = state.revealed?.alias === entry.alias ? state.revealed : null
    if (revealed !== null)
      return h.code
        .attr('data-secret-revealed', entry.alias)
        .attr('data-webmcp-sensitive', '')
        .attr('tabindex', '0')
        .attr('aria-label', `Value of secret:${entry.alias}`)
        .attr('title', `Hides in ${revealSeconds} s, or press Escape`)
        .style(styles.revealed)
        .on('keydown', ({ key }) => (key === 'Escape' ? Message.Hidden({ seq: revealed.seq }) : undefined))
        .on('blur', Message.Hidden({ seq: revealed.seq }))
        .children(onScreen.get(revealed.seq) ?? '')
    if (entry.state === 'missing')
      return button(
        h,
        styles.button,
        { 'data-secret-set': entry.alias, 'aria-label': `Set secret:${entry.alias}` },
        ['Set value…'],
        Message.Opened({ alias: entry.alias, replace: false }),
      )
    if (state.revealing === entry.alias) return h.span.attr('role', 'status').style(styles.meta).children('Revealing…')
    const dots = h.span.attr('aria-hidden', 'true').style(styles.dots).children('••••••••••')
    if (state.host !== '') return h.span.attr('title', 'Reveal works on this machine only').attr('aria-label', 'Hidden value').style(styles.mask).children(dots)
    return button(
      h,
      styles.mask,
      { 'data-secret-reveal': entry.alias, 'aria-label': `Reveal secret:${entry.alias}`, title: `Reveal for ${revealSeconds} s` },
      [dots, icon(h, 'eye')],
      Message.RevealAsked({ alias: entry.alias }),
    )
  }

  const actionsCell = (h, entry, state) => {
    const remote = state.host === '' ? undefined : 'Copy, edit and delete work on this machine only'
    return h.div.style(columns.actions).children(
      iconButton(h, {
        icon: 'copy',
        label: `Copy the value of secret:${entry.alias}`,
        why: remote ?? (entry.state === 'missing' ? 'Nothing to copy: no value is set' : undefined),
        attrs: { 'data-secret-copy': entry.alias },
        message: Message.CopyAsked({ alias: entry.alias }),
      }),
      iconButton(h, {
        icon: 'pencil',
        label: entry.state === 'missing' ? `Set secret:${entry.alias}` : `Replace secret:${entry.alias}`,
        why: remote,
        attrs: { 'data-secret-replace': entry.alias },
        message: Message.Opened({ alias: entry.alias, replace: entry.state === 'set' }),
      }),
      iconButton(h, {
        icon: 'trash',
        label: entry.store === null ? `Remove secret:${entry.alias}` : `Remove secret:${entry.alias} from ${entry.store}`,
        why: remote ?? (entry.store === null ? 'Nothing is stored for it' : undefined),
        attrs: { 'data-secret-remove': entry.alias },
        message: Message.Asked({ alias: entry.alias }),
      }),
    )
  }

  const question = (h, entry) =>
    h.div
      .attr('data-secret-remove-confirm', entry.alias)
      .style(styles.question)
      .children(
        h.p
          .style(styles.questionText)
          .children(`Remove the stored key for secret:${entry.alias} from ${entry.store}? A config that writes it will read it as missing.`),
        button(
          h,
          styles.danger,
          { 'data-secret-remove-confirmed': entry.alias, 'aria-label': `Confirm removing secret:${entry.alias}` },
          ['Remove it'],
          Message.Confirmed({ alias: entry.alias }),
        ),
        button(h, styles.button, { 'data-secret-keep': entry.alias, 'aria-label': `Keep secret:${entry.alias}` }, ['Keep'], Message.Kept()),
      )

  const row = (h, entry, state) => {
    const editing = state.form !== null && !state.form.adding && state.form.alias === entry.alias
    return h.li
      .key(entry.alias)
      .attr('data-secret-alias', entry.alias)
      .attr('data-secret-store', entry.store === null ? '' : entry.store)
      .attr('data-secret-state', entry.state)
      .attr('data-secret-scopes', scopesOf(entry).join(' '))
      .style(styles.row)
      .children(
        h.div.style({ ...columns.name, ...styles.stack }).children(
          head(h, entry),
          h.span
            .attr('data-secret-meta', '')
            .attr('title', [entry.variable, ...scopesOf(entry)].join(' · '))
            .style(styles.line)
            .children([entry.variable, ...scopesOf(entry)].join(' · ')),
        ),
        h.div.style({ ...columns.used, ...styles.stack }).children(usesLine(h, entry, styles.used), timesLine(h, entry, state.now)),
        h.div.style(columns.value).children(valueCell(h, entry, state)),
        state.pending === entry.alias ? question(h, entry) : actionsCell(h, entry, state),
        editing ? formView(h, state) : [],
      )
  }

  const table = (h, state, shown) =>
    h.div.style(styles.table).children(
      h.div
        .attr('aria-hidden', 'true')
        .style(styles.headerRow)
        .children(
          h.div
            .style({ ...columns.name, ...styles.headerCell })
            .children(
              button(
                h,
                styles.sort,
                { 'data-secrets-sort': state.descending ? 'descending' : 'ascending', 'aria-label': `Sort by name, ${state.descending ? 'Z to A' : 'A to Z'}` },
                ['Name', icon(h, state.descending ? 'down' : 'up')],
                Message.Sorted(),
              ),
            ),
          h.div.style({ ...columns.used, ...styles.headerCell }).children('Used by'),
          h.div.style({ ...columns.value, ...styles.headerCell }).children('Value'),
          h.div.style(columns.actions),
        ),
      h.ul
        .attr('aria-label', 'Secrets')
        .style(styles.list)
        .children(...shown.map(entry => row(h, entry, state))),
    )

  const emptyView = (h, state, entries) => {
    if (entries.length === 0 && state.problems.length === 0)
      return h.div
        .style({ ...styles.table, ...styles.empty })
        .children(
          state.host === '' ? 'No secret yet. Add one, then use secret:NAME wherever a setting asks for a key.' : `${state.host} references no secret.`,
          state.host === '' ? button(h, styles.button, {}, ['Add secret'], Message.Opened({ alias: '', replace: false })) : [],
        )
    const filtered = state.query.trim() === '' ? `No ${scopeLabels[state.scope].toLowerCase()} secret.` : `No secret matches “${state.query.trim()}”.`
    return h.div
      .style({ ...styles.table, ...styles.empty })
      .children(filtered, button(h, styles.button, { 'data-secrets-clear': '' }, ['Clear filters'], Message.Cleared()))
  }

  const sectionView = (h, state) => {
    const entries = state.entries
    const shown = entries === null ? [] : shownOf(state)
    const adding = state.form !== null && state.form.adding
    return (
      h.section
        .attr('data-secrets-settings', entries === null ? 'loading' : 'loaded')
        .attr('aria-label', 'Secrets')
        // Inline styles have no media query: the page grows these controls to 44 px under a finger.
        .attr('data-touch-targets', '')
        .style(styles.section)
        .on('keydown', ({ key }) =>
          key !== 'Escape'
            ? undefined
            : state.menu !== ''
              ? Message.MenuToggled({ menu: '' })
              : state.revealed !== null
                ? Message.Hidden({ seq: state.revealed.seq })
                : undefined,
        )
        .children(
          toolbar(h, state),
          h.label.style(styles.filterWrap).children(
            icon(h, 'search'),
            h.input
              .attr('type', 'search')
              .attr('data-secrets-filter', '')
              .attr('aria-label', 'Filter secrets')
              .attr('placeholder', 'Filter by name, variable or setting')
              .style(styles.filterInput)
              .value(state.query)
              .on('input', ({ value }) => Message.Filtered({ query: value })),
          ),
          state.error === null ? [] : h.p.attr('role', 'alert').style(styles.alert).children(state.error),
          ...state.problems.map(problem =>
            h.p
              .attr('role', 'alert')
              .attr('data-secret-problem', problem.source)
              .style(styles.alert)
              .children(`${problem.source} could not be read: ${problem.problem}. ${problem.hint}`),
          ),
          entries === null
            ? state.busy
              ? h.p
                  .attr('role', 'status')
                  .style({ ...styles.table, ...styles.empty })
                  .children('Loading secrets…')
              : []
            : shown.length === 0
              ? emptyView(h, state, entries)
              : table(h, state, shown),
          adding ? h.div.style({ ...styles.table, padding: '8px 12px' }).children(formView(h, state)) : [],
          state.host !== '' || adding ? [] : addMenu(h, state),
        )
    )
  }

  /** One row of the Add menu: a menu item with its label and, for a provider, the variable it pre-fills. */
  const addItem = (h, attrs, children, message) => h.li.children(button(h, styles.option(false, false), { role: 'menuitem', ...attrs }, children, message))

  /** GitHub's split "Add secret ▾": the button adds a blank secret, the chevron offers Add for a provider… */
  const addMenu = (h, state) =>
    h.div.style(styles.footer).children(
      h.div.style(styles.split).children(
        button(
          h,
          { ...styles.button, ...styles.withIcon, ...styles.splitMain },
          { 'data-secrets-add': '' },
          [icon(h, 'plus'), 'Add secret'],
          Message.Opened({ alias: '', replace: false }),
        ),
        button(
          h,
          { ...styles.button, ...styles.splitMore },
          {
            'data-secrets-add-menu': '',
            'aria-haspopup': 'menu',
            'aria-expanded': String(state.menu === 'add' || state.menu === 'provider'),
            'aria-label': 'More ways to add a secret',
            title: 'More ways to add a secret',
          },
          [icon(h, 'chevronDown')],
          Message.MenuToggled({ menu: state.menu === 'provider' ? 'provider' : 'add' }),
        ),
        state.menu === 'add'
          ? h.ul
              .attr('role', 'menu')
              .attr('aria-label', 'Add secret')
              .style(upPanel)
              .children(
                addItem(
                  h,
                  { 'data-secrets-add-provider': '' },
                  [h.span.style(styles.menuLabel).children('Add for a provider…')],
                  Message.MenuToggled({ menu: 'provider' }),
                ),
              )
          : state.menu === 'provider'
            ? h.ul
                .attr('role', 'menu')
                .attr('aria-label', 'Add for a provider')
                .style(upPanel)
                .children(
                  ...(state.providers ?? [])
                    .toSorted((left, right) => left.label.localeCompare(right.label))
                    .map(provider =>
                      h.li
                        .key(provider.id)
                        .children(
                          button(
                            h,
                            styles.option(false, false),
                            { role: 'menuitem', 'data-secrets-provider-option': provider.id, title: `New secret ${provider.keyVariable}` },
                            [
                              h.span.style(styles.menuLabel).children(provider.label),
                              h.span.style({ ...styles.meta, ...mono, whiteSpace: 'nowrap', overflowWrap: 'normal' }).children(provider.keyVariable),
                            ],
                            Message.AddingFor({ alias: provider.keyVariable }),
                          ),
                        ),
                    ),
                  state.providers === null
                    ? h.li
                        .attr('role', 'status')
                        .style({ ...styles.muted, padding: '8px', fontSize: '0.875em' })
                        .children('Loading providers…')
                    : state.providers.length === 0
                      ? h.li.style({ ...styles.muted, padding: '8px', fontSize: '0.875em' }).children('No provider reads a key here.')
                      : [],
                )
            : [],
      ),
    )

  const pickerList = (h, state) => {
    const shown = pickableOf(state)
    const listId = `secret-options-${state.setting}`
    return h.div
      .attr('data-secret-picker', state.setting)
      .style(styles.panel)
      .children(
        h.input
          .attr('type', 'search')
          .attr('data-secret-filter', '')
          .attr('aria-label', 'Find a secret')
          .attr('aria-controls', listId)
          .attr('placeholder', 'Find a secret')
          .attr('autocomplete', 'off')
          .style(styles.pickerFilter)
          .value(state.query)
          .on('input', ({ value }) => Message.Filtered({ query: value }))
          .on('keydown', ({ key }) =>
            key === 'ArrowDown' ? Message.Moved({ by: 1 }) : key === 'ArrowUp' ? Message.Moved({ by: -1 }) : key === 'Enter' ? Message.Entered() : undefined,
          ),
        h.ul
          .attr('id', listId)
          .attr('role', 'listbox')
          .attr('aria-label', `Secrets for ${state.label}`)
          .style(styles.options)
          .children(
            ...shown.map((entry, index) =>
              h.li
                .key(entry.alias)
                .children(
                  button(
                    h,
                    styles.option(entry.alias === state.alias, index === state.active),
                    { role: 'option', 'aria-selected': String(entry.alias === state.alias), 'data-secret-option': entry.alias },
                    [
                      h.span
                        .style({ ...styles.stack, flex: '1 1 auto' })
                        .children(head(h, entry), usesLine(h, entry, styles.meta), timesLine(h, entry, state.now)),
                    ],
                    Message.Picked({ alias: entry.alias }),
                  ),
                ),
            ),
            state.entries === null || shown.length > 0
              ? []
              : h.li.style({ ...styles.muted, padding: '8px', fontSize: '0.875em' }).children('No secret matches.'),
            state.alias === ''
              ? []
              : h.li.children(
                  button(
                    h,
                    styles.option(false, false),
                    { role: 'option', 'aria-selected': 'false', 'data-secret-option-none': '' },
                    [h.span.style(styles.muted).children('No secret')],
                    Message.Unset(),
                  ),
                ),
            h.li.children(button(h, styles.option(false, false), { 'data-secret-new': '' }, [h.span.children('New secret…')], Message.Creating())),
          ),
        state.form === null ? [] : h.div.style({ padding: '8px' }).children(formView(h, state)),
        state.form === null && state.error !== null
          ? h.p
              .attr('role', 'alert')
              .style({ ...styles.alert, padding: '0 8px 8px' })
              .children(state.error)
          : [],
      )
  }

  const pickerView = (h, state) => {
    const entry = state.entries?.find(each => each.alias === state.alias)
    const shown = state.alias === '' ? 'none' : (entry?.state ?? 'missing')
    return h.div
      .attr('data-touch-targets', '')
      .style(styles.pickerRoot)
      .on('keydown', ({ key }) => (key === 'Escape' && state.open ? Message.PickerClosed() : undefined))
      .children(
        button(
          h,
          styles.trigger,
          {
            'data-secret-control': state.setting,
            'data-secret-state': shown,
            'aria-expanded': String(state.open),
            'aria-haspopup': 'listbox',
            'aria-label': `${state.label}: ${state.alias === '' ? 'no secret' : `secret ${state.alias}, ${shown === 'set' ? 'set' : 'missing'}`}`,
          },
          [
            state.alias === '' ? h.span.style(styles.placeholder).children('Choose a secret') : h.span.style(styles.triggerAlias).children(state.alias),
            state.alias === '' ? [] : status(h, shown),
            (entry?.store ?? null) === null ? [] : h.span.style(styles.store).children(entry.store),
            icon(h, 'chevronDown'),
          ],
          Message.Toggled(),
        ),
        state.open ? pickerList(h, state) : [],
        !state.open && state.error !== null ? h.p.attr('role', 'alert').style(styles.alert).children(state.error) : [],
      )
  }

  return { component: Secrets.pipe(api.ui.Component.provide(services)), events: Events }
}
