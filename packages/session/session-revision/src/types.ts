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

/** One human correction spliced into a message's reasoning text. */
export interface ReasoningInject {
  /** Character offset in the reasoning text at write time. */
  readonly at: number
  /** Correction text; the projection prefixes the attribution marker. */
  readonly text: string
}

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
     * Replace the text and optionally annotate the reasoning of one current message.
     *
     * The target keeps its role, identity, source, and surface position. Non-text
     * blocks (tool calls, images) are preserved. Each reasoning annotation splices
     * attributed human text into the reasoning at the offset recorded at write time.
     * @messageProjection
     */
    'revision/apply': {
      /** Current message-producing event whose text this revision replaces. */
      readonly targetSeq: RevisionTarget
      /** Replacement text blocks. */
      readonly content: RevisionContent
      /** Text present before this revision, retained for the transcript and one-step undo. */
      readonly replaced: RevisionContent
      /** Human corrections spliced into the reasoning, in write order. */
      readonly injects?: readonly ReasoningInject[]
    }
  }
}

declare module '@deepseek-ai/dsh-session-projection/types' {
  interface SessionProjectionMap {
    /** Human-authored revisions, keyed by target event sequence. */
    revision: { readonly [seq: string]: RevisionViewEntry }
  }
}
