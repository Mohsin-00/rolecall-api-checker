import type { Expected, Method } from '../shared/types.ts'
import { decrypt, newId } from './crypto.ts'
import { all, get, run, transaction, type EndpointRow, type FieldRow, type LoginRow } from './db.ts'
import { defaultFields, type PrivateField } from './engine/fields.ts'
import { guessParam, type Spec } from './engine/openapi.ts'
import type { LoginSecret, ScanEndpoint, ScanLogin } from './engine/scan.ts'
import { now } from './http.ts'

export const ANONYMOUS = 'No login'

export function endpointRows(projectId: string) {
  return all<EndpointRow>('SELECT * FROM endpoints WHERE project_id = ? AND present = 1 ORDER BY position, path', projectId)
}

export function readEndpoints(projectId: string): ScanEndpoint[] {
  return endpointRows(projectId).map((row) => ({
    id: row.id, method: row.method as Method, path: row.path,
    secured: row.secured === null ? null : row.secured === 1,
    params: JSON.parse(row.params), query: JSON.parse(row.query), body: row.body,
  }))
}

export function loginRows(projectId: string) {
  return all<LoginRow>('SELECT * FROM logins WHERE project_id = ? ORDER BY position, updated_at', projectId)
}

export const toScanLogin = (row: LoginRow): ScanLogin => ({
  id: row.id, name: row.name, level: row.level, authType: row.auth_type,
  secret: row.secret ? decrypt<LoginSecret>(row.secret) : {},
})

export const readLogins = (projectId: string) => loginRows(projectId).map(toScanLogin)

export function readRules(projectId: string) {
  return new Map(
    all<{ endpoint_id: string; login_id: string; expected: Expected }>(
      'SELECT r.* FROM rules r JOIN endpoints e ON e.id = r.endpoint_id WHERE e.project_id = ?', projectId,
    ).map((rule) => [`${rule.endpoint_id}:${rule.login_id}`, rule.expected]),
  )
}

export function readFields(projectId: string): PrivateField[] {
  return all<FieldRow>('SELECT * FROM private_fields WHERE project_id = ?', projectId).map((row) => ({
    pattern: row.pattern, loginIds: JSON.parse(row.login_ids),
  }))
}

export function createProject(workspaceId: string, name: string, baseUrl: string, verifyToken: string) {
  const id = newId()
  transaction(() => {
    run(
      'INSERT INTO projects (id, workspace_id, name, base_url, verify_token, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      id, workspaceId, name, baseUrl, verifyToken, now(),
    )
    run(
      "INSERT INTO logins (id, project_id, name, level, auth_type, position, updated_at) VALUES (?, ?, ?, 'anonymous', 'none', 999, ?)",
      newId(), id, ANONYMOUS, now(),
    )
    for (const pattern of defaultFields) {
      run('INSERT INTO private_fields (id, project_id, pattern) VALUES (?, ?, ?)', newId(), id, pattern)
    }
  })
  return id
}

export function setRule(endpointId: string, loginId: string, expected: Expected | null) {
  if (expected) {
    run(
      'INSERT INTO rules (endpoint_id, login_id, expected) VALUES (?, ?, ?) ON CONFLICT DO UPDATE SET expected = excluded.expected',
      endpointId, loginId, expected,
    )
  } else {
    run('DELETE FROM rules WHERE endpoint_id = ? AND login_id = ?', endpointId, loginId)
  }
}

/** Adds an endpoint by hand (from a spreadsheet), or brings back one that a newer Swagger file dropped. */
export function addEndpoint(projectId: string, method: string, path: string) {
  const existing = get<EndpointRow>('SELECT * FROM endpoints WHERE project_id = ? AND method = ? AND path = ?', projectId, method, path)
  if (existing) {
    run('UPDATE endpoints SET present = 1 WHERE id = ?', existing.id)
    return existing.id
  }
  const id = newId()
  const params = Object.fromEntries([...path.matchAll(/\{([^}]+)\}/g)].map(([, name]) => [name, guessParam(name)]))
  run(
    `INSERT INTO endpoints (id, project_id, method, path, params, position)
     VALUES (?, ?, ?, ?, ?, (SELECT COALESCE(MAX(position), 0) + 1 FROM endpoints WHERE project_id = ?))`,
    id, projectId, method, path, JSON.stringify(params), projectId,
  )
  return id
}

/**
 * Applies a new Swagger file. Rules and sample values stay with endpoints that still exist. Endpoints
 * that are gone are hidden, not deleted, so their rules return if they come back.
 */
export function applySpec(projectId: string, spec: Spec) {
  return transaction(() => {
    const rows = all<EndpointRow>('SELECT * FROM endpoints WHERE project_id = ?', projectId)
    const known = new Map(rows.map((row) => [`${row.method} ${row.path}`, row]))
    const added: string[] = []
    const removed: string[] = []
    const seen = new Set<string>()

    spec.endpoints.forEach((endpoint, position) => {
      const key = `${endpoint.method} ${endpoint.path}`
      seen.add(key)
      const existing = known.get(key)
      const body = endpoint.body === null ? null : JSON.stringify(endpoint.body, null, 2)
      const secured = endpoint.secured === null ? null : Number(endpoint.secured)
      if (existing) {
        if (!existing.present) added.push(key)
        const params = { ...endpoint.params, ...pick(JSON.parse(existing.params), Object.keys(endpoint.params)) }
        const query = { ...endpoint.query, ...JSON.parse(existing.query) }
        run(
          'UPDATE endpoints SET summary = ?, tag = ?, secured = ?, scopes = ?, params = ?, query = ?, body = COALESCE(body, ?), present = 1, position = ? WHERE id = ?',
          endpoint.summary, endpoint.tag, secured, JSON.stringify(endpoint.scopes), JSON.stringify(params), JSON.stringify(query), body, position, existing.id,
        )
      } else {
        added.push(key)
        run(
          `INSERT INTO endpoints (id, project_id, method, path, summary, tag, secured, scopes, params, query, body, position)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          newId(), projectId, endpoint.method, endpoint.path, endpoint.summary, endpoint.tag, secured,
          JSON.stringify(endpoint.scopes), JSON.stringify(endpoint.params), JSON.stringify(endpoint.query), body, position,
        )
      }
    })
    for (const row of rows) {
      const key = `${row.method} ${row.path}`
      if (!row.present || seen.has(key)) continue
      removed.push(key)
      run('UPDATE endpoints SET present = 0 WHERE id = ?', row.id)
    }
    run(
      'UPDATE projects SET spec_title = ?, spec_version = ?, spec_uploaded_at = ?, spec_fields = ? WHERE id = ?',
      spec.title, spec.version, now(), JSON.stringify(spec.sensitiveFields), projectId,
    )
    return { added, removed, total: spec.endpoints.length }
  })
}

function pick(source: Record<string, string>, keys: string[]) {
  return Object.fromEntries(Object.entries(source).filter(([key]) => keys.includes(key)))
}
