---
readme: plugins/title-local/README.md
---

Local titles: a small model on this machine names threads, with no account and no cost per title. It takes over the title source of Generated titles, so automatic titles after the first answer use it. Off by default: it needs a model folder and onnxruntime-node; `notre plugins enable title-local` turns it on.

## Use cases

1. **Titles with no account**: an installation with no API key or subscription still gets short titles for its threads.
2. **Titles that never leave the machine**: the first message is read by a model in this process, not sent to a provider.
3. **Titles at no cost**: each title costs processor time only, a fraction of a second on a laptop core.
