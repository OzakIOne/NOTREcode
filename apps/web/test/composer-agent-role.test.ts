// @vitest-environment happy-dom
import { assert, describe, it } from '@effect/vitest'
import type { AgentInfo } from '@maocode/agent-loop/contracts'
import { type ShellModel, ShellMessage } from '../src/web/shell/shell-model.ts'
import { showThread, ThreadPanelPart } from '../src/web/shell/thread/thread-panel-part.ts'
import { ThreadViewMessage, ThreadViewPart } from '../src/web/shell/thread/thread-view-part.ts'
import { bootModel, shellUpdate } from './fixtures/shell-root.ts'

/**
 * Owner (d22#1099): "im fine with roles in the select that defaults to 'Agent' on the right of the '+' of the chat
 * composer … but these shouldnt be part of the model picker". The composer's agent select and the model picker are two
 * choices a thread keeps side by side: picking one never undoes the other, and the role is stored on the thread
 * (`agent-loop.defaultAgent` at thread scope) so a reload keeps it.
 */

const update = shellUpdate()

const agent = (fields: Partial<AgentInfo> & { readonly id: string }): AgentInfo => ({
  description: '',
  model: null,
  systemPrompt: '',
  tools: [],
  approvalMode: 'ask',
  maxSteps: null,
  isDefault: false,
  ...fields,
})

const catalog = ShellMessage.PickerCatalog({
  agents: [
    agent({ id: 'maocode', name: 'Agent', isDefault: true }),
    agent({ id: 'reviewer', name: 'Reviewer' }),
    agent({
      id: 'claude-code',
      name: 'Claude Code',
      external: true,
      modelChoices: [{ id: 'claude-code/opus', source: 'discovered', accounts: [], available: true }],
    }),
  ],
  models: [],
  accounts: [],
})

/** The shell with one tab on `threadId` (`''`: the New thread page), the picker's catalog read. */
const page = (threadId: string): ShellModel => {
  const shell = bootModel()
  const panel = showThread(ThreadPanelPart.init().model, { threadId, title: 'Fix the watcher', choice: undefined, runId: '' })
  return update.update({ ...shell, currentPanel: 'p1', threads: { p1: panel } }, catalog).model
}

const view = (model: ShellModel) => {
  const tab = model.threads.p1
  if (tab === undefined) throw new Error('the thread tab is gone')
  return tab.threadView
}

/** A Command's arguments as JSON (an `Interrupt` has none). */
const argsOf = (command: { readonly name: string } | undefined): string => (command !== undefined && 'args' in command ? JSON.stringify(command.args) : '')

const pickRole = (model: ShellModel, role: string) => update.update(model, ShellMessage.PickerAgent({ agent: role }))
const pickOpus = (model: ShellModel) =>
  update.update(model, ShellMessage.PickerRan({ key: 'choice:claude-code:claude-code/opus', effort: null, account: null }))

describe("the composer's agent select beside the model picker", () => {
  it('a model pick keeps the role, and a role pick keeps the model', () => {
    const routed = pickOpus(page('t1')).model
    const roled = pickRole(routed, 'reviewer').model
    assert.strictEqual(view(roled).role, 'reviewer')
    assert.strictEqual(view(roled).route?.model, 'claude-code/opus')
    const repicked = pickOpus(roled).model
    assert.strictEqual(view(repicked).role, 'reviewer')
    assert.strictEqual(view(repicked).route?.model, 'claude-code/opus')
  })

  it('an open thread stores its role, and picking the default profile clears it', () => {
    const picked = pickRole(page('t1'), 'reviewer')
    const kept = picked.commands.find(command => command.name === 'KeepThreadAgent')
    assert.strictEqual(argsOf(kept), JSON.stringify({ thread: 't1', agent: 'reviewer' }))
    assert.isUndefined(
      picked.commands.find(command => command.name === 'KeepPickerRoute'),
      'a role pick leaves the model route alone',
    )
    const back = pickRole(picked.model, 'maocode')
    assert.strictEqual(view(back.model).role, '')
    assert.strictEqual(argsOf(back.commands.find(command => command.name === 'KeepThreadAgent')), JSON.stringify({ thread: 't1', agent: '' }))
  })

  it('a new thread drafts its role, written on the thread its first message makes', () => {
    const picked = pickRole(page(''), 'reviewer').model
    assert.strictEqual(view(picked).drafted['agent-loop.defaultAgent'], 'reviewer')
    assert.isUndefined(view(pickRole(picked, 'maocode').model).drafted['agent-loop.defaultAgent'])
  })

  it('a send names the role and keeps the picked model route', () => {
    const ready = { ...view(pickRole(pickOpus(page('t1')).model, 'reviewer').model), draft: 'review this' }
    const sent = ThreadViewPart.update(ready, ThreadViewMessage.Submitted({}))
    const send = sent.commands.find(command => command.name === 'SendMessage')
    const args = argsOf(send)
    assert.include(args, '"agentId":"reviewer"')
    assert.include(args, '"model":"claude-code/opus"')
  })

  it("a reload takes the thread's stored role from agents.ofThread, never a CLI runtime's id", () => {
    const opened = view(page('t1'))
    const context = ThreadViewPart.update(
      opened,
      ThreadViewMessage.ReceivedContext({ me: 'u', agentId: 'maocode', model: '', agents: {}, profiles: ['maocode', 'reviewer'] }),
    ).model
    const stored = ThreadViewPart.update(context, ThreadViewMessage.ReceivedThreadAgent({ thread: 't1', id: 'reviewer', name: 'Reviewer' })).model
    assert.strictEqual(ThreadViewPart.roleOf(stored), 'reviewer')
    const cli = ThreadViewPart.update(context, ThreadViewMessage.ReceivedThreadAgent({ thread: 't1', id: 'claude-code', name: '' })).model
    assert.strictEqual(ThreadViewPart.roleOf(cli), '')
  })
})
