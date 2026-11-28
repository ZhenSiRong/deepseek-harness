/**
 * Message projection that makes a revision's content the model-visible content
 * of its target node.
 * @module @deepseek-ai/dsh-session-revision/projection
 */

import type { Message } from '@deepseek-ai/dsh-llm'
import type { SessionSeq } from '@deepseek-ai/dsh-session/types'
import type { SessionMessageProjection, SessionMessageProjectionContext } from '@deepseek-ai/dsh-session/surface'

/** Base message of one message-producing event, before any projection. */
function baseMessage(context: SessionMessageProjectionContext, seq: SessionSeq): Message {
  const source = context.events[seq - context.baseSeq]
  if (source === undefined || source.seq !== seq) {
    throw new Error(`revision/apply: target seq ${seq} is outside the event window`)
  }
  if (source.type === 'user/message') return source.data
  if (source.type === 'assistant/message') return source.data.message
  throw new Error(`revision/apply: target seq ${seq} (${source.type}) holds no user or assistant message`)
}

/**
 * Apply revision content to its target message while keeping identity intact.
 *
 * A revision may rewrite its own earlier revision: the previously projected
 * message, not the base event, is then the content being replaced.
 */
export const revisionMessageProjection: SessionMessageProjection<'revision/apply'> = {
  type: 'revision/apply',
  project(event, context) {
    const target = event.data.targetSeq
    if (!context.nodes.includes(target)) {
      throw new Error(`revision/apply: target seq ${target} is not a current surface node`)
    }
    const current = context.messages.get(target) ?? baseMessage(context, target)
    if (current.role !== 'user' && current.role !== 'assistant') {
      throw new Error(`revision/apply: target seq ${target} holds a "${current.role}" message, which cannot be revised`)
    }
    return new Map([[target, { ...current, content: event.data.content }]])
  },
}

/**
 * Whether a revision may target one current message, and why not when it may not.
 * @param context - history preceding the decision.
 * @param target - candidate target sequence.
 * @returns the current message, or the rejection reason.
 */
export function revisionTarget(
  context: SessionMessageProjectionContext,
  target: SessionSeq,
): { readonly message: Message } | { readonly rejection: string } {
  if (!context.nodes.includes(target)) {
    return { rejection: `revision: seq ${target} is no longer on the model-visible surface` }
  }
  const message = context.messages.get(target) ?? baseMessage(context, target)
  if (message.role !== 'user' && message.role !== 'assistant') {
    return { rejection: `revision: seq ${target} holds a "${message.role}" message` }
  }
  return { message }
}
