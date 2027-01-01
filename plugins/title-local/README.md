# @notrecode/title-local

Local titles: a small T5 model run on this machine names threads, with no account and no cost per title. It replaces the title source of [`thread-titles`](../thread-titles/README.md) (`threads.suggestTitle`, overriding `thread-titles/model`), so automatic titles after the first answer use it.

A built-in, **off by default**: it needs a model folder and `onnxruntime-node`, which notrecode does not install. Turn it on with `notre plugins enable title-local` once both are there.

## Setup

1. Export the model with the notre-title export: the folder holds `encoder_model.onnx`, `decoder_model_merged.onnx`, `spiece.model` and `config.json`. Nothing is downloaded.
2. Install `onnxruntime-node` where the server can import it.
3. `notre config set plugins.builtin.title-local.config.folder <folder>`, or Settings › Plugins › Local titles › Model folder.
4. `notre plugins enable title-local`.

## Settings

| Setting   | Default | Notes                                               |
| --------- | ------- | --------------------------------------------------- |
| `folder`  | none    | The model folder. Without it no title is suggested. |
| `threads` | 4       | Processor threads one title may use (1–16).         |

## How a title is made

1. The first message a person wrote in the thread (the text the model was trained on) is cut to its head and tail and tokenized with the model's SentencePiece pieces.
2. A four-beam search over the ONNX encoder and merged decoder returns the candidate titles.
3. The picker keeps the first candidate that repeats no word, reads as the message's language and fits the limit, repairing a word the model broke from the message; when none passes it cuts the first.
4. The answer is `{ title, suggestedBy: 'title-local/model', model: null, costMicros: 0 }`. Titles run one at a time.

The tokenizer, the beam search and the picker are TypeScript ports of the notre-title Python code, checked against fixtures it wrote (`test/fixtures/`).

## Failures

- No folder: `ThreadTitleUnavailable` names the setting to fill, and nothing is loaded.
- A folder or runtime that cannot be loaded: `ThreadTitleUnavailable` with what failed and the fix. The load is tried again on the next title, so installing the runtime needs no restart.

## Known gaps

- Generate title still asks for a title model when none is chosen, even with Local titles on.
- The unit tests run a fake session; the real `onnxruntime-node` run is periodic check TTM1 in plans/17.
