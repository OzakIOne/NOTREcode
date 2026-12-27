---
readme: plugins/fabric/README.md
recordings: plugins/fabric/artifacts/fabric-look.txt, plugins/fabric/artifacts/fabric-files.txt, plugins/fabric/artifacts/fabric-copy.txt, plugins/fabric/artifacts/fabric-copy-no-licence.txt
---

Look at an app that speaks the Fabric protocol from its address alone: what it offers, its live version, its files and whether it states a licence. Then copy its source and shared data into a new folder, every source file checked against its checksum. It only reads: nothing it downloads is run, installed or loaded. Off by default: `notre plugins enable fabric`.

## Use cases

1. **See how an app is made**: `notre fabric look https://example.com/notes` says whether its source is offered; `notre fabric copy` puts a checked copy in your workspace for you or an agent to read.
2. **Compare versions**: `notre fabric files <address> --version 11` lists each file with its checksum, so two lists show what changed.
3. **Know what you may reuse**: an app without a stated licence says so before anything is copied.

## Key settings

1. `fabric.maxFiles`, `fabric.maxFileMegabytes`, `fabric.maxMegabytes`, `fabric.maxSeconds`: how much one copy may bring and how long it may take.
