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
  const reasoningText = node.data.blocks.find(block => block.kind === 'reasoning')?.text ?? ''
  const submitCorrection = useCallback((edited: string) => {
    if (node.data.finalNode === undefined) return
    const before = reasoningText
    let prefix = 0
    while (prefix < before.length && prefix < edited.length && before[prefix] === edited[prefix]) prefix++
    let suffix = 0
    while (suffix < before.length - prefix && suffix < edited.length - prefix
      && before[before.length - 1 - suffix] === edited[edited.length - 1 - suffix]) suffix++
    const removed = before.slice(prefix, before.length - suffix)
    const inserted = edited.slice(prefix, edited.length - suffix)
    if (removed !== '') {
      setFailure(t('message.reasoning.deleteRefused'))
      return
    }
    if (inserted.trim() === '') {
      setFailure(t('message.reasoning.emptyRefused'))
      return
    }
    void annotateReasoning(node.data.finalNode.seq, prefix, inserted.trim())
      .then(() => { setDraft(undefined); setFailure(undefined) })
      .catch((error: unknown) => { setFailure(error instanceof Error ? error.message : String(error)) })
  }, [annotateReasoning, node.data.finalNode, reasoningText, t])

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
            title={t('message.reasoning.editTitle')}
            onClick={() => { setDraft(draft === undefined ? reasoningText : undefined) }}
            style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--dsw-alias-label-tertiary)', fontSize: 11, lineHeight: '16px' }}
          >{draft === undefined ? '✎' : '×'}</button>
        </div>
      )}
      {draft === undefined ? null : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6, padding: '4px 0' }}>
          <textarea
            autoFocus
            value={draft}
            placeholder={t('message.reasoning.placeholder')}
            onChange={(event) => { setDraft(event.target.value) }}
            spellCheck={false}
            style={{
              width: '100%', minHeight: 132, resize: 'vertical', padding: '8px 10px',
              borderRadius: 6, border: '1px solid var(--dsw-alias-border-l2)',
              background: 'var(--dsw-alias-bg-layer-1)', color: 'var(--dsw-alias-label-primary)',
              font: '12px/18px ui-monospace, SFMono-Regular, Menlo, monospace',
            }}
          />
          <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
            <span style={{ color: 'var(--dsw-alias-label-tertiary)', fontSize: 12 }}>
              {t('message.reasoning.hint')}
            </span>
            <span style={{ flex: 1 }} />
            <button type="button" onClick={() => { setDraft(undefined); setFailure(undefined) }}
              style={{ cursor: 'pointer', border: '1px solid var(--dsw-alias-border-l2)', background: 'none', borderRadius: 6, padding: '2px 10px', color: 'var(--dsw-alias-label-secondary)' }}>{t('message.reasoning.cancel')}</button>
            <button type="button" onClick={() => { submitCorrection(draft ?? '') }}
              style={{ cursor: 'pointer', border: 'none', borderRadius: 6, padding: '2px 10px', background: 'var(--dsw-alias-brand-primary)', color: 'var(--dsw-alias-bg-base)' }}>{t('message.reasoning.save')}</button>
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
