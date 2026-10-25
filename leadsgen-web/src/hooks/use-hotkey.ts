import { useEffect, useEffectEvent } from 'react'

export function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) {
    return false
  }
  if (target.isContentEditable) {
    return true
  }
  return target.closest("input, textarea, select, [contenteditable='true']") !== null
}

export function useHotkey(key: string, onPress: () => void, enabled = true) {
  const handleKeyDown = useEffectEvent((event: KeyboardEvent) => {
    if (event.repeat || event.metaKey || event.ctrlKey || event.altKey) {
      return
    }
    if (isEditableTarget(event.target) || event.key.toLowerCase() !== key) {
      return
    }
    event.preventDefault()
    onPress()
  })

  useEffect(() => {
    if (!enabled) {
      return undefined
    }
    const listener = (event: KeyboardEvent) => handleKeyDown(event)
    window.addEventListener('keydown', listener)
    return () => window.removeEventListener('keydown', listener)
  }, [enabled])
}
