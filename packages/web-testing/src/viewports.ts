export interface Viewport {
  readonly name: string
  readonly width: number
  readonly height: number
  /** The page's `prefers-color-scheme`; omitted means Chromium's default (light). */
  readonly colorScheme?: 'light' | 'dark'
  /** A phone's touch screen: touch events and `(hover: none)`, so a tap is not a hover. */
  readonly touch?: boolean
}

/** The wide screen most browser proofs draw at. */
export const desktop: Viewport = { name: 'desktop', width: 1280, height: 800 }

/** A phone in portrait (golden rule: every UI works at 390 px), with a touch screen. */
export const phone: Viewport = { name: 'phone', width: 390, height: 844, touch: true }

/** The two screens a proof covers, wide first. */
export const bothViewports: ReadonlyArray<Viewport> = [desktop, phone]

/** The layout's phone breakpoint (`phoneQuery` in packages/docklayout): one panel at a time behind the switcher. */
export const isPhone = (viewport: { readonly width: number }) => viewport.width < 768
