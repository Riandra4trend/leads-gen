import axios, { isAxiosError, type AxiosResponse } from 'axios'

export const apiClient = axios.create({
  baseURL: '/api',
  headers: { 'Content-Type': 'application/json' },
})

export const FEATURE_UNAVAILABLE = 'This feature is not available on this server'

type TLocation = { pathname: string; search: string }

type TErrorBody = {
  error?: string
  code?: string
  details?: { fields?: Record<string, string> }
}

export function rejectHtmlResponse(response: AxiosResponse): AxiosResponse | Promise<never> {
  const type = String(response.headers['content-type'] ?? '')
  if (type.includes('text/html')) {
    return Promise.reject(new Error(FEATURE_UNAVAILABLE))
  }
  return response
}

export function loginUrl(location: TLocation): string {
  return `/login?next=${encodeURIComponent(location.pathname + location.search)}`
}

export function createUnauthorizedHandler(
  navigate: (url: string) => void,
  currentLocation: () => TLocation,
) {
  let redirecting = false
  return (error: unknown): Promise<never> => {
    const location = currentLocation()
    if (
      isAxiosError(error) &&
      error.response?.status === 401 &&
      !location.pathname.startsWith('/login')
    ) {
      if (!redirecting) {
        redirecting = true
        navigate(loginUrl(location))
      }
      return new Promise<never>(() => {})
    }
    return Promise.reject(error)
  }
}

apiClient.interceptors.response.use(
  rejectHtmlResponse,
  createUnauthorizedHandler(
    (url) => window.location.assign(url),
    () => window.location,
  ),
)

export function errorMessage(error: unknown): string {
  if (isAxiosError<{ error?: string }>(error)) {
    return error.response?.data?.error ?? error.message
  }
  if (error instanceof Error) {
    return error.message
  }
  return 'Something went wrong'
}

export function errorFields(error: unknown): Record<string, string> {
  if (isAxiosError<TErrorBody>(error)) {
    return error.response?.data?.details?.fields ?? {}
  }
  return {}
}

export function errorCode(error: unknown): string | null {
  if (isAxiosError<TErrorBody>(error)) {
    return error.response?.data?.code ?? null
  }
  return null
}

export function errorDetails<T>(error: unknown): Partial<T> {
  if (isAxiosError<{ details?: Partial<T> }>(error)) {
    return error.response?.data?.details ?? {}
  }
  return {}
}
