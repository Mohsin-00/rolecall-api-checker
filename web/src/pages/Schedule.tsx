import { useState } from 'react'
import { notifyLabel } from '../../../shared/labels.ts'
import { api, useData } from '../api.ts'
import { useProject } from '../components/shell.tsx'
import { Field, Loading, Notice, useTask, useTitle, useToast, When } from '../components/ui.tsx'
import { useUser } from '../session.tsx'

interface Plan {
  enabled: boolean
  frequency: 'hourly' | 'daily' | 'weekdays' | 'weekly'
  time: string
  weekday: number
  timezone: string
  recipients: string[]
  notify: 'new' | 'open' | 'always'
}

interface ScheduleData {
  schedule: Plan | null
  nextRunAt: string | null
  people: { id: string; name: string; email: string }[]
  mail: { id: number; recipient: string; subject: string; body: string; status: 'sent' | 'held' | 'failed'; error: string | null; at: string }[]
  mailConfigured: boolean
}

const days = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
const mailState = { sent: 'Sent', held: 'Not sent', failed: 'Failed' }

export function Schedule() {
  const { project } = useProject()
  useTitle(`Schedule, ${project.name}`)
  const { data, error, reload } = useData<ScheduleData>(`/projects/${project.id}/schedule`)
  if (!data) return <Loading error={error} />
  return (
    <>
      <div className="page-head">
        <div>
          <h1>Schedule</h1>
          <p>{data.nextRunAt ? <>The next check starts <When at={data.nextRunAt} />, in your own time zone.</> : 'Checks run only when someone starts them.'}</p>
        </div>
      </div>
      <PlanForm data={data} path={`/projects/${project.id}/schedule`} reload={reload} />
      <section className="section">
        <h2>Emails for this project</h2>
        {!data.mailConfigured && <p>This installation has no mail server, so emails are kept here and not sent.</p>}
        {data.mail.length === 0 ? <p className="muted">None yet.</p> : (
          <table className="rows stack">
            <thead><tr><th>When</th><th>To</th><th>Email</th><th>Status</th></tr></thead>
            <tbody>
              {data.mail.map((mail) => (
                <tr key={mail.id}>
                  <td><When at={mail.at} /></td>
                  <td data-label="To">{mail.recipient}</td>
                  <td><details><summary>{mail.subject}</summary><pre className="small mono" style={{ whiteSpace: 'pre-wrap', margin: '8px 0 0' }}>{mail.body}</pre></details></td>
                  <td data-label="Status">{mailState[mail.status]}{mail.error && <div className="muted small">{mail.error}</div>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </>
  )
}

function PlanForm({ data, path, reload }: { data: ScheduleData; path: string; reload: () => Promise<void> }) {
  const user = useUser()
  const toast = useToast()
  const task = useTask()
  const [plan, setPlan] = useState<Plan>(data.schedule ?? {
    enabled: true, frequency: 'weekdays', time: '06:30', weekday: 1,
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone, recipients: [user.id], notify: 'new',
  })
  const set = (change: Partial<Plan>) => setPlan((old) => ({ ...old, ...change }))
  const zones = [...new Set([plan.timezone, ...Intl.supportedValuesOf('timeZone')])].sort()
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault()
        void task.run(async () => {
          await api.put(path, plan)
          await reload()
          toast('Schedule saved.')
        })
      }}
    >
      <fieldset className="form narrow" disabled={!user.canEdit}>
        <label className="check"><input type="checkbox" checked={plan.enabled} onChange={(event) => set({ enabled: event.target.checked })} /><span>Run checks on a schedule</span></label>
        <div className="pair">
          <Field label="How often">
            <select value={plan.frequency} onChange={(event) => set({ frequency: event.target.value as Plan['frequency'] })}>
              <option value="hourly">Every hour</option>
              <option value="daily">Every day</option>
              <option value="weekdays">Monday to Friday</option>
              <option value="weekly">Once a week</option>
            </select>
          </Field>
          {plan.frequency === 'weekly' && (
            <Field label="Day"><select value={plan.weekday} onChange={(event) => set({ weekday: Number(event.target.value) })}>{days.map((day, index) => <option key={day} value={index}>{day}</option>)}</select></Field>
          )}
        </div>
        <div className="pair">
          <Field label={plan.frequency === 'hourly' ? 'Minutes past the hour' : 'Time'} hint={plan.frequency === 'hourly' ? 'Only the minutes are used.' : undefined}>
            <input type="time" value={plan.time} onChange={(event) => set({ time: event.target.value })} required />
          </Field>
          <Field label="Time zone"><select value={plan.timezone} onChange={(event) => set({ timezone: event.target.value })}>{zones.map((zone) => <option key={zone}>{zone}</option>)}</select></Field>
        </div>
        <Field label="Send an email">
          <select value={plan.notify} onChange={(event) => set({ notify: event.target.value as Plan['notify'] })}>
            {Object.entries(notifyLabel).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </Field>
        <fieldset className="field">
          <legend>Who gets it</legend>
          {data.people.map((person) => (
            <label className="check" key={person.id}>
              <input
                type="checkbox"
                checked={plan.recipients.includes(person.id)}
                onChange={(event) => set({ recipients: event.target.checked ? [...plan.recipients, person.id] : plan.recipients.filter((id) => id !== person.id) })}
              />
              <span>{person.name} <span className="muted">{person.email}</span></span>
            </label>
          ))}
        </fieldset>
        {task.error && <Notice kind="bad">{task.error}</Notice>}
        {user.canEdit && <div className="actions"><button className="button primary" disabled={task.busy}>Save schedule</button></div>}
      </fieldset>
    </form>
  )
}
