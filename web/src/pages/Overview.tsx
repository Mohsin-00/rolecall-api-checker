import { Link, useLocation } from 'react-router'
import type { ReactNode } from 'react'
import { joinNames, plural } from '../../../shared/labels.ts'
import type { Comparison, Finding } from '../../../shared/types.ts'
import { api, useData } from '../api.ts'
import { CompareGrid, CompareVerdict } from '../components/compare.tsx'
import { FindingList, Verdict } from '../components/results.tsx'
import { useProject, useStartRun, type Project } from '../components/shell.tsx'
import { Loading, Notice, useTask, useTitle, When } from '../components/ui.tsx'
import { useUser } from '../session.tsx'

function Steps({ project }: { project: Project }) {
  const run = useStartRun()
  const steps: { done: boolean; title: string; text: ReactNode; to: string; action: string }[] = [
    {
      done: project.counts.endpoints > 0, title: 'Add your Swagger file', to: 'settings', action: 'Add the file',
      text: project.counts.endpoints ? `${plural(project.counts.endpoints, 'endpoint')} found.` : 'It tells Rolecall which endpoints exist.',
    },
    {
      done: project.proof.state === 'valid', title: 'Prove the API is yours', to: 'settings', action: 'Prove it',
      text: project.proof.state === 'valid' ? `${project.host} is confirmed.` : 'Nothing is sent to it before that.',
    },
    {
      done: project.counts.logins > 0, title: 'Add a test login for each role', to: 'logins', action: 'Add logins',
      text: project.counts.logins ? `${plural(project.counts.logins, 'login')} saved.` : 'For example admin, staff and customer.',
    },
    {
      done: project.counts.rules > 0 && project.counts.rules >= project.counts.rulesPossible * 0.5, title: 'Say who may use what', to: 'rules', action: 'Set the rules',
      text: project.counts.rules ? `${project.counts.rules} of ${project.counts.rulesPossible} rules set.` : 'Start from the suggestions, or import a spreadsheet.',
    },
  ]
  const ready = steps.every((step) => step.done)
  return (
    <>
      <ol className="steps">
        {steps.map((step, index) => (
          <li key={step.title} className={step.done ? 'done' : ''}>
            <span className="mark">{step.done ? '✓' : index + 1}</span>
            <div><strong>{step.title}</strong><p>{step.text}</p></div>
            {!step.done && run.allowed && <Link to={step.to} className="button">{step.action}</Link>}
          </li>
        ))}
        <li>
          <span className="mark">5</span>
          <div><strong>Run the first check</strong><p>It takes about as long as calling every endpoint once for each login.</p></div>
          {run.allowed && <button type="button" className={`button ${ready ? 'primary' : ''}`} disabled={run.busy || !steps[0].done || !steps[1].done} onClick={() => run.start()}>Run a check</button>}
        </li>
      </ol>
      {run.error && <div style={{ marginTop: 16 }}><Notice kind="bad">{run.error}</Notice></div>}
      {project.unwatchedFields.length > 0 && (
        <div style={{ marginTop: 24 }}>
          <Notice>Your Swagger file mentions {joinNames(project.unwatchedFields)}. <Link to="fields">Say who may see them</Link>, and a check will warn you when anyone else does.</Notice>
        </div>
      )}
    </>
  )
}

/** The demo stops at release 2.4 with problems open. This lets a visitor check the release that fixes them. */
function NextRelease({ project }: { project: Project }) {
  const run = useStartRun()
  const task = useTask()
  if (!useUser().isDemo || !run.allowed || !project.baseUrl.endsWith('/2.4')) return null
  const check = () => task.run(async () => {
    await api.patch(`/projects/${project.id}`, { baseUrl: project.baseUrl.replace(/2\.4$/, '2.5') })
    await run.start('Release 2.5')
  })
  return (
    <div className="next-release">
      <p><strong>Release 2.5 is out.</strong> Check it to see which of these problems the team fixed.</p>
      <button type="button" className="button primary" disabled={task.busy || run.busy} onClick={check}>Check release 2.5</button>
      {(task.error ?? run.error) && <Notice kind="bad">{task.error ?? run.error}</Notice>}
    </div>
  )
}

