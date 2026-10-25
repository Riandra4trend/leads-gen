import { toast } from 'sonner'

export const UNDO_SEND_MS = 5000

type TUndoSendOptions = {
  onSend: () => void
  onUndo: () => void
}

export function startUndoSend({ onSend, onUndo }: TUndoSendOptions): void {
  let settled = false
  const toastId = toast('Sending in 5 s', {
    duration: UNDO_SEND_MS,
    action: {
      label: 'Undo',
      onClick: () => {
        if (settled) {
          return
        }
        settled = true
        window.clearTimeout(timer)
        onUndo()
      },
    },
  })
  const timer = window.setTimeout(() => {
    if (settled) {
      return
    }
    settled = true
    toast.dismiss(toastId)
    onSend()
  }, UNDO_SEND_MS)
}
