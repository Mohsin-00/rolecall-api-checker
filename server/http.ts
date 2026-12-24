import type { NextFunction, Request, Response } from 'express'
import type { ZodType } from 'zod'
import type { WorkspaceRole } from '../shared/types.ts'
import { sha256 } from './crypto.ts'
import { get, run, type ProjectRow, type UserRow } from './db.ts'
import { env } from './env.ts'

export class HttpError extends Error {
  status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

export interface SessionUser {
  id: string
  name: string
  email: string
  role: WorkspaceRole
  workspaceId: string
  workspaceName: string
  isDemo: boolean
  demoExpiresAt: string | null
}

declare global {
  namespace Express {
    interface Locals {
      user: SessionUser
      project: ProjectRow
    }
  }
}

export const now = () => new Date().toISOString()
export const inDays = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString()

export function parse<T>(schema: ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value ?? {})
  if (result.success) return result.data
  throw new HttpError(400, result.error.issues[0]?.message ?? 'Check the form and try again.')
}

const COOKIE = 'rolecall_session'
const SESSION_DAYS = 14

export function setSessionCookie(res: Response, token: string) {
  res.cookie(COOKIE, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: env.appUrl.startsWith('https://'),
    maxAge: SESSION_DAYS * 86_400_000,
    path: '/',
  })
}

export function clearSessionCookie(res: Response) {
  res.clearCookie(COOKIE, { path: '/' })
}

export const sessionExpiry = () => inDays(SESSION_DAYS)

export function readSessionToken(req: Request) {
  for (const part of (req.headers.cookie ?? '').split(';')) {
    const [name, value] = part.trim().split('=')
    if (name === COOKIE && value) return value
  }
  return null
}

export function loadUser(req: Request): SessionUser | null {
  const token = readSessionToken(req)
  if (!token) return null
  const row = get<UserRow & { workspace_name: string; is_demo: number; demo_expires: string | null }>(
    `SELECT u.*, w.name AS workspace_name, w.is_demo, w.expires_at AS demo_expires
     FROM sessions s JOIN users u ON u.id = s.user_id JOIN workspaces w ON w.id = u.workspace_id
     WHERE s.token_hash = ? AND s.expires_at > ? AND (w.expires_at IS NULL OR w.expires_at > ?)`,
    sha256(token),
    now(),
    now(),
  )
  if (!row) return null
  if (!row.last_seen_at || Date.now() - Date.parse(row.last_seen_at) > 300_000) {
    run('UPDATE users SET last_seen_at = ? WHERE id = ?', now(), row.id)
  }
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    role: row.role,
    workspaceId: row.workspace_id,
    workspaceName: row.workspace_name,
    isDemo: row.is_demo === 1,
    demoExpiresAt: row.demo_expires,
  }
}

export function requireUser(req: Request, res: Response, next: NextFunction) {
  const user = loadUser(req)
  if (!user) throw new HttpError(401, 'Sign in to continue.')
  res.locals.user = user
  next()
}

const rank: Record<WorkspaceRole, number> = { viewer: 0, staff: 1, owner: 2 }

export function requireRole(role: WorkspaceRole) {
  return (_req: Request, res: Response, next: NextFunction) => {
    if (rank[res.locals.user.role] < rank[role]) {
      throw new HttpError(
        403,
        role === 'owner' ? 'Only an owner can do this.' : 'Viewers can look but not change anything. Ask an owner for staff access.',
      )
    }
    next()
  }
}

export function loadProject(req: Request, res: Response, next: NextFunction) {
  const project = get<ProjectRow>(
    'SELECT * FROM projects WHERE id = ? AND workspace_id = ?',
    String(req.params.projectId),
    res.locals.user.workspaceId,
  )
  if (!project) throw new HttpError(404, 'This project does not exist, or it was deleted.')
  res.locals.project = project
  next()
}

/** Refuses state-changing requests that a browser sent from another site. */
export function sameOrigin(req: Request, _res: Response, next: NextFunction) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    const origin = req.headers.origin
    if (origin && URL.parse(origin)?.host !== req.headers.host) {
      throw new HttpError(403, 'This request came from another site.')
    }
  }
  next()
}

export function rateLimit(limit: number, windowMinutes: number) {
  const hits = new Map<string, { count: number; resetAt: number }>()
  return (req: Request, res: Response, next: NextFunction) => {
    const time = Date.now()
    if (hits.size > 5000) for (const [key, entry] of hits) if (entry.resetAt < time) hits.delete(key)
    const key = req.ip ?? 'unknown'
    const entry = hits.get(key)
    if (!entry || entry.resetAt < time) {
      hits.set(key, { count: 1, resetAt: time + windowMinutes * 60_000 })
    } else if (++entry.count > limit) {
      res.setHeader('Retry-After', Math.ceil((entry.resetAt - time) / 1000))
      throw new HttpError(429, 'Too many attempts. Wait a few minutes and try again.')
    }
    next()
  }
}

export function sendFile(res: Response, name: string, type: string, content: Buffer | string) {
  const safe = name.replace(/[^\w.-]+/g, '-').replace(/-+/g, '-')
  res.setHeader('Content-Type', type)
  res.setHeader('Content-Disposition', `attachment; filename="${safe}"`)
  res.send(content)
}
