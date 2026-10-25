import { useEffect } from 'react'

export function useDocumentTitle(title: string | null) {
  useEffect(() => {
    if (title === null) {
      return undefined
    }
    const previous = document.title
    document.title = title
    return () => {
      document.title = previous
    }
  }, [title])
}
