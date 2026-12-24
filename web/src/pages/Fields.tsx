import { api, useData } from '../api.ts'
import { useProject } from '../components/shell.tsx'
import { columns, Field, Loading, Notice, useTask, useTitle } from '../components/ui.tsx'
import { useUser } from '../session.tsx'

interface FieldsData {
  logins: { id: string; name: string }[]
  fields: { id: string; pattern: string; loginIds: string[] }[]
  suggested: string[]
}

export function Fields() {
  const { project } = useProject()
  useTitle(`Private fields, ${project.name}`)
  const user = useUser()
  const path = `/projects/${project.id}/fields`
  const { data, error, reload } = useData<FieldsData>(path)
  const task = useTask()
  if (!data) return <Loading error={error} />
  const change = (work: () => Promise<unknown>) => task.run(async () => {
    await work()
    await reload()
  })

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Private fields</h1>
          <p>Every response is searched for these names, at any depth. You get an alert when one reaches a login that is not ticked.</p>
        </div>
      </div>
      {task.error && <div style={{ marginBottom: 16 }}><Notice kind="bad">{task.error}</Notice></div>}
      {data.suggested.length > 0 && user.canEdit && (
        <div style={{ marginBottom: 20 }}>
          <Notice>
            Your Swagger file also has {data.suggested.map((name, index) => (
              <span key={name}>{index > 0 && ', '}<button type="button" className="link mono" disabled={task.busy} onClick={() => change(() => api.post(path, { pattern: name, loginIds: [] }))}>{name}</button></span>
            ))}. Click a name to add it.
          </Notice>
        </div>
      )}
      <div className="scroll">
        <table className="grid" style={columns(data.logins.length + 1)}>
          <thead><tr><th scope="col">Field, and who may see it</th>{data.logins.map((login) => <th scope="col" key={login.id}>{login.name}</th>)}{user.canEdit && <th><span className="sr">Remove</span></th>}</tr></thead>
          <tbody>
            {data.fields.map((field) => (
              <tr key={field.id}>
                <th scope="row"><code>{field.pattern}</code></th>
                {data.logins.map((login) => (
                  <td key={login.id}>
                    <input
                      type="checkbox"
                      style={{ verticalAlign: 'middle' }}
                      aria-label={`${login.name} may see ${field.pattern}`}
                      checked={field.loginIds.includes(login.id)}
                      disabled={!user.canEdit || task.busy}
                      onChange={(event) => change(() => api.patch(`${path}/${field.id}`, {
                        loginIds: event.target.checked ? [...field.loginIds, login.id] : field.loginIds.filter((id) => id !== login.id),
                      }))}
                    />
                  </td>
                ))}
                {user.canEdit && <td><button type="button" className="link danger" aria-label={`Remove ${field.pattern}`} disabled={task.busy} onClick={() => change(() => api.delete(`${path}/${field.id}`))}>Remove</button></td>}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {user.canEdit && (
        <form
          className="form narrow section"
          onSubmit={(event) => {
            event.preventDefault()
            const form = event.currentTarget
            const pattern = String(new FormData(form).get('pattern'))
            void change(() => api.post(path, { pattern, loginIds: [] })).then((ok) => ok && form.reset())
          }}
        >
          <Field label="Add a field" hint="Capitals, dashes and underscores do not matter. Use a star for part of a name, such as *token*.">
            <input name="pattern" className="mono" required maxLength={80} placeholder="bankAccount" spellCheck={false} />
          </Field>
          <div className="actions"><button className="button" disabled={task.busy}>Add field</button></div>
        </form>
      )}
    </>
  )
}
