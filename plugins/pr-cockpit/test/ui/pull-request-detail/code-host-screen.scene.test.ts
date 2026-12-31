import '../../support/no-network.ts'
import { HtmlCommand } from '@effect/ui/html'
import { HtmlLocator, HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { describe, expect, it } from '@effect/vitest'
import { IslandEvents } from '@notrecode/web-plugin'
import { DateTime, Effect, Schema } from 'effect'
import type { PullRequestFilesOutput } from '../../../src/contracts/pull-request-files-contract.ts'
import { pullRequestTargetOf } from '../../../src/domain/pull-request-target.ts'
import {
  FIXTURE_HEAD_SHA,
  makePullRequestActivity,
  makePullRequestDetail,
  makePullRequestFile,
  makeRepositoryRef,
} from '../../support/pull-request-fixtures.ts'
import { GITHUB_CAPABILITIES, makeFoundDetailPage, settleActivityRead, settleDetailReads } from '../../support/ui/pull-request-detail-pages.ts'
import { PAGE_RECEIVED_AT } from '../../support/ui/pull-request-list-pages.ts'
import {
  HighlightPullRequestFiles,
  PullRequestDetailPanel,
  ReadPullRequestFiles,
  ReadPullRequestPanelParams,
} from '../../../src/ui/pull-request-detail/pull-request-detail-panel.ts'
import {
  gotLoadedDiffMessage,
  gotTitleEditMessage,
  gotViewedFilesMessage,
  PullRequestDetailPanelMessage,
} from '../../../src/ui/pull-request-detail/pull-request-detail-panel-message.ts'
import { writePullRequestPanelParams } from '../../../src/ui/pull-request-detail/pull-request-panel-params.ts'
import { LoadedDiffMessage, LoadedDiffRequestFields } from '../../../src/ui/pull-request-detail/loaded-diff-message.ts'
import { ReadPullRequestFileDiff } from '../../../src/ui/pull-request-detail/loaded-diff-commands.ts'
import { EditPullRequestTitle } from '../../../src/ui/pull-request-detail/pull-request-title-edit-commands.ts'
import { TitleEditMessage, TitleSaveRequest } from '../../../src/ui/pull-request-detail/pull-request-title-edit.ts'
import { FocusTitleInputIfFree } from '../../../src/ui/pull-request-detail/focus-title-input.ts'
import { ReadPullRequestViewedFiles } from '../../../src/ui/pull-request-viewed-files/viewed-files-commands.ts'
import { ViewedFilesMessage } from '../../../src/ui/pull-request-viewed-files/viewed-files-message.ts'

const repository = makeRepositoryRef({ host: 'codeyard.example' })
const detail = makePullRequestDetail({
  repository,
  number: 7,
  title: 'Many files',
  headSha: FIXTURE_HEAD_SHA,
  headBranch: 'merge-queue',
  baseBranch: 'main',
  changeSize: { additions: 10, deletions: 2, changedFiles: 600 },
})
const target = pullRequestTargetOf(detail)
const files = Array.from({ length: 500 }, (_, index) => makePullRequestFile({ path: `src/f${index}.ts`, patch: null, additions: 1, deletions: 1 }))
const filesOutput: PullRequestFilesOutput = {
  _tag: 'Found',
  files: { files, headSha: FIXTURE_HEAD_SHA, truncated: true },
  fetchedAt: DateTime.makeUnsafe(PAGE_RECEIVED_AT),
}
const button = (name: string | RegExp) => HtmlLocator.role('button', { name })
const input = () => HtmlLocator.role('textbox', { name: 'Pull request title' })
const inFile = (path: string, locator: Locator.Locator) => Locator.inside(Locator.attr('data-diff-file', path), locator)

describe('Pull request panel with another code host', () => {
  it.effect('shows the host name and file limit on screen, and never says GitHub', () =>
    Effect.gen(function* () {
      const activity = makePullRequestActivity({ headSha: FIXTURE_HEAD_SHA })
      const s = yield* HtmlScene.make(PullRequestDetailPanel, {})

      s.resolve(ReadPullRequestPanelParams, PullRequestDetailPanelMessage.CompletedReadPullRequestPanelParams({ params: writePullRequestPanelParams(target) }))
      let current = settleDetailReads(s, {
        detail: makeFoundDetailPage(detail, PAGE_RECEIVED_AT, GITHUB_CAPABILITIES, { forgeName: 'Codeyard', fileListLimit: 500 }),
        activity,
      })
      current = settleActivityRead(current.click(button(/^Files changed/u)), activity)
      if (current.current.pending.some(entry => entry.command.name === 'pr-cockpit/ReadPullRequestViewedFiles')) {
        current = current.resolve(
          ReadPullRequestViewedFiles,
          gotViewedFilesMessage(
            ViewedFilesMessage.LoadedViewedFiles({
              pullRequest: target,
              readSeq: 1,
              afterWrite: 0,
              output: {
                _tag: 'Found',
                viewedFiles: { headSha: FIXTURE_HEAD_SHA, states: {}, truncated: false },
                fetchedAt: DateTime.makeUnsafe(PAGE_RECEIVED_AT),
              },
            }),
          ),
        )
      }
      current = current.resolve(ReadPullRequestFiles, PullRequestDetailPanelMessage.SucceededReadPullRequestFiles({ output: filesOutput }))
      if (current.current.pending.some(entry => entry.command.name === 'pr-cockpit/HighlightPullRequestFiles')) {
        current = current.resolve(HighlightPullRequestFiles, PullRequestDetailPanelMessage.CompletedHighlightPullRequestFiles({ tones: {} }))
      }
      current.expect(Locator.attr('data-pr-files-limit')).toHaveText('Codeyard lists at most 500 files, so the rest are not shown.')

      current = current.click(inFile('src/f0.ts', Locator.attr('data-load-diff')))
      if (current.current.pending.some(entry => entry.command.name === 'HtmlCommand.focus')) {
        current = current.resolve(HtmlCommand.Focus, { found: true })
      }
      const diffEntry = current.current.pending.find(entry => entry.command.name === 'pr-cockpit/ReadPullRequestFileDiff')
      if (diffEntry === undefined) {
        throw new Error('expected a pending file diff read')
      }
      const diffArgs = yield* Schema.decodeUnknownEffect(Schema.Struct(LoadedDiffRequestFields))(diffEntry.command.args)
      current = current.resolve(
        ReadPullRequestFileDiff.make(diffArgs),
        gotLoadedDiffMessage(LoadedDiffMessage.Unavailable({ diffKey: diffArgs.diffKey, path: diffArgs.path, reason: 'no-diff' })),
      )
      current.expect(inFile('src/f0.ts', Locator.attr('data-diff-load-error', 'src/f0.ts'))).toHaveText('Codeyard does not give the diff of this file.')

      const opened = current.click(button('Edit title')).resolve(HtmlCommand.Focus, { found: true })
      const saving = opened
        .type(input(), 'A new title')
        .click(button('Save'))
        .emitted(IslandEvents.TitleChanged({ title: '#7 A new title' }))
      const titleEntry = saving.current.pending.find(entry => entry.command.name === 'pr-cockpit/EditPullRequestTitle')
      if (titleEntry === undefined) {
        throw new Error('expected a pending title save')
      }
      const request = yield* Schema.decodeUnknownEffect(TitleSaveRequest)(titleEntry.command.args)
      const changed = saving
        .resolve(
          EditPullRequestTitle,
          gotTitleEditMessage(TitleEditMessage.SucceededSave({ request, output: { _tag: 'ChangedOnForge', current: 'The present title' } })),
        )
        .emitted(IslandEvents.TitleChanged({ title: '#7 Many files' }))
      changed
        .expect(Locator.attr('data-pr-title-edit-changed'))
        .toHaveText(/The title changed on Codeyard since this edit began\..*Codeyard’s present title: The present title/u)
      expect(Locator.textOf(changed.root)).not.toContain('GitHub')
      const focused = changed.resolve(FocusTitleInputIfFree, { found: true, focused: true })
      if (focused.current.pending.some(entry => entry.command.name === 'HtmlCommand.focus')) {
        focused.resolve(HtmlCommand.Focus, { found: true })
      }
    }),
  )
})
