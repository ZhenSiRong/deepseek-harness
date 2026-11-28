/**
 * Client view of the `revision` Session projection.
 *
 * The Host plugin `@deepseek-ai/dsh-session-revision` owns the durable event and
 * the wire view; this declaration only names the cropped view the Chat rows read,
 * so a Client compilation face never imports a Host package.
 *
 * @module @deepseek-ai/dsh-client-ui-chat/contract/revision-view
 */

/** Replacement text of one revised message, and the text it replaced. */
export interface RevisionViewEntry {
  /** Text the model reads after the revision. */
  readonly text: string
  /** Text the revision replaced. */
  readonly original: string
}

declare module '@deepseek-ai/dsh-session-projection/types' {
  interface SessionProjectionMap {
    /** Human-authored revisions keyed by target event sequence. */
    revision: { readonly [seq: string]: RevisionViewEntry }
  }
}
