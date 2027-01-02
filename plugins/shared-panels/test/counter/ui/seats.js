const seats = document.getElementById('seats')
const kept = document.getElementById('kept')
const buttons = [...document.querySelectorAll('button')]
let count = 0

// The buttons answer only once the frame has its values: a press before them would save nothing.
notre.state.on(values => {
  count = typeof values.count === 'number' ? values.count : 0
  seats.textContent = String(count)
  seats.setAttribute('aria-busy', 'false')
  for (const button of buttons) button.disabled = false
  kept.textContent = 'Kept in this thread’s panel: everybody who opens it sees ' + String(count) + '.'
})

document.getElementById('more').addEventListener('click', () => notre.state.set('count', count + 1))
document.getElementById('less').addEventListener('click', () => notre.state.set('count', Math.max(0, count - 1)))
