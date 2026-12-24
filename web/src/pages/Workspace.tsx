import { useState } from 'react'
import { useNavigate } from 'react-router'
import type { Change, WorkspaceRole } from '../../../shared/types.ts'
import { api, messageOf, useData } from '../api.ts'
import { WhatsAppLink } from '../components/share.tsx'
import type { Project } from '../components/shell.tsx'
import { Confirm, Copyable, Dialog, Field, Loading, Notice, useTask, useTitle, useToast, When } from '../components/ui.tsx'
import { useSession, useUser } from '../session.tsx'

interface HistoryEntry {
  id: number
  projectName: string | null
  person: string
  action: string
  changes: Change[]
  at: string
}

interface HistoryPage {
  entries: HistoryEntry[]
  more: boolean
  people: string[]
}

function Changes({ changes }: { changes: Change[] }) {
  const [all, setAll] = useState(false)
  const shown = all ? changes : changes.slice(0, 5)
  return (
    <>
      <ul className="diff">
        {shown.map((change, index) => (
          <li key={index}>
            <span className="field-name">{change.field}:</span>
            {change.from !== null && <del>{change.from}</del>}
            {change.to !== null ? <ins>{change.to}</ins> : <span className="muted">removed</span>}
          </li>
        ))}
      </ul>
      {changes.length > shown.length && <button type="button" className="link small" onClick={() => setAll(true)}>Show {changes.length - shown.length} more</button>}
    </>
  )
}

