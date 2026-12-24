import { Router, type Request, type Response } from 'express'
import { z } from 'zod'
import { checkPassword, hashPassword, newId, newToken, sha256 } from '../crypto.ts'
import { get, run, transaction, type UserRow } from '../db.ts'
import { createDemo, switchDemoUser } from '../demo/seed.ts'
import { env } from '../env.ts'
import { record } from '../history.ts'
import {
  clearSessionCookie,
  HttpError,
  inDays,
  loadUser,
  now,
  parse,
  rateLimit,
  readSessionToken,
  requireUser,
  sessionExpiry,
  setSessionCookie,
} from '../http.ts'
import { mailConfigured, sendMail } from '../mail.ts'

const name = z.string('Enter your name.').trim().min(1, 'Enter your name.').max(80, 'Use a shorter name.')
const email = z.email('Enter a valid email address.').max(200)
const password = z
  .string('Enter a password.')
  .min(10, 'Use at least 10 characters for the password.')
  .max(200, 'Use a password under 200 characters.')

const signupSchema = z.object({
  name,
  email,
  password,
  workspace: z.string('Enter a workspace name.').trim().min(1, 'Enter a workspace name.').max(80),
})
const loginSchema = z.object({ email, password: z.string('Enter your password.').min(1, 'Enter your password.').max(200) })

export const auth = Router()
const strict = rateLimit(20, 15)

function startSession(res: Response, userId: string) {
  const token = newToken()
  run('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)', sha256(token), userId, sessionExpiry())
  setSessionCookie(res, token)
}

function endSession(req: Request) {
  const token = readSessionToken(req)
  if (token) run('DELETE FROM sessions WHERE token_hash = ?', sha256(token))
}

function assertEmailFree(address: string) {
  if (get('SELECT 1 FROM users WHERE email = ?', address)) {
    throw new HttpError(409, 'An account with this email already exists. Sign in instead.')
  }
}

auth.get('/session', (req, res) => {
  res.json({ user: loadUser(req), demoEnabled: env.demoEnabled && env.sampleApiPort !== null, mailConfigured })
})

auth.post('/auth/signup', strict, async (req, res) => {
  const input = parse(signupSchema, req.body)
  assertEmailFree(input.email)
  const hash = await hashPassword(input.password)
  const userId = newId()
  transaction(() => {
    assertEmailFree(input.email)
    const workspaceId = newId()
    run('INSERT INTO workspaces (id, name, created_at) VALUES (?, ?, ?)', workspaceId, input.workspace, now())
    run(
      'INSERT INTO users (id, workspace_id, name, email, role, password_hash, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      userId, workspaceId, input.name, input.email, 'owner', hash, now(),
    )
    record({ workspaceId, user: { id: userId, name: input.name }, action: `Created the workspace ${input.workspace}` })
  })
  endSession(req)
  startSession(res, userId)
  res.status(201).json({ ok: true })
})

auth.post('/auth/login', strict, async (req, res) => {
  const input = parse(loginSchema, req.body)
  const user = get<UserRow>('SELECT * FROM users WHERE email = ?', input.email)
  // Hash even when the account does not exist, so response time does not reveal it.
  const valid = user ? await checkPassword(input.password, user.password_hash) : (await hashPassword(input.password), false)
  if (!user || !valid) throw new HttpError(401, 'That email and password do not match an account.')
  endSession(req)
  startSession(res, user.id)
  res.json({ ok: true })
})

auth.post('/auth/logout', (req, res) => {
  endSession(req)
  clearSessionCookie(res)
  res.json({ ok: true })
})

auth.post('/auth/forgot', rateLimit(6, 15), async (req, res) => {
  const input = parse(z.object({ email }), req.body)
  const user = get<UserRow>('SELECT * FROM users WHERE email = ?', input.email)
  if (user) {
    const token = newToken()
    run('DELETE FROM password_resets WHERE user_id = ?', user.id)
    run(
      'INSERT INTO password_resets (token_hash, user_id, expires_at) VALUES (?, ?, ?)',
      sha256(token), user.id, inDays(1 / 24),
    )
    void sendMail({
      to: user.email,
      subject: 'Reset your Rolecall password',
      text: `Hello ${user.name},\n\nOpen this link within an hour to choose a new password:\n${env.appUrl}/reset/${token}\n\nIf you did not ask for this, ignore this email. Your password has not changed.`,
      workspaceId: user.workspace_id,
      sensitive: true,
    })
  }
  res.json({ ok: true })
})

