import { assert, it } from '@effect/vitest'
import { RoomForward } from '../src/remote-presence.ts'

it('binds the owner to the authorized thread and preserves independent surface ids', () => {
  const room = { scope: 'thread', kind: 'thread', owner: 'remote', id: 'remote' }
  assert.deepStrictEqual(RoomForward.onHost(room, 'host'), { ...room, owner: 'host', id: 'host' })
  const surface = { ...room, scope: 'panel', kind: 'board', owner: 'other' }
  assert.deepStrictEqual(RoomForward.onHost(surface, 'host'), { ...surface, owner: 'host' })
  assert.isUndefined(RoomForward.onHost({}, 'host'))
})

it('only forwards a known visible status with location sharing on', () => {
  assert.isTrue(RoomForward.visible({ where: true, status: 'visible' }))
  for (const status of ['invisible', 'hide-where', 'hidden', 'unknown']) assert.isFalse(RoomForward.visible({ where: true, status }))
  assert.isFalse(RoomForward.visible({ where: false, status: 'visible' }))
  assert.isFalse(RoomForward.visible(undefined))
})
