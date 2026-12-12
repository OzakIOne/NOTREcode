/**
 * What re-parsing the visible messages' Markdown costs per render: `markdownNodes` calls `parseBlocks` on every message
 * the timeline draws, each time the view runs, with no memo on the source text.
 *
 *   node bench/recompute/markdown-parse.ts [messages=80] [renders=50]
 *
 * 80 is the timeline's window (`bench/web-open`). Each message is ~2 KB of answer-shaped Markdown (paragraphs, a list,
 * a fenced block, a table). JSON line, no timing assertion.
 */
import { parseBlocks } from '../../packages/runtime-contracts/src/markdown.ts'

const messages = Number(process.argv[2] ?? 80)
const renders = Number(process.argv[3] ?? 50)

const answer = (index: number) =>
  [
    `## Step ${index}`,
    'The change keeps the **public** API and moves `readLayers` behind the cache; see the notes below.',
    '- first point with `code`\n- second point\n- third point with **strong** text',
    '```ts\nconst cached = yield* Ref.get(cache)\nif (cached !== undefined) return cached\n```',
    '| span | calls | ms |\n| --- | --- | --- |\n| config get | 41 | 336 |\n| profiles list | 43 | 347 |',
    'Lorem ipsum dolor sit amet, consectetur adipiscing elit. '.repeat(12),
  ].join('\n\n')

const sources = Array.from({ length: messages }, (_, index) => answer(index))
const samples: Array<number> = []
for (let render = 0; render < renders; render++) {
  const start = performance.now()
  for (const source of sources) parseBlocks(source)
  samples.push(performance.now() - start)
}
samples.sort((left, right) => left - right)
console.log(
  JSON.stringify({
    messages,
    bytes: sources.reduce((total, source) => total + source.length, 0),
    medianMsPerRender: Math.round((samples[Math.floor(samples.length / 2)] ?? 0) * 1000) / 1000,
  }),
)
