/**
 * Human-authored revision of one existing conversation message.
 *
 * The revision is durable and model-visible: it keeps the target's identity,
 * role, and surface position while changing the content every later request
 * reads. Nothing is edited in place; the session log stays append-only.
 *
 * @module @deepseek-ai/dsh-session-revision
 */

import type { Context } from '@deepseek-ai/cordis'
import { z as zod } from 'zod'
import type {} from '@deepseek-ai/dsh-session-projection'
import type { ProjectionDefinition } from '@deepseek-ai/dsh-session-projection'
import type { CommandInvocation, CommandResult } from '@deepseek-ai/dsh-commands'
import { CommandDefinitionId } from '@deepseek-ai/dsh-commands/brand'
import type { Session } from '@deepseek-ai/dsh-session'
import { toolPairingBalancedAfter, toolPairingBalancedBefore } from '@deepseek-ai/dsh-compaction'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { revisionMessageProjection } from './projection.ts'
import type { RevisionContent, RevisionTarget, RevisionView } from './types.ts'

export const name = 'session-revision'
export const inject = ['commands', 'sessions', 'sessionProjections']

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

/**
 * Install one revision of an existing conversation message.
 *
 * The caller owns the authority decision; this function owns the durable shape:
 * an idle-only, human-authored replacement whose target must be a current
 * `user/message` or `assistant/message` node.
 * @param session - live Session whose log receives the revision.
 * @param target - sequence of the message-producing event to revise.
 * @param content - replacement content blocks.
 * @returns the target sequence, or the reason the revision is unusable.
 */
export function reviseMessage(
  session: Session,
  target: RevisionTarget,
  content: RevisionContent,
): { readonly revised: RevisionTarget } | { readonly rejection: string } {
  if (!session.surface.nodes.includes(target)) {
    return { rejection: `Seq ${target} is no longer on the model-visible surface` }
  }
  const event = session.eventAt(target)
  if (event === undefined) return { rejection: `No message at seq ${target}` }
  if (event.type !== 'user/message' && event.type !== 'assistant/message') {
    return { rejection: `Seq ${target} is not a revisable conversation message` }
  }
  const replaced = event.type === 'user/message' ? event.data.content : event.data.message.content
  session.append('revision/apply', { targetSeq: target, content, replaced })
  return { revised: target }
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

/**
 * Restore the content one earlier revision replaced.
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
    const outcome = reviseMessage(session, target, event.data.replaced)
    return 'rejection' in outcome ? outcome : { restored: target }
  }
  return { rejection: `Message ${target} has no revision to undo` }
}

/** Resolve a command word into a target sequence, or the reason it is unusable. */
function resolveTarget(invocation: CommandInvocation): { readonly target: RevisionTarget | 'last' } | { readonly rejection: string } {
  const input = invocation.rawInput.trim()
  const separator = input.indexOf(' ')
  const word = separator === -1 ? input : input.slice(0, separator)
  if (word === '' || word === 'last') return { target: 'last' }
  const target = Number(word)
  if (!Number.isSafeInteger(target) || target < 0) {
    return { rejection: 'Use <seq> or last' }
  }
  return { target: target as RevisionTarget }
}

/** Parsed `/rewrite` arguments, or the reason the arguments are unusable. */
type RewriteArguments =
  | { readonly target: RevisionTarget | 'last'; readonly content: RevisionContent }
  | { readonly rejection: string }

/** Parse `/<seq> <text>` into its target and replacement content. */
function parseArguments(invocation: CommandInvocation): RewriteArguments {
  const input = invocation.rawInput.trim()
  const separator = input.indexOf(' ')
  if (separator === -1) return { rejection: 'Usage: /rewrite <seq> <text>' }
  const word = input.slice(0, separator)
  const text = input.slice(separator + 1)
  if (text.trim() === '') return { rejection: 'The replacement text must not be empty' }
  const content = [{ type: 'text', text }] as RevisionContent
  if (word === 'last') return { target: 'last', content }
  const target = Number(word)
  if (!Number.isSafeInteger(target) || target < 0) {
    return { rejection: 'Use /rewrite <seq> <text> or /rewrite last <text>' }
  }
  return { target: target as RevisionTarget, content }
}

/**
 * Register the message projection, its transcript view, and the human-only `/rewrite` command.
 * @param ctx - context carrying commands, the session store, and session projections.
 */
export async function apply(ctx: Context): Promise<void> {
  ctx.sessions.registerMessageProjection(revisionMessageProjection)
  await ctx.sessionProjections.register(revisionViewDefinition)

  ctx.commands.register({
    definitionId: CommandDefinitionId('@deepseek-ai/dsh-session-revision'),
    name: 'rewrite',
    description: 'Rewrite one existing message in the current conversation',
    input: { hint: '<seq|last> <text>' },
    handler: (invocation: CommandInvocation): CommandResult => {
      const agent = invocation.agent
      if (agent.status !== 'idle') return { kind: 'error', text: 'Only an idle agent can revise history' }
      const parsed = parseArguments(invocation)
      if ('rejection' in parsed) return { kind: 'error', text: parsed.rejection }
      const session = agent.session
      const resolved: RevisionTarget = parsed.target === 'last'
        ? (session.surface.nodes.at(-1) ?? 0) as RevisionTarget
        : parsed.target
      const outcome = reviseMessage(session, resolved, parsed.content)
      return 'rejection' in outcome
        ? { kind: 'error', text: outcome.rejection }
        : { kind: 'success', text: `Rewrote message ${resolved}` }
    },
  })

  ctx.commands.register({
    definitionId: CommandDefinitionId('@deepseek-ai/dsh-session-revision-hide'),
    name: 'hide',
    description: 'Drop a contiguous range of history from what the model reads',
    input: { hint: '<startSeq> <endSeq>' },
    handler: (invocation: CommandInvocation): CommandResult => {
      const agent = invocation.agent
      if (agent.status !== 'idle') return { kind: 'error', text: 'Only an idle agent can revise history' }
      const words = invocation.rawInput.trim().split(/\s+/)
      const start = Number(words[0])
      const endWord = words[1] === 'last' ? Number.NaN : Number(words[1])
      if (!Number.isSafeInteger(start) || start < 0) return { kind: 'error', text: 'Usage: /hide <startSeq> <endSeq|last>' }
      const nodes = agent.session.surface.nodes
      const end = words[1] === 'last' ? (nodes.at(-1) ?? 0) : endWord
      if (!Number.isSafeInteger(end) || end < 0) return { kind: 'error', text: 'Usage: /hide <startSeq> <endSeq|last>' }
      const outcome = hideRange(agent.session, start as RevisionTarget, end as RevisionTarget)
      return 'rejection' in outcome
        ? { kind: 'error', text: outcome.rejection }
        : { kind: 'success', text: `Dropped ${outcome.hidden} history items` }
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
      const resolvedWord = resolveTarget(invocation)
      if ('rejection' in resolvedWord) return { kind: 'error', text: resolvedWord.rejection }
      const target: RevisionTarget = resolvedWord.target === 'last'
        ? (session.surface.nodes.at(-1) ?? 0) as RevisionTarget
        : resolvedWord.target
      const outcome = undoRevision(session, target)
      return 'rejection' in outcome
        ? { kind: 'error', text: outcome.rejection }
        : { kind: 'success', text: `Restored message ${target}` }
    },
  })
}
