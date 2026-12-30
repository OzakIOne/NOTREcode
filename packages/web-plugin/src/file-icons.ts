import { css } from '@notrecode/design/css'
import { iconMasks } from './icons.ts'

/**
 * Every surface's file and folder icons, as VS Code's Seti and Material icon themes give a tree its scan: a glyph per
 * kind of file (code, data, document, image, lock, shell, test, package, config) in its type's colour, and folders whose
 * name says what they hold (sources, tests, docs, packages) tinted the same way. Our own small set: 24-unit stroked
 * outlines in the page's mask style (`@notrecode/web-plugin/icons`), shapes after Lucide (ISC licence), colours from the
 * theme's tokens only, so every theme repaints them.
 */

const maskBase = {
  display: 'inline-flex',
  flex: 'none',
  width: '16px',
  height: '16px',
  backgroundColor: 'currentColor',
  maskRepeat: 'no-repeat',
  maskPosition: 'center',
  maskSize: 'contain',
} as const

const glyphs = {
  code: css.class(maskBase, {
    maskImage: `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='1.75' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7z'/%3E%3Cpath d='M14 2v4a2 2 0 0 0 2 2h4'/%3E%3Cpath d='M10 12.5 8 15l2 2.5'/%3E%3Cpath d='m14 12.5 2 2.5-2 2.5'/%3E%3C/svg%3E")`,
  }),
  data: css.class(maskBase, {
    maskImage: `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='1.75' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7z'/%3E%3Cpath d='M14 2v4a2 2 0 0 0 2 2h4'/%3E%3Cpath d='M10 12a1 1 0 0 0-1 1v1a1 1 0 0 1-1 1 1 1 0 0 1 1 1v1a1 1 0 0 0 1 1'/%3E%3Cpath d='M14 18a1 1 0 0 0 1-1v-1a1 1 0 0 1 1-1 1 1 0 0 1-1-1v-1a1 1 0 0 0-1-1'/%3E%3C/svg%3E")`,
  }),
  text: css.class(maskBase, {
    maskImage: `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='1.75' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7z'/%3E%3Cpath d='M14 2v4a2 2 0 0 0 2 2h4'/%3E%3Cpath d='M10 9H8'/%3E%3Cpath d='M16 13H8'/%3E%3Cpath d='M16 17H8'/%3E%3C/svg%3E")`,
  }),
  image: css.class(maskBase, {
    maskImage: `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='1.75' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7z'/%3E%3Cpath d='M14 2v4a2 2 0 0 0 2 2h4'/%3E%3Ccircle cx='10' cy='12' r='2'/%3E%3Cpath d='m20 17-1.3-1.3a2.4 2.4 0 0 0-3.4 0L9 22'/%3E%3C/svg%3E")`,
  }),
  lock: css.class(maskBase, {
    maskImage: `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='1.75' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7z'/%3E%3Cpath d='M14 2v4a2 2 0 0 0 2 2h4'/%3E%3Crect x='8' y='13' width='8' height='5' rx='1'/%3E%3Cpath d='M10 13v-1.5a2 2 0 1 1 4 0V13'/%3E%3C/svg%3E")`,
  }),
  shell: css.class(maskBase, {
    maskImage: `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='1.75' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7z'/%3E%3Cpath d='M14 2v4a2 2 0 0 0 2 2h4'/%3E%3Cpath d='m8 16 2-2-2-2'/%3E%3Cpath d='M12 18h4'/%3E%3C/svg%3E")`,
  }),
  config: css.class(maskBase, {
    maskImage: `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='1.75' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7z'/%3E%3Cpath d='M14 2v4a2 2 0 0 0 2 2h4'/%3E%3Cpath d='M8 12h2'/%3E%3Cpath d='M14 12h2'/%3E%3Cpath d='M8 17h5'/%3E%3Ccircle cx='12' cy='12' r='1.5'/%3E%3Ccircle cx='15' cy='17' r='1.5'/%3E%3C/svg%3E")`,
  }),
  folderOpen: css.class(maskBase, {
    maskImage: `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='1.75' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='m6 14 1.5-2.9A2 2 0 0 1 9.24 10H20a2 2 0 0 1 1.94 2.5l-1.54 6a2 2 0 0 1-1.95 1.5H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h3.9a2 2 0 0 1 1.69.9l.81 1.2a2 2 0 0 0 1.67.9H18a2 2 0 0 1 2 2v2'/%3E%3C/svg%3E")`,
  }),
}