export function History() {
  useTitle('History')
  const [project, setProject] = useState('')
  const [person, setPerson] = useState('')
  const [older, setOlder] = useState<{ key: string; entries: HistoryEntry[]; more: boolean }>({ key: '', entries: [], more: false })
  const [failed, setFailed] = useState<string | null>(null)
  const key = new URLSearchParams({ project, person }).toString()
  const { data, error } = useData<HistoryPage>(`/history?${key}`)
  const { data: list } = useData<{ projects: Project[] }>('/projects')
  const extra = older.key === key ? older : { entries: [], more: data?.more ?? false }
  const entries = [...(data?.entries ?? []), ...extra.entries]
  const loadMore = async () => {
    try {
      const page = await api.get<HistoryPage>(`/history?${key}&before=${entries[entries.length - 1].id}`)
      setOlder({ key, entries: [...extra.entries, ...page.entries], more: page.more })
    } catch (cause) {
      setFailed(messageOf(cause))
    }
  }
  return (
    <main className="page">
      <div className="page-head">
        <div><h1>History</h1><p>Who changed what, and what it was before. Entries cannot be edited or deleted.</p></div>
        <a className="button" href={`/api/history.xlsx?${key}`} download>Export to Excel</a>
      </div>
      <div className="toolbar">
        <select aria-label="Project" value={project} onChange={(event) => setProject(event.target.value)}>
          <option value="">All projects</option>
          {list?.projects.map((entry) => <option key={entry.id} value={entry.id}>{entry.name}</option>)}
        </select>
        <select aria-label="Person" value={person} onChange={(event) => setPerson(event.target.value)}>
          <option value="">Everyone</option>
          {data?.people.map((name) => <option key={name}>{name}</option>)}
        </select>
      </div>
      {!data ? <Loading error={error} /> : entries.length === 0 ? <p className="muted">Nothing here yet.</p> : (
        <table className="stack">
          <thead><tr><th>When</th><th>Who</th><th>What</th><th>Project</th></tr></thead>
          <tbody>
            {entries.map((entry) => (
              <tr key={entry.id}>
                <td className="muted"><When at={entry.at} /></td>
                <td className="nowrap">{entry.person}</td>
                <td>{entry.action}{entry.changes.length > 0 && <Changes changes={entry.changes} />}</td>
                <td className="muted">{entry.projectName}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {failed && <Notice kind="bad">{failed}</Notice>}
      {extra.more && <p style={{ marginTop: 20 }}><button type="button" className="button" onClick={loadMore}>Show older entries</button></p>}
    </main>
  )
}

interface PeopleData {
  people: { id: string; name: string; email: string; role: WorkspaceRole; joinedAt: string; lastSeenAt: string | null }[]
  invites: { id: string; email: string | null; role: WorkspaceRole; createdBy: string; expiresAt: string }[]
}

const roleText = {
  owner: 'Owner: everything, including people and deleting projects',
  staff: 'Staff: change rules and logins, run checks',
  viewer: 'Viewer: read results and download reports',
}

export function People() {
  useTitle('People')
  const user = useUser()
  const { refresh } = useSession()
  const { data, error, reload } = useData<PeopleData>('/people')
  const [inviting, setInviting] = useState(false)
  const [removing, setRemoving] = useState<PeopleData['people'][number] | null>(null)
  const task = useTask()
  if (!data) return <main className="page"><Loading error={error} /></main>
  return (
    <main className="page">
      <div className="page-head">
        <div><h1>People</h1><p>Who can use {user.workspaceName}.</p></div>
        {user.isOwner && <button type="button" className="button primary" onClick={() => setInviting(true)}>Invite someone</button>}
      </div>
      {task.error && <div style={{ marginBottom: 16 }}><Notice kind="bad">{task.error}</Notice></div>}
      <table className="rows stack">
        <thead><tr><th>Name</th><th>Role</th><th>Joined</th><th>Last here</th><th><span className="sr">Actions</span></th></tr></thead>
        <tbody>
          {data.people.map((person) => (
            <tr key={person.id}>
              <td><strong>{person.name}</strong>{person.id === user.id && <span className="muted"> (you)</span>}<div className="muted small">{person.email}</div></td>
              <td>
                {user.isOwner ? (
                  <select aria-label={`Role of ${person.name}`} value={person.role} disabled={task.busy} style={{ width: 'auto' }} onChange={(event) => task.run(async () => {
                    await api.patch(`/people/${person.id}`, { role: event.target.value })
                    await Promise.all([reload(), refresh()])
                  })}>
                    <option value="owner">Owner</option><option value="staff">Staff</option><option value="viewer">Viewer</option>
                  </select>
                ) : <span style={{ textTransform: 'capitalize' }}>{person.role}</span>}
              </td>
              <td data-label="Joined"><When at={person.joinedAt} time={false} /></td>
              <td data-label="Last here">{person.lastSeenAt ? <When at={person.lastSeenAt} time={false} /> : <span className="muted">Not yet</span>}</td>
              <td className="right">{user.isOwner && person.id !== user.id && <button type="button" className="link danger" onClick={() => setRemoving(person)}>Remove</button>}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {data.invites.length > 0 && (
        <section className="section">
          <h2>Invitations not used yet</h2>
          <table className="rows stack">
            <thead><tr><th>For</th><th>Role</th><th>Invited by</th><th>Works until</th><th><span className="sr">Actions</span></th></tr></thead>
            <tbody>
              {data.invites.map((invite) => (
                <tr key={invite.id}>
                  <td>{invite.email ?? 'Anyone with the link'}</td>
                  <td style={{ textTransform: 'capitalize' }}>{invite.role}</td>
                  <td data-label="Invited by">{invite.createdBy}</td>
                  <td data-label="Works until"><When at={invite.expiresAt} time={false} /></td>
                  <td className="right">{user.isOwner && <button type="button" className="link danger" disabled={task.busy} onClick={() => task.run(async () => {
                    await api.delete(`/people/invites/${invite.id}`)
                    await reload()
                  })}>Cancel</button>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}
      {inviting && <Invite onClose={() => setInviting(false)} onDone={reload} />}
      {removing && (
        <Confirm title={`Remove ${removing.name}?`} action="Remove" onClose={() => setRemoving(null)} onConfirm={async () => {
          await api.delete(`/people/${removing.id}`)
          await reload()
          setRemoving(null)
        }}>
          They are signed out at once and can no longer open this workspace. What they did stays in the history.
        </Confirm>
      )}
    </main>
  )
}

function Invite({ onClose, onDone }: { onClose: () => void; onDone: () => Promise<void> }) {
  const user = useUser()
  const task = useTask()
  const [made, setMade] = useState<{ link: string; mail: { status: string; error: string | null } | null } | null>(null)
  return (
    <Dialog title="Invite someone" onClose={onClose}>
      {made ? (
        <div className="form">
          {made.mail && <Notice kind={made.mail.status === 'sent' ? 'good' : 'warn'}>{made.mail.status === 'sent' ? 'The invitation was emailed.' : `The email was not sent. ${made.mail.error ?? ''} Send the link yourself.`}</Notice>}
          <div className="field"><span>Invitation link</span><Copyable value={made.link} /><small>Works once, for 7 days. It is not shown again after you close this.</small></div>
          <div className="actions">
            <WhatsAppLink primary label="Send on WhatsApp" text={`You are invited to ${user.workspaceName} on Rolecall. Create your account here:\n${made.link}`} />
            <button type="button" className="button" onClick={onClose}>Done</button>
          </div>
        </div>
      ) : (
        <form
          className="form"
          onSubmit={(event) => {
            event.preventDefault()
            const input = Object.fromEntries(new FormData(event.currentTarget))
            void task.run(async () => {
              setMade(await api.post('/people/invites', input))
              await onDone()
            })
          }}
        >
          <fieldset className="field">
            <legend>Role</legend>
            {(['viewer', 'staff', 'owner'] as const).map((role) => (
              <label className="check" key={role}><input type="radio" name="role" value={role} defaultChecked={role === 'viewer'} /><span>{roleText[role]}</span></label>
            ))}
          </fieldset>
          <Field label="Email" hint="Leave it empty to get a link you can send yourself."><input name="email" type="email" /></Field>
          {task.error && <Notice kind="bad">{task.error}</Notice>}
          <div className="actions"><button className="button primary" disabled={task.busy}>Make the invitation</button></div>
        </form>
      )}
    </Dialog>
  )
}

export function Account() {
  useTitle('Your account')
  const user = useUser()
  const { refresh } = useSession()
  const navigate = useNavigate()
  const toast = useToast()
  const name = useTask()
  const password = useTask()
  const leave = useTask()
  return (
    <main className="page">
      <div className="page-head">
        <div><h1>Your account</h1><p>{user.email}, {user.role} of {user.workspaceName}</p></div>
        <button type="button" className="button" disabled={leave.busy} onClick={() => leave.run(async () => {
          await api.post('/auth/logout')
          navigate('/')
          await refresh()
        })}>Sign out</button>
      </div>
      <form className="form narrow" onSubmit={(event) => {
        event.preventDefault()
        const input = Object.fromEntries(new FormData(event.currentTarget))
        void name.run(async () => {
          await api.patch('/me', input)
          await refresh()
          toast('Name saved.')
        })
      }}>
        <Field label="Name"><input name="name" defaultValue={user.name} required maxLength={80} autoComplete="name" /></Field>
        {name.error && <Notice kind="bad">{name.error}</Notice>}
        <div className="actions"><button className="button" disabled={name.busy}>Save name</button></div>
      </form>
      {!user.isDemo && (
        <section className="section">
          <h2>Change your password</h2>
          <form className="form narrow" onSubmit={(event) => {
            event.preventDefault()
            const form = event.currentTarget
            void password.run(async () => {
              await api.post('/me/password', Object.fromEntries(new FormData(form)))
              form.reset()
              toast('Password changed. Other devices were signed out.')
            })
          }}>
            <Field label="Current password"><input name="current" type="password" autoComplete="current-password" required /></Field>
            <Field label="New password" hint="At least 10 characters."><input name="password" type="password" autoComplete="new-password" minLength={10} required /></Field>
            {password.error && <Notice kind="bad">{password.error}</Notice>}
            <div className="actions"><button className="button" disabled={password.busy}>Change password</button></div>
          </form>
        </section>
      )}
    </main>
  )
}
