import { useState } from 'react'
import { useSearchParams } from 'react-router'
import type { Comparison, RunInfo } from '../../../shared/types.ts'
import { useData } from '../api.ts'
import { compareMessage, CompareGrid, CompareVerdict } from '../components/compare.tsx'
import { ShareDialog } from '../components/share.tsx'
import { useProject } from '../components/shell.tsx'
import { Field, formatWhen, Loading, Notice, useTitle } from '../components/ui.tsx'

export function Compare() {
  const { project } = useProject()
  useTitle(`Compare, ${project.name}`)
  const [query, setQuery] = useSearchParams()
  const [all, setAll] = useState(false)
  const [sharing, setSharing] = useState(false)
  const { data: list, error: listError } = useData<{ runs: RunInfo[] }>(`/projects/${project.id}/runs`)
  const runs = list?.runs.filter((run) => run.status === 'done') ?? []
  const to = query.get('to') ?? runs[0]?.id
  const from = query.get('from') ?? runs[runs.findIndex((run) => run.id === to) + 1]?.id
  const { data, error } = useData<Comparison>(from && to ? `/projects/${project.id}/compare?from=${from}&to=${to}` : null)

  if (!list) return <Loading error={listError} />
  if (runs.length < 2) {
    return (
      <div className="empty">
        <h2>Two checks are needed</h2>
        <p>Run one now and another after your next release. This page then shows what opened up in between.</p>
      </div>
    )
  }
  const select = (label: string, name: 'from' | 'to', value: string | undefined) => (
    <Field label={label}>
      <select value={value ?? ''} onChange={(event) => setQuery({ from: from ?? '', to: to ?? '', [name]: event.target.value }, { replace: true })}>
        {!value && <option value="">Choose a check</option>}
        {runs.map((run) => <option key={run.id} value={run.id}>{run.label}, {formatWhen(run.startedAt)}</option>)}
      </select>
    </Field>
  )
  const rows = data?.rows.filter((row) => all || row.changed) ?? []

  return (
    <>
      <div className="page-head">
        <div><h1>Compare two checks</h1><p>Logins are matched by name, so use the same names in both.</p></div>
        {data && <button type="button" className="button primary" onClick={() => setSharing(true)}>Share</button>}
      </div>
      <div className="pair" style={{ maxWidth: 720, marginBottom: 28 }}>{select('Before', 'from', from)}{select('After', 'to', to)}</div>
      {from === to && from && <Notice kind="warn">Both sides are the same check. Choose an earlier one on the left.</Notice>}
      {!data && from && <Loading error={error} />}
      {data && from !== to && (
        <>
          <CompareVerdict comparison={data} />
          <label className="check" style={{ margin: '20px 0 8px' }}>
            <input type="checkbox" checked={all} onChange={(event) => setAll(event.target.checked)} />
            <span>Show endpoints that did not change</span>
          </label>
          {rows.length > 0 && <CompareGrid logins={data.logins} rows={rows} />}
        </>
      )}
      {sharing && data && <ShareDialog projectId={project.id} runId={data.to.id} message={compareMessage(project.name, data)} onClose={() => setSharing(false)} />}
    </>
  )
}