auth.post('/auth/reset', strict, async (req, res) => {
  const input = parse(z.object({ token: z.string().max(100), password }), req.body)
  const reset = get<{ user_id: string }>(
    'SELECT user_id FROM password_resets WHERE token_hash = ? AND expires_at > ?',
    sha256(input.token), now(),
  )
  if (!reset) throw new HttpError(400, 'This reset link has expired or was already used. Ask for a new one.')
  const hash = await hashPassword(input.password)
  transaction(() => {
    run('UPDATE users SET password_hash = ? WHERE id = ?', hash, reset.user_id)
    run('DELETE FROM password_resets WHERE user_id = ?', reset.user_id)
    run('DELETE FROM sessions WHERE user_id = ?', reset.user_id)
  })
  startSession(res, reset.user_id)
  res.json({ ok: true })
})

interface InviteRow {
  id: string
  workspace_id: string
  email: string | null
  role: 'owner' | 'staff' | 'viewer'
  workspace_name: string
  created_by: string
}

function findInvite(token: string) {
  const invite = get<InviteRow>(
    `SELECT i.*, w.name AS workspace_name FROM invites i JOIN workspaces w ON w.id = i.workspace_id
     WHERE i.token_hash = ? AND i.accepted_at IS NULL AND i.expires_at > ?`,
    sha256(token), now(),
  )
  if (!invite) throw new HttpError(404, 'This invitation has expired or was already used. Ask for a new one.')
  return invite
}

auth.get('/invites/:token', (req, res) => {
  const invite = findInvite(String(req.params.token))
  res.json({ workspace: invite.workspace_name, role: invite.role, email: invite.email, invitedBy: invite.created_by })
})

auth.post('/invites/:token', strict, async (req, res) => {
  const token = String(req.params.token)
  const input = parse(z.object({ name, email, password }), req.body)
  findInvite(token)
  assertEmailFree(input.email)
  const hash = await hashPassword(input.password)
  const userId = newId()
  transaction(() => {
    const invite = findInvite(token)
    assertEmailFree(input.email)
    if (invite.email && invite.email.toLowerCase() !== input.email.toLowerCase()) {
      throw new HttpError(400, `This invitation was made for ${invite.email}.`)
    }
    run(
      'INSERT INTO users (id, workspace_id, name, email, role, password_hash, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      userId, invite.workspace_id, input.name, input.email, invite.role, hash, now(),
    )
    run('UPDATE invites SET accepted_at = ? WHERE id = ?', now(), invite.id)
    record({
      workspaceId: invite.workspace_id,
      user: { id: userId, name: input.name },
      action: `Joined as ${invite.role}, invited by ${invite.created_by}`,
    })
  })
  endSession(req)
  startSession(res, userId)
  res.status(201).json({ ok: true })
})

auth.post('/demo', rateLimit(30, 15), async (req, res) => {
  if (!env.demoEnabled) throw new HttpError(404, 'The demo is turned off on this installation.')
  const { role } = parse(z.object({ role: z.enum(['owner', 'staff', 'viewer']).default('owner') }), req.body)
  const current = loadUser(req)
  const userId = current?.isDemo ? switchDemoUser(current.workspaceId, role) : await createDemo(role)
  endSession(req)
  startSession(res, userId)
  res.status(201).json({ ok: true })
})

auth.patch('/me', requireUser, (req, res) => {
  const input = parse(z.object({ name }), req.body)
  run('UPDATE users SET name = ? WHERE id = ?', input.name, res.locals.user.id)
  res.json({ ok: true })
})

auth.post('/me/password', strict, requireUser, async (req, res) => {
  const { user } = res.locals
  if (user.isDemo) throw new HttpError(403, 'Demo accounts have no password to change.')
  const input = parse(z.object({ current: z.string().max(200), password }), req.body)
  const row = get<UserRow>('SELECT * FROM users WHERE id = ?', user.id)
  if (!row || !(await checkPassword(input.current, row.password_hash))) {
    throw new HttpError(400, 'Your current password is not right.')
  }
  const hash = await hashPassword(input.password)
  const keep = sha256(readSessionToken(req) ?? '')
  run('UPDATE users SET password_hash = ? WHERE id = ?', hash, user.id)
  run('DELETE FROM sessions WHERE user_id = ? AND token_hash <> ?', user.id, keep)
  res.json({ ok: true })
})
