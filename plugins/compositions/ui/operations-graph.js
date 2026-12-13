// The Operations frame's Graph view of one plan, loaded the first time someone picks Graph (`operations.js`). Shaped
// after the GitHub Actions run graph (stages as columns, a job per card, skipped jobs kept with their reason) and Chrome
// DevTools' Styles pane (the winning rule in full, the overridden ones struck through with why), the two references
// both agents of plugins/compositions/README.md named. A classic script, as `operations-view.js` is.
;(() => {
  /** The phases in the order a call runs them; the role is the column's tooltip. */
  const phases = [
    { phase: 'admit', role: 'Guards: any of them may refuse the call' },
    { phase: 'prepare', role: 'Rewrite the input, in order' },
    { phase: 'around', role: 'Wrap the implementation, outermost first' },
    { phase: 'impl', role: 'One implementation runs: the winner' },
    { phase: 'finalize', role: 'Rewrite the result, in order' },
    { phase: 'observe', role: 'Watch the call; change nothing' },
  ]
  const unordered = 'unordered: '
  /** Matches `@container (max-width: 519px)` in operations.html. */
  const stackBelow = 520
  const pluginOf = contribution => {
    const cut = contribution.indexOf('/')
    return cut < 0 ? contribution : contribution.slice(0, cut)
  }
  const nameOf = contribution => contribution.slice(contribution.indexOf('/') + 1)
  const node = (contribution, plugin, fields) => ({ contribution, plugin, name: nameOf(contribution), index: null, reason: '', state: 'runs', ...fields })

  /**
   * The plan as lanes: one per phase with contributions, in call order (a phase this build does not know goes after
   * them), then `skipped`. A guard lane is a set: its shared "unordered: …" placement becomes the lane's note and its
   * nodes carry no number. The implementation lane holds the winner, then the shadowed ones with why they lost.
   */
  const lanes = plan => {
    const byPhase = new Map(phases.map(each => [each.phase, []]))
    for (const step of plan.steps) {
      const list = byPhase.get(step.phase) ?? []
      list.push(step)
      byPhase.set(step.phase, list)
    }
    const drawn = []
    for (const [phase, steps] of byPhase) {
      const role = phases.find(each => each.phase === phase)?.role ?? ''
      const shared = steps.flatMap(step => step.placedBy).find(reason => reason.startsWith(unordered))
      const ordered = shared === undefined
      const nodes = steps.map((step, position) => {
        const winner = phase === 'impl' && step.contribution === plan.impl.winner
        const reason = step.placedBy.filter(each => !each.startsWith(unordered) && !(winner && each === 'winner')).join(', ')
        return node(step.contribution, step.plugin, { index: ordered && !winner ? position + 1 : null, reason, state: winner ? 'wins' : 'runs' })
      })
      if (phase === 'impl')
        for (const lost of plan.impl.shadowed) nodes.push(node(lost.contribution, pluginOf(lost.contribution), { reason: lost.lostBecause, state: 'shadowed' }))
      if (nodes.length > 0) drawn.push({ phase, role, note: shared === undefined ? '' : shared.slice(unordered.length), nodes })
    }
    if (plan.skipped.length > 0)
      drawn.push({
        phase: 'skipped',
        role: 'Not in this call’s plan, with the reason',
        note: '',
        nodes: plan.skipped.map(skipped => node(skipped.contribution, pluginOf(skipped.contribution), { reason: skipped.why, state: 'skipped' })),
      })
    return drawn
  }

  const text = (tag, content, className) => {
    const element = document.createElement(tag)
    element.textContent = content
    if (className) element.className = className
    return element
  }
  const stateWords = { wins: 'wins', shadowed: 'shadowed', skipped: 'skipped' }

  const card = (each, open) => {
    const button = document.createElement('button')
    button.type = 'button'
    button.className = 'node'
    button.dataset.state = each.state
    button.dataset.plugin = each.plugin
    button.tabIndex = -1
    button.title = [each.contribution, each.reason, `Open ${each.plugin}`].filter(Boolean).join('\n')
    const head = document.createElement('span')
    head.className = 'node-head'
    if (each.index !== null) head.append(text('span', String(each.index), 'node-index'))
    head.append(text('span', each.name, 'node-name'))
    if (stateWords[each.state] !== undefined) head.append(text('span', stateWords[each.state], 'node-tag'))
    button.append(head, text('span', each.plugin, 'node-plugin'))
    if (each.reason !== '') button.append(text('span', each.reason, 'node-reason'))
    button.addEventListener('click', () => open(each.plugin))
    return button
  }

  /** The card a key moves to: ←→ across lanes and ↑↓ within one, or ↑↓ through every card when the lanes stack. */
  const target = (graph, key) => {
    const columns = [...graph.querySelectorAll('.lane')].map(lane => [...lane.querySelectorAll('.node')].filter(each => each.getClientRects().length > 0))
    const all = columns.flat()
    const current = document.activeElement
    if (key === 'Home') return all[0]
    if (key === 'End') return all.at(-1)
    if (graph.dataset.flow === 'vertical') return { ArrowDown: all[all.indexOf(current) + 1], ArrowUp: all[all.indexOf(current) - 1] }[key]
    const at = columns.findIndex(column => column.includes(current))
    const row = columns[at]?.indexOf(current) ?? 0
    const beside = columns[at + ({ ArrowRight: 1, ArrowLeft: -1 }[key] ?? Number.NaN)]
    if (beside !== undefined) return beside[Math.min(row, beside.length - 1)]
    return { ArrowDown: columns[at]?.[row + 1], ArrowUp: columns[at]?.[row - 1] }[key]
  }

  /** One tab stop for the whole graph: the arrow keys move between its cards, Enter opens the card's plugin. */
  const roam = (graph, event) => {
    if (!['ArrowRight', 'ArrowLeft', 'ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return
    event.preventDefault()
    const next = target(graph, event.key)
    if (next === undefined || !(document.activeElement instanceof HTMLElement)) return
    document.activeElement.tabIndex = -1
    next.tabIndex = 0
    next.focus()
  }

  /** The graph of one plan: lanes left to right with a connector between them, stacked top to bottom when narrow. */
  const draw = (plan, options) => {
    const graph = document.createElement('div')
    graph.className = 'graph'
    graph.setAttribute('role', 'group')
    graph.setAttribute('aria-label', `Plan of ${plan.operationId}`)
    const list = document.createElement('ol')
    list.className = 'lanes'
    for (const lane of lanes(plan)) {
      const item = document.createElement('li')
      item.className = 'lane'
      item.dataset.phase = lane.phase
      const head = document.createElement('div')
      head.className = 'lane-head'
      head.title = lane.role
      head.append(text('span', lane.phase, 'lane-name'), text('span', String(lane.nodes.filter(each => each.state !== 'shadowed').length), 'count'))
      item.append(head)
      if (lane.note !== '') {
        // The rule itself (`Deny > Ask > Defer > Allow`) under the guards' header; the kernel's full sentence on hover.
        const note = text('p', lane.note.replace(/^verdicts combine as /u, ''), 'lane-note')
        note.title = lane.note
        item.append(note)
      }
      const nodes = document.createElement('ol')
      nodes.className = 'nodes'
      const shown = lane.nodes.filter(each => each.state !== 'shadowed')
      for (const each of shown) {
        const entry = document.createElement('li')
        entry.append(card(each, options.open))
        nodes.append(entry)
      }
      item.append(nodes)
      const shadowed = lane.nodes.filter(each => each.state === 'shadowed')
      if (shadowed.length > 0) {
        const more = document.createElement('details')
        more.className = 'shadowed'
        more.append(text('summary', `+${shadowed.length} shadowed`))
        const lost = document.createElement('ol')
        lost.className = 'nodes'
        for (const each of shadowed) {
          const entry = document.createElement('li')
          entry.append(card(each, options.open))
          lost.append(entry)
        }
        more.append(lost)
        item.append(more)
      }
      list.append(item)
    }
    graph.append(list)
    const first = graph.querySelector('.node')
    if (first !== null) first.tabIndex = 0
    graph.addEventListener('keydown', event => roam(graph, event))
    // The panel's width, not the window's, decides the flow (a narrow split on a desktop stacks too); the CSS container
    // query draws it, this tells the arrow keys.
    const measure = () => {
      graph.dataset.flow = graph.clientWidth < stackBelow ? 'vertical' : 'horizontal'
      // A plan wider than the panel scrolls sideways; its right edge fades until the last lane is in view.
      graph.dataset.more = String(graph.scrollLeft + graph.clientWidth < graph.scrollWidth - 1)
    }
    new ResizeObserver(measure).observe(graph)
    graph.addEventListener('scroll', measure, { passive: true })
    return graph
  }

  globalThis.operationsGraph = { lanes, draw }
})()
