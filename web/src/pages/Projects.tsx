import { useState, type FormEvent } from 'react'
import { Link, useNavigate } from 'react-router'
import { plural } from '../../../shared/labels.ts'
import { api, useData } from '../api.ts'
import type { Project } from '../components/shell.tsx'
import { Field, Loading, Notice, useTask, useTitle, When } from '../components/ui.tsx'
import { useUser } from '../session.tsx'

export function Projects() {
  useTitle('Projects')
  const user = useUser()
  const { data, error } = useData<{ projects: Project[] }>('/projects')
  if (!data) return <main className="page"><Loading error={error} /></main>
  return (
    <main className="page">
      <div className="page-head">
        <div><h1>Projects</h1><p>{user.workspaceName}</p></div>
        {user.canEdit && data.projects.length > 0 && <Link to="/app/new" className="button primary">Add a project</Link>}
      </div>
      {data.projects.length === 0 ? (
        <div className="empty">
          <h2>No projects yet</h2>
          <p>A project is one API: its address, its Swagger file, and a test login for each role.</p>
          {user.canEdit && <div className="actions"><Link to="/app/new" className="button primary">Add a project</Link></div>}
        </div>
      ) : (
        <table className="rows stack">
          <thead><tr><th>Project</th><th>Last check</th><th>Result</th><th>Open alerts</th></tr></thead>
          <tbody>
            {data.projects.map((project) => {
              const run = project.lastDone
              return (
                <tr key={project.id}>
                  <td>
                    <Link to={`/app/p/${project.id}`}><strong>{project.name}</strong></Link>
                    <div className="muted small mono">{project.baseUrl}</div>
                  </td>
                  <td data-label="Last check">{run ? <>{run.label}<div className="muted small"><When at={run.startedAt} /></div></> : <span className="muted">Not checked yet</span>}</td>
                  <td data-label="Result">{run?.summary ? `${run.summary.matched} of ${run.summary.matched + run.summary.exposed + run.summary.blocked + run.summary.unclear} as expected` : <span className="muted">{plural(project.counts.endpoints, 'endpoint')}</span>}</td>
                  <td data-label="Open alerts">{project.counts.openAlerts ? <span className="tag">{project.counts.openAlerts}</span> : <span className="muted">None</span>}</td>
                </tr>
              )
            })}
          </tbody>
        </table>
      )}
    </main>
  )
}

export function NewProject() {
  useTitle('Add a project')
  const navigate = useNavigate()
  const task = useTask()
  const [file, setFile] = useState<File | null>(null)
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const input = Object.fromEntries(new FormData(event.currentTarget))
    void task.run(async () => {
      const { id } = await api.post<{ id: string }>('/projects', { name: input.name, baseUrl: input.baseUrl })
      // The project exists now. A bad file should not send the person back to this form.
      const problem = file ? await api.upload(`/projects/${id}/spec`, file).then(() => null, (cause: Error) => cause.message) : null
      navigate(`/app/p/${id}`, { state: { problem } })
    })
  }
  return (
    <main className="page">
      <div className="page-head"><div><h1>Add a project</h1><p>One project is one API. Use a test environment if you have one.</p></div></div>
      <form className="form narrow" onSubmit={submit}>
        <Field label="Name"><input name="name" required maxLength={80} autoFocus placeholder="Orders API" /></Field>
        <Field label="Address" hint="Everything before the paths in your Swagger file.">
          <input name="baseUrl" className="mono" required placeholder="https://staging.example.com/v1" inputMode="url" spellCheck={false} />
        </Field>
        <Field label="Swagger or OpenAPI file" hint="JSON or YAML, version 2 or 3. You can also add it later.">
          <input type="file" accept=".json,.yaml,.yml" onChange={(event) => setFile(event.target.files?.[0] ?? null)} />
        </Field>
        {task.error && <Notice kind="bad">{task.error}</Notice>}
        <div className="actions">
          <button className="button primary" disabled={task.busy}>Add project</button>
          <Link to="/app" className="button">Cancel</Link>
        </div>
      </form>
    </main>
  )
}
