import { secretReferenceFormat } from '@maocode/runtime-contracts/secret-reference'
import { settingKindKey } from '@maocode/runtime-contracts/settings'
import { Schema } from 'effect'

/** `secret:ALIAS`, resolved server-side through the runtime's Secrets (`NOTRECODE_SECRET_<ALIAS>` by default). */
const SecretRef = Schema.String.check(
  Schema.isPattern(/^secret:[A-Za-z0-9_]+$/, { message: 'the API token is a secret reference such as secret:HCLOUD_TOKEN, never the token itself' }),
).annotate({ format: secretReferenceFormat, [settingKindKey]: 'secret' })

export const HetznerComputeOptions = Schema.Struct({
  /** The Hetzner Cloud API token as a reference. Default `secret:HCLOUD_TOKEN`. */
  token: Schema.optionalKey(SecretRef),
  /** API base. Default `https://api.hetzner.cloud/v1`; tests point it at a local stub. */
  apiUrl: Schema.optionalKey(Schema.String),
  /** Server type. Default `cx23` (2 vCPU, 4 GB, the cheapest x86 type in November 2026). */
  serverType: Schema.optionalKey(Schema.NonEmptyString),
  /** Location when the spec names no `region`. Default `fsn1`. */
  location: Schema.optionalKey(Schema.NonEmptyString),
  /** Image when the spec names none. Default `ubuntu-24.04`. */
  image: Schema.optionalKey(Schema.NonEmptyString),
  /** SSH key names or ids in the Hetzner project, added to the server for debugging. Default none (no root login). */
  sshKeys: Schema.optionalKey(Schema.Array(Schema.String)),
  /**
   * The coordinator URL the server dials, when the enrollment URL is not reachable from the internet (a loopback or
   * LAN coordinator behind a tunnel). `{url}` in it becomes the enrollment URL. Default: the enrollment URL.
   */
  coordinatorUrl: Schema.optionalKey(Schema.String),
  /** Shell lines run as root by cloud-init before the worker starts. Default: install Node 24 from nodejs.org. */
  installCommand: Schema.optionalKey(Schema.String),
  /**
   * The worker command, as shell words; `{url}` becomes the coordinator URL. Default `["mao", "worker", "join", "{url}"]`;
   * the adapter appends `--id`, `--home`, `--slots`, `--tools`, `--labels`.
   */
  workerCommand: Schema.optionalKey(Schema.NonEmptyArray(Schema.String)),
  /** Tools the worker advertises. Default `node`. */
  tools: Schema.optionalKey(Schema.Array(Schema.String)),
  /**
   * Micro-dollars per hour a server costs, recorded with usage.record for budgets. Default 11000 (cx23 lists at
   * €0.0096/h excl. VAT in November 2026, rounded up). Set it when you change serverType.
   */
  costMicrosPerHour: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
  /** Status poll interval while the server boots. Default 2000. */
  pollIntervalMs: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 60_000 }))),
  /** How long a server may take to reach `running`. Default 180000. */
  bootTimeoutMs: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 3_600_000 }))),
})
export type HetznerComputeOptions = typeof HetznerComputeOptions.Type