/** The colours, from the theme's tokens: the code hues the highlighter and the revision graph already paint. */
const tones = {
  blue: css.class({ color: 'accent-ink' }),
  yellow: css.class({ color: 'graph-5' }),
  amber: css.class({ color: 'warning-ink' }),
  green: css.class({ color: 'graph-6' }),
  teal: css.class({ color: 'graph-1' }),
  azure: css.class({ color: 'agent-1' }),
  violet: css.class({ color: 'graph-2' }),
  orange: css.class({ color: 'graph-3' }),
  pink: css.class({ color: 'graph-4' }),
  magenta: css.class({ color: 'agent-5' }),
  muted: css.class({ color: 'fg-muted' }),
  subtle: css.class({ color: 'fg-subtle' }),
}

type Tone = keyof typeof tones
type Glyph = keyof typeof glyphs | 'file' | 'package' | 'test' | 'folder'

/** A file kind: the glyph that draws it and its colour; `kind` names it for tests and the row's data attribute. */
interface Kind {
  readonly kind: string
  readonly glyph: Glyph
  readonly tone: Tone
}

const kind = (name: string, glyph: Glyph, tone: Tone): Kind => ({ kind: name, glyph, tone })

/** Whole names first (VS Code's `fileNames`), as a lock file or a manifest outranks its extension. */
const byName = new Map<string, Kind>([
  ['package.json', kind('package', 'package', 'green')],
  ['pnpm-lock.yaml', kind('lock', 'lock', 'subtle')],
  ['yarn.lock', kind('lock', 'lock', 'subtle')],
  ['package-lock.json', kind('lock', 'lock', 'subtle')],
  ['bun.lock', kind('lock', 'lock', 'subtle')],
  ['bun.lockb', kind('lock', 'lock', 'subtle')],
  ['cargo.lock', kind('lock', 'lock', 'subtle')],
  ['readme.md', kind('readme', 'text', 'azure')],
  ['license', kind('license', 'text', 'amber')],
  ['license.md', kind('license', 'text', 'amber')],
  ['dockerfile', kind('config', 'config', 'blue')],
  ['makefile', kind('shell', 'shell', 'orange')],
])

