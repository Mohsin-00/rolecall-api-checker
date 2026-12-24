import { useCallback, useEffect, useRef, useState } from 'react'

export class ApiError extends Error {
  status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

async function request<T>(method: string, path: string, body?: unknown, fileName?: string): Promise<T> {
  let response: Response
  try {
    response = await fetch(`/api${path}`, {
      method,
      headers:
        fileName !== undefined
          ? { 'content-type': 'application/octet-stream', 'x-file-name': encodeURIComponent(fileName) }
          : body === undefined ? {} : { 'content-type': 'application/json' },
      body: fileName !== undefined ? (body as Blob) : body === undefined ? undefined : JSON.stringify(body),
    })
  } catch {
    throw new ApiError(0, 'Rolecall could not be reached. Check your connection and try again.')
  }
  const data = await response.json().catch(() => null)
  if (!response.ok) throw new ApiError(response.status, data?.error ?? 'Something went wrong. Try again.')
  return data as T
}

export const api = {
  get: <T>(path: string) => request<T>('GET', path),
  post: <T>(path: string, body: unknown = {}) => request<T>('POST', path, body),
  put: <T>(path: string, body: unknown) => request<T>('PUT', path, body),
  patch: <T>(path: string, body: unknown) => request<T>('PATCH', path, body),
  delete: <T>(path: string) => request<T>('DELETE', path),
  upload: <T>(path: string, file: File) => request<T>('POST', path, file, file.name),
}

export const messageOf = (error: unknown) => (error instanceof Error ? error.message : 'Something went wrong. Try again.')

/** Loads one address. Keeps showing the previous data while it reloads the same address. */
export function useData<T>(path: string | null) {
  const [state, setState] = useState<{ path: string | null; data: T | null; error: string | null }>({ path: null, data: null, error: null })
  const latest = useRef(path)
  latest.current = path

  const reload = useCallback(async () => {
    if (!path) return
    try {
      const data = await api.get<T>(path)
      if (latest.current === path) setState({ path, data, error: null })
    } catch (error) {
      if (latest.current === path) setState((old) => ({ path, data: old.path === path ? old.data : null, error: messageOf(error) }))
    }
  }, [path])

  useEffect(() => {
    void reload()
  }, [reload])

  const current = state.path === path
  return { data: current ? state.data : null, error: current ? state.error : null, reload }
}
