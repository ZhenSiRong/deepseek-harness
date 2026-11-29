/**
 * Human-authored revision of one existing conversation message.
 *
 * A revision is durable and model-visible: it keeps the target's identity, role,
 * and surface position while changing the text every later request reads, and it
 * may splice attributed human corrections into that message's reasoning. Nothing
 * is edited in place; the session log stays append-only.
 *
 * @module @deepseek-ai/dsh-session-revision
 */

import type { Context } from '@deepseek-ai/cordis'
import { z as zod } from 'zod'
import type {} from '@deepseek-ai/dsh-session-projection'
import type { ProjectionDefinition } from '@deepseek-ai/dsh-session-projection'
import type { Session } from '@deepseek-ai/dsh-session'
import { toolPairingBalancedAfter, toolPairingBalancedBefore } from '@deepseek-ai/dsh-compaction'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { CommandInvocation, CommandResult } from '@deepseek-ai/dsh-commands'
import { CommandDefinitionId } from '@deepseek-ai/dsh-commands/brand'
import { revisionMessageProjection } from './projection.ts'
import type { ReasoningInject, RevisionContent, RevisionTarget, RevisionView } from './types.ts'

export const name = 'session-revision'
export const inject = ['commands', 'sessions', 'sessionProjections']

/** Roles a revision may target. */
export type RevisionRole = 'user' | 'assistant'

const revisionEntrySchema = zod.object({
  text: zod.string(),
  original: zod.string(),
}).strict()

const revisionViewSchema = zod.record(zod.string(), revisionEntrySchema)

interface RevisionUnitState {
  readonly entries: RevisionView
}

const revisionUnitStateSchema = zod.object({
  entries: revisionViewSchema,
}).strict()

/** Projection forwarding revisions to the Web transcript. */
const revisionViewDefinition = {
  key: 'revision',
  stateVersion: 1,
  stateSchema: revisionUnitStateSchema,
  init: (): RevisionUnitState => ({ entries: {} }),
  apply: (state, event) => {
    if (event.type !== 'revision/apply') return state
    const { targetSeq, content, replaced } = event.data
    return {
      entries: {
        ...state.entries,
        [String(targetSeq)]: { text: plainText(content), original: plainText(replaced) },
      },
    }
  },
  wire: {
    viewSchema: revisionViewSchema,
    view: (state: RevisionUnitState): RevisionView => state.entries,
  },
} satisfies ProjectionDefinition<'revision', RevisionUnitState>

/** Plain concatenated text of one content block list. */
function plainText(content: RevisionContent): string {
  const parts: string[] = []
  for (const block of content) {
    if (block.type === 'text') parts.push(block.text)
  }
  return parts.join('\n')
}

/** Role of one message-producing event, or undefined when it holds no message. */
function roleOf(session: Session, seq: RevisionTarget): RevisionRole | undefined {
  const event = session.eventAt(seq)
  if (event?.type === 'user/message') return 'user'
  if (event?.type === 'assistant/message') return 'assistant'
  return undefined
}

/** Content one message reads right now: its latest revision, or its own event. */
function currentContent(session: Session, seq: RevisionTarget): RevisionContent {
  for (let cursor = session.seq - 1; cursor >= 0; cursor--) {
    const event = session.eventAt(cursor as RevisionTarget)
    if (event?.type !== 'revision/apply' || event.data.targetSeq !== seq) continue
    return event.data.content
  }
  const source = session.eventAt(seq)
  if (source?.type === 'user/message') return source.data.content
  if (source?.type === 'assistant/message') return source.data.message.content
  return []
}

/** Last message of any role still on the surface. */
function lastMessage(session: Session): RevisionTarget | undefined {
  for (const seq of [...session.surface.nodes].reverse()) {
    if (roleOf(session, seq) !== undefined) return seq
  }
  return undefined
}

/** Last message of one role still on the surface. */
function lastOfRole(session: Session, role: RevisionRole): RevisionTarget | undefined {
  for (const seq of [...session.surface.nodes].reverse()) {
    if (roleOf(session, seq) === role) return seq
  }
  return undefined
}

/**
 * Install one revision of an existing conversation message.
 * @param session - live Session whose log receives the revision.
 * @param target - sequence of the message-producing event to revise.
 * @param content - replacement text blocks; other blocks are preserved.
 * @param injects - human corrections to splice into the reasoning.
 * @returns the revised sequence, or the reason the revision is unusable.
 */
export function reviseMessage(
  session: Session,
  target: RevisionTarget,
  content: RevisionContent,
  injects: readonly ReasoningInject[] = [],
): { readonly revised: RevisionTarget } | { readonly rejection: string } {
  if (!session.surface.nodes.includes(target)) {
    return { rejection: `Seq ${target} is no longer on the model-visible surface` }
  }
  if (roleOf(session, target) === undefined) {
    return { rejection: `Seq ${target} is not a revisable conversation message` }
  }
  session.append('revision/apply', {
    targetSeq: target,
    content,
    replaced: currentContent(session, target),
    ...injects.length === 0 ? {} : { injects },
  })
  return { revised: target }
}

