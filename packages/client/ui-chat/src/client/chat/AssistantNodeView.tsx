import { memo, useCallback, useMemo, useState } from 'react'
import type { InjectFace, PropsRenderSlots } from '@deepseek-ai/dsh-client-ui-slots'
import type { ChatFileMentions, ChatNodeViewProps, PresentationInjected, TurnTailOwnerProps } from '../contract/slots.ts'
import type {} from '../contract/revision-view.ts'
import { AssistantMarkdown } from './AssistantMarkdown.tsx'

/** Business readers owned by the assistant renderer's existing Slot registration. */
export interface AssistantNodeInjected extends PresentationInjected {
  /** Resolve against the live Session directory. @param path - Recorded path. @returns Host path. */
  resolveFilePath: (path: string) => string
  /** Splice an attributed human correction into one message's reasoning. */
  annotateReasoning: (seq: number, at: number, text: string) => Promise<void>
  /** Resolve closing-Turn mentions with the supplied ordinary file gesture callback. */
  fileMentions: (owner: TurnTailOwnerProps, getFileTriggerProps: NonNullable<Parameters<ChatFileMentions['forClosing']>[2]>) => ReturnType<ChatFileMentions['forClosing']>
}

type AssistantNodeViewProps = ChatNodeViewProps<'assistant-step'> & InjectFace<AssistantNodeInjected>
  & PropsRenderSlots<'conversation.chat.reasoning.body' | 'conversation.chat.message.images'>

/** Streaming, settled, and interrupted Assistant states share one keyed renderer instance. */
export const AssistantNodeView = memo(function AssistantNodeView({
  node, groupPart, useDisclosure, useGroupAction, useTurnData, turnProcess, openFile, loadImage, fileMentions,
  usePresentation, renderSlot, t, sessionId, useContextMenu, resolveFilePath, useProjection,
  annotateReasoning,
}: AssistantNodeViewProps) {
  const [draft, setDraft] = useState<string | undefined>(undefined)
  const [failure, setFailure] = useState<string | undefined>(undefined)
  const reasoningText = node.data.blocks
    .filter(block => block.kind === 'reasoning')
    .map(block => block.text)
    .join('\n')
  const submitCorrection = useCallback((at: number) => {
    if (draft === undefined || draft.trim() === '' || node.data.finalNode === undefined) return
    void annotateReasoning(node.data.finalNode.seq, at, draft.trim())
      .then(() => { setDraft(undefined); setFailure(undefined) })
      .catch((error: unknown) => { setFailure(error instanceof Error ? error.message : String(error)) })
  }, [annotateReasoning, node.data.finalNode, draft])
  const { getTriggerProps } = useContextMenu()
  const getFileTriggerProps = useCallback((path: string) => getTriggerProps(() => ({
    kind: 'file', value: { sessionId, path: resolveFilePath(path) },
  })), [getTriggerProps, sessionId, resolveFilePath])
  const data = node.data
  const turn = node.location.kind === 'turn' || node.location.kind === 'step'
    ? node.location.turn
    : undefined
  const tail = useTurnData('turn-tail')
  const owner = useMemo<TurnTailOwnerProps | undefined>(() => {
    if (turn?.status !== 'closed' || data.finalNode === undefined) return undefined
    if (tail?.closing?.finalNode.seq !== data.finalNode.seq) return undefined
    return { turn, seq: data.finalNode.seq, openFile }
  }, [data.finalNode, openFile, tail, turn])
  const mentions = useMemo(
    () => owner === undefined ? undefined : fileMentions(owner, getFileTriggerProps),
    [fileMentions, owner, getFileTriggerProps],
  )
  // A human revision replaces every text block of the message the model now reads;
  // non-text blocks (tool calls, images) keep their identity and position.
  const revision = useProjection('revision', view => data.finalNode === undefined
    ? undefined
    : view?.[String(data.finalNode.seq)] ?? undefined) ?? undefined
  const blocks = useMemo(
    () => revision === undefined
      ? data.blocks
      : [{ kind: 'text' as const, text: revision.text }, ...data.blocks.filter(block => block.kind !== 'text')],
    [data.blocks, revision],
  )
  const keepReplies = usePresentation(policy => policy.foldedReplies === 'all')
  // A kept reply row stays visible while the folded Turn hides its inline reasoning.
  const reasoningHidden = turnProcess !== undefined
    && turnProcess.foldable
    && (keepReplies
      ? groupPart !== 'reasoning'
      : turnProcess.spec.answerStep === data.step && turnProcess.spec.inlineReasoning)
    && !turnProcess.open
  const revealProcess = useCallback(() => { turnProcess?.setOpen(true) }, [turnProcess])
  return (
    <>
      {reasoningText.trim() === '' ? null : (
        <div style={{ display: 'flex', justifyContent: 'flex-end', padding: '0 0 2px' }}>
          <button
            type="button"
            title="Edit reasoning"
            onClick={() => { setDraft(draft === undefined ? '' : undefined) }}
            style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--dsw-alias-label-tertiary)', fontSize: 11, lineHeight: '16px' }}
          >{draft === undefined ? '✎' : '×'}</button>
        </div>
      )}
      {draft === undefined ? null : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4, padding: '4px 0' }}>
          <textarea
            autoFocus
            value={draft}
            placeholder="Correction text"
            onChange={(event) => { setDraft(event.target.value) }}
            style={{
              width: '100%', minHeight: 56, resize: 'vertical', padding: '6px 8px',
              borderRadius: 6, border: '1px solid var(--dsw-alias-border-l2)',
              background: 'var(--dsw-alias-bg-layer-1)', color: 'var(--dsw-alias-label-primary)',
              font: 'inherit', fontSize: 13,
            }}
          />
          <div style={{ display: 'flex', gap: 6, justifyContent: 'flex-end' }}>
            <button type="button" title="Insert at the start of the reasoning" onClick={() => { submitCorrection(0) }}
              style={{ cursor: 'pointer', border: '1px solid var(--dsw-alias-border-l2)', background: 'none', borderRadius: 6, padding: '2px 8px', color: 'var(--dsw-alias-label-secondary)' }}>↑</button>
            <button type="button" title="Insert at the end of the reasoning" onClick={() => { submitCorrection(reasoningText.length) }}
              style={{ cursor: 'pointer', border: '1px solid var(--dsw-alias-border-l2)', background: 'none', borderRadius: 6, padding: '2px 8px', color: 'var(--dsw-alias-label-secondary)' }}>↓</button>
          </div>
          {failure === undefined ? null : (
            <span style={{ color: 'var(--dsw-alias-state-error-primary)', fontSize: 12 }}>{failure}</span>
          )}
        </div>
      )}
      {revision === undefined ? null : (
        <span
          role="note"
          title={revision.original}
          style={{ color: 'var(--dsw-alias-label-tertiary)', fontSize: 11, lineHeight: '16px' }}
        >✎</span>
      )}
      <AssistantMarkdown
        blocks={blocks}
        groupPart={groupPart}
        useDisclosure={useDisclosure}
        streaming={data.status === 'running'}
        textInteractionSource={data.status === 'settled' && data.finalNode?.messageId !== undefined}
        interrupted={data.status === 'interrupted'}
        loadImage={loadImage}
        reasoningHidden={reasoningHidden}
        useGroupAction={useGroupAction}
        usePresentation={usePresentation}
        renderSlot={renderSlot}
        revealProcess={revealProcess}
        mentions={mentions}
        t={t}
      />
    </>
  )
})
