import { Mount } from '@effect/ui'
import { css } from '@notrecode/design/css'
import { Effect, Queue, Stream } from 'effect'

const phoneMedia = '(max-width: 767px)'

/** True while the viewport is phone-sized (`<= 767 px`). */
export const isPhoneViewport = (): boolean => globalThis.matchMedia?.(phoneMedia).matches ?? false

/** Nearest vertically scrollable ancestor inside `root`, if any, that can still scroll up (`scrollTop > 0`). */
const hasScrolledUpInner = (target: EventTarget | null, root: HTMLElement): boolean => {
  let node = target instanceof Element ? target : null
  while (node !== null && node !== root) {
    if (node instanceof HTMLElement && node.scrollTop > 0) {
      const overflowY = getComputedStyle(node).overflowY
      if (overflowY === 'auto' || overflowY === 'scroll') return true
    }
    node = node.parentElement
  }
  return false
}

/**
 * Pull-down-to-dismiss mount for phone bottom sheets (`<= 767 px`).
 * Follows the finger smoothly when dragging down from the sheet's top/handle or an unscrolled list,
 * emits `undefined` when released past the dismiss threshold (72 px or a fast flick), and always
 * resets inline transform/transition on `touchend`/`touchcancel` so the UI can never get stuck.
 */
export const SwipeDismiss = Mount.makeStream('SwipeDismiss', { args: {} }, (node: HTMLElement) =>
  Stream.callback<void>(queue =>
    Effect.acquireRelease(
      Effect.sync(() => {
        const popup = node.parentElement ?? node
        const controller = new AbortController()
        const { signal } = controller
        let tracking = false
        let dragging = false
        let startX = 0
        let startY = 0
        let startTime = 0
        let lastDy = 0

        const clearStyles = () => {
          popup.style.transform = ''
          popup.style.transition = ''
        }

        const onStart = (event: TouchEvent) => {
          if (!isPhoneViewport() || event.touches.length !== 1) return
          const touch = event.touches[0]
          if (touch === undefined) return
          if (hasScrolledUpInner(event.target, popup)) return
          clearStyles()
          tracking = true
          dragging = false
          startX = touch.clientX
          startY = touch.clientY
          startTime = performance.now()
          lastDy = 0
        }

        const onMove = (event: TouchEvent) => {
          if (!tracking || event.touches.length !== 1) return
          const touch = event.touches[0]
          if (touch === undefined) return
          const dy = touch.clientY - startY
          const dx = touch.clientX - startX
          if (!dragging) {
            if (dy < 8) {
              if (dy < -8 || Math.abs(dx) > 12) tracking = false
              return
            }
            if (Math.abs(dx) > dy * 0.85 || hasScrolledUpInner(event.target, popup)) {
              tracking = false
              return
            }
            dragging = true
            popup.style.transition = 'none'
          }
          const clamped = Math.max(0, dy)
          lastDy = clamped
          popup.style.transform = `translateY(${clamped}px)`
          if (event.cancelable) event.preventDefault()
        }

        const finish = (cancelled: boolean) => {
          if (!tracking) return
          tracking = false
          if (!dragging) {
            lastDy = 0
            return
          }
          dragging = false
          const dt = Math.max(1, performance.now() - startTime)
          const dismiss = !cancelled && (lastDy >= 72 || (lastDy >= 28 && lastDy / dt >= 0.45))
          lastDy = 0
          if (dismiss) {
            clearStyles()
            Queue.offerUnsafe(queue, undefined)
            return
          }
          popup.style.transition = 'transform 180ms ease-out'
          popup.style.transform = ''
          popup.addEventListener('transitionend', clearStyles, { once: true, signal })
        }

        const isOpenPopup = () => {
          if (popup.hasAttribute('data-closed')) return false
          const rect = popup.getBoundingClientRect()
          return rect.width > 0 && rect.height > 0
        }

        // Layer discipline on phone: tapping anywhere outside an open drawer closes it immediately
        // and swallows the trailing click so any button underneath (header action, filter, nav tab)
        // is never triggered on the same tap.
        const swallowOutsideClick = (event: PointerEvent) => {
          if (!isPhoneViewport() || !event.isPrimary || !isOpenPopup()) return
          if (event.target instanceof Node && popup.contains(event.target)) return
          Queue.offerUnsafe(queue, undefined)
          const blockClick = (clickEvent: MouseEvent) => {
            if (clickEvent.target instanceof Node && popup.contains(clickEvent.target)) return
            clickEvent.preventDefault()
            clickEvent.stopPropagation()
            clickEvent.stopImmediatePropagation()
          }
          document.addEventListener('click', blockClick, { capture: true, once: true })
          window.addEventListener(
            'pointerdown',
            () => {
              document.removeEventListener('click', blockClick, { capture: true })
            },
            { capture: true, once: true },
          )
        }

        window.addEventListener('pointerdown', swallowOutsideClick, { capture: true, signal })
        popup.addEventListener('touchstart', onStart, { passive: true, signal })
        popup.addEventListener('touchmove', onMove, { passive: false, signal })
        popup.addEventListener('touchend', () => finish(false), { passive: true, signal })
        popup.addEventListener('touchcancel', () => finish(true), { passive: true, signal })
        return () => {
          controller.abort()
          clearStyles()
        }
      }),
      cleanup => Effect.sync(cleanup),
    ).pipe(Effect.andThen(Effect.never)),
  ),
)

/** Convenience helper to attach pull-down-to-dismiss to any bottom-sheet handle with a close message. */
export const swipeDismiss = <M>(onDismiss: () => M) => SwipeDismiss({}).pipe(Mount.map(onDismiss))

/** Top-layer backdrop for phone bottom sheets (Combobox / Menu). Hidden on desktop and while closed. */
export const sheetBackdrop = css.class({
  display: 'none',
  phone: {
    '&[data-open]': {
      display: 'block',
      position: 'fixed',
      inset: 0,
      width: '100%',
      height: '100%',
      margin: 0,
      padding: 0,
      border: 0,
      backgroundColor: 'backdrop',
    },
  },
})

/** Centered iOS-style grab handle pill at the top of a swipeable phone bottom sheet. Hidden on desktop. */
export const sheetHandle = css.class({
  display: 'none',
  phone: {
    display: 'block',
    flex: 'none',
    width: '36px',
    height: '4px',
    marginInline: 'auto',
    marginTop: 0.75,
    marginBottom: 0.5,
    borderRadius: 'full',
    backgroundColor: 'border-strong',
  },
})
