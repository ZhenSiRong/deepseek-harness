import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { createAssistantMessage, createUserMessage } from '@deepseek-ai/dsh-llm'
import { Session, SessionId, foldSurface } from '@deepseek-ai/dsh-session'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import { revisionMessageProjection } from '../src/projection.ts'
import { hideRange, reviseAs, reviseMessage, undoRevision } from '../src/index.ts'

const definitions = [revisionMessageProjection]
const contexts: Context[] = []

afterEach(async () => {
  await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose()))
})

/** One live Session that understands revisions. */
function createSession(id: string): Session {
  return Session.create(SessionId(id), undefined, undefined, undefined, definitions)
}

/** Append one human message and return its sequence. */
function appendUser(session: Session, text: string) {
  return session.append('user/message', createUserMessage({
    content: [{ type: 'text', text }],
    source: { kind: 'user' },
  }), { surfaceOp: 'append' })
}

describe('human message revisions', () => {
  it('replaces the content the model reads while the logged event keeps the original', () => {
    const session = createSession('rewrite-user')
    const source = appendUser(session, 'use gzip')
    const outcome = reviseMessage(session, source.seq, [{ type: 'text', text: 'use zstd' }])
    expect(outcome).toEqual({ revised: source.seq })
    expect(session.deriveMessages()).toHaveLength(1)
    expect(session.deriveMessages()[0]?.content).toEqual([{ type: 'text', text: 'use zstd' }])
    // Identity and membership are untouched: only content generation moved.
    expect(session.deriveMessages()[0]?.id).toBe(source.data.id)
    expect(session.surface.replaceGeneration).toBe(0)
    expect(session.surface.contentGeneration).toBe(1)
    // The committed event is the fact; the revision is a second fact after it.
    expect(source.data.content).toEqual([{ type: 'text', text: 'use gzip' }])
    expect(session.eventAt(source.seq)?.type).toBe('user/message')
  })

  it('revises an assistant message without changing its role or identity', () => {
    const session = createSession('rewrite-assistant')
    const assistant = session.append('assistant/message', {
      turn: 1,
      step: 1,
      message: createAssistantMessage({
        content: [{ type: 'text', text: 'plan: A, B, C' }],
        source: { provider: 'test', model: 'test' },
      }),
      stream: [{ type: 'text-chunks', time0: 0, index: 0, dt: [], texts: ['plan: A, B, C'] }],
    }, { surfaceOp: 'append' })
    const message = assistant.data.message
    const outcome = reviseMessage(session, assistant.seq, [{ type: 'text', text: 'plan: A, B, C, D' }])
    expect(outcome).toEqual({ revised: assistant.seq })
    const revised = session.deriveMessages()
    expect(revised).toHaveLength(1)
    expect(revised[0]?.role).toBe('assistant')
    expect(revised[0]?.id).toBe(message.id)
    expect(revised[0]?.content).toEqual([{ type: 'text', text: 'plan: A, B, C, D' }])
  })

  it('lets a later revision replace an earlier one, and replays it through a detached fold', () => {
    const session = createSession('rewrite-stack')
    const source = appendUser(session, 'first')
    reviseMessage(session, source.seq, [{ type: 'text', text: 'second' }])
    reviseMessage(session, source.seq, [{ type: 'text', text: 'third' }])
    expect(session.deriveMessages()[0]?.content).toEqual([{ type: 'text', text: 'third' }])
    const folded = foldSurface(session.snapshotEvents() as SessionEvent[], definitions)
    expect(folded.projectedMessages.get(source.seq)?.content).toEqual([{ type: 'text', text: 'third' }])
  })

  it('refuses a sequence that is not on the model-visible surface', () => {
    const session = createSession('rewrite-rejects')
    const missing = reviseMessage(session, 99 as never, [{ type: 'text', text: 'x' }])
    expect('rejection' in missing && missing.rejection).toMatch(/no longer on the model-visible surface/)
    expect(session.deriveMessages()).toHaveLength(0)
  })

  it('refuses a target that a later replacement removed from the surface', () => {
    const session = createSession('rewrite-shadowed')
    const source = appendUser(session, 'old')
    // A surface replacement drops the node, so nothing is left to revise.
    session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'checkpoint' }],
      source: { kind: 'user' },
    }), {
      surfaceOp: { op: 'replace', startSeq: source.seq, endSeq: source.seq },
      sourceEventSeqs: [source.seq],
    })
    expect(() => session.deriveMessages()).not.toThrow()
    expect(reviseMessage(session, source.seq, [{ type: 'text', text: 'x' }])).toEqual({
      rejection: `Seq ${source.seq} is no longer on the model-visible surface`,
    })
  })

  it('restores the content the latest rewrite replaced', () => {
    const session = createSession('rewrite-undo')
    const source = appendUser(session, 'original text')
    reviseMessage(session, source.seq, [{ type: 'text', text: 'rewritten' }])
    expect(session.deriveMessages()[0]?.content).toEqual([{ type: 'text', text: 'rewritten' }])
    expect(undoRevision(session, source.seq)).toEqual({ restored: source.seq })
    expect(session.deriveMessages()[0]?.content).toEqual([{ type: 'text', text: 'original text' }])
    expect(undoRevision(session, source.seq)).toEqual({ restored: source.seq })
  })

  it('drops a contiguous range and replaces it with one placeholder message', () => {
    const session = createSession('rewrite-hide')
    const first = appendUser(session, 'one')
    appendUser(session, 'two')
    const last = appendUser(session, 'three')
    expect(session.deriveMessages()).toHaveLength(3)
    const outcome = hideRange(session, first.seq, last.seq)
    expect(outcome).toEqual({ hidden: 3 })
    const visible = session.deriveMessages()
    expect(visible).toHaveLength(1)
    expect(visible[0]?.content).toEqual([{ type: 'text', text: '[earlier history removed by the user]' }])
  })

  it('refuses a range bound that is not on the surface', () => {
    const session = createSession('rewrite-hide-rejects')
    const source = appendUser(session, 'only')
    expect(hideRange(session, source.seq, 99 as never)).toEqual({
      rejection: 'Both bounds must be on the model-visible surface',
    })
  })

  it('keeps non-text blocks and splices an attributed correction into reasoning', () => {
    const session = createSession('rewrite-reasoning')
    const assistant = session.append('assistant/message', {
      turn: 1,
      step: 1,
      message: createAssistantMessage({
        content: [
          { type: 'reasoning', text: 'the user has no name' },
          { type: 'text', text: 'hello' },
        ],
        source: { provider: 'test', model: 'test' },
      }),
      stream: [{ type: 'text-chunks', time0: 0, index: 0, dt: [], texts: ['hello'] }],
    }, { surfaceOp: 'append' })
    const outcome = reviseAs(session, 'assistant', assistant.seq, [{ type: 'text', text: 'hi 龙炜轩' }], [
      { at: 0, text: 'the user is 龙炜轩; this is established' },
    ])
    expect('revised' in outcome).toBe(true)
    const content = session.deriveMessages()[0]?.content ?? []
    const reasoning = content.find(block => block.type === 'reasoning')
    expect(reasoning?.text).toContain('[人工更正 · 你] the user is 龙炜轩; this is established')
    expect(content.filter(block => block.type === 'text')).toEqual([{ type: 'text', text: 'hi 龙炜轩' }])
  })

  it('refuses a role command aimed at the other role', () => {
    const session = createSession('rewrite-role')
    const user = appendUser(session, 'mine')
    const outcome = reviseAs(session, 'assistant', user.seq, [{ type: 'text', text: 'x' }])
    expect('rejection' in outcome && outcome.rejection).toMatch(/is a user message, not a assistant message/)
  })

  it('splices a correction at any offset inside the reasoning', () => {
    const session = createSession('rewrite-offset')
    const assistant = session.append('assistant/message', {
      turn: 1,
      step: 1,
      message: createAssistantMessage({
        content: [
          { type: 'reasoning', text: 'AAAABBBB' },
          { type: 'text', text: 'answer' },
        ],
        source: { provider: 'test', model: 'test' },
      }),
      stream: [{ type: 'text-chunks', time0: 0, index: 0, dt: [], texts: ['answer'] }],
    }, { surfaceOp: 'append' })
    reviseAs(session, 'assistant', assistant.seq, [{ type: 'text', text: 'answer' }], [{ at: 4, text: 'MID' }])
    const reasoning = (session.deriveMessages()[0]?.content ?? []).find(block => block.type === 'reasoning')
    expect(reasoning?.text).toBe('AAAA[人工更正 · 你] MID BBBB')
  })

  it('splices only the first reasoning block so a correction is not repeated', () => {
    const session = createSession('rewrite-multi')
    const assistant = session.append('assistant/message', {
      turn: 1,
      step: 1,
      message: createAssistantMessage({
        content: [
          { type: 'reasoning', text: 'first' },
          { type: 'reasoning', text: 'second' },
          { type: 'text', text: 'answer' },
        ],
        source: { provider: 'test', model: 'test' },
      }),
      stream: [{ type: 'text-chunks', time0: 0, index: 0, dt: [], texts: ['answer'] }],
    }, { surfaceOp: 'append' })
    reviseAs(session, 'assistant', assistant.seq, [{ type: 'text', text: 'answer' }], [{ at: 0, text: 'X' }])
    const blocks = session.deriveMessages()[0]?.content ?? []
    const reasonings = blocks.filter(block => block.type === 'reasoning').map(block => block.text)
    expect(reasonings[0]).toBe('[人工更正 · 你] X first')
    expect(reasonings[1]).toBe('second')
  })
})
