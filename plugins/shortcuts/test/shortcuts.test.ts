import { assert, describe, it } from '@effect/vitest'
import { Result, Schema } from 'effect'
import { shortcutsBuiltin } from '@notrecode/shortcuts/builtin'
import { KeyBinding, KeyBindingList } from '@notrecode/shortcuts/contracts'

const binding = (id: string, key: string, command = 'page.thread.new') => ({
  id,
  keys: [key],
  steps: [{ _tag: 'Command', command }],
  scope: { _tag: 'Anywhere' },
})

const decodeBinding = Schema.decodeUnknownResult(KeyBinding, { onExcessProperty: 'error' })
const decodeList = Schema.decodeUnknownResult(KeyBindingList, { onExcessProperty: 'error' })

describe('the shortcuts contract and its write rules', () => {
  it('a binding holds exactly one recorded stroke, one Command step with no input, and the Anywhere scope', () => {
    assert.isTrue(Result.isSuccess(decodeBinding(binding('one', 'Mod+J'))))
    assert.isTrue(Result.isFailure(decodeBinding({ ...binding('one', 'Mod+J'), keys: ['Mod+J', 'Mod+K'] })))
    assert.isTrue(Result.isFailure(decodeBinding({ ...binding('one', 'Mod+J'), keys: ['J'] })))
    assert.isTrue(Result.isFailure(decodeBinding({ ...binding('one', 'Mod+J'), keys: [] })))
    assert.isTrue(Result.isFailure(decodeBinding({ ...binding('one', 'Mod+J'), steps: [{ _tag: 'Command', command: 'page.thread.new', input: {} }] })))
    assert.isTrue(Result.isFailure(decodeBinding({ ...binding('one', 'Mod+J'), steps: [] })))
    assert.isTrue(Result.isFailure(decodeBinding({ ...binding('one', 'Mod+J'), scope: { _tag: 'Thread' } })))
  })

  it('the list holds at most 200 bindings', () => {
    const many = Array.from({ length: 200 }, (_, index) => binding(`b${index}`, 'Mod+J'))
    assert.isTrue(Result.isSuccess(decodeList(many)))
    assert.isTrue(Result.isFailure(decodeList([...many, binding('b200', 'Mod+J')])))
  })

  it('writeProblems refuses duplicate ids, duplicate strokes, and strokes the page keeps', () => {
    const duplicateId = shortcutsBuiltin.writeProblems({ bindings: [binding('dup', 'Mod+J'), binding('dup', 'Mod+Shift+J')] })
    assert.include(duplicateId.map(problem => problem.message).join('; '), 'share the id dup')

    const duplicateStroke = shortcutsBuiltin.writeProblems({ bindings: [binding('a', 'Mod+J'), binding('b', 'Mod+J')] })
    assert.include(duplicateStroke.map(problem => problem.message).join('; '), 'use the key Mod+J')

    const pageKey = shortcutsBuiltin.writeProblems({ bindings: [binding('page', 'Mod+K')] })
    assert.include(pageKey.map(problem => problem.message).join('; '), 'page default key')

    const browserKey = shortcutsBuiltin.writeProblems({ bindings: [binding('browser', 'Mod+W')] })
    assert.include(browserKey.map(problem => problem.message).join('; '), 'kept by the page or the browser')

    assert.deepStrictEqual(shortcutsBuiltin.writeProblems({ bindings: [binding('fine', 'Mod+J')] }), [])
  })
})
