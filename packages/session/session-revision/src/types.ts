/**
 * Durable event and projection declarations for human-authored message revisions.
 * @module @deepseek-ai/dsh-session-revision/types
 */

import type { Message } from '@deepseek-ai/dsh-llm'
import type { SessionSeq } from '@deepseek-ai/dsh-session/types'

/** Content blocks one revision installs on its target message. */
export type RevisionContent = Message['content']

/** Sequence of the message-producing event a revision targets. */
export type RevisionTarget = SessionSeq

/** One revision as the transcript needs it: replacement text and the text it replaced. */
export interface RevisionViewEntry {
  /** Text the model reads after the revision. */
  readonly text: string
  /** Text the revision replaced. */
  readonly original: string
}

/** Transcript view of every revision in one Session, keyed by target event sequence. */
export type RevisionView = Readonly<Record<string, RevisionViewEntry>>

declare module '@deepseek-ai/dsh-session/types' {
  interface SessionEventMap {
    /**
     * Replace the content of one current message node with human-authored text.
     *
     * The target keeps its role, identity, source, and surface position; only the
     * content changes, so every request built after this event reads the revision.
     * `replaced` preserves the content the revision overwrote.
     * @messageProjection
     */
    'revision/apply': {
      /** Current message-producing event whose content this revision replaces. */
      readonly targetSeq: RevisionTarget
      /** Replacement content. */
      readonly content: RevisionContent
      /** Content present before this revision, retained for the transcript. */
      readonly replaced: RevisionContent
    }
  }
}

declare module '@deepseek-ai/dsh-session-projection/types' {
  interface SessionProjectionMap {
    /** Human-authored revisions, keyed by target event sequence. */
    revision: { readonly [seq: string]: RevisionViewEntry }
  }
}
