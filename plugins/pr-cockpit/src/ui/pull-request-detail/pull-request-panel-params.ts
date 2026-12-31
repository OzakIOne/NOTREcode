import { Schema } from 'effect'
import type { Option } from 'effect'
import { PullRequestTarget, pullRequestTargetKey } from '../../domain/pull-request-target.ts'

interface PullRequestPanelParams {
  readonly [key: string]: string
}

const HARMLESS_REMARK_TOKEN = /^[A-Za-z0-9_-]{1,100}$/u

// oxlint-disable-next-line antislop/no-export-bag -- the panel address seam: the three pull request panels read and write their typed params and remark through these three helpers, as the scene and story tests do
export const writePullRequestPanelParams = (target: PullRequestTarget, remark: string | null = null): PullRequestPanelParams => ({
  pullRequest: pullRequestTargetKey(target),
  host: target.host,
  repository: target.repository,
  number: String(target.number),
  ...(remark === null ? null : { remark }),
})

const PullRequestPanelParamsText = Schema.Struct({
  host: Schema.String,
  repository: Schema.String,
  number: Schema.FiniteFromString,
}).pipe(Schema.decodeTo(PullRequestTarget))

const decodePanelParams = Schema.decodeUnknownOption(PullRequestPanelParamsText)

export const readPullRequestPanelParams = (params: Readonly<Record<string, string>>): Option.Option<PullRequestTarget> => decodePanelParams(params)

export const readPullRequestPanelRemark = (params: Readonly<Record<string, string>>): string | null => {
  const value = params['remark']
  return value === undefined || !HARMLESS_REMARK_TOKEN.test(value) ? null : value
}
