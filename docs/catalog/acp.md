---
readme: plugins/acp/README.md
---

`notre acp` serves NOTREcode to an editor over the Agent Client Protocol: the editor opens threads of this project, sends prompts and shows each tool call that needs your answer. On by default.

## Use cases

1. **Work from your editor**: name `notre acp` as an agent server in Zed or another editor that speaks the protocol; each session is an ordinary thread of the project.
2. **Answer a tool call where you type**: a call that waits for approval appears as the editor’s own permission request, and anything but an approval rejects it.
3. **Go on with an earlier thread**: the editor lists this project’s threads and loads one with its stored messages.

## Key settings

1. The bridge has no settings of its own: `NOTRECODE_PROJECT` names the project it serves, otherwise it is the folder the command starts in.
