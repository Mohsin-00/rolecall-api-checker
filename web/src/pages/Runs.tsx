import { useEffect, useState } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router'
import { plural, verdictLabel } from '../../../shared/labels.ts'
import type { Finding, Result, RunDetail, RunInfo } from '../../../shared/types.ts'
import { api, useData } from '../api.ts'
import { FindingList, ResultGrid, TokenGrid, Verdict } from '../components/results.tsx'
import { ShareDialog } from '../components/share.tsx'
import { useProject, useStartRun } from '../components/shell.tsx'
import { Confirm, Dialog, Endpoint, Field, Loading, Menu, Notice, useTitle, When } from '../components/ui.tsx'
import { useUser } from '../session.tsx'

export function Runs() {
  const { project } = useProject()
  useTitle(`Checks, ${project.name}`)
  const navigate = useNavigate()
  const run = useStartRun()
  const [starting, setStarting] = useState(false)
  const [picked, setPicked] = useState<string[]>([])
  const { data, error } = useData<{ runs: RunInfo[] }>(`/projects/${project.id}/runs`)
  if (!data) return <Loading error={error} />

  const compare = () => {
    const [from, to] = data.runs.filter((entry) => picked.includes(entry.id)).sort((a, b) => a.startedAt.localeCompare(b.startedAt))
    navigate(`../compare?from=${from.id}&to=${to.id}`)
  }

  return (
    <>
      <div className="page-head">
        <div><h1>Checks</h1><p>Tick two of them to see what changed in between.</p></div>
        <div className="actions">
          {data.runs.length > 1 && <button type="button" className="button" disabled={picked.length !== 2} onClick={compare}>Compare the two</button>}
          {run.allowed && <button type="button" className="button primary" onClick={() => setStarting(true)}>Run a check</button>}
        </div>
      </div>
      {data.runs.length === 0 ? (
        <div className="empty"><h2>No checks yet</h2><p>The first check becomes the starting point that later releases are compared with.</p></div>
      ) : (
        <div className="scroll">
          <table className="rows">
            <thead><tr><th><span className="sr">Compare</span></th><th>Check</th><th>Started</th><th>By</th><th className="right">Exposed</th><th className="right">Private fields</th><th className="right">Tokens</th><th className="right">Blocked</th></tr></thead>
            <tbody>
              {data.runs.map((entry) => (
                <tr key={entry.id}>
                  <td style={{ width: 34 }}>
                    {entry.status === 'done' && (
                      <input
                        type="checkbox"
                        aria-label={`Compare ${entry.label}`}
                        checked={picked.includes(entry.id)}
                        onChange={(event) => setPicked((old) => (event.target.checked ? [...old, entry.id].slice(-2) : old.filter((id) => id !== entry.id)))}
                      />
                    )}
                  </td>
                  <td><Link to={entry.id}><strong>{entry.label}</strong></Link></td>
                  <td><When at={entry.startedAt} /></td>
                  <td>{entry.startedBy ?? 'Schedule'}</td>
                  {entry.summary
                    ? [entry.summary.exposed, entry.summary.leaks, entry.summary.tokens, entry.summary.blocked].map((value, index) => (
                        <td key={index} className="right">{value ? <strong>{value}</strong> : <span className="muted">0</span>}</td>
                      ))
                    : <td colSpan={4} className="right muted">{entry.status === 'running' ? 'Running' : 'Failed'}</td>}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {starting && (
        <Dialog title="Run a check" onClose={() => setStarting(false)}>
          <form
            className="form"
            onSubmit={(event) => {
              event.preventDefault()
              void run.start(String(new FormData(event.currentTarget).get('label')))
            }}
          >
            <Field label="Name" hint="Use the release, so you can find it again when you compare.">
              <input name="label" maxLength={60} defaultValue={project.spec?.version ? `Release ${project.spec.version}` : ''} placeholder="Release 1.4" />
            </Field>
            <p className="muted small">
              {plural(project.counts.endpoints, 'endpoint')}, {plural(project.counts.logins + 1, 'login')}. Requests go to <code>{project.baseUrl}</code>.{' '}
              {project.allowWrites ? 'Requests that change data are sent too.' : 'Only requests that read data are sent.'}
            </p>
            {run.error && <Notice kind="bad">{run.error}</Notice>}
            <div className="actions"><button className="button primary" disabled={run.busy}>Start</button></div>
          </form>
        </Dialog>
      )}
    </>
  )
}

export interface RunReply {
  run: RunDetail
  findings: Finding[]
  previousRunId: string | null
}

export function ResultDialog({ result, onClose }: { result: Result; onClose: () => void }) {
  return (
    <Dialog title={`${result.loginName}: ${verdictLabel[result.verdict].toLowerCase()}`} onClose={onClose}>
      <Endpoint method={result.method} path={result.path} />
      <dl className="facts" style={{ marginTop: 18 }}>
        <div><dt>Your rule</dt><dd>{result.expected === 'allow' ? 'Allow' : result.expected === 'deny' ? 'Deny' : 'Not set'}</dd></div>
        <div><dt>The answer</dt><dd>{result.status ? `Status ${result.status}, after ${result.ms} ms` : 'None'}</dd></div>
        {result.note && <div><dt>Why</dt><dd>{result.note}</dd></div>}
        {result.leaks.length > 0 && <div><dt>Private fields in the response</dt><dd>{result.leaks.map((leak) => <div key={leak.path}><code>{leak.path}</code></div>)}</dd></div>}
      </dl>
    </Dialog>
  )
}

export function Run() {
  const { project, reload: reloadProject } = useProject()
  const user = useUser()
  const navigate = useNavigate()
  const { runId } = useParams()
  const [query, setQuery] = useSearchParams()
  const [sharing, setSharing] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [picked, setPicked] = useState<Result | null>(null)
  const path = `/projects/${project.id}/runs/${runId}`
  const { data, error, reload } = useData<RunReply>(path)
  const running = data?.run.status === 'running'
  useTitle(data ? `${data.run.label}, ${project.name}` : project.name)

  useEffect(() => {
    if (!running) return
    const timer = setInterval(() => void reload(), 700)
    return () => {
      clearInterval(timer)
      // The check just finished, or the page was left. Alert counts in the tabs are out of date now.
      void reloadProject()
    }
  }, [running, reload, reloadProject])

  if (!data) return <Loading error={error} />
  const { run, findings, previousRunId } = data
  const { summary } = run

  if (run.status !== 'done' || !summary) {
    return (
      <>
        <div className="page-head"><div><h1>{run.label}</h1><p>Started <When at={run.startedAt} /></p></div></div>
        {running ? (
          <div role="status">
            <p className="verdict">{run.total ? `${run.done} of ${run.total} requests answered` : 'Signing in with your test logins'}</p>
            <div className="progress"><div style={{ width: `${run.total ? (run.done / run.total) * 100 : 0}%` }} /></div>
            <p className="muted" style={{ marginTop: 12 }}>You can leave this page. The check carries on.</p>
          </div>
        ) : <Notice kind="bad">{run.error}</Notice>}
      </>
    )
  }

  const views = [
    { id: 'problems', label: 'Problems', count: findings.length },
    { id: 'answers', label: 'All answers', count: run.results.length },
    { id: 'tokens', label: 'Token tests', count: run.tokens.length },
  ]
  const view = views.find((entry) => entry.id === query.get('view'))?.id ?? 'problems'
  const message = [
    `${project.name}, ${run.label}`,
    findings.length ? `${plural(findings.length, 'problem')} to fix.` : 'No problems found.',
    ...findings.slice(0, 6).map((finding) => `• ${finding.method} ${finding.path}: ${finding.title}`),
    ...(findings.length > 6 ? [`and ${findings.length - 6} more`] : []),
  ].join('\n')

  return (
    <>
      <div className="page-head">
        <div>
          <h1>{run.label}</h1>
          <p>Checked <When at={run.startedAt} />{run.startedBy ? ` by ${run.startedBy}` : ', on schedule'}, against <code>{run.baseUrl}</code></p>
        </div>
        <div className="actions">
          {previousRunId && <Link to={`../compare?from=${previousRunId}&to=${run.id}`} className="button">Compare with the one before</Link>}
          <Menu label="Download">
            <a href={`/api${path}/report.pdf`} download>PDF, with fix hints</a>
            <a href={`/api${path}/report.xlsx`} download>Excel</a>
          </Menu>
          <button type="button" className="button primary" onClick={() => setSharing(true)}>Share</button>
        </div>
      </div>
      <Verdict summary={summary} problems={findings.length} />
      {(run.warnings.length > 0 || summary.norule > 0 || summary.skipped > 0 || summary.unclear > 0) && (
        <div className="form" style={{ marginTop: 16, gap: 8 }}>
          {run.warnings.map((warning) => <Notice key={warning} kind="warn">{warning}</Notice>)}
          <p className="muted">
            {[
              summary.unclear && `${summary.unclear} unclear`,
              summary.norule && `${summary.norule} without a rule`,
              summary.skipped && `${summary.skipped} not sent, because they could change data`,
            ].filter(Boolean).join(', ')}
            {summary.unclear + summary.norule + summary.skipped > 0 && '.'}
          </p>
        </div>
      )}

      <div className="switch">
        {views.map((entry) => (
          <button key={entry.id} type="button" aria-pressed={view === entry.id} onClick={() => setQuery(entry.id === 'problems' ? {} : { view: entry.id }, { replace: true })}>
            {entry.label}<b>{entry.count}</b>
          </button>
        ))}
      </div>
      {view === 'problems' && (findings.length ? <FindingList findings={findings} /> : <Notice kind="good">Every answer that could be judged matched your rules.</Notice>)}
      {view === 'answers' && <ResultGrid run={run} onPick={setPicked} />}
      {view === 'tokens' && (run.tokens.length ? <TokenGrid tokens={run.tokens} /> : (
        <Notice>
          No token tests ran. They need a login that uses a JWT, and an endpoint that this login may read and a visitor without a login may not.
        </Notice>
      ))}

      {user.isOwner && <p style={{ marginTop: 40 }}><button type="button" className="link danger" onClick={() => setDeleting(true)}>Delete this check</button></p>}
      {picked && <ResultDialog result={picked} onClose={() => setPicked(null)} />}
      {sharing && <ShareDialog projectId={project.id} runId={run.id} message={message} onClose={() => setSharing(false)} />}
      {deleting && (
        <Confirm
          title={`Delete ${run.label}?`}
          action="Delete the check"
          onClose={() => setDeleting(false)}
          onConfirm={async () => {
            await api.delete(path)
            await reloadProject()
            navigate('..', { relative: 'path' })
          }}
        >
          Its results and share links are removed for everyone. This cannot be undone.
        </Confirm>
      )}
    </>
  )
}
