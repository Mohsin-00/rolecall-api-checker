import { Cron } from 'croner'
import { findingKindLabel } from '../shared/findings.ts'
import { plural } from '../shared/labels.ts'
import type { Finding, RunSummary } from '../shared/types.ts'
import { all, get, type ProjectRow, type RunRow } from './db.ts'
import { env } from './env.ts'
import { HttpError } from './http.ts'
import { sendMail } from './mail.ts'
import { startRun } from './runner.ts'

export interface ScheduleRow {
  project_id: string
  enabled: number
  frequency: 'hourly' | 'daily' | 'weekdays' | 'weekly'
  time: string
  weekday: number
  timezone: string
  recipients: string
  notify: 'new' | 'open' | 'always'
}

const jobs = new Map<string, Cron>()

export function cronFor({ frequency, time, weekday }: Pick<ScheduleRow, 'frequency' | 'time' | 'weekday'>) {
  const [hour, minute] = time.split(':').map(Number)
  if (frequency === 'hourly') return `${minute} * * * *`
  if (frequency === 'daily') return `${minute} ${hour} * * *`
  if (frequency === 'weekdays') return `${minute} ${hour} * * 1-5`
  return `${minute} ${hour} * * ${weekday}`
}

export function nextRunAt(schedule: ScheduleRow) {
  if (!schedule.enabled) return null
  return new Cron(cronFor(schedule), { timezone: schedule.timezone, paused: true }).nextRun()?.toISOString() ?? null
}

export function reschedule(projectId: string) {
  jobs.get(projectId)?.stop()
  jobs.delete(projectId)
  const schedule = get<ScheduleRow>('SELECT * FROM schedules WHERE project_id = ?', projectId)
  if (!schedule?.enabled) return
  jobs.set(projectId, new Cron(cronFor(schedule), { timezone: schedule.timezone, protect: true, unref: true }, () => runScheduled(projectId)))
}

export function startScheduler() {
  for (const { project_id } of all<{ project_id: string }>('SELECT project_id FROM schedules WHERE enabled = 1')) reschedule(project_id)
}

export function stopScheduler() {
  for (const job of jobs.values()) job.stop()
  jobs.clear()
}

export async function runScheduled(projectId: string) {
  const project = get<ProjectRow>('SELECT * FROM projects WHERE id = ?', projectId)
  const schedule = get<ScheduleRow>('SELECT * FROM schedules WHERE project_id = ?', projectId)
  if (!project || !schedule) return reschedule(projectId)
  try {
    const { runId, finished } = await startRun(project, {
      label: project.spec_version ? `Scheduled, ${project.spec_version}` : 'Scheduled check',
      trigger: 'schedule',
      startedBy: null,
    })
    const opened = await finished
    const result = get<RunRow>('SELECT * FROM runs WHERE id = ?', runId)
    if (!result) return
    if (result.status === 'failed') return await notify(project, schedule, 'The scheduled check failed', `${result.error}\n\n${env.appUrl}/app/p/${project.id}/runs/${runId}`)
    const summary = JSON.parse(result.summary!) as RunSummary
    const open = all<{ kind: Finding['kind']; title: string; fingerprint: string }>(
      "SELECT kind, title, fingerprint FROM alerts WHERE project_id = ? AND state = 'open'", projectId,
    )
    if (schedule.notify === 'new' && opened.length === 0) return
    if (schedule.notify === 'open' && open.length === 0) return
    const { subject, text } = composeReport(project.name, runId, projectId, summary, opened, open.length)
    await notify(project, schedule, subject, text)
  } catch (error) {
    // A second run at the same time is fine to skip. Anything else is worth telling people about.
    if (error instanceof HttpError && error.status === 409) return
    const reason = error instanceof Error ? error.message : 'Unknown error.'
    await notify(project, schedule, 'The scheduled check could not start', `${reason}\n\n${env.appUrl}/app/p/${project.id}`)
  }
}

export function composeReport(projectName: string, runId: string, projectId: string, summary: RunSummary, opened: Finding[], openTotal: number) {
  const lines = opened.map((finding) => `- [${findingKindLabel[finding.kind]}] ${finding.method} ${finding.path}\n  ${finding.title}. ${finding.detail}`)
  return {
    subject: opened.length ? `${projectName}: ${plural(opened.length, 'new problem')}` : openTotal ? `${projectName}: nothing new, ${openTotal} still open` : `${projectName}: all as expected`,
    text: [
      opened.length ? `New since the last check:\n\n${lines.join('\n')}` : 'Nothing new since the last check.',
      `${summary.matched} of ${summary.matched + summary.exposed + summary.blocked + summary.unclear} answers matched the rules. ${plural(openTotal, 'alert')} open in total.`,
      `See the full result:\n${env.appUrl}/app/p/${projectId}/runs/${runId}`,
    ].join('\n\n'),
  }
}

async function notify(project: ProjectRow, schedule: ScheduleRow, subject: string, text: string) {
  const ids = JSON.parse(schedule.recipients) as string[]
  // Recipients are workspace members, looked up when sending, so people who left stop getting mail.
  const people = all<{ id: string; email: string; is_demo: number }>(
    'SELECT u.id, u.email, w.is_demo FROM users u JOIN workspaces w ON w.id = u.workspace_id WHERE u.workspace_id = ?', project.workspace_id,
  ).filter((person) => ids.includes(person.id))
  for (const person of people) {
    await sendMail({
      to: person.email, text, workspaceId: project.workspace_id, projectId: project.id, hold: person.is_demo === 1,
      subject: subject.startsWith(project.name) ? subject : `${project.name}: ${subject.charAt(0).toLowerCase()}${subject.slice(1)}`,
    })
  }
}
