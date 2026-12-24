import { createContext, Fragment, useCallback, useContext, useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { messageOf } from '../api.ts'

export function Logo() {
  return (
    <svg viewBox="0 0 20 20" aria-hidden="true">
      <path fill="currentColor" d="M0 0h8v8H0zM12 0h8v8h-8zM0 12h8v8H0z" />
      <path fill="none" stroke="currentColor" strokeWidth="2" d="M13 13h6v6h-6z" />
    </svg>
  )
}

export function WhatsAppIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" fill="currentColor">
      <path d="M12 2a10 10 0 0 0-8.6 15.1L2 22l5-1.3A10 10 0 1 0 12 2Zm0 18.2c-1.6 0-3.1-.4-4.4-1.2l-.3-.2-3 .8.8-2.9-.2-.3A8.2 8.2 0 1 1 12 20.200Zm4.500-6.100c-.2-.1-1.500-.7-1.700-.8-.2-.1-.4-.1-.6.1l-.8 1c-.1.2-.3.2-.5.1a6.700 6.700 0 0 1-3.300-2.900c-.3-.4.2-.4.700-1.300.1-.2 0-.3 0-.5l-.800-1.800c-.2-.5-.4-.4-.6-.4h-.5c-.2 0-.5.1-.7.3-.3.3-1 .9-1 2.300s1 2.700 1.200 2.900c.1.200 2 3.100 4.900 4.300 1.800.8 2.500.8 3.400.7.500-.1 1.500-.6 1.800-1.200.2-.6.2-1.100.1-1.200 0-.1-.2-.2-.4-.300Z" />
    </svg>
  )
}

export function useTitle(title: string) {
  useEffect(() => {
    document.title = title === 'Rolecall' ? title : `${title} | Rolecall`
  }, [title])
}

const dateFormat = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })
const timeFormat = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })

export function When({ at, time = true }: { at: string; time?: boolean }) {
  return <time dateTime={at} className="nowrap">{formatWhen(at, time)}</time>
}

export const formatWhen = (at: string, time = true) => (time ? timeFormat : dateFormat).format(new Date(at))

export function Field({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <label className="field">
      <span>{label}</span>
      {children}
      {hint && <small>{hint}</small>}
    </label>
  )
}

export function Notice({ kind = '', children }: { kind?: '' | 'bad' | 'warn' | 'good'; children: ReactNode }) {
  return <div className={`notice ${kind}`} role={kind === 'bad' ? 'alert' : undefined}>{children}</div>
}

export function Loading({ error }: { error?: string | null }) {
  if (error) return <Notice kind="bad">{error}</Notice>
  return <Late>Loading…</Late>
}

/** Only says "Loading" when it takes long enough to notice. */
function Late({ children }: { children: ReactNode }) {
  const [show, setShow] = useState(false)
  useEffect(() => {
    const timer = setTimeout(() => setShow(true), 300)
    return () => clearTimeout(timer)
  }, [])
  return show ? <p className="muted" role="status">{children}</p> : null
}

export function Dialog({ title, wide, onClose, children }: { title: string; wide?: boolean; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null)
  const closing = useRef(onClose)
  closing.current = onClose
  useEffect(() => {
    const dialog = ref.current!
    dialog.showModal()
    // The browser would focus the close button, and Enter would then close the dialog.
    dialog.querySelector<HTMLElement>('.dialog-body :is(input, textarea, select)')?.focus()
    return () => dialog.close()
  }, [])
  return (
    <dialog
      ref={ref}
      className={wide ? 'wide' : undefined}
      aria-label={title}
      onCancel={(event) => {
        event.preventDefault()
        closing.current()
      }}
    >
      <div className="dialog-head">
        <h2>{title}</h2>
        <button type="button" className="close" aria-label="Close" onClick={onClose}>×</button>
      </div>
      <div className="dialog-body">{children}</div>
    </dialog>
  )
}

export function Confirm({ title, children, action, onConfirm, onClose }: {
  title: string; children: ReactNode; action: string; onConfirm: () => Promise<void>; onClose: () => void
}) {
  const task = useTask()
  return (
    <Dialog title={title} onClose={onClose}>
      <p>{children}</p>
      {task.error && <Notice kind="bad">{task.error}</Notice>}
      <div className="dialog-foot">
        <button type="button" className="button danger" disabled={task.busy} onClick={() => task.run(onConfirm)}>{action}</button>
        <button type="button" className="button" onClick={onClose}>Cancel</button>
      </div>
    </Dialog>
  )
}

