import { Link } from 'react-router'
import { findingKindLabel } from '../../../shared/findings.ts'
import type { FindingKind } from '../../../shared/types.ts'
import { api, useData } from '../api.ts'
import { useProject } from '../components/shell.tsx'
import { Endpoint, Loading, Notice, useTask, useTitle, When } from '../components/ui.tsx'
import { useUser } from '../session.tsx'

interface Alert {
  id: string
  kind: FindingKind
  endpoint: string
  title: string
  detail: string
  state: 'open' | 'accepted' | 'resolved'
  openedAt: string
  closedAt: string | null
  closedBy: string | null
  lastRunId: string
  firstLabel: string | null
}

export function Alerts() {
  const { project, reload: reloadProject } = useProject()
  useTitle(`Alerts, ${project.name}`)
  const user = useUser()
  const path = `/projects/${project.id}/alerts`
  const { data, error, reload } = useData<{ alerts: Alert[] }>(path)
  const task = useTask()
  if (!data) return <Loading error={error} />
  const set = (alert: Alert, state: 'open' | 'accepted') => task.run(async () => {
    await api.patch(`${path}/${alert.id}`, { state })
    await Promise.all([reload(), reloadProject()])
  })
  const groups = [
    { state: 'open', title: 'Open' },
    { state: 'accepted', title: 'Accepted', text: 'Known, and left as they are. They do not send email.' },
    { state: 'resolved', title: 'Fixed', text: 'Not found any more in a later check. They open again if they come back.' },
  ] as const

  return (
    <>
      <div className="page-head"><div><h1>Alerts</h1><p>A problem opens an alert once. It closes by itself when a later check no longer finds it.</p></div></div>
      {task.error && <Notice kind="bad">{task.error}</Notice>}
      {data.alerts.length === 0 && <div className="empty"><h2>No alerts</h2><p>Alerts appear here when a check finds an exposed endpoint, a private field or a bad token that was accepted.</p></div>}
      {groups.map((group) => {
        const alerts = data.alerts.filter((alert) => alert.state === group.state)
        if (alerts.length === 0) return null
        return (
          <section key={group.state} className={group.state === 'open' ? '' : 'section'}>
            <h2>{group.title}</h2>
            {'text' in group && <p>{group.text}</p>}
            <div style={{ marginTop: 12 }}>
              {alerts.map((alert) => {
                const space = alert.endpoint.indexOf(' ')
                return (
                  <article className="finding" key={alert.id}>
                    <span className={`tag ${group.state === 'open' ? alert.kind : group.state === 'resolved' ? 'good' : 'quiet'}`}>{findingKindLabel[alert.kind]}</span>
                    <div>
                      <Endpoint method={alert.endpoint.slice(0, space)} path={alert.endpoint.slice(space + 1)} />
                      <h3>{alert.title}</h3>
                      {group.state !== 'resolved' && <p>{alert.detail}</p>}
                      <p className="small">
                        First seen in {alert.firstLabel ?? 'a deleted check'}, <When at={alert.openedAt} time={false} />
                        {alert.closedAt && <>. {group.state === 'accepted' ? `Accepted by ${alert.closedBy}` : 'Fixed'} <When at={alert.closedAt} time={false} /></>}
                      </p>
                      {group.state !== 'resolved' && (
                        <div className="actions" style={{ marginTop: 8, gap: 18 }}>
                          <Link to={`../runs/${alert.lastRunId}`}>Open the check</Link>
                          {user.canEdit && <button type="button" className="link" disabled={task.busy} onClick={() => set(alert, group.state === 'open' ? 'accepted' : 'open')}>{group.state === 'open' ? 'Accept as it is' : 'Open it again'}</button>}
                        </div>
                      )}
                    </div>
                  </article>
                )
              })}
            </div>
          </section>
        )
      })}
    </>
  )
}
