import { useState } from 'react'
import { authLabel, levelLabel } from '../../../shared/labels.ts'
import { api, useData } from '../api.ts'
import { useProject } from '../components/shell.tsx'
import { Confirm, Dialog, Field, Loading, Notice, useTask, useTitle, useToast, When } from '../components/ui.tsx'
import { useUser } from '../session.tsx'
import type { LoginInfo } from './Access.tsx'

const kinds = ['login', 'bearer', 'basic', 'header', 'cookie'] as const
type Kind = (typeof kinds)[number]

export function Logins() {
  const { project, reload: reloadProject } = useProject()
  useTitle(`Test logins, ${project.name}`)
  const user = useUser()
  const toast = useToast()
  const path = `/projects/${project.id}`
  const { data, error, reload } = useData<{ logins: LoginInfo[] }>(`${path}/access`)
  const [editing, setEditing] = useState<LoginInfo | 'new' | null>(null)
  const [deleting, setDeleting] = useState<LoginInfo | null>(null)
  const [tested, setTested] = useState<Record<string, { ok: boolean; message: string }>>({})
  if (!data) return <Loading error={error} />
  const logins = data.logins.filter((login) => login.authType !== 'none')
  const refresh = async () => {
    await Promise.all([reload(), reloadProject()])
  }
  const test = async (login: LoginInfo) => {
    const result = await api.post<{ ok: boolean; message: string }>(`${path}/logins/${login.id}/test`).catch((cause: Error) => ({ ok: false, message: cause.message }))
    setTested((old) => ({ ...old, [login.id]: result }))
  }

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Test logins</h1>
          <p>One for each role in your API. Use test accounts, never real customers. A visitor without a login is always checked as well.</p>
        </div>
        {user.canEdit && logins.length > 0 && <button type="button" className="button primary" onClick={() => setEditing('new')}>Add a login</button>}
      </div>
      {logins.length === 0 ? (
        <div className="empty">
          <h2>No test logins yet</h2>
          <p>Start with your most powerful role and your least powerful one. The gap between them is where most mistakes are.</p>
          {user.canEdit && <div className="actions"><button type="button" className="button primary" onClick={() => setEditing('new')}>Add a login</button></div>}
        </div>
      ) : (
        <table className="rows stack">
          <thead><tr><th>Name</th><th>Level</th><th>How it signs in</th><th>Saved</th><th><span className="sr">Actions</span></th></tr></thead>
          <tbody>
            {logins.map((login) => {
              const expired = login.expiresAt && Date.parse(login.expiresAt) < Date.now()
              return (
                <tr key={login.id}>
                  <td><strong>{login.name}</strong></td>
                  <td data-label="Level">{levelLabel[login.level]}</td>
                  <td data-label="Sign-in">
                    {authLabel[login.authType]}
                    {login.detail && <div className="muted small mono">{login.detail}</div>}
                    {login.expiresAt && <div className={`small ${expired ? '' : 'muted'}`} style={expired ? { color: 'var(--red)' } : undefined}>{expired ? 'Expired' : 'Expires'} <When at={login.expiresAt} /></div>}
                    {tested[login.id] && <div className="small" style={{ color: tested[login.id].ok ? 'var(--green)' : 'var(--red)', fontWeight: 600 }}>{tested[login.id].message}</div>}
                  </td>
                  <td data-label="Saved"><When at={login.updatedAt} time={false} /></td>
                  <td className="right">
                    {user.canEdit && (
                      <span className="actions">
                        <button type="button" className="link" onClick={() => test(login)}>Try it</button>
                        <button type="button" className="link" onClick={() => setEditing(login)}>Edit</button>
                        <button type="button" className="link danger" onClick={() => setDeleting(login)}>Delete</button>
                      </span>
                    )}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      )}
      <p className="hint" style={{ marginTop: 20, maxWidth: 680 }}>
        To find out whether one customer can open another customer’s records, add two logins of the same level, use the first one’s record as the sample value, and set the second one to deny.
      </p>
      {editing && (
        <LoginForm
          path={path}
          login={editing === 'new' ? null : editing}
          onClose={() => setEditing(null)}
          onDone={async () => {
            await refresh()
            setEditing(null)
            toast('Login saved.')
          }}
        />
      )}
      {deleting && (
        <Confirm title={`Delete ${deleting.name}?`} action="Delete the login" onClose={() => setDeleting(null)} onConfirm={async () => {
          await api.delete(`${path}/logins/${deleting.id}`)
          await refresh()
          setDeleting(null)
        }}>
          Its rules are deleted with it. Results of earlier checks stay.
        </Confirm>
      )}
    </>
  )
}

function LoginForm({ path, login, onClose, onDone }: { path: string; login: LoginInfo | null; onClose: () => void; onDone: () => Promise<void> }) {
  const [kind, setKind] = useState<Kind>((login?.authType as Kind) ?? 'login')
  const task = useTask()
  const kept = login?.authType === kind
  const saved = kept ? 'Saved. Leave empty to keep it.' : undefined
  return (
    <Dialog title={login ? `Edit ${login.name}` : 'Add a test login'} onClose={onClose}>
      <form
        className="form"
        autoComplete="off"
        onSubmit={(event) => {
          event.preventDefault()
          const { name, level, ...secret } = Object.fromEntries(new FormData(event.currentTarget)) as Record<string, string>
          void task.run(async () => {
            const body = { name, level: level || undefined, authType: kind, secret }
            await (login ? api.patch(`${path}/logins/${login.id}`, body) : api.post(`${path}/logins`, body))
            await onDone()
          })
        }}
      >
        <div className="pair">
          <Field label="Name"><input name="name" defaultValue={login?.name} required maxLength={40} placeholder="Customer" /></Field>
          <Field label="Level">
            <select name="level" defaultValue={login?.level ?? ''}>
              {!login && <option value="">Work it out from the name</option>}
              <option value="admin">{levelLabel.admin}</option>
              <option value="staff">{levelLabel.staff}</option>
              <option value="user">{levelLabel.user}</option>
            </select>
          </Field>
        </div>
        <Field label="How it signs in">
          <select value={kind} onChange={(event) => setKind(event.target.value as Kind)}>
            {kinds.map((value) => <option key={value} value={value}>{authLabel[value]}</option>)}
          </select>
        </Field>
        {kind === 'login' && (
          <>
            <Field label="Sign-in path" hint="Called with POST at the start of every check, so the token is always fresh."><input name="loginPath" className="mono" defaultValue={kept ? login?.detail?.replace('POST ', '') : '/auth/login'} spellCheck={false} /></Field>
            <Field label="What to send, as JSON" hint={saved}><textarea name="loginBody" className="mono" rows={3} spellCheck={false} placeholder={'{ "email": "admin@example.com", "password": "..." }'} /></Field>
            <Field label="Where the token is in the answer" hint="For example token, or data.accessToken."><input name="tokenPath" className="mono" placeholder={kept ? 'Saved' : 'token'} spellCheck={false} /></Field>
          </>
        )}
        {kind === 'bearer' && <Field label="Token" hint={saved}><textarea name="token" className="mono" rows={3} spellCheck={false} placeholder="eyJhbGciOi..." /></Field>}
        {kind === 'basic' && (
          <div className="pair">
            <Field label="User name" hint={saved}><input name="username" autoComplete="off" /></Field>
            <Field label="Password" hint={saved}><input name="password" type="password" autoComplete="new-password" /></Field>
          </div>
        )}
        {kind === 'header' && (
          <div className="pair">
            <Field label="Header name" hint={saved}><input name="headerName" className="mono" placeholder="X-Api-Key" spellCheck={false} /></Field>
            <Field label="Value" hint={saved}><input name="headerValue" className="mono" spellCheck={false} autoComplete="off" /></Field>
          </div>
        )}
        {kind === 'cookie' && <Field label="Cookie" hint={saved ?? 'Everything after "Cookie:" in the request.'}><textarea name="cookie" className="mono" rows={3} spellCheck={false} placeholder="session=..." /></Field>}
        {(kind === 'bearer' || kind === 'login') && (
          <Field label="An expired token, if you have one" hint={login?.hasExpiredToken && kept ? 'Saved. Leave empty to keep it.' : 'Lets a check find out whether old tokens are still accepted. Not needed when the signing secret is saved in Settings.'}>
            <textarea name="expiredToken" className="mono" rows={2} spellCheck={false} />
          </Field>
        )}
        <p className="hint">Stored encrypted, and never shown again.</p>
        {task.error && <Notice kind="bad">{task.error}</Notice>}
        <div className="actions"><button className="button primary" disabled={task.busy}>Save login</button><button type="button" className="button" onClick={onClose}>Cancel</button></div>
      </form>
    </Dialog>
  )
}
