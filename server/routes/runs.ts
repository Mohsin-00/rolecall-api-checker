import { Router } from 'express'
import { z } from 'zod'
import { buildFindings } from '../../shared/findings.ts'
import { notifyLabel } from '../../shared/labels.ts'
import type { RunDetail } from '../../shared/types.ts'
import { newId, newToken, sha256 } from '../crypto.ts'
import { all, get, run, type RunRow } from '../db.ts'
import { compareRuns } from '../engine/compare.ts'
import { env } from '../env.ts'
import { diff, record } from '../history.ts'
import { HttpError, inDays, loadProject, now, parse, rateLimit, requireRole, sendFile } from '../http.ts'
import { mailConfigured } from '../mail.ts'
import { runWorkbook } from '../reports/excel.ts'
import { runPdf } from '../reports/pdf.ts'
import { previousRun, readRun, startRun, toRunInfo } from '../runner.ts'
import { nextRunAt, reschedule, type ScheduleRow } from '../scheduler.ts'

export const runs = Router()
const staff = requireRole('staff')
const one = Router({ mergeParams: true })
runs.use('/projects/:projectId', loadProject, one)

const finishedRun = (runId: unknown, projectId?: string) => {
  const detail = readRun(String(runId), projectId)
  if (detail.status !== 'done') throw new HttpError(409, 'This check has not finished.')
  return detail
}

one.get('/runs', (_req, res) => {
  res.json({
    runs: all<RunRow>('SELECT * FROM runs WHERE project_id = ? ORDER BY started_at DESC LIMIT 200', res.locals.project.id).map(toRunInfo),
  })
})

one.post('/runs', staff, async (req, res) => {
  const { user, project } = res.locals
  const input = parse(z.object({ label: z.string().trim().max(60, 'Use a shorter name.').optional() }), req.body)
  const label = input.label || (project.spec_version ? `Release ${project.spec_version}` : 'Check')
  const { runId } = await startRun(project, { label, trigger: 'manual', startedBy: user.name })
  record({ workspaceId: user.workspaceId, user, project, action: `Started the check ${label}` })
  res.status(201).json({ id: runId })
})

one.get('/runs/:runId', (req, res) => {
  const detail = readRun(String(req.params.runId), res.locals.project.id)
  res.json({ run: detail, findings: buildFindings(detail.results, detail.tokens), previousRunId: previousRun(detail) })
})

one.delete('/runs/:runId', requireRole('owner'), (req, res) => {
  const { user, project } = res.locals
  const detail = readRun(String(req.params.runId), project.id)
  if (detail.status === 'running') throw new HttpError(409, 'Wait until this check has finished.')
  run('DELETE FROM runs WHERE id = ?', detail.id)
  record({ workspaceId: user.workspaceId, user, project, action: `Deleted the check ${detail.label}` })
  res.json({ ok: true })
})

async function sendPdf(res: Parameters<typeof sendFile>[0], detail: RunDetail) {
  const earlier = previousRun(detail)
  const comparison = earlier ? compareRuns(readRun(earlier, detail.projectId), detail) : null
  sendFile(res, `${detail.projectName}-${detail.label}.pdf`, 'application/pdf', await runPdf(detail, comparison))
}

one.get('/runs/:runId/report.pdf', async (req, res) => {
  await sendPdf(res, finishedRun(req.params.runId, res.locals.project.id))
})

one.get('/runs/:runId/report.xlsx', async (req, res) => {
  const detail = finishedRun(req.params.runId, res.locals.project.id)
  sendFile(
    res, `${detail.projectName}-${detail.label}.xlsx`,
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', await runWorkbook(detail),
  )
})

one.get('/compare', (req, res) => {
  const { project } = res.locals
  const to = finishedRun(req.query.to, project.id)
  const from = finishedRun(req.query.from, project.id)
  res.json(compareRuns(from, to))
})

// Links that let someone without an account read one report