/** Runs one thing at a time and keeps its error message next to the button that caused it. */
export function useTask() {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const alive = useRef(true)
  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])
  const run = useCallback(async (work: () => Promise<unknown>) => {
    setBusy(true)
    setError(null)
    try {
      await work()
      return true
    } catch (cause) {
      if (alive.current) setError(messageOf(cause))
      return false
    } finally {
      if (alive.current) setBusy(false)
    }
  }, [])
  return { busy, error, run, setError }
}

type Toast = (message: string, kind?: 'bad') => void
const ToastContext = createContext<Toast>(() => {})
export const useToast = () => useContext(ToastContext)

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toast, setToast] = useState<{ message: string; kind?: 'bad'; id: number } | null>(null)
  const show = useCallback<Toast>((message, kind) => setToast({ message, kind, id: Date.now() }), [])
  useEffect(() => {
    if (!toast) return
    const timer = setTimeout(() => setToast(null), toast.kind ? 7000 : 3500)
    return () => clearTimeout(timer)
  }, [toast])
  return (
    <ToastContext value={show}>
      {children}
      <div role="status">{toast && <div key={toast.id} className={`toast ${toast.kind ?? ''}`}>{toast.message}</div>}</div>
    </ToastContext>
  )
}

export async function copyText(text: string) {
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    // The clipboard API needs HTTPS. This older way also works on a plain local address.
    const area = document.createElement('textarea')
    area.value = text
    ;(document.querySelector('dialog[open]') ?? document.body).append(area)
    area.select()
    const copied = document.execCommand('copy')
    area.remove()
    return copied
  }
}

export function Copyable({ value }: { value: string }) {
  const [copied, setCopied] = useState(false)
  return (
    <div className="copy">
      <code>{value}</code>
      <button
        type="button"
        className="button"
        onClick={async () => {
          setCopied(await copyText(value))
          setTimeout(() => setCopied(false), 1800)
        }}
      >
        {copied ? 'Copied' : 'Copy'}
      </button>
    </div>
  )
}

export function FileButton({ label, accept, primary, disabled, onFile }: {
  label: string; accept: string; primary?: boolean; disabled?: boolean; onFile: (file: File) => void
}) {
  const input = useRef<HTMLInputElement>(null)
  return (
    <>
      <button type="button" className={`button ${primary ? 'primary' : ''}`} disabled={disabled} onClick={() => input.current?.click()}>{label}</button>
      <input
        ref={input}
        type="file"
        accept={accept}
        hidden
        aria-label={label}
        onChange={(event) => {
          const file = event.target.files?.[0]
          event.target.value = ''
          if (file) onFile(file)
        }}
      />
    </>
  )
}

export function Menu({ label, children }: { label: string; children: ReactNode }) {
  const ref = useRef<HTMLDetailsElement>(null)
  useEffect(() => {
    const close = (event: Event) => {
      if (event instanceof KeyboardEvent ? event.key === 'Escape' : !ref.current?.contains(event.target as Node)) ref.current?.removeAttribute('open')
    }
    document.addEventListener('click', close)
    document.addEventListener('keydown', close)
    return () => {
      document.removeEventListener('click', close)
      document.removeEventListener('keydown', close)
    }
  }, [])
  return (
    <details className="menu" ref={ref}>
      <summary className="button">{label}</summary>
      <div onClick={() => ref.current?.removeAttribute('open')}>{children}</div>
    </details>
  )
}

/** Tells the grid how many columns follow the endpoint column. */
export const columns = (count: number) => ({ '--n': count }) as CSSProperties

/** Lets a long path wrap after a slash instead of in the middle of a word. */
export function Path({ children }: { children: string }) {
  return <span className="path">{children.split(/(?<=\/)/).map((part, index) => <Fragment key={index}>{part}<wbr /></Fragment>)}</span>
}

export function Endpoint({ method, path }: { method: string; path: string }) {
  return (
    <span className="endpoint">
      <span className="verb">{method}</span>
      <Path>{path}</Path>
    </span>
  )
}
