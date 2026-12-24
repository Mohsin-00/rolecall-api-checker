import { readFileSync } from 'node:fs'
import { authLabel, levelLabel } from '../../shared/labels.ts'
import type { Change, WorkspaceRole } from '../../shared/types.ts'
import { applySpec, createProject, endpointRows, loginRows, setRule } from '../config.ts'
import { encrypt, newId, newToken } from '../crypto.ts'
import { all, get, run, transaction, type ProjectRow } from '../db.ts'
import { parseSpec } from '../engine/openapi.ts'
import { suggestRules } from '../engine/suggest.ts'
import { env } from '../env.ts'
import { diff, record } from '../history.ts'
import { HttpError, inDays, now } from '../http.ts'
import { startRun } from '../runner.ts'
import { SAMPLE_SECRET, sampleLogins } from './sample-api.ts'

const spec = parseSpec(readFileSync(new URL('../../samples/tidewater-openapi.yaml', import.meta.url), 'utf8'))

const people: Record<WorkspaceRole, string> = { owner: 'Farah Siddiqui', staff: 'Tom Okafor', viewer: 'Elena Petrova' }
const loginNames = { admin: 'Admin', staff: 'Staff', customer: 'Customer' }
const levels = { admin: 'admin', staff: 'staff', customer: 'user' }

const daysAgo = (days: number, hour: number, minute: number) => {
  const date = new Date(Date.now() - days * 86_400_000)
  date.setUTCHours(hour, minute, 0, 0)
  return date.toISOString()
}

export function switchDemoUser(workspaceId: string, role: WorkspaceRole) {
  const user = get<{ id: string }>('SELECT id FROM users WHERE workspace_id = ? AND name = ?', workspaceId, people[role])
  if (!user) throw new HttpError(404, 'This demo has ended. Open a new one.')
  return user.id
}

/** Every visitor gets a workspace of their own, so nobody sees what someone else did in the demo. */
export async function createDemo(role: WorkspaceRole) {
  removeExpiredDemos()
  if (env.sampleApiPort === null) throw new HttpError(503, 'The demo is not available right now.')
  const workspaceId = newId()
  const ids = { owner: newId(), staff: newId(), viewer: newId() }
  const base = `http://127.0.0.1:${env.sampleApiPort}`

  const projectId = transaction(() => {
    run('INSERT INTO workspaces (id, name, is_demo, created_at, expires_at) VALUES (?, ?, 1, ?, ?)', workspaceId, 'Tidewater Tool Hire', now(), inDays(1))
    for (const [key, name] of Object.entries(people) as [WorkspaceRole, string][]) {
      run(
        // "!" is not a valid hash, so nobody can sign in to a demo account with a password.
        "INSERT INTO users (id, workspace_id, name, email, role, password_hash, created_at) VALUES (?, ?, ?, ?, ?, '!', ?)",
        ids[key], workspaceId, name, `${name.split(' ')[0].toLowerCase()}.${workspaceId.slice(0, 8)}@demo.invalid`, key, daysAgo(24, 9, 0),
      )
    }
    const id = createProject(workspaceId, 'Hire desk API', `${base}/2.3`, `rolecall-${newToken()}`)
    applySpec(id, { ...spec, version: '2.3' })
    run(
      'UPDATE projects SET signing_secret = ?, verified_at = ?, verified_by = ? WHERE id = ?',
      encrypt(SAMPLE_SECRET), now(), 'file', id,
    )
    sampleLogins.forEach((login, position) => {
      run(
        "INSERT INTO logins (id, project_id, name, level, auth_type, secret, position, updated_at) VALUES (?, ?, ?, ?, 'login', ?, ?, ?)",
        newId(), id, loginNames[login.role], levels[login.role],
        encrypt({ loginPath: '/auth/login', loginBody: JSON.stringify({ email: login.email, password: login.password }), tokenPath: 'token' }),
        position, now(),
      )
    })
    seedRules(id)
    return id
  })

  // Both checks really run against the sample API. Only their dates are moved back.
  await seedRun(projectId, '2.3', daysAgo(16, 10, 4), people.staff)
  run("UPDATE projects SET base_url = ?, spec_version = '2.4' WHERE id = ?", `${base}/2.4`, projectId)
  await seedRun(projectId, '2.4', daysAgo(2, 15, 32), people.staff)
  seedHistory(workspaceId, projectId, ids)
  return ids[role]
}

