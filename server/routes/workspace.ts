import { Router } from 'express'
import { z } from 'zod'
import type { Change } from '../../shared/types.ts'
import { newId, newToken, sha256 } from '../crypto.ts'
import { all, get, run, transaction, type UserRow } from '../db.ts'
import { env } from '../env.ts'
import { diff, record } from '../history.ts'
import { HttpError, inDays, now, parse, requireRole, sendFile } from '../http.ts'
import { sendMail } from '../mail.ts'
import { historyWorkbook } from '../reports/excel.ts'

export const workspace = Router()
const role = z.enum(['owner', 'staff', 'viewer'], 'Choose a role.')

workspace.get('/people', (_req, res) => {
  const { workspaceId } = res.locals.user
  res.json({
    people: all<UserRow>('SELECT * FROM users WHERE workspace_id = ? ORDER BY created_at', workspaceId).map((user) => ({
      id: user.id,
      name: user.name,
      email: user.email,
      role: user.role,
      joinedAt: user.created_at,
      lastSeenAt: user.last_seen_at,
    })),
    invites: all(
      `SELECT id, email, role, created_by AS createdBy, expires_at AS expiresAt FROM invites
       WHERE workspace_id = ? AND accepted_at IS NULL AND expires_at > ? ORDER BY created_at DESC`,
      workspaceId, now(),
    ),
  })
})

workspace.post('/people/invites', requireRole('owner'), async (req, res) => {
  const { user } = res.locals
  const input = parse(
    z.object({ email: z.union([z.literal(''), z.email('Enter a valid email address, or leave it empty.')]).optional(), role }),
    req.body,
  )
  const address = input.email || null
  if (address && get('SELECT 1 FROM users WHERE email = ?', address)) {
    throw new HttpError(409, 'Someone with this email already has an account.')
  }
  const token = newToken()
  run(
    'INSERT INTO invites (id, workspace_id, email, role, token_hash, created_by, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    newId(), user.workspaceId, address, input.role, sha256(token), user.name, now(), inDays(7),
  )
  record({ workspaceId: user.workspaceId, user, action: `Invited ${address ?? 'someone by link'} as ${input.role}` })
  const link = `${env.appUrl}/join/${token}`
  let mail = null
  if (address) {
    mail = await sendMail({
      to: address,
      subject: `${user.name} invited you to ${user.workspaceName} on Rolecall`,
      text: `${user.name} invited you to join ${user.workspaceName} as ${input.role}.\n\nCreate your account within 7 days:\n${link}`,
      workspaceId: user.workspaceId,
      hold: user.isDemo,
      sensitive: true,
    })
  }
  res.status(201).json({ link, mail })
})

workspace.delete('/people/invites/:id', requireRole('owner'), (req, res) => {
  const { user } = res.locals
  const invite = get<{ email: string | null; role: string }>(
    'SELECT email, role FROM invites WHERE id = ? AND workspace_id = ?', String(req.params.id), user.workspaceId,
  )
  if (!invite) throw new HttpError(404, 'This invitation no longer exists.')
  run('DELETE FROM invites WHERE id = ?', String(req.params.id))
  record({ workspaceId: user.workspaceId, user, action: `Cancelled the ${invite.role} invitation for ${invite.email ?? 'a link'}` })
  res.json({ ok: true })
})

function findPerson(id: string, workspaceId: string) {
  const person = get<UserRow>('SELECT * FROM users WHERE id = ? AND workspace_id = ?', id, workspaceId)
  if (!person) throw new HttpError(404, 'This person is no longer in the workspace.')
  return person
}

function assertAnotherOwner(person: UserRow) {
  const owners = all('SELECT id FROM users WHERE workspace_id = ? AND role = ?', person.workspace_id, 'owner')
  if (person.role === 'owner' && owners.length === 1) {
    throw new HttpError(400, 'A workspace needs at least one owner. Make someone else an owner first.')
  }
}

workspace.patch('/people/:id', requireRole('owner'), (req, res) => {
  const { user } = res.locals
  const input = parse(z.object({ role }), req.body)
  transaction(() => {
    const person = findPerson(String(req.params.id), user.workspaceId)
    if (person.role === input.role) return
    assertAnotherOwner(person)
    run('UPDATE users SET role = ? WHERE id = ?', input.role, person.id)
    record({
      workspaceId: user.workspaceId, user,
      action: `Changed the role of ${person.name}`,
      changes: diff({ Role: [person.role, input.role] }),
    })
  })
  res.json({ ok: true })
})

workspace.delete('/people/:id', requireRole('owner'), (req, res) => {
  const { user } = res.locals
  transaction(() => {
    const person = findPerson(String(req.params.id), user.workspaceId)
    assertAnotherOwner(person)
    run('DELETE FROM users WHERE id = ?', person.id)
    record({ workspaceId: user.workspaceId, user, action: `Removed ${person.name} from the workspace` })
  })
  res.json({ ok: true })
})

interface HistoryRow {
  id: number
  project_id: string | null
  project_name: string | null
  user_name: string
  action: string
  changes: string
  created_at: string
}

function readHistory(workspaceId: string, query: Record<string, unknown>, limit: number) {
  const project = typeof query.project === 'string' && query.project ? query.project : null
  const person = typeof query.person === 'string' && query.person ? query.person : null
  const before = Number(query.before) || Number.MAX_SAFE_INTEGER
  return all<HistoryRow>(
    `SELECT * FROM history WHERE workspace_id = ? AND id < ?
     AND (? IS NULL OR project_id = ?) AND (? IS NULL OR user_name = ?) ORDER BY id DESC LIMIT ?`,
    workspaceId, before, project, project, person, person, limit,
  ).map((row) => ({
    id: row.id,
    projectId: row.project_id,
    projectName: row.project_name,
    person: row.user_name,
    action: row.action,
    changes: JSON.parse(row.changes) as Change[],
    at: row.created_at,
  }))
}

workspace.get('/history', (req, res) => {
  const { workspaceId } = res.locals.user
  const entries = readHistory(workspaceId, req.query, 51)
  res.json({
    entries: entries.slice(0, 50),
    more: entries.length > 50,
    people: all<{ user_name: string }>(
      'SELECT DISTINCT user_name FROM history WHERE workspace_id = ? ORDER BY user_name', workspaceId,
    ).map((row) => row.user_name),
  })
})

workspace.get('/history.xlsx', async (req, res) => {
  const entries = readHistory(res.locals.user.workspaceId, req.query, 10_000)
  sendFile(res, 'history.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', await historyWorkbook(entries))
})
