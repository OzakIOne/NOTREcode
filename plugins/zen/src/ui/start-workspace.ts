import { Command, Component, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { IslandEvents, type IslandModule, IslandParams } from '@notrecode/web-plugin'
import { KernelClient } from '@notrecode/web-plugin/client'
import { iconMasks } from '@notrecode/web-plugin/icons'
import { Effect, Option, Schema } from 'effect'
import { zenStyles } from './zen-styles.ts'

const WorkspaceMode = Schema.Literals(['checkout', 'workspace'])
type WorkspaceMode = typeof WorkspaceMode.Type

const VcsLogRevision = Schema.Struct({
  bookmarks: Schema.Array(Schema.Struct({ name: Schema.String })),
})

const VcsLogAnswer = Schema.Struct({ revisions: Schema.Array(VcsLogRevision) })
const decodeVcsLog = Schema.decodeUnknownOption(VcsLogAnswer)

const StartWorkspaceModel = Schema.Struct({
  project: Schema.String,
  workspaceMode: WorkspaceMode,
  selectedBranch: Schema.String,
  branches: Schema.Array(Schema.String),
  branchPickerOpen: Schema.Boolean,
})
type StartWorkspaceModel = typeof StartWorkspaceModel.Type

const StartWorkspaceMessage = UiSchema.TaggedEnum({
  Loaded: { project: Schema.String, branches: Schema.Array(Schema.String) },
  ToggledMode: {},
  ToggledBranchPicker: { open: Schema.Boolean },
  PickedBranch: { branch: Schema.String },
})

class LoadWorkspace extends Command.Service<LoadWorkspace>()('zen-start-workspace/Load', {
  args: {},
  success: StartWorkspaceMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      const params = yield* Effect.serviceOption(IslandParams)
      const project = Option.getOrElse(
        Option.map(params, value => value.project ?? ''),
        () => '',
      )

      return () => {
        if (project === '' || project === '__none__') {
          return Effect.succeed(StartWorkspaceMessage.Loaded({ project, branches: [] }))
        }
        return client.invokeById('vcs.log', { root: project, limit: 30, recordedOnly: true }, { readOnly: true }).pipe(
          Effect.map(raw =>
            Option.match(decodeVcsLog(raw), {
              onNone: () => StartWorkspaceMessage.Loaded({ project, branches: [] }),
              onSome: answer => {
                const branches = new Set<string>(['main'])
                for (const revision of answer.revisions) {
                  for (const bookmark of revision.bookmarks) branches.add(bookmark.name)
                }
                return StartWorkspaceMessage.Loaded({ project, branches: [...branches] })
              },
            }),
          ),
          Effect.orElseSucceed(() => StartWorkspaceMessage.Loaded({ project, branches: [] })),
        )
      }
    }),
  )
}

const StartWorkspaceDef = Html.component({
  name: 'StartWorkspace',
  model: StartWorkspaceModel,
  message: StartWorkspaceMessage,
  events: IslandEvents,
})

const StartWorkspaceNoDeps = StartWorkspaceDef.make({
  init: $ =>
    $.set({
      project: '',
      workspaceMode: 'checkout',
      selectedBranch: '',
      branches: [],
      branchPickerOpen: false,
    }).run(LoadWorkspace.make()),
  update: {
    Loaded: ($, { project, branches }) => $.evolve({ project, branches }),
    ToggledMode: $ => {
      const mode: WorkspaceMode = $.model.workspaceMode === 'checkout' ? 'workspace' : 'checkout'
      return $.evolve({ workspaceMode: mode }).emit(IslandEvents.Answered({ value: { _zen: 'workspace', mode, branch: $.model.selectedBranch } }))
    },
    ToggledBranchPicker: ($, { open }) => $.evolve({ branchPickerOpen: open }),
    PickedBranch: ($, { branch }) =>
      $.evolve({ selectedBranch: branch, branchPickerOpen: false }).emit(
        IslandEvents.Answered({ value: { _zen: 'workspace', mode: $.model.workspaceMode, branch } }),
      ),
  },
  view: (h, model: StartWorkspaceModel) => {
    const branchChip = (label: string, value: string) =>
      h.button
        .key(value === '' ? 'default' : value)
        .attr('type', 'button')
        .attr('data-zen-branch-chip', value === '' ? 'default' : value)
        .attr('aria-pressed', model.selectedBranch === value ? 'true' : 'false')
        .class(zenStyles.chip)
        .on('click', StartWorkspaceMessage.PickedBranch({ branch: value }))
        .children(label)
    const emptyHint =
      model.project === '' || model.project === '__none__' ? 'Pick a project repository to list branches.' : 'No branches found for this folder.'
    return h.div.class(zenStyles.optionsRow).children(
      h.button
        .attr('type', 'button')
        .attr('id', 'zen-workspace-toggle')
        .attr('aria-label', 'Workspace mode')
        .attr('aria-pressed', model.workspaceMode === 'workspace' ? 'true' : 'false')
        .class(zenStyles.ghostControl)
        .on('click', StartWorkspaceMessage.ToggledMode())
        .children(
          h.span.attr('aria-hidden', 'true').class(model.workspaceMode === 'checkout' ? iconMasks.folder : iconMasks.plus),
          model.workspaceMode === 'checkout' ? 'Current checkout' : 'New workspace',
        ),
      h.button
        .attr('type', 'button')
        .attr('id', 'zen-branch-btn')
        .attr('aria-label', 'Choose branch')
        .attr('aria-pressed', model.branchPickerOpen ? 'true' : 'false')
        .class(zenStyles.ghostControl)
        .on('click', StartWorkspaceMessage.ToggledBranchPicker({ open: !model.branchPickerOpen }))
        .children(h.span.attr('aria-hidden', 'true').class(iconMasks.branch), model.selectedBranch === '' ? 'Choose branch' : model.selectedBranch),
      model.branchPickerOpen &&
        (model.branches.length === 0
          ? h.p.class(zenStyles.inlineHint).children(emptyHint)
          : h.div
              .class(zenStyles.inlineChipRow)
              .attr('role', 'group')
              .attr('aria-label', 'Branches')
              .children(branchChip('Default', ''), ...model.branches.map(branch => branchChip(branch, branch)))),
    )
  },
})

const component = StartWorkspaceNoDeps.pipe(Component.provide([LoadWorkspace.layer], { local: true }))

export default { component, events: IslandEvents } satisfies IslandModule
