import { useState } from 'react'
import { Link, useParams } from 'react-router'
import type { Finding, RunDetail } from '../../../shared/types.ts'
import { useData } from '../api.ts'
import { FindingList, ResultGrid, TokenGrid, Verdict } from '../components/results.tsx'
import { Loading, Logo, Notice, useTitle, When } from '../components/ui.tsx'
import { Gate } from './Gate.tsx'

export function SharedReport() {
  const { token } = useParams()
  const { data, error } = useData<{ run: RunDetail; findings: Finding[]; expiresAt: string }>(`/share/${token}`)
  const [view, setView] = useState('problems')
  useTitle(data ? `${data.run.projectName}, ${data.run.label}` : 'Shared report')
  if (!data) return <Gate><Loading error={error} /></Gate>
  const { run, findings } = data
  const views = [['problems', 'Problems', findings.length], ['answers', 'All answers', run.results.length], ['tokens', 'Token tests', run.tokens.length]] as const
  return (
    <>
      <header className="bar"><div className="bar-inner"><Link to="/" className="brand"><Logo /> Rolecall</Link></div></header>
      <main className="page">
        <div className="page-head">
          <div>
            <h1>{run.projectName}, {run.label}</h1>
            <p>Checked <When at={run.startedAt} />. This link works until <When at={data.expiresAt} time={false} />.</p>
          </div>
          <a className="button primary" href={`/api/share/${token}/report.pdf`} download>Download PDF</a>
        </div>
        <Verdict summary={run.summary!} problems={findings.length} />
        <div className="switch">
          {views.map(([id, label, count]) => <button key={id} type="button" aria-pressed={view === id} onClick={() => setView(id)}>{label}<b>{count}</b></button>)}
        </div>
        {view === 'problems' && (findings.length ? <FindingList findings={findings} /> : <Notice kind="good">Every answer that could be judged matched the rules.</Notice>)}
        {view === 'answers' && <ResultGrid run={run} />}
        {view === 'tokens' && (run.tokens.length ? <TokenGrid tokens={run.tokens} /> : <Notice>No token tests ran.</Notice>)}
      </main>
    </>
  )
}
