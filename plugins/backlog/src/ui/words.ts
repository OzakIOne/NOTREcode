import { TextKit } from '@notrecode/runtime-contracts/text'
import type { Record } from 'effect'
import type { Priority } from '../contracts.ts'

/** How the backlog's views spell a priority, a day and a time: the board, the item sheet and its history share it. */

const priorities = { none: 'No priority', urgent: 'Urgent', high: 'High', medium: 'Medium', low: 'Low' } satisfies Record.ReadonlyRecord<Priority, string>

const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const

/** `2026-12-24` as Linear prints a due day: `Dec 24`. */
const day = (text: string) => `${months[Number(text.slice(5, 7)) - 1] ?? ''} ${Number(text.slice(8, 10))}`

/** A moment as the list's date column prints it: `Dec 2`. */
const date = (at: number) => {
  const when = new Date(at)
  return `${months[when.getMonth()]} ${when.getDate()}`
}

const clock = (at: number) => TextKit.time({ at })

/** The day a moment falls on, as a history heads it: `Today`, `Yesterday`, `Dec 25`, and the year once it is another one. */
const dayOf = (at: number, now: number) => {
  const when = new Date(at)
  const today = new Date(now)
  if (when.toDateString() === today.toDateString()) return 'Today'
  const before = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1)
  if (when.toDateString() === before.toDateString()) return 'Yesterday'
  return when.getFullYear() === today.getFullYear() ? date(at) : `${date(at)}, ${String(when.getFullYear())}`
}

export class BoardWords {
  static readonly priorities = priorities
  static readonly day = day
  static readonly date = date
  static readonly clock = clock
  static readonly dayOf = dayOf
}