interface RunReply {
  findings: Finding[]
  previousRunId: string | null
}

export function Overview() {
  const { project } = useProject()
  useTitle(project.name)
  const problem = (useLocation().state as { problem?: string } | null)?.problem
  const run = useStartRun()
  const last = project.lastDone
  const base = `/projects/${project.id}`
  const { data: reply, error } = useData<RunReply>(last ? `${base}/runs/${last.id}` : null)
  const { data: comparison } = useData<Comparison>(last && reply?.previousRunId ? `${base}/compare?from=${reply.previousRunId}&to=${last.id}` : null)

  if (!last) {
    return (
      <>
        <div className="page-head"><div><h1>Set up {project.name}</h1><p>Five steps to the first result.</p></div></div>
        {problem && <div style={{ marginBottom: 20 }}><Notice kind="bad">The project was added, but the file was not. {problem}</Notice></div>}
        <Steps project={project} />
      </>
    )
  }
  if (!reply || !last.summary) return <Loading error={error} />
  const changed = comparison?.rows.filter((row) => row.changed) ?? []

  return (
    <div className="split">
      <div>
        <div className="page-head">
          <div>
            <h1>{last.label}</h1>
            <p>Checked <When at={last.startedAt} />{last.startedBy ? ` by ${last.startedBy}` : ', on schedule'}</p>
          </div>
        </div>
        <Verdict summary={last.summary} problems={reply.findings.length} />
        <NextRelease project={project} />

        {comparison && (
          <section className="section">
            <h2>Since {comparison.from.label}</h2>
            <CompareVerdict comparison={comparison} />
            {changed.length > 0 && <div style={{ marginTop: 14 }}><CompareGrid logins={comparison.logins} rows={changed} /></div>}
          </section>
        )}
        {!comparison && !reply.previousRunId && (
          <section className="section">
            {reply.findings.length > 0 ? <><h2>What to fix</h2><FindingList findings={reply.findings} /></> : <Notice kind="good">Run another check after your next release to see what changed.</Notice>}
          </section>
        )}
      </div>

      <aside>
        <div className="form">
          {run.allowed && <button type="button" className="button primary" disabled={run.busy} onClick={() => run.start()}>{run.busy ? 'Starting…' : 'Run a check'}</button>}
          <Link to={`runs/${last.id}`} className="button">Open this result</Link>
          {run.error && <Notice kind="bad">{run.error}</Notice>}
        </div>
        <dl className="facts" style={{ marginTop: 30 }}>
          <div><dt>Swagger file</dt><dd>{project.spec ? `${project.spec.title}, version ${project.spec.version || 'not given'}` : 'Not added'}</dd></div>
          <div><dt>Ownership</dt><dd>{project.proof.state === 'valid' ? `Confirmed for ${project.host}` : <Link to="settings">Needs to be confirmed</Link>}</dd></div>
          <div><dt>Rules</dt><dd><Link to="rules">{project.counts.rules} of {project.counts.rulesPossible} set</Link></dd></div>
          <div><dt>Test logins</dt><dd><Link to="logins">{project.counts.logins} saved</Link></dd></div>
          <div><dt>Private fields</dt><dd><Link to="fields">{project.unwatchedFields.length ? `${joinNames(project.unwatchedFields)} not watched yet` : 'Watched'}</Link></dd></div>
          <div><dt>Requests that change data</dt><dd>{project.allowWrites ? 'Sent' : 'Not sent'}</dd></div>
          <div><dt>Open alerts</dt><dd><Link to="alerts">{project.counts.openAlerts || 'None'}</Link></dd></div>
        </dl>
      </aside>
    </div>
  )
}