/**
 * Install one revision only when the target carries the expected role.
 * @param session - live Session whose log receives the revision.
 * @param role - role the target must carry.
 * @param target - explicit sequence, or 'last' for the latest message of that role.
 * @param content - replacement text blocks.
 * @param injects - human corrections to splice into the reasoning.
 * @returns the revised sequence, or the reason the revision is unusable.
 */
export function reviseAs(
  session: Session,
  role: RevisionRole,
  target: RevisionTarget | 'last',
  content: RevisionContent,
  injects: readonly ReasoningInject[] = [],
): { readonly revised: RevisionTarget } | { readonly rejection: string } {
  const resolved = target === 'last' ? lastOfRole(session, role) : target
  if (resolved === undefined) return { rejection: `No ${role} message is on the surface` }
  if (!session.surface.nodes.includes(resolved)) {
    return { rejection: `Seq ${resolved} is no longer on the model-visible surface` }
  }
  const actual = roleOf(session, resolved)
  if (actual === undefined) return { rejection: `Seq ${resolved} is not a revisable conversation message` }
  if (actual !== role) return { rejection: `Seq ${resolved} is a ${actual} message, not a ${role} message` }
  return reviseMessage(session, resolved, content, injects)
}

/**
 * Restore the content the latest revision replaced, one step at a time.
 * @param session - live Session whose log holds the revision.
 * @param target - sequence whose most recent revision should be undone.
 * @returns the restored sequence, or the reason there is nothing to undo.
 */
export function undoRevision(
  session: Session,
  target: RevisionTarget,
): { readonly restored: RevisionTarget } | { readonly rejection: string } {
  for (let seq = session.seq - 1; seq >= 0; seq--) {
    const event = session.eventAt(seq as RevisionTarget)
    if (event?.type !== 'revision/apply' || event.data.targetSeq !== target) continue
    session.append('revision/apply', {
      targetSeq: target,
      content: event.data.replaced,
      replaced: event.data.content,
    })
    return { restored: target }
  }
  return { rejection: `Message ${target} has no revision to undo` }
}

/**
 * Drop one contiguous range of the model-visible history.
 *
 * The range leaves the surface and a single placeholder message takes its place,
 * because a replacement must have a body. Both cut boundaries must be tool-pairing
 * balanced: a replacement that splits a call from its result is refused instead of
 * repaired, since repairing writes a tool outcome that never happened.
 * @param session - live Session whose log receives the replacement.
 * @param start - first surface sequence to drop.
 * @param end - last surface sequence to drop.
 * @returns the dropped range, or the reason it cannot be dropped.
 */
export function hideRange(
  session: Session,
  start: RevisionTarget,
  end: RevisionTarget,
): { readonly hidden: number } | { readonly rejection: string } {
  const nodes = session.surface.nodes
  const startIdx = nodes.indexOf(start)
  const endIdx = nodes.indexOf(end)
  if (startIdx === -1 || endIdx === -1) return { rejection: 'Both bounds must be on the model-visible surface' }
  if (startIdx > endIdx) return { rejection: 'The start bound must not follow the end bound' }
  if (!toolPairingBalancedBefore(session, start) || !toolPairingBalancedAfter(session, end)) {
    return { rejection: 'That range splits a tool call from its result; delete the whole step instead' }
  }
  const shadowedSeqs = nodes.slice(startIdx, endIdx + 1)
  session.append('user/message', createUserMessage({
    content: [{ type: 'text', text: '[earlier history removed by the user]' }],
    source: { kind: 'user' },
  }), {
    surfaceOp: { op: 'replace', startSeq: start, endSeq: end },
    sourceEventSeqs: [...shadowedSeqs],
  })
  return { hidden: shadowedSeqs.length }
}

/** Command words: an explicit sequence, or `last` for the latest message of that role. */
function parseTarget(word: string): { readonly target: RevisionTarget | 'last' } | { readonly rejection: string } {
  if (word === '' || word === 'last') return { target: 'last' }
  const target = Number(word)
  if (!Number.isSafeInteger(target) || target < 0) return { rejection: 'Use an event sequence or last' }
  return { target: target as RevisionTarget }
}

/** Register one `<role>` rewrite command whose target must carry that role. */
function registerRoleCommand(ctx: Context, role: RevisionRole, command: string): void {
  ctx.commands.register({
    definitionId: CommandDefinitionId(`@deepseek-ai/dsh-session-revision-${role}`),
    name: command,
    description: `Rewrite one ${role} message in the current conversation`,
    input: { hint: '<seq|last> <text>' },
    handler: (invocation: CommandInvocation): CommandResult => {
      const agent = invocation.agent
      if (agent.status !== 'idle') return { kind: 'error', text: 'Only an idle agent can revise history' }
      const input = invocation.rawInput.trim()
      const separator = input.indexOf(' ')
      if (separator === -1) return { kind: 'error', text: `Usage: /${command} <seq|last> <text>` }
      const parsed = parseTarget(input.slice(0, separator))
      if ('rejection' in parsed) return { kind: 'error', text: parsed.rejection }
      const text = input.slice(separator + 1)
      if (text.trim() === '') return { kind: 'error', text: 'The replacement text must not be empty' }
      const outcome = reviseAs(agent.session, role, parsed.target, [{ type: 'text', text }] as RevisionContent)
      return 'rejection' in outcome
        ? { kind: 'error', text: outcome.rejection }
        : { kind: 'success', text: `Rewrote ${role} message ${outcome.revised}` }
    },
  })
}

