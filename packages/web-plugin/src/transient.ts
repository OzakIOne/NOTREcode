import type { Schema } from 'effect'

/** The annotation `transient` sets; the layout reads it when a new build of a view replaces a drawn instance. */
export const transientAnnotation = 'maocode/transient'

/**
 * A Model field that does not outlive its instance: when `mao serve --hot` swaps in a new build of the view, the new
 * instance keeps the rest of the Model and takes this field from its own init (a busy flag whose Command the swap
 * interrupted). A `Schema.Redacted` field is never carried either, marked or not.
 */
export const transient = <S extends Schema.Top>(schema: S): S['Rebuild'] => schema.annotate({ [transientAnnotation]: true })