one.get('/runs/:runId/shares', (req, res) => {
  const detail = readRun(String(req.params.runId), res.locals.project.id)
  res.json({
    shares: all(
      'SELECT id, created_by AS createdBy, created_at AS createdAt, expires_at AS expiresAt FROM shares WHERE run_id = ? AND expires_at > ? ORDER BY created_at DESC',
      detail.id, now(),
    ),
  })
})

one.post('/runs/:runId/shares', staff, (req, res) => {
  const { user, project } = res.locals
  const detail = finishedRun(req.params.runId, project.id)
  const { days } = parse(z.object({ days: z.union([z.literal(1), z.literal(7), z.literal(30)]).default(7) }), req.body)
  const token = newToken()
  run(
    'INSERT INTO shares (id, run_id, token_hash, created_by, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)',
    newId(), detail.id, sha256(token), user.name, now(), inDays(days),
  )
  record({ workspaceId: user.workspaceId, user, project, action: `Made a public link to the check ${detail.label}, valid for ${days} ${days === 1 ? 'day' : 'days'}` })
  res.status(201).json({ link: `${env.appUrl}/share/${token}` })
})

one.delete('/runs/:runId/shares/:shareId', staff, (req, res) => {
  const { user, project } = res.locals
  const detail = readRun(String(req.params.runId), project.id)
  const removed = run('DELETE FROM shares WHERE id = ? AND run_id = ?', String(req.params.shareId), detail.id)
  if (removed) record({ workspaceId: user.workspaceId, user, project, action: `Turned off a public link to the check ${detail.label}` })
  res.json({ ok: true })
})

// Alerts

one.get('/alerts', (_req, res) => {
  res.json({
    alerts: all(
      `SELECT a.id, a.kind, a.fingerprint, a.title, a.detail, a.state, a.opened_at AS openedAt, a.closed_at AS closedAt, a.closed_by AS closedBy,
         a.last_run_id AS lastRunId, r.label AS firstLabel
       FROM alerts a LEFT JOIN runs r ON r.id = a.first_run_id WHERE a.project_id = ?
       ORDER BY CASE a.state WHEN 'open' THEN 0 WHEN 'accepted' THEN 1 ELSE 2 END, a.opened_at DESC, a.rowid`,
      res.locals.project.id,
    ).map((row) => {
      const { fingerprint, ...alert } = row as { fingerprint: string }
      return { ...alert, endpoint: fingerprint.split('|')[1] }
    }),
  })
})

one.patch('/alerts/:alertId', staff, (req, res) => {
  const { user, project } = res.locals
  const { state } = parse(z.object({ state: z.enum(['open', 'accepted']) }), req.body)
  const alert = get<{ id: string; title: string; state: string; fingerprint: string }>(
    'SELECT * FROM alerts WHERE id = ? AND project_id = ?', String(req.params.alertId), project.id,
  )
  if (!alert) throw new HttpError(404, 'This alert no longer exists.')
  if (alert.state === 'resolved') throw new HttpError(409, 'This was already fixed.')
  run(
    'UPDATE alerts SET state = ?, closed_at = ?, closed_by = ? WHERE id = ?',
    state, state === 'accepted' ? now() : null, state === 'accepted' ? user.name : null, alert.id,
  )
  record({
    workspaceId: user.workspaceId, user, project,
    action: `${state === 'accepted' ? 'Accepted' : 'Reopened'} the alert on ${alert.fingerprint.split('|')[1]}`,
    changes: diff({ [alert.title]: [alert.state, state] }),
  })
  res.json({ ok: true })
})

// Schedule

