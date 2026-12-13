import { pageThemeDecorations } from '@notrecode/web-plugin/page-sources'
import { isThemeDecoration } from '@notrecode/web-plugin/theme-decoration'

/**
 * A theme card's picture (owner round 37: Koi Mosaic and Koi Pond read the same as swatches): the theme's own decoration
 * drawn still into the card, the same `decorate` that paints the page behind the conversation, with motion off. It mounts
 * once the card scrolls into view, so a picker of twenty themes loads only the pictures a person sees, and it takes its
 * picture down when the card leaves the page.
 */
class ThemePreview extends HTMLElement {
  static readonly tag = 'notre-theme-preview'
  static readonly observedAttributes = ['module', 'name', 'scheme']

  #stop: (() => void) | undefined
  #drawn = ''
  #visible = false
  #observer: IntersectionObserver | undefined

  connectedCallback() {
    if (globalThis.IntersectionObserver === undefined) {
      this.#visible = true
      this.#draw()
      return
    }
    this.#observer = new IntersectionObserver(
      entries => {
        if (!entries.some(entry => entry.isIntersecting)) return
        this.#visible = true
        this.#observer?.disconnect()
        this.#draw()
      },
      // A screen ahead: a person scrolling the picker finds the next pictures drawn.
      { rootMargin: '100% 0px' },
    )
    this.#observer.observe(this)
  }

  disconnectedCallback() {
    this.#observer?.disconnect()
    this.#clear()
  }

  attributeChangedCallback() {
    if (this.isConnected && this.#visible) this.#draw()
  }

  #wanted() {
    return {
      module: this.getAttribute('module') ?? '',
      name: this.getAttribute('name') ?? '',
      scheme: this.getAttribute('scheme') === 'dark' ? 'dark' : 'light',
    } as const
  }

  #clear() {
    this.#stop?.()
    this.#stop = undefined
    this.#drawn = ''
  }

  #draw() {
    const wanted = this.#wanted()
    const key = `${wanted.module}#${wanted.name}#${wanted.scheme}`
    if (key === this.#drawn || wanted.module === '') return
    this.#clear()
    this.#drawn = key
    pageThemeDecorations
      .load()
      .then(themeDecorations => Object.entries(themeDecorations).find(([specifier]) => specifier === wanted.module)?.[1]())
      .then(loaded => {
        if (loaded === undefined || this.#drawn !== key || !this.isConnected || !isThemeDecoration(loaded.default)) return
        this.#stop = loaded.default.decorate({ host: this, name: wanted.name, scheme: wanted.scheme, moving: false, frameRate: 0 })
      })
      // A picture that cannot load leaves the card's colours: the card still picks the theme.
      .catch(() => undefined)
  }
}

/** Defines the element once per page. */
const define = () => {
  if (globalThis.customElements !== undefined && globalThis.customElements.get(ThemePreview.tag) === undefined)
    globalThis.customElements.define(ThemePreview.tag, ThemePreview)
}

export const ThemePreviews = { tag: ThemePreview.tag, define } as const
