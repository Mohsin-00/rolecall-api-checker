import { Fragment, useEffect, useMemo, useState } from 'react'
import type { Expected, Level, Suggestion } from '../../../shared/types.ts'
import { plural } from '../../../shared/labels.ts'
import { api, useData } from '../api.ts'
import { useProject } from '../components/shell.tsx'
import { columns, Dialog, Endpoint, Field, FileButton, Loading, Menu, Notice, Path, useTask, useTitle, useToast } from '../components/ui.tsx'
import { useUser } from '../session.tsx'

export interface LoginInfo {
  id: string
  name: string
  level: Level
  authType: 'none' | 'bearer' | 'login' | 'basic' | 'header' | 'cookie'
  detail: string | null
  expiresAt: string | null
  hasExpiredToken: boolean
  updatedAt: string
}

interface EndpointInfo {
  id: string
  method: string
  path: string
  summary: string | null
  tag: string | null
  params: Record<string, string>
  query: Record<string, string>
  body: string | null
  rules: Record<string, Expected | null>
}

interface AccessData {
  logins: LoginInfo[]
  endpoints: EndpointInfo[]
}

const next = (value: Expected | null): Expected | null => (value === null ? 'allow' : value === 'allow' ? 'deny' : null)
const words = { allow: 'Allow', deny: 'Deny', none: 'Not set' }

export function Access() {
  const { project, reload: reloadProject } = useProject()
  useTitle(`Rules, ${project.name}`)
  const user = useUser()
  const toast = useToast()
  const path = `/projects/${project.id}`
  const { data, error, reload } = useData<AccessData>(`${path}/access`)
  const [edits, setEdits] = useState<Map<string, Expected | null>>(new Map())
  const [search, setSearch] = useState('')
  const [only, setOnly] = useState('all')
  const [open, setOpen] = useState<'suggest' | null>(null)
  const [importing, setImporting] = useState<File | null>(null)
  const [sample, setSample] = useState<EndpointInfo | null>(null)
  const task = useTask()

  const groups = useMemo(() => {
    const visible = (data?.endpoints ?? []).filter((endpoint) => {
      if (search && !`${endpoint.method} ${endpoint.path} ${endpoint.summary ?? ''}`.toLowerCase().includes(search.toLowerCase())) return false
      return only === 'all' || Object.values(endpoint.rules).some((rule) => rule === null)
    })
    const byTag = new Map<string, EndpointInfo[]>()
    for (const endpoint of visible) {
      const tag = endpoint.tag ?? 'Other'
      byTag.set(tag, [...(byTag.get(tag) ?? []), endpoint])
    }
    return [...byTag]
  }, [data, search, only])

  if (!data) return <Loading error={error} />
  const { logins, endpoints } = data
  const refresh = async () => {
    await Promise.all([reload(), reloadProject()])
  }

  const toggle = (endpoint: EndpointInfo, loginId: string) => {
    const key = `${endpoint.id}:${loginId}`
    setEdits((old) => {
      const saved = endpoint.rules[loginId]
      const value = next(old.has(key) ? old.get(key)! : saved)
      const copy = new Map(old)
      if (value === saved) copy.delete(key)
      else copy.set(key, value)
      return copy
    })
  }

  const save = () => task.run(async () => {
    const changes = [...edits].map(([key, expected]) => {
      const [endpointId, loginId] = key.split(':')
      return { endpointId, loginId, expected }
    })
    const { changed } = await api.put<{ changed: number }>(`${path}/rules`, { changes })
    await refresh()
    setEdits(new Map())
    toast(`${plural(changed, 'rule')} saved.`)
  })

  const missing = endpoints.reduce((sum, endpoint) => sum + Object.values(endpoint.rules).filter((rule) => rule === null).length, 0)
  const importButton = user.canEdit && <FileButton label="Import" accept=".xlsx,.csv" onFile={setImporting} />

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Rules</h1>
          <p>{user.canEdit ? 'Say who should get in. Click a cell to switch between allow, deny and not set.' : 'Who should get in, for every endpoint.'}</p>
        </div>
      </div>
      {endpoints.length === 0 ? (
        <div className="empty">
          <h2>No endpoints yet</h2>
          <p>Add your Swagger file in Settings, or import an Excel or CSV file with the columns Method, Path and one for each login.</p>
          <div className="actions">{importButton}</div>
        </div>
      ) : (
        <>
          <div className="toolbar">
            <input type="search" placeholder="Find an endpoint" aria-label="Find an endpoint" value={search} onChange={(event) => setSearch(event.target.value)} />
            <select aria-label="Which endpoints to show" value={only} onChange={(event) => setOnly(event.target.value)}>
              <option value="all">All {endpoints.length} endpoints</option>
              <option value="missing">With a rule missing</option>
            </select>
            <div className="push">
              {user.canEdit && missing > 0 && <button type="button" className="button" onClick={() => setOpen('suggest')}>Suggest {plural(missing, 'missing rule')}</button>}
              {importButton}
              <Menu label="Export">
                <a href={`/api${path}/rules.xlsx`} download>Excel</a>
                <a href={`/api${path}/rules.csv`} download>CSV</a>
                <a href={`/api${path}/rules.pdf`} download>PDF</a>
              </Menu>
            </div>
          </div>
          {logins.length === 1 && <div style={{ marginBottom: 14 }}><Notice>Only the visitor without a login is listed. Add your test logins to set rules for them too.</Notice></div>}
          <div className="scroll">
            <table className="grid" style={columns(logins.length)}>
              <thead><tr><th scope="col">Endpoint</th>{logins.map((login) => <th scope="col" key={login.id}>{login.name}</th>)}</tr></thead>
              <tbody>
                {groups.map(([tag, list]) => (
                  <Fragment key={tag}>
                    <tr className="group"><th colSpan={logins.length + 1} scope="colgroup">{tag}</th></tr>
                    {list.map((endpoint) => (
                      <tr key={endpoint.id}>
                        <th scope="row">
                          {user.canEdit ? (
                            <button type="button" className="endpoint" title="Change the sample values" onClick={() => setSample(endpoint)}>
                              <span className="verb">{endpoint.method}</span><Path>{endpoint.path}</Path>
                            </button>
                          ) : <Endpoint method={endpoint.method} path={endpoint.path} />}
                        </th>
                        {logins.map((login) => {
                          const key = `${endpoint.id}:${login.id}`
                          const edited = edits.has(key)
                          const value = (edited ? edits.get(key)! : endpoint.rules[login.id]) ?? 'none'
                          const look = `cell rule ${value} ${edited ? 'edited' : ''}`
                          return (
                            <td key={login.id}>
                              {user.canEdit ? (
                                <button type="button" className={look} aria-label={`${endpoint.method} ${endpoint.path}, ${login.name}: ${words[value]}`} onClick={() => toggle(endpoint, login.id)}>{words[value]}</button>
                              ) : <span className={look}>{words[value]}</span>}
                            </td>
                          )
                        })}
                      </tr>
                    ))}
                  </Fragment>
                ))}
              </tbody>
            </table>
          </div>
          {groups.length === 0 && <p className="muted" style={{ marginTop: 18 }}>No endpoint matches.</p>}
        </>
      )}
      {edits.size > 0 && (
        <div className="save-bar">
          <span>{plural(edits.size, 'change')} not saved</span>
          {task.error && <strong>{task.error}</strong>}
          <div className="actions">
            <button type="button" className="button" onClick={() => setEdits(new Map())}>Discard</button>
            <button type="button" className="button primary" disabled={task.busy} onClick={save}>Save rules</button>
          </div>
        </div>
      )}
      {open === 'suggest' && <Suggestions path={path} onClose={() => setOpen(null)} onDone={async (count) => { await refresh(); setOpen(null); toast(`${plural(count, 'rule')} added.`) }} />}
      {importing && <Import path={path} file={importing} onClose={() => setImporting(null)} onDone={async (count) => { await refresh(); setImporting(null); toast(`${plural(count, 'rule')} imported.`) }} />}
      {sample && <SampleValues path={path} endpoint={sample} onClose={() => setSample(null)} onDone={async () => { await reload(); setSample(null); toast('Sample values saved.') }} />}
    </>
  )
}

