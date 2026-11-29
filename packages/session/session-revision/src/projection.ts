/**
 * Message projection applying a revision's text and reasoning corrections.
 * @module @deepseek-ai/dsh-session-revision/projection
 */

import type { Message } from '@deepseek-ai/dsh-llm'
import type { SessionSeq } from '@deepseek-ai/dsh-session/types'
import type { SessionMessageProjection, SessionMessageProjectionContext } from '@deepseek-ai/dsh-session/surface'
import type { ReasoningInject } from './types.ts'

/** Attribution marker prefixed to every human correction spliced into reasoning. */
export const INJECT_MARKER = '[人工更正 · 你]'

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

/** Content with its text blocks replaced, other blocks kept in place. */
function replaceTextBlocks(current: Message['content'], replacement: Message['content']): Message['content'] {
  const kept = current.filter(block => block.type !== 'text')
  return [...replacement, ...kept]
}

/** One text splicing, tolerant of an offset recorded against a longer text. */
function splice(text: string, inject: ReasoningInject): string {
  const at = Math.min(Math.max(inject.at, 0), text.length)
  return `${text.slice(0, at)}${INJECT_MARKER} ${inject.text} ${text.slice(at)}`
}

/**
 * Content with human corrections spliced into the first reasoning block.
 *
 * The transcript edits one reasoning text, so one block carries every correction;
 * splicing into every block would repeat the same sentence several times.
 */
function applyInjects(content: Message['content'], injects: readonly ReasoningInject[]): Message['content'] {
  if (injects.length === 0) return content
  const spliceAll = (text: string): string => injects.reduce(splice, text)
  const first = content.findIndex(block => block.type === 'reasoning')
  if (first === -1) return [{ type: 'reasoning', text: spliceAll('') }, ...content]
  return content.map((block, index) => index === first && block.type === 'reasoning'
    ? { ...block, text: spliceAll(block.text) }
    : block)
}

/**
 * Apply revision text and reasoning corrections to the target message.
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
    for (const inject of event.data.injects ?? []) {
      if (!Number.isSafeInteger(inject.at) || inject.at < 0) {
        throw new Error(`revision/apply: inject offset ${inject.at} must be a non-negative integer`)
      }
      if (inject.text.trim() === '') throw new Error('revision/apply: an injected correction must not be empty')
    }
    const content = applyInjects(
      replaceTextBlocks(current.content, event.data.content),
      event.data.injects ?? [],
    )
    return new Map([[target, { ...current, content }]])
  },
}
