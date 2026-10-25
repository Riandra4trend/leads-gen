import { useStore } from '@tanstack/react-form'
import { useQueryClient } from '@tanstack/react-query'
import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import { messageKeys, messagesService, useRefreshMail, type TMessage } from '@/apis/messages'
import { errorCode, errorMessage } from '@/libs/axios'
import { toDraftInput, type TComposeFormApi, type TComposeValues } from './use-compose-form'

export const AUTOSAVE_DELAY_MS = 1200

const CONFLICT_CODES = ['version_conflict', 'invalid_state', 'not_found']

export type TAutosaveStatus = 'idle' | 'pending' | 'saving' | 'saved' | 'error' | 'conflict'

export type TSavedDraft = { id: string; version: number }

type TPhase = 'idle' | 'saving' | 'saved' | 'error' | 'conflict'

function snapshotOf(values: TComposeValues): string {
  return JSON.stringify(toDraftInput(values))
}

export function useDraftAutosave(form: TComposeFormApi, draft: TMessage | null) {
  const queryClient = useQueryClient()
  const refreshMail = useRefreshMail()
  const values = useStore(form.store, (state) => state.values)
  const snapshot = useMemo(() => snapshotOf(values), [values])
  const [savedSnapshot, setSavedSnapshot] = useState(snapshot)
  const [phase, setPhase] = useState<TPhase>(draft ? 'saved' : 'idle')
  const draftRef = useRef({ id: draft?.id ?? null, version: draft?.version ?? 0 })
  const savedRef = useRef(snapshot)
  const queueRef = useRef<Promise<unknown>>(Promise.resolve())
  const stoppedRef = useRef(false)
  const abandonedRef = useRef(false)

  const flush = useCallback((): Promise<TSavedDraft | null> => {
    const run = async (): Promise<TSavedDraft | null> => {
      if (stoppedRef.current) {
        throw new Error('This draft changed in another tab. Reload it before sending.')
      }
      const { id, version } = draftRef.current
      const current = form.state.values
      const next = snapshotOf(current)
      if (abandonedRef.current || next === savedRef.current) {
        return id === null ? null : { id, version }
      }
      setPhase('saving')
      try {
        const input = toDraftInput(current)
        const message =
          id === null
            ? await messagesService.createDraft(input).then((res) => res.data)
            : await messagesService.saveDraft(id, { ...input, version }).then((res) => res.data)
        draftRef.current = { id: message.id, version: message.version }
        savedRef.current = next
        queryClient.setQueryData(messageKeys.detail(message.id), message)
        setSavedSnapshot(next)
        setPhase('saved')
        return { id: message.id, version: message.version }
      } catch (error) {
        if (CONFLICT_CODES.includes(errorCode(error) ?? '')) {
          stoppedRef.current = true
          setPhase('conflict')
        } else {
          setPhase('error')
        }
        throw error
      }
    }
    const result = queueRef.current.then(run)
    queueRef.current = result.catch(() => undefined)
    return result
  }, [form, queryClient])

  const abandon = useCallback(async (): Promise<string | null> => {
    abandonedRef.current = true
    await queueRef.current
    return draftRef.current.id
  }, [])

  const draftId = useCallback(() => draftRef.current.id, [])

  useEffect(() => {
    if (snapshot === savedSnapshot || phase === 'conflict') {
      return undefined
    }
    const timer = window.setTimeout(() => {
      void flush().catch(() => undefined)
    }, AUTOSAVE_DELAY_MS)
    return () => window.clearTimeout(timer)
  }, [snapshot, savedSnapshot, phase, flush])

  const dirty = snapshot !== savedSnapshot

  useEffect(() => {
    if (!dirty && phase !== 'saving') {
      return undefined
    }
    const warn = (event: BeforeUnloadEvent) => event.preventDefault()
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [dirty, phase])

  const saveOnUnmount = useEffectEvent(() => {
    const pending =
      !abandonedRef.current &&
      !stoppedRef.current &&
      snapshotOf(form.state.values) !== savedRef.current
    if (!pending) {
      void refreshMail()
      return
    }
    flush().then(
      () => refreshMail(),
      (error: unknown) =>
        toast.error('Could not save the draft', { description: errorMessage(error) }),
    )
  })

  useEffect(() => () => saveOnUnmount(), [])

  const status: TAutosaveStatus =
    phase === 'saving' || phase === 'conflict' || phase === 'error'
      ? phase
      : dirty
        ? 'pending'
        : phase

  return { status, flush, abandon, draftId }
}