one.get('/schedule', (_req, res) => {
  const { project, user } = res.locals
  const row = get<ScheduleRow>('SELECT * FROM schedules WHERE project_id = ?', project.id)
  res.json({
    schedule: row
      ? {
          enabled: row.enabled === 1, frequency: row.frequency, time: row.time, weekday: row.weekday, timezone: row.timezone,
          recipients: JSON.parse(row.recipients), notify: row.notify,
        }
      : null,
    nextRunAt: row ? nextRunAt(row) : null,
    people: all('SELECT id, name, email FROM users WHERE workspace_id = ? ORDER BY name', user.workspaceId),
    mail: all(
      'SELECT id, recipient, subject, body, status, error, created_at AS at FROM mail_log WHERE project_id = ? ORDER BY id DESC LIMIT 20', project.id,
    ),
    mailConfigured,
  })
})

const frequencyLabel = { hourly: 'every hour', daily: 'every day', weekdays: 'Monday to Friday', weekly: 'every week' }

one.put('/schedule', staff, (req, res) => {
  const { user, project } = res.locals
  const input = parse(
    z.object({
      enabled: z.boolean(),
      frequency: z.enum(['hourly', 'daily', 'weekdays', 'weekly']),
      time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Enter a time such as 06:30.'),
      weekday: z.number().int().min(0).max(6),
      timezone: z.string().refine((zone) => {
        try {
          return Boolean(new Intl.DateTimeFormat('en', { timeZone: zone }))
        } catch {
          return false
        }
      }, 'Choose a time zone from the list.'),
      recipients: z.array(z.string()).max(50),
      notify: z.enum(['new', 'open', 'always']),
    }),
    req.body,
  )
  const people = all<{ id: string; name: string }>('SELECT id, name FROM users WHERE workspace_id = ?', user.workspaceId)
  const recipients = people.filter((person) => input.recipients.includes(person.id))
  const before = get<ScheduleRow>('SELECT * FROM schedules WHERE project_id = ?', project.id)
  run(
    `INSERT INTO schedules (project_id, enabled, frequency, time, weekday, timezone, recipients, notify) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT DO UPDATE SET enabled = excluded.enabled, frequency = excluded.frequency, time = excluded.time, weekday = excluded.weekday,
       timezone = excluded.timezone, recipients = excluded.recipients, notify = excluded.notify`,
    project.id, Number(input.enabled), input.frequency, input.time, input.weekday, input.timezone, JSON.stringify(recipients.map((person) => person.id)), input.notify,
  )
  reschedule(project.id)
  const names = (ids: string) => people.filter((person) => (JSON.parse(ids) as string[]).includes(person.id)).map((person) => person.name).join(', ')
  const changes = diff({
    Schedule: [before ? before.enabled === 1 : null, input.enabled], Runs: [before && frequencyLabel[before.frequency], frequencyLabel[input.frequency]],
    Time: [before?.time, input.time], 'Time zone': [before?.timezone, input.timezone],
    'Emails go to': [before && names(before.recipients), recipients.map((person) => person.name).join(', ')], 'Email is sent': [before && notifyLabel[before.notify], notifyLabel[input.notify]],
  })
  if (changes.length) record({ workspaceId: user.workspaceId, user, project, action: 'Changed the schedule', changes })
  res.json({ ok: true })
})

// Public, no session needed

export const shared = Router()
const lookups = rateLimit(120, 5)

function sharedRun(token: string) {
  const share = get<{ run_id: string; expires_at: string }>('SELECT run_id, expires_at FROM shares WHERE token_hash = ? AND expires_at > ?', sha256(token), now())
  if (!share) throw new HttpError(404, 'This link has expired or was turned off. Ask for a new one.')
  return { detail: finishedRun(share.run_id), expiresAt: share.expires_at }
}

shared.get('/share/:token', lookups, (req, res) => {
  const { detail, expiresAt } = sharedRun(String(req.params.token))
  res.json({ run: detail, findings: buildFindings(detail.results, detail.tokens), expiresAt })
})

shared.get('/share/:token/report.pdf', lookups, async (req, res) => {
  await sendPdf(res, sharedRun(String(req.params.token)).detail)
})
