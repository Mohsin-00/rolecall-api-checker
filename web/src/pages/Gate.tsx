import { useState, type FormEvent, type ReactNode } from 'react'
import { Link, Navigate, useNavigate, useParams, useSearchParams } from 'react-router'
import { api, useData } from '../api.ts'
import { Field, Loading, Logo, Notice, useTask, useTitle } from '../components/ui.tsx'
import { useSession } from '../session.tsx'

export function Gate({ children }: { children: ReactNode }) {
  return (
    <div className="gate">
      <header className="bar"><div className="bar-inner"><Link to="/" className="brand"><Logo /> Rolecall</Link></div></header>
      <main>{children}</main>
    </div>
  )
}

/** Reads a form into an object, posts it, then loads the new session. */
function useGateForm(path: string, extra: Record<string, string> = {}, next = '/app') {
  const { refresh } = useSession()
  const navigate = useNavigate()
  const task = useTask()
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const input = Object.fromEntries(new FormData(event.currentTarget))
    void task.run(async () => {
      await api.post(path, { ...input, ...extra })
      await refresh()
      navigate(next, { replace: true })
    })
  }
  return { ...task, submit }
}

const NewPassword = ({ label = 'Password' }: { label?: string }) => (
  <Field label={label} hint="At least 10 characters."><input name="password" type="password" autoComplete="new-password" minLength={10} required /></Field>
)

export function SignIn() {
  useTitle('Sign in')
  const { user } = useSession()
  const [query] = useSearchParams()
  const wanted = query.get('next') ?? ''
  const next = /^\/app(\/|$|\?)/.test(wanted) ? wanted : '/app'
  const form = useGateForm('/auth/login', {}, next)
  if (user && !user.isDemo) return <Navigate to={next} replace />
  return (
    <Gate>
      <h1>Sign in</h1>
      <p>Use the email you signed up with.</p>
      <form className="form" onSubmit={form.submit}>
        <Field label="Email"><input name="email" type="email" autoComplete="username" required autoFocus /></Field>
        <Field label="Password"><input name="password" type="password" autoComplete="current-password" required /></Field>
        {form.error && <Notice kind="bad">{form.error}</Notice>}
        <div className="actions">
          <button className="button primary" disabled={form.busy}>Sign in</button>
          <Link to="/forgot">Forgot your password?</Link>
        </div>
      </form>
      <p className="after">No account yet? <Link to="/signup">Create one</Link></p>
    </Gate>
  )
}

export function SignUp() {
  useTitle('Create an account')
  const form = useGateForm('/auth/signup')
  return (
    <Gate>
      <h1>Create an account</h1>
      <p>This makes a workspace with you as its owner. You can invite staff and viewers after.</p>
      <form className="form" onSubmit={form.submit}>
        <Field label="Your name"><input name="name" autoComplete="name" maxLength={80} required autoFocus /></Field>
        <Field label="Email"><input name="email" type="email" autoComplete="username" required /></Field>
        <NewPassword />
        <Field label="Workspace name" hint="Your company or team."><input name="workspace" autoComplete="organization" maxLength={80} required /></Field>
        {form.error && <Notice kind="bad">{form.error}</Notice>}
        <div className="actions"><button className="button primary" disabled={form.busy}>Create account</button></div>
      </form>
      <p className="after">
        Joining a team that already uses Rolecall? Ask its owner for an invitation link. <Link to="/signin">Sign in</Link> if you have an account.
      </p>
    </Gate>
  )
}

const may = { owner: 'manage everything, including people', staff: 'change rules and run checks', viewer: 'read results and download reports' }

export function Join() {
  useTitle('Join a workspace')
  const { token } = useParams()
  const { data, error } = useData<{ workspace: string; role: keyof typeof may; email: string | null; invitedBy: string }>(`/invites/${token}`)
  const form = useGateForm(`/invites/${token}`, data?.email ? { email: data.email } : {})
  if (!data) return <Gate><Loading error={error} /></Gate>
  return (
    <Gate>
      <h1>Join {data.workspace}</h1>
      <p>{data.invitedBy} invited you as {data.role}. You will be able to {may[data.role]}.</p>
      <form className="form" onSubmit={form.submit}>
        <Field label="Your name"><input name="name" autoComplete="name" maxLength={80} required autoFocus /></Field>
        <Field label="Email"><input name="email" type="email" autoComplete="username" required defaultValue={data.email ?? ''} disabled={Boolean(data.email)} /></Field>
        <NewPassword />
        {form.error && <Notice kind="bad">{form.error}</Notice>}
        <div className="actions"><button className="button primary" disabled={form.busy}>Join workspace</button></div>
      </form>
    </Gate>
  )
}

export function Forgot() {
  useTitle('Reset your password')
  const { mailConfigured, ready } = useSession()
  const [sent, setSent] = useState(false)
  const task = useTask()
  return (
    <Gate>
      <h1>Reset your password</h1>
      <p>We email you a link that works for one hour.</p>
      {sent ? (
        <Notice kind="good">If there is an account with that email, the link is on its way.</Notice>
      ) : (
        <form
          className="form"
          onSubmit={(event) => {
            event.preventDefault()
            const { email } = Object.fromEntries(new FormData(event.currentTarget))
            void task.run(async () => {
              await api.post('/auth/forgot', { email })
              setSent(true)
            })
          }}
        >
          {ready && !mailConfigured && <Notice kind="warn">This installation has no mail server yet, so the link is only written to the server log in development.</Notice>}
          <Field label="Email"><input name="email" type="email" autoComplete="username" required autoFocus /></Field>
          {task.error && <Notice kind="bad">{task.error}</Notice>}
          <div className="actions"><button className="button primary" disabled={task.busy}>Email me a link</button></div>
        </form>
      )}
      <p className="after"><Link to="/signin">Back to sign in</Link></p>
    </Gate>
  )
}

export function Reset() {
  useTitle('Choose a new password')
  const { token } = useParams()
  const form = useGateForm('/auth/reset', { token: token ?? '' })
  return (
    <Gate>
      <h1>Choose a new password</h1>
      <p>You will be signed out everywhere else.</p>
      <form className="form" onSubmit={form.submit}>
        <NewPassword label="New password" />
        {form.error && <Notice kind="bad">{form.error}</Notice>}
        <div className="actions"><button className="button primary" disabled={form.busy}>Save password</button></div>
      </form>
    </Gate>
  )
}