function Suggestions({ path, onClose, onDone }: { path: string; onClose: () => void; onDone: (count: number) => Promise<void> }) {
  const { data, error } = useData<{ suggestions: Suggestion[] }>(`${path}/suggestions`)
  const [off, setOff] = useState<Set<string>>(new Set())
  const task = useTask()
  const list = data?.suggestions ?? []
  const chosen = list.filter((entry) => !off.has(entry.endpointId))
  const accept = () => task.run(async () => {
    const changes = chosen.flatMap((entry) => entry.rules.map((rule) => ({ endpointId: entry.endpointId, loginId: rule.loginId, expected: rule.expected })))
    const { changed } = await api.put<{ changed: number }>(`${path}/rules`, { changes, suggested: true })
    await onDone(changed)
  })
  return (
    <Dialog title="Suggested rules" wide onClose={onClose}>
      <p>Worked out from the paths, the methods and your Swagger file. Rules you already set stay as they are. Read them before you accept.</p>
      {!data ? <Loading error={error} /> : (
        <div className="pick">
          {list.map((entry) => (
            <label key={entry.endpointId}>
              <input
                type="checkbox"
                checked={!off.has(entry.endpointId)}
                onChange={(event) => setOff((old) => {
                  const copy = new Set(old)
                  if (event.target.checked) copy.delete(entry.endpointId)
                  else copy.add(entry.endpointId)
                  return copy
                })}
              />
              <Endpoint method={entry.method} path={entry.path} />
              <span className="who">{entry.label}</span>
              <span className="muted small">{entry.reason}</span>
            </label>
          ))}
        </div>
      )}
      {task.error && <Notice kind="bad">{task.error}</Notice>}
      <div className="dialog-foot">
        <button type="button" className="button primary" disabled={task.busy || chosen.length === 0} onClick={accept}>Accept for {plural(chosen.length, 'endpoint')}</button>
        <button type="button" className="button" onClick={onClose}>Cancel</button>
      </div>
    </Dialog>
  )
}