function seedRules(projectId: string) {
  const logins = loginRows(projectId)
  const endpoints = endpointRows(projectId)
  const suggestions = suggestRules(
    endpoints.map((row) => ({
      id: row.id, method: row.method as never, path: row.path, scopes: [], secured: row.secured === null ? null : row.secured === 1,
    })),
    logins, new Set(),
  )
  for (const suggestion of suggestions) for (const rule of suggestion.rules) setRule(suggestion.endpointId, rule.loginId, rule.expected)

  // A few places where this company decided differently from the suggestion.
  const id = (name: string) => logins.find((login) => login.name === name)!.id
  const endpoint = (method: string, path: string) => endpoints.find((row) => row.method === method && row.path === path)!.id
  setRule(endpoint('GET', '/bookings'), id('Customer'), 'deny')
  setRule(endpoint('PATCH', '/bookings/{bookingId}'), id('Customer'), 'deny')
  setRule(endpoint('GET', '/customers/{customerId}'), id('Customer'), 'deny')
  setRule(endpoint('POST', '/tools'), id('Customer'), 'deny')

  const field = (pattern: string, names: string[]) =>
    run('INSERT INTO private_fields (id, project_id, pattern, login_ids) VALUES (?, ?, ?, ?)', newId(), projectId, pattern, JSON.stringify(names.map(id)))
  field('salary', ['Admin'])
  field('supplierCost', ['Admin', 'Staff'])
  field('idNumber', ['Admin', 'Staff'])
}

async function seedRun(projectId: string, version: string, at: string, by: string) {
  const project = get<ProjectRow>('SELECT * FROM projects WHERE id = ?', projectId)!
  const { runId, finished } = await startRun(project, { label: `Release ${version}`, trigger: 'manual', startedBy: by })
  await finished
  transaction(() => {
    run('UPDATE runs SET started_at = ?, finished_at = ? WHERE id = ?', at, new Date(Date.parse(at) + 9000).toISOString(), runId)
    run('UPDATE alerts SET opened_at = ? WHERE first_run_id = ?', at, runId)
    run("UPDATE alerts SET closed_at = ? WHERE state = 'resolved' AND project_id = ? AND closed_at > ?", at, projectId, at)
  })
}

function seedHistory(workspaceId: string, projectId: string, ids: Record<WorkspaceRole, string>) {
  const project = { id: projectId, name: 'Hire desk API' }
  const entry = (days: number, hour: number, minute: number, who: WorkspaceRole, action: string, changes: Change[] = [], inProject = true) =>
    record({ workspaceId, user: { id: ids[who], name: people[who] }, project: inProject ? project : undefined, action, changes, at: daysAgo(days, hour, minute) })

  transaction(() => {
    entry(24, 9, 0, 'owner', 'Created the workspace Tidewater Tool Hire', [], false)
    entry(24, 9, 6, 'staff', 'Joined as staff, invited by Farah Siddiqui', [], false)
    entry(23, 13, 20, 'staff', 'Created the project')
    entry(23, 13, 24, 'staff', 'Uploaded openapi-2.3.yaml', diff({ Version: [null, '2.3'], Endpoints: [null, spec.endpoints.length] }))
    entry(22, 8, 51, 'owner', 'Proved ownership of the API with a file')
    entry(22, 9, 15, 'staff', 'Added the test login Admin', diff({ Level: [null, levelLabel.admin], 'How it signs in': [null, authLabel.login] }))
    entry(22, 9, 17, 'staff', 'Added the test login Staff', diff({ Level: [null, levelLabel.staff], 'How it signs in': [null, authLabel.login] }))
    entry(22, 9, 18, 'staff', 'Added the test login Customer', diff({ Level: [null, levelLabel.user], 'How it signs in': [null, authLabel.login] }))
    entry(21, 14, 2, 'staff', 'Changed 2 rules', [
      { field: 'GET /bookings, Customer', from: 'allow', to: 'deny' }, { field: 'POST /tools, Customer', from: 'allow', to: 'deny' },
    ])
    entry(21, 14, 10, 'owner', 'Marked salary as private', diff({ 'May see it': [null, 'Admin'] }))
    entry(18, 11, 40, 'viewer', 'Joined as viewer, invited by Farah Siddiqui', [], false)
    entry(16, 10, 4, 'staff', 'Started the check Release 2.3')
    entry(9, 16, 25, 'owner', 'Changed 1 rule', [{ field: 'GET /customers/{customerId}, Customer', from: 'allow', to: 'deny' }])
    entry(2, 15, 30, 'staff', 'Uploaded openapi-2.4.yaml', diff({ Version: ['2.3', '2.4'] }))
    entry(2, 15, 32, 'staff', 'Started the check Release 2.4')
    run(
      `INSERT INTO schedules (project_id, enabled, frequency, time, weekday, timezone, recipients, notify) VALUES (?, 0, 'weekdays', '06:30', 1, 'Europe/London', ?, 'new')`,
      projectId, JSON.stringify([ids.owner, ids.staff]),
    )
  })
}

export function removeExpiredDemos() {
  for (const { id } of all<{ id: string }>('SELECT id FROM workspaces WHERE expires_at IS NOT NULL AND expires_at < ?', now())) {
    run('DELETE FROM workspaces WHERE id = ?', id)
  }
}