const extensions: ReadonlyArray<readonly [ReadonlyArray<string>, Kind]> = [
  [['ts', 'tsx', 'mts', 'cts'], kind('typescript', 'code', 'blue')],
  [['js', 'jsx', 'mjs', 'cjs'], kind('javascript', 'code', 'yellow')],
  [['json', 'jsonc', 'json5'], kind('json', 'data', 'amber')],
  [['md', 'mdx', 'markdown', 'txt', 'rst'], kind('document', 'text', 'azure')],
  [['css', 'scss', 'sass', 'less'], kind('style', 'code', 'violet')],
  [['html', 'htm', 'vue', 'svelte', 'astro'], kind('markup', 'code', 'orange')],
  [['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'ico', 'avif'], kind('image', 'image', 'pink')],
  [['yaml', 'yml', 'toml', 'ini'], kind('yaml', 'data', 'magenta')],
  [['sh', 'bash', 'zsh', 'fish', 'ps1'], kind('shell', 'shell', 'green')],
  [['py', 'pyi'], kind('python', 'code', 'blue')],
  [['rs'], kind('rust', 'code', 'orange')],
  [['go'], kind('go', 'code', 'teal')],
  [['nix'], kind('nix', 'code', 'azure')],
  [['sql'], kind('sql', 'data', 'pink')],
  [['lock'], kind('lock', 'lock', 'subtle')],
]
const byExtension = new Map(extensions.flatMap(([names, entry]) => names.map(name => [name, entry] as const)))

const plain = kind('file', 'file', 'subtle')
const test = kind('test', 'test', 'teal')
const config = kind('config', 'config', 'muted')

/** The kind of a file by its name: a whole name, a test (`*.test.*`, `*.spec.*`), a config file, then its extension. */
const fileKind = (path: string): Kind => {
  const name = path.slice(path.lastIndexOf('/') + 1).toLowerCase()
  const named = byName.get(name)
  if (named !== undefined) return named
  if (/\.(?:test|spec)\.[a-z]+$/u.test(name)) return test
  if (/^tsconfig(?:\..+)?\.json$/u.test(name) || /\.config\.[a-z]+$/u.test(name) || /^\.(?:env|git|npm|editor|oxlint|prettier|eslint|node-version)/u.test(name))
    return config
  return byExtension.get(name.slice(name.lastIndexOf('.') + 1)) ?? plain
}

/** Folders whose name says what they hold, as Material's folder icons tint them; any other folder is quiet. */
const folderTones = new Map<string, Tone>([
  ...['src', 'lib', 'app'].map(name => [name, 'blue'] as const),
  ...['test', 'tests', '__tests__', 'e2e', 'spec'].map(name => [name, 'teal'] as const),
  ...['docs', 'doc'].map(name => [name, 'azure'] as const),
  ...['packages', 'apps', 'plugins', 'libs'].map(name => [name, 'amber'] as const),
  ...['scripts', 'bin', 'tooling', 'tools'].map(name => [name, 'green'] as const),
  ...['assets', 'public', 'images', 'static'].map(name => [name, 'pink'] as const),
  ...['node_modules', 'dist', 'build', 'out', 'coverage', '.git', '.github', '.vscode', '.cache'].map(name => [name, 'subtle'] as const),
])

const glyphClass = (glyph: Glyph) => {
  if (glyph === 'file') return iconMasks.file
  if (glyph === 'package') return iconMasks.package
  if (glyph === 'test') return iconMasks.flask
  if (glyph === 'folder') return iconMasks.folder
  return glyphs[glyph]
}

/** A file's icon classes (glyph and colour) and its kind; an ignored file (a dependency, a build output) stays quiet. */
const file = (input: { readonly path: string; readonly ignored: boolean }) => {
  const found = fileKind(input.path)
  return { kind: found.kind, className: `${glyphClass(found.glyph)} ${tones[input.ignored ? 'subtle' : found.tone]}` }
}

/** A folder's icon classes: open or closed, tinted by what its name says it holds (the last segment of a compacted row). */
const folder = (input: { readonly path: string; readonly open: boolean; readonly ignored: boolean }) => {
  const name = input.path.slice(input.path.lastIndexOf('/') + 1).toLowerCase()
  const tone = input.ignored ? 'subtle' : (folderTones.get(name) ?? 'muted')
  return `${input.open ? glyphs.folderOpen : iconMasks.folder} ${tones[tone]}`
}

/** VS Code's git decoration colours: modified amber, added green, deleted red, renamed blue, always beside a letter. */
const statusTones = {
  added: css.class({ color: 'success-ink' }),
  modified: css.class({ color: 'warning-ink' }),
  deleted: css.class({ color: 'danger-ink' }),
  renamed: css.class({ color: 'accent-ink' }),
} as const

/** The Files panel's icon set: a file's and a folder's icon classes, and a change status's colour. */
export class FileIcons {
  static readonly file = file
  static readonly folder = folder
  static readonly status = (status: keyof typeof statusTones) => statusTones[status]
}
