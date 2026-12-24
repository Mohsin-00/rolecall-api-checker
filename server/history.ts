import type { Change } from '../shared/types.ts'
import { run } from './db.ts'
import { now } from './http.ts'

interface Entry {
  workspaceId: string
  user: { id: string | null; name: string }
  project?: { id: string; name: string }
  action: string
  changes?: Change[]
  at?: string
}

/** Every change a person makes goes through here. Secrets are never passed in, only the fact that they changed. */
export function record({ workspaceId, user, project, action, changes = [], at }: Entry) {
  run(
    `INSERT INTO history (workspace_id, project_id, project_name, user_id, user_name, action, changes, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    workspaceId,
    project?.id ?? null,
    project?.name ?? null,
    user.id,
    user.name,
    action,
    JSON.stringify(changes),
    at ?? now(),
  )
}

/** Lists only the fields that really changed. */
export function diff(fields: Record<string, [from: unknown, to: unknown]>): Change[] {
  const text = (value: unknown) => {
    if (value === null || value === undefined || value === '') return null
    return typeof value === 'boolean' ? (value ? 'on' : 'off') : String(value)
  }
  return Object.entries(fields)
    .map(([field, [from, to]]) => ({ field, from: text(from), to: text(to) }))
    .filter((change) => change.from !== change.to)
}