interface ImportPreview {
  problems: string[]
  newEndpoints: string[]
  unknownColumns: string[]
  changes: { endpoint: string; login: string; from: string | null; to: string }[]
}

function Import({ path, file, onClose, onDone }: { path: string; file: File; onClose: () => void; onDone: (count: number) => Promise<void> }) {
  const [preview, setPreview] = useState<ImportPreview | null>(null)
  const task = useTask()
  const { run } = task
  useEffect(() => {
    void run(async () => setPreview(await api.upload<ImportPreview>(`${path}/rules/import`, file)))
  }, [run, path, file])
  const nothing = preview && preview.changes.length === 0 && preview.newEndpoints.length === 0
  return (
    <Dialog title={`Import ${file.name}`} wide onClose={onClose}>
      {task.error && <Notice kind="bad">{task.error}</Notice>}
      {!preview && task.busy && <Loading />}
      {preview && (
        <div className="form">
          <p className="verdict" style={{ fontSize: 17 }}>
            {nothing ? 'This file has nothing new.' : `${plural(preview.changes.length, 'rule')} will change${preview.newEndpoints.length ? `, and ${plural(preview.newEndpoints.length, 'endpoint')} will be added` : ''}.`}
          </p>
          {preview.unknownColumns.length > 0 && <Notice kind="warn">No login is called {preview.unknownColumns.join(' or ')}, so that column is left out.</Notice>}
          {preview.problems.length > 0 && (
            <Notice kind="warn">
              <strong>{plural(preview.problems.length, 'cell or row', 'cells or rows')} will be left out</strong>
              <ul>{preview.problems.slice(0, 8).map((problem) => <li key={problem}>{problem}</li>)}</ul>
              {preview.problems.length > 8 && `and ${preview.problems.length - 8} more`}
            </Notice>
          )}
          {!nothing && (
            <div className="scroll" style={{ maxHeight: '38vh', overflowY: 'auto' }}>
              <table>
                <thead><tr><th>Endpoint</th><th>Login</th><th>Now</th><th>New</th></tr></thead>
                <tbody>
                  {preview.changes.slice(0, 300).map((change) => (
                    <tr key={`${change.endpoint}${change.login}`}><td className="mono">{change.endpoint}</td><td>{change.login}</td><td className="muted">{change.from ?? 'not set'}</td><td><strong>{change.to}</strong></td></tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
      <div className="dialog-foot">
        {preview && !nothing && (
          <button type="button" className="button primary" disabled={task.busy} onClick={() => task.run(async () => {
            const { changes } = await api.upload<ImportPreview>(`${path}/rules/import?apply=1`, file)
            await onDone(changes.length)
          })}>Import</button>
        )}
        <button type="button" className="button" onClick={onClose}>{nothing ? 'Close' : 'Cancel'}</button>
      </div>
    </Dialog>
  )
}

function SampleValues({ path, endpoint, onClose, onDone }: { path: string; endpoint: EndpointInfo; onClose: () => void; onDone: () => Promise<void> }) {
  const [params, setParams] = useState(endpoint.params)
  const [query, setQuery] = useState(new URLSearchParams(endpoint.query).toString())
  const [body, setBody] = useState(endpoint.body ?? '')
  const task = useTask()
  const writes = !['GET', 'HEAD', 'OPTIONS', 'DELETE'].includes(endpoint.method)
  return (
    <Dialog title="Sample values" onClose={onClose}>
      <p>{endpoint.summary ? `${endpoint.summary}. ` : ''}These values are used when a check calls this endpoint.</p>
      <Endpoint method={endpoint.method} path={endpoint.path} />
      <form
        className="form"
        style={{ marginTop: 18 }}
        onSubmit={(event) => {
          event.preventDefault()
          void task.run(async () => {
            await api.patch(`${path}/endpoints/${endpoint.id}`, { params, query: Object.fromEntries(new URLSearchParams(query)), body: body || null })
            await onDone()
          })
        }}
      >
        {Object.entries(params).map(([name, value]) => (
          <Field key={name} label={name} hint="Use a record that exists in your test environment.">
            <input className="mono" value={value} onChange={(event) => setParams({ ...params, [name]: event.target.value })} required />
          </Field>
        ))}
        <Field label="Query" hint="What comes after the question mark. Leave it empty if there is nothing.">
          <input className="mono" value={query} onChange={(event) => setQuery(event.target.value.replace(/^\?/, ''))} placeholder="page=1&limit=10" />
        </Field>
        {writes && <Field label="Request body, as JSON"><textarea className="mono" rows={7} value={body} onChange={(event) => setBody(event.target.value)} spellCheck={false} /></Field>}
        {task.error && <Notice kind="bad">{task.error}</Notice>}
        <div className="actions"><button className="button primary" disabled={task.busy}>Save</button><button type="button" className="button" onClick={onClose}>Cancel</button></div>
      </form>
    </Dialog>
  )
}
