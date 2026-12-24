import { useState } from 'react'
import { useNavigate } from 'react-router'
import { plural } from '../../../shared/labels.ts'
import { api } from '../api.ts'
import { useProject } from '../components/shell.tsx'
import { Confirm, Copyable, Field, FileButton, Notice, useTask, useTitle, useToast, When } from '../components/ui.tsx'
import { useUser } from '../session.tsx'

interface SpecReply {
  added: string[]
  removed: string[]
  total: number
  title: string
  version: string
  server: string | null
}

export function Settings() {
  const { project, reload } = useProject()
  useTitle(`Settings, ${project.name}`)
  const user = useUser()
  const toast = useToast()
  const navigate = useNavigate()
  const path = `/projects/${project.id}`
  const spec = useTask()
  const proof = useTask()
  const details = useTask()
  const writes = useTask()
  const secret = useTask()
  const [uploaded, setUploaded] = useState<SpecReply | null>(null)
  const [deleting, setDeleting] = useState(false)
  const proved = project.proof.state === 'valid'
  // A bare IP address or localhost cannot have a DNS record.
  const named = !/^(localhost|[\d.]+|\[.*\])(:\d+)?$/.test(project.host)

  return (
    <>
      <div className="page-head"><div><h1>Settings</h1>{!user.canEdit && <p>Viewers can read these, but not change them.</p>}</div></div>

      <section>
        <h2>Swagger file</h2>
        <p className="muted" style={{ marginBottom: 12 }}>
          {project.spec
            ? <>{project.spec.title}, version {project.spec.version || 'not given'}. {plural(project.counts.endpoints, 'endpoint')}, uploaded <When at={project.spec.uploadedAt} time={false} />. Rules stay when you upload a newer one.</>
            : 'JSON or YAML, Swagger 2 or OpenAPI 3.'}
        </p>
        {user.canEdit && (
          <FileButton
            label={project.spec ? 'Upload a newer file' : 'Choose a file'}
            accept=".json,.yaml,.yml"
            primary={!project.spec}
            disabled={spec.busy}
            onFile={(file) => spec.run(async () => {
              setUploaded(await api.upload<SpecReply>(`${path}/spec`, file))
              await reload()
            })}
          />
        )}
        {spec.error && <div style={{ marginTop: 14 }}><Notice kind="bad">{spec.error}</Notice></div>}
        {uploaded && (
          <div style={{ marginTop: 14 }}>
            <Notice kind="good">
              {uploaded.title} {uploaded.version} has {plural(uploaded.total, 'endpoint')}: {uploaded.added.length} new, {uploaded.removed.length} gone.
              {uploaded.server && uploaded.server.replace(/\/$/, '') !== project.baseUrl && <> The file gives its address as <code>{uploaded.server}</code>. Checks go to <code>{project.baseUrl}</code>.</>}
            </Notice>
          </div>
        )}
      </section>

      <section className="section">
        <h2>Proof of ownership</h2>
        {proved ? (
          <p className="muted">
            {project.host} was confirmed with a {project.proof.method === 'dns' ? 'DNS record' : 'file'} on <When at={project.proof.checkedAt!} time={false} />. Leave it in place. It is checked again every {project.proof.days} days.
          </p>
        ) : (
          <div className="proof" style={{ maxWidth: 680 }}>
            <p className="muted">Nothing is sent to {project.host} until this is done.{named && ' Use one of the two ways, whichever is easier.'}</p>
            <div className="field">
              <span>A file on the server</span>
              <small>Put this code in a text file at the address below.</small>
              <Copyable value={project.proof.fileUrl} />
              <Copyable value={project.proof.code} />
            </div>
            {named && (
              <div className="field">
                <span>Or a DNS record</span>
                <small>Add a TXT record with this name, and the same code as its value.</small>
                <Copyable value={project.proof.dnsName} />
              </div>
            )}
            {proof.error && <Notice kind="bad">{proof.error}</Notice>}
            {user.canEdit && (
              <div className="actions">
                <button type="button" className="button primary" disabled={proof.busy} onClick={() => proof.run(async () => {
                  await api.post(`${path}/verify`)
                  await reload()
                  toast('Ownership confirmed.')
                })}>{proof.busy ? 'Looking for the code…' : 'Check now'}</button>
              </div>
            )}
          </div>
        )}
      </section>

      <section className="section">
        <h2>Name and address</h2>
        <form
          key={`${project.name}${project.baseUrl}`}
          onSubmit={(event) => {
            event.preventDefault()
            const input = Object.fromEntries(new FormData(event.currentTarget))
            void details.run(async () => {
              const { moved } = await api.patch<{ moved: boolean }>(path, input)
              await reload()
              toast(moved ? 'Saved. The new host has to be proved again.' : 'Saved.')
            })
          }}
        >
          <fieldset className="form narrow" disabled={!user.canEdit}>
            <Field label="Name"><input name="name" defaultValue={project.name} required maxLength={80} /></Field>
            <Field label="Address" hint="A different host needs a new proof of ownership."><input name="baseUrl" className="mono" defaultValue={project.baseUrl} required spellCheck={false} /></Field>
            {details.error && <Notice kind="bad">{details.error}</Notice>}
            {user.canEdit && <div className="actions"><button className="button" disabled={details.busy}>Save</button></div>}
          </fieldset>
        </form>
      </section>

      <section className="section">
        <h2>Requests that change data</h2>
        <p>POST, PUT, PATCH and DELETE are left out by default. If you turn them on, they really happen: records are created, changed and deleted. Use a test environment you can reset.</p>
        <label className="check">
          <input type="checkbox" checked={project.allowWrites} disabled={!user.isOwner || writes.busy} onChange={(event) => writes.run(async () => {
            await api.patch(path, { allowWrites: event.target.checked })
            await reload()
          })} />
          <span>Send them to {project.host}{!user.isOwner && <span className="muted"> (only an owner can change this)</span>}</span>
        </label>
        {writes.error && <Notice kind="bad">{writes.error}</Notice>}
      </section>

      <section className="section">
        <h2>Signing secret of the test environment</h2>
        <p>Only for the expiry test, and only for HS256. With it, a check can make a token that is correct in every way except that it is old. Never enter the secret of a live system.</p>
        {project.hasSigningSecret ? (
          <div className="actions">
            <span>A secret is saved.</span>
            {user.canEdit && <button type="button" className="link danger" disabled={secret.busy} onClick={() => secret.run(async () => {
              await api.patch(path, { signingSecret: null })
              await reload()
            })}>Remove it</button>}
          </div>
        ) : user.canEdit ? (
          <form
            className="form narrow"
            onSubmit={(event) => {
              event.preventDefault()
              const signingSecret = new FormData(event.currentTarget).get('signingSecret')
              void secret.run(async () => {
                await api.patch(path, { signingSecret })
                await reload()
                toast('Secret saved.')
              })
            }}
          >
            <Field label="Secret" hint="Stored encrypted, and never shown again."><input name="signingSecret" type="password" autoComplete="off" required /></Field>
            <div className="actions"><button className="button" disabled={secret.busy}>Save the secret</button></div>
          </form>
        ) : <p className="muted">None saved.</p>}
        {secret.error && <Notice kind="bad">{secret.error}</Notice>}
      </section>

      {user.isOwner && (
        <section className="section">
          <h2>Delete the project</h2>
          <p>Removes its rules, logins, checks and alerts for everyone.</p>
          <button type="button" className="button danger" onClick={() => setDeleting(true)}>Delete {project.name}</button>
        </section>
      )}
      {deleting && (
        <Confirm title={`Delete ${project.name}?`} action="Delete the project" onClose={() => setDeleting(false)} onConfirm={async () => {
          await api.delete(path)
          navigate('/app')
        }}>
          All {plural(project.counts.runs, 'check')} and every rule are deleted. This cannot be undone.
        </Confirm>
      )}
    </>
  )
}