/**
 * Register the projections and the human-only revision commands.
 * @param ctx - context carrying commands, the session store, and session projections.
 */
export async function apply(ctx: Context): Promise<void> {
  ctx.sessions.registerMessageProjection(revisionMessageProjection)
  await ctx.sessionProjections.register(revisionViewDefinition)

  registerRoleCommand(ctx, 'user', 'rewrite-user')
  registerRoleCommand(ctx, 'assistant', 'rewrite-agent')

  ctx.commands.register({
    definitionId: CommandDefinitionId('@deepseek-ai/dsh-session-revision-think'),
    name: 'think',
    description: 'Splice an attributed human correction into one message\'s reasoning',
    input: { hint: '<seq|last> <offset> <text>' },
    handler: (invocation: CommandInvocation): CommandResult => {
      const agent = invocation.agent
      if (agent.status !== 'idle') return { kind: 'error', text: 'Only an idle agent can revise history' }
      const input = invocation.rawInput.trim()
      const firstSep = input.indexOf(' ')
      const rest = firstSep === -1 ? '' : input.slice(firstSep + 1)
      const secondSep = rest.indexOf(' ')
      if (firstSep === -1 || secondSep === -1) {
        return { kind: 'error', text: 'Usage: /think <seq|last> <offset> <text>' }
      }
      const text = rest.slice(secondSep + 1)
      if (text.trim() === '') return { kind: 'error', text: 'Usage: /think <seq|last> <offset> <text>' }
      const parsed = parseTarget(input.slice(0, firstSep))
      if ('rejection' in parsed) return { kind: 'error', text: parsed.rejection }
      const at = Number(rest.slice(0, secondSep))
      if (!Number.isSafeInteger(at) || at < 0) return { kind: 'error', text: 'The offset must be a non-negative integer' }
      const session = agent.session
      const target = parsed.target === 'last' ? lastOfRole(session, 'assistant') : parsed.target
      if (target === undefined) return { kind: 'error', text: 'No assistant message is on the surface' }
      const outcome = reviseAs(session, 'assistant', target, currentContent(session, target), [{ at, text }])
      return 'rejection' in outcome
        ? { kind: 'error', text: outcome.rejection }
        : { kind: 'success', text: `Annotated reasoning of message ${outcome.revised}` }
    },
  })

  ctx.commands.register({
    definitionId: CommandDefinitionId('@deepseek-ai/dsh-session-revision-undo'),
    name: 'unrewrite',
    description: 'Restore the content the latest rewrite of one message replaced',
    input: { hint: '<seq|last>' },
    handler: (invocation: CommandInvocation): CommandResult => {
      const agent = invocation.agent
      if (agent.status !== 'idle') return { kind: 'error', text: 'Only an idle agent can revise history' }
      const session = agent.session
      const parsed = parseTarget(invocation.rawInput.trim().split(/\s+/)[0] ?? '')
      if ('rejection' in parsed) return { kind: 'error', text: parsed.rejection }
      const target = parsed.target === 'last' ? lastMessage(session) : parsed.target
      if (target === undefined) return { kind: 'error', text: 'No message is on the surface' }
      const outcome = undoRevision(session, target)
      return 'rejection' in outcome
        ? { kind: 'error', text: outcome.rejection }
        : { kind: 'success', text: `Restored message ${target}` }
    },
  })

  ctx.commands.register({
    definitionId: CommandDefinitionId('@deepseek-ai/dsh-session-revision-hide'),
    name: 'hide',
    description: 'Drop a contiguous range of history from what the model reads',
    input: { hint: '<startSeq> <endSeq|last>' },
    handler: (invocation: CommandInvocation): CommandResult => {
      const agent = invocation.agent
      if (agent.status !== 'idle') return { kind: 'error', text: 'Only an idle agent can revise history' }
      const words = invocation.rawInput.trim().split(/\s+/)
      const start = Number(words[0])
      if (!Number.isSafeInteger(start) || start < 0) return { kind: 'error', text: 'Usage: /hide <startSeq> <endSeq|last>' }
      const nodes = agent.session.surface.nodes
      const end = words[1] === 'last' ? (nodes.at(-1) ?? 0) : Number(words[1])
      if (!Number.isSafeInteger(end) || end < 0) return { kind: 'error', text: 'Usage: /hide <startSeq> <endSeq|last>' }
      const outcome = hideRange(agent.session, start as RevisionTarget, end as RevisionTarget)
      return 'rejection' in outcome
        ? { kind: 'error', text: outcome.rejection }
        : { kind: 'success', text: `Dropped ${outcome.hidden} history items` }
    },
  })
}
