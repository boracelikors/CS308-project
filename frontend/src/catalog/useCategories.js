import { useCallback, useEffect, useState } from 'react'
import { apiRequest } from '../api/request.js'

// Active categories from GET /categories, for the catalogue filter.
// Contract: docs/sprint-4-catalogue-management.md
// Returns { status: 'loading' | 'ready' | 'error', categories: [{ id, name }], reload }
export function useCategories() {
  const [state, setState] = useState({ status: 'loading', categories: [] })
  const [version, setVersion] = useState(0)

  useEffect(() => {
    const controller = new AbortController()
    apiRequest('/categories', { signal: controller.signal }).then(
      ({ categories }) =>
        setState(Array.isArray(categories) ? { status: 'ready', categories } : { status: 'error', categories: [] }),
      (error) => {
        if (error?.name !== 'AbortError') setState({ status: 'error', categories: [] })
      },
    )
    return () => controller.abort()
  }, [version])

  const reload = useCallback(() => {
    setState({ status: 'loading', categories: [] })
    setVersion((v) => v + 1)
  }, [])

  return { ...state, reload }
}
