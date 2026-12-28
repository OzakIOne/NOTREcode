import type { ThingMark } from './draft-names.ts'

/** The editor survives a setting change. Its questions belong to the draft, not the drawer mount. */
export class DraftQuestions {
  private static readonly editors = new WeakMap<HTMLElement, { thread: string; questions: DraftQuestions }>()
  readonly asked = new Set<string>()
  readonly dismissed = new Set<string>()

  static forEditor(editor: HTMLElement, thread: string) {
    const held = this.editors.get(editor)
    if (held?.thread === thread) return held.questions
    const questions = new DraftQuestions()
    this.editors.set(editor, { thread, questions })
    return questions
  }
  static reset(editor: HTMLElement) {
    const held = this.editors.get(editor)
    held?.questions.asked.clear()
    held?.questions.dismissed.clear()
  }
  /** A bound thread always takes precedence over a previously selected folder. */
  static fileInput(thread: string, project = '') {
    if (thread) return { thread, limit: 20000 }
    return project ? { project, limit: 20000 } : null
  }
  static canPress(composing: boolean, current: string, original: string) {
    return !composing && current === original
  }
  static key(mark: ThingMark, text: string) {
    return mark.kind + ':' + text.slice(mark.start, mark.end).toLowerCase()
  }
}
