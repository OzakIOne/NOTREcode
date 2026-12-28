// @vitest-environment happy-dom
import { assert, it } from '@effect/vitest'
import { MessageWindow } from '../src/ui/message-window.ts'

it('waits for the newest page to replace the grey rows before landing', async () => {
  const box = document.createElement('div')
  const reserve = document.createElement('div')
  reserve.dataset.part = 'timeline-later-reserve'
  reserve.dataset.later = '42'
  box.append(reserve)
  document.body.append(box)
  try {
    box.scrollTop = 90
    const landed = Promise.withResolvers<void>()
    MessageWindow.showNewest(box, null, landed.resolve)
    await new Promise(requestAnimationFrame)
    assert.equal(box.scrollTop, 90)
    reserve.removeAttribute('data-later')
    await landed.promise
    assert.equal(box.scrollTop, 0)
  } finally {
    box.remove()
  }
})

it('releases a pending landing on replacement, reader input or removal', async () => {
  const box = document.createElement('div')
  const reserve = document.createElement('div')
  reserve.dataset.part = 'timeline-later-reserve'
  reserve.dataset.later = '42'
  box.append(reserve)
  document.body.append(box)
  try {
    box.scrollTop = 90
    const first = Promise.withResolvers<void>()
    const second = Promise.withResolvers<void>()
    MessageWindow.showNewest(box, null, first.resolve)
    MessageWindow.showNewest(box, null, second.resolve)
    await first.promise
    box.dispatchEvent(new Event('wheel'))
    await second.promise
    const last = Promise.withResolvers<void>()
    MessageWindow.showNewest(box, null, last.resolve)
    await new Promise(requestAnimationFrame)
    box.remove()
    await last.promise
    assert.equal(box.scrollTop, 90)
  } finally {
    box.remove()
  }
})
