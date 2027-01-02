# @notrecode/title-local

Local titles: a small T5 model run on this machine names threads, with no account and no cost per title. It replaces the title source of [`thread-titles`](../thread-titles/README.md) (`threads.suggestTitle`, overriding `thread-titles/model`), so automatic titles after the first answer use it.

A built-in, **off by default**: it needs a model folder and `onnxruntime-node`, which notrecode does not install. Enable it with `notre plugins enable title-local` once both are there.

## Setup

1. Put the title model in a subfolder named after it: `<folder>/large` or `<folder>/small`. Each holds what the notre-title export writes: `encoder.onnx`, `decoder.onnx`, `weights.bin`, `spiece.model` and `config.json`. The models are not offered for download yet, and nothing is downloaded.
2. Install `onnxruntime-node` where the server can import it.
3. `notre config set plugins.builtin.title-local.config.folder <folder>`, or Settings › Plugins › Local titles › Folder.
4. With only the small model there, `notre config set plugins.builtin.title-local.config.size small`.
5. `notre plugins enable title-local`.

## Settings

| Setting       | Default | Notes                                                                                           |
| ------------- | ------- | ----------------------------------------------------------------------------------------------- |
| `folder`      | none    | The folder with the subfolders `large` and `small`. Without it no title is suggested.           |
| `size`        | `large` | The title model: `large` or `small` (below).                                                    |
| `keepMinutes` | 5       | Minutes the model stays in memory after a title (0–1440). The next title after that reloads it. |
| `threads`     | 4       | Processor threads one title may use (1–16).                                                     |

## Large or small

| Model   | Size on disk | Memory while loaded | Time per title | Blind score on 175 invented messages |
| ------- | ------------ | ------------------- | -------------- | ------------------------------------ |
| `large` | 520 MB       | about 1.2 GB        | about 0.5 s    | 6.6 of 10, 6 % bad titles            |
| `small` | 178 MB       | about 0.5 GB        | about 0.2 s    | 6.2 of 10, 10 % bad titles           |

Both store their weights in 4 bits. Memory is the peak of a Node process running only the model, which it keeps until `keepMinutes` after the last title; the time is the median of 30 titles on an Apple M1 Pro with four threads. The score is the mean of blind rounds by one judge, which also marked the titles the last training step learned from; a second judge that marked none of them puts both models level with the larger files they replace. A title is bad at 3 or less.

## How a title is made

1. The first message a person wrote in the thread (the text the model was trained on) is cut to its head and tail and tokenized with the model's SentencePiece pieces.
2. The ONNX encoder reads the message once and hands the decoder its attention keys, which the four beams share; the four-beam search over the decoder returns the candidate titles.
3. The picker keeps the first candidate that repeats no word, reads as the message's language and fits the limit, repairing a word the model broke from the message; when none passes it cuts the first.
4. The answer is `{ title, suggestedBy: 'title-local/model', model: null, costMicros: 0 }`. Titles run one at a time.

The tokenizer, the beam search and the picker are TypeScript ports of the notre-title Python code, checked against fixtures it wrote (`test/fixtures/`).

## Failures

- No folder: `ThreadTitleUnavailable` names the setting to fill, and nothing is loaded.
- The chosen model is not in the folder: `ThreadTitleUnavailable` names the missing subfolder and the setting that uses the other model. The plugin never switches model on its own.
- A folder or runtime that cannot be loaded: `ThreadTitleUnavailable` with what failed and the fix. The load is tried again on the next title, so installing the runtime needs no restart.
- Each of these also shows in Health and tells the inbox once a day at most, since an automatic title fails with nobody watching. The entry closes when the model loads.

## Known gaps

- Generate title still asks for a title model when none is chosen, even with Local titles on.
- The unit tests run a fake session; the real `onnxruntime-node` run is periodic check TTM1 in plans/17 (last run 2027-01-02, both models: the reference's title for 60 of 60 invented messages).
