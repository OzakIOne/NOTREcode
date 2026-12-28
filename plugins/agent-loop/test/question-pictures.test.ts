import { assert, describe, it } from '@effect/vitest'
import { QuestionPictures } from '../src/question-pictures.ts'

const picture = (bytes: string) => `<img src="data:image/png;base64,${bytes}" alt="">`

describe('the pictures of a question', () => {
  it('are met in the order the question shows them, each named by what it stands under', () => {
    const found = QuestionPictures.of({
      question: `Which one?\n\`\`\`html preview\n${picture('AAAA')}\n\`\`\``,
      preview: picture('BBBB'),
      options: [{ label: 'Close', preview: picture('CCCC') }, { label: 'As it is' }, { label: 'Airy', description: 'More room', preview: picture('DDDD') }],
    })
    assert.deepStrictEqual(
      found.map(({ name, base64 }) => [name, base64]),
      [
        ['The question', 'AAAA'],
        ['The question', 'BBBB'],
        ['Close', 'CCCC'],
        ['Airy', 'DDDD'],
      ],
    )
  })

  it('a page is only its pictures when nothing beside them can be read or pressed', () => {
    assert.isTrue(QuestionPictures.only(`<style>img{width:100%}</style><!-- close --><p>${picture('AAAA')}</p>`))
    assert.isFalse(QuestionPictures.only(`<p>Close</p>${picture('AAAA')}`), 'words beside it are read')
    assert.isFalse(QuestionPictures.only(`${picture('AAAA')}<button></button>`), 'a button is pressed')
    assert.isFalse(QuestionPictures.only('<p>No picture</p>'))
  })

  it('a small picture stands in the middle of its room; one among words stays where they put it', () => {
    assert.include(QuestionPictures.whole(picture('AAAA'), 200), 'body{text-align:center}')
    assert.notInclude(QuestionPictures.whole(`<p>Close</p>${picture('AAAA')}`, 200), 'text-align')
  })
})
