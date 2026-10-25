import { useNavigate } from '@tanstack/react-router'
import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from 'react'
import { useSendMessage } from '@/apis/messages'
import { useCapability } from '@/apis/settings'
import { useHotkey } from '@/hooks/use-hotkey'
import { ComposeSheet } from './compose-sheet'
import { announceDispatch, sendErrorFrom, type TMailFolder, type TSendError } from './send-results'
import { startUndoSend } from './undo-send'
import type { TSavedDraft } from './use-draft-autosave'

export type TComposeOptions = {
  draftId?: string
  sendError?: TSendError
}

type TComposeContext = {
  openCompose: (options?: TComposeOptions) => void
  closeCompose: () => void
}

type TComposeSession = {
  key: number
  draftId: string | null
  sendError: TSendError | null
}

const ComposeContext = createContext<TComposeContext | null>(null)

const FIRST_SESSION: TComposeSession = { key: 0, draftId: null, sendError: null }

function isInsideDialog(element: Element | null): boolean {
  return element?.closest('[role="dialog"], [role="alertdialog"]') != null
}

export function ComposeProvider({ children }: { children: ReactNode }) {
  const mail = useCapability('mail')
  const navigate = useNavigate()
  const { mutateAsync: sendMessage } = useSendMessage()
  const [open, setOpen] = useState(false)
  const [session, setSession] = useState<TComposeSession>(FIRST_SESSION)

  const openCompose = useCallback((options: TComposeOptions = {}) => {
    setSession((current) => ({
      key: current.key + 1,
      draftId: options.draftId ?? null,
      sendError: options.sendError ?? null,
    }))
    setOpen(true)
  }, [])

  const closeCompose = useCallback(() => setOpen(false), [])

  const openFolder = useCallback(
    (folder: TMailFolder) => void navigate({ to: '/mail/sent', search: { tab: folder } }),
    [navigate],
  )

  const sendWithUndo = useCallback(
    (draft: TSavedDraft) =>
      startUndoSend({
        onUndo: () => openCompose({ draftId: draft.id }),
        onSend: () => {
          sendMessage({ id: draft.id, version: draft.version, scheduled_at: null }).then(
            (result) => announceDispatch(result, openFolder),
            (error: unknown) => openCompose({ draftId: draft.id, sendError: sendErrorFrom(error) }),
          )
        },
      }),
    [openCompose, openFolder, sendMessage],
  )

  useHotkey(
    'c',
    () => {
      if (!isInsideDialog(document.activeElement)) {
        openCompose()
      }
    },
    mail && !open,
  )

  const value = useMemo(() => ({ openCompose, closeCompose }), [openCompose, closeCompose])

  return (
    <ComposeContext.Provider value={value}>
      {children}
      {mail && (
        <ComposeSheet
          key={session.key}
          open={open}
          draftId={session.draftId}
          sendError={session.sendError}
          onClose={closeCompose}
          onSend={sendWithUndo}
          onOpenFolder={openFolder}
        />
      )}
    </ComposeContext.Provider>
  )
}

export function useCompose(): TComposeContext {
  const context = useContext(ComposeContext)
  if (!context) {
    throw new Error('useCompose must be used within a ComposeProvider')
  }
  return context
}
