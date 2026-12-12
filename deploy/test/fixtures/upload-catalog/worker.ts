import type { DurableObjectState, R2Bucket } from '@cloudflare/workers-types'
import { Schema } from 'effect'
import { Base64 } from 'effect/encoding'
import { Artifact, artifactsGet, artifactsList, artifactsPut } from '../../../../plugins/artifacts/src/contracts.ts'
import { artifactsPlugin } from '../../../../plugins/artifacts/src/plugin.ts'
import type { UploadsOptions } from '../../../src/uploads.ts'
import { makeWorkerApp, workerExposedOperations } from '../../../src/worker-app.ts'

/**
 * The hosted composition `deploy/test/upload-catalog.system.test.ts` drives in local workerd: the production
 * `makeWorkerApp` upload routes on a real `R2Bucket` binding, and the artifacts plugin over the Durable Object's own
 * SQLite, so a completed upload lands in a catalog `artifacts.get` reads back — before and after a restart.
 *
 * The recorder is the seam this proves: `makeUploadsHandler`'s `record` reads the object back from the bucket, refuses
 * one over its own bound instead of buffering it, and hands the bytes to the generation's `artifacts.put` operation over
 * the transport route this fixture exposes to one scoped service caller. Nothing here is in the production allowlist:
 * `workerExposedOperations` is extended in this file only, and `artifactsPlugin({ expose: false })` marks no MCP tool.
 */

/** The most one upload may carry here: over it, the route refuses the body before the recorder ever runs. */
const defaultUploadMaxBytes = 8192

/** The most `record` forwards to the catalog. An object bigger than this is refused, never read into memory. */
const defaultRecordMaxBytes = 4096

/** Look-alike credentials for the local signature: nothing here is anyone's real key, and no live R2 is involved. */
const credentials = { accessKeyId: 'AKIDUPLOADCATALOGTEST', secretAccessKey: 'upload-catalog-test-secret/not-real' }

export interface UploadCatalogEnv {
  readonly UPLOADS: R2Bucket
  readonly NOTRECODE_TOKEN?: string | undefined
  readonly NOTRECODE_PARTICIPANT?: string | undefined
  readonly NOTRECODE_UPLOAD_MAX_BYTES?: string | undefined
  readonly NOTRECODE_RECORD_MAX_BYTES?: string | undefined
}

/** The facts `complete` hands the recorder: the object's own, as `makeUploadsHandler` reads them off the bucket. */
type CompletedUpload = Parameters<NonNullable<UploadsOptions['record']>>[0]

/** What the recorder answers `complete` with: the catalog entry's identity. */
type RecordedArtifact = Awaited<ReturnType<NonNullable<UploadsOptions['record']>>>

/** `artifacts.put` answers its `Artifact` as JSON on the transport route; decoding it here is the contract check. */
const decodeArtifact = Schema.decodeUnknownSync(Schema.fromJsonString(Artifact))

/** `Number(value)` with a default, so a missing or empty binding keeps the fixture's own bound. */
const boundOf = (value: string | undefined, fallback: number) => {
  const parsed = Number(value ?? '')
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback
}

/**
 * One Durable Object: the upload routes and the catalog share this instance's SQLite database, which is what makes the
 * restart case meaningful, and its R2 bucket binding, which is where the bytes land.
 */
export class UploadCatalogObject {
  readonly #state: DurableObjectState
  readonly #env: UploadCatalogEnv
  #app: ReturnType<typeof makeWorkerApp> | undefined

  constructor(state: DurableObjectState, env: UploadCatalogEnv) {
    this.#state = state
    this.#env = env
  }

  fetch(request: Request): Promise<Response> {
    this.#app ??= this.#compose()
    return this.#app.handler(request)
  }

  #compose() {
    const participant = this.#env.NOTRECODE_PARTICIPANT ?? 'local-test'
    return makeWorkerApp({
      storage: this.#state.storage,
      token: this.#env.NOTRECODE_TOKEN ?? '',
      participantId: participant,
      // The catalog is a built-in plugin of this composition, private to it: no MCP tool, no timeline card.
      additionalPlugins: [artifactsPlugin({ store: 'sqlite', cards: false, expose: false })],
      // Reads are the test's only way in, so `artifacts.get` and `artifacts.list` join the fixture's own allowlist.
      expose: [...workerExposedOperations, artifactsPut.id, artifactsGet.id, artifactsList.id],
      uploads: {
        bucket: this.#env.UPLOADS,
        bucketName: 'maocode-upload-catalog-local',
        accessKeyId: credentials.accessKeyId,
        secretAccessKey: credentials.secretAccessKey,
        maxBytes: boundOf(this.#env.NOTRECODE_UPLOAD_MAX_BYTES, defaultUploadMaxBytes),
        record: upload => this.#record(upload),
      },
    })
  }

  /**
   * The recorder a deployment passes: read the completed object back, within a bound, and store those exact bytes
   * through `artifacts.put`. Keeping the bytes and the entry in one call is the point: the completion's `artifact:` URI
   * names something the catalog can answer, so `artifacts.get` finds it after a restart instead of finding a digest
   * somebody computed.
   */
  async #record(upload: CompletedUpload): Promise<RecordedArtifact> {
    const app = this.#app
    if (app === undefined) throw new Error('UploadCatalogObject: the recorder ran before the app was composed')
    const bound = boundOf(this.#env.NOTRECODE_RECORD_MAX_BYTES, defaultRecordMaxBytes)
    const object = await this.#env.UPLOADS.get(upload.key)
    if (object === null) throw new Error(`the bucket holds no bytes at ${upload.key}: a completion records an object that is there`)
    // The size is known before a byte is read, so an object over the bound costs no allocation.
    if (object.size > bound) throw new Error(`the stored object is ${object.size} bytes, over this fixture's ${bound}-byte catalog bound`)
    const bytes = new Uint8Array(await object.arrayBuffer())
    const response = await app.handler(
      new Request(`http://maocode.local/invoke/${artifactsPut.id}`, {
        method: 'POST',
        headers: { authorization: `Bearer ${this.#env.NOTRECODE_TOKEN ?? ''}`, 'content-type': 'application/json' },
        // Pinned: an uploaded file is an attachment, so it stays until someone removes it rather than expiring.
        body: JSON.stringify({ base64: Base64.encode(bytes), mediaType: upload.mediaType, name: upload.name ?? undefined, pinned: true }),
      }),
    )
    const answered = await response.text()
    if (response.status !== 200) throw new Error(`artifacts.put answered ${response.status}: ${answered}`)
    const artifact = decodeArtifact(answered)
    return { id: artifact.id, uri: artifact.uri, size: artifact.size, mediaType: artifact.mediaType, name: artifact.name }
  }
}

interface UploadCatalogBindings {
  /** One instance per installation, each with its own SQLite database, so a restart reopens what it wrote. */
  readonly CATALOG: { getByName(name: string): { fetch(request: Request): Promise<Response> } }
}

export default {
  fetch: (request: Request, env: UploadCatalogBindings): Promise<Response> =>
    env.CATALOG.getByName(request.headers.get('x-maocode-installation') ?? 'default').fetch(request),
}
