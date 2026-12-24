import express, { Router } from 'express'
import { z } from 'zod'
import { authLabel, levelLabel } from '../../shared/labels.ts'
import type { Expected, Method } from '../../shared/types.ts'
import { addEndpoint, applySpec, createProject, endpointRows, loginRows, readRules, setRule, toScanLogin } from '../config.ts'
import { decrypt, encrypt, newId, newToken } from '../crypto.ts'
import { all, get, run, transaction, type EndpointRow, type FieldRow, type LoginRow, type ProjectRow } from '../db.ts'
import { createClient } from '../engine/client.ts'
import { fieldMatcher, isSensitiveName } from '../engine/fields.ts'
import { parseSpec } from '../engine/openapi.ts'
import { checkProof, dnsName, mayReachPrivate, PROOF_DAYS, PROOF_PATH, proofState } from '../engine/ownership.ts'
import { openSession, type LoginSecret } from '../engine/scan.ts'
import { guessLevel, suggestRules } from '../engine/suggest.ts'
import { decodeJwt } from '../engine/tokens.ts'
import { diff, record } from '../history.ts'
import { HttpError, loadProject, now, parse, requireRole, sendFile } from '../http.ts'
import { readTable, rulesCsv, rulesWorkbook, type RuleSheetRow } from '../reports/excel.ts'
import { rulesPdf } from '../reports/pdf.ts'
import { toRunInfo } from '../runner.ts'
import { reschedule } from '../scheduler.ts'

export const projects = Router()
const staff = requireRole('staff')
const upload = express.raw({ type: 'application/octet-stream', limit: '5mb' })
const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'

const projectName = z.string('Give the project a name.').trim().min(1, 'Give the project a name.').max(80, 'Use a shorter name.')
const baseUrl = z
  .string('Enter the address of your API.')
  .trim()
  .max(500)
  .transform((value, context) => {
    const url = URL.parse(/^https?:\/\//i.test(value) ? value : `https://${value}`)
    if (!url || !url.hostname || url.username || url.password) {
      context.addIssue({ code: 'custom', message: 'Enter a web address such as https://api.example.com/v1.' })
      return z.NEVER
    }
    return `${url.origin}${url.pathname}`.replace(/\/+$/, '')
  })

const byLine = (user: { id: string; name: string; workspaceId: string }, project: { id: string; name: string }) => ({
  workspaceId: user.workspaceId, user, project: { id: project.id, name: project.name },
})

const uploadName = (header: unknown) => {
  try {
    return decodeURIComponent(String(header ?? '')).slice(0, 200) || 'file'
  } catch {
    return 'file'
  }
}

/** Names in the Swagger file that look private and are not on the project's list yet. */
function unwatchedFields(project: ProjectRow) {
  const watched = all<{ pattern: string }>('SELECT pattern FROM private_fields WHERE project_id = ?', project.id).map((row) => fieldMatcher(row.pattern))
  return (JSON.parse(project.spec_fields) as string[]).filter((name) => isSensitiveName(name) && !watched.some((matches) => matches(name)))
}

function describe(project: ProjectRow) {
  const url = new URL(project.base_url)
  const { host, hostname, origin } = url
  const last = get<Parameters<typeof toRunInfo>[0]>('SELECT * FROM runs WHERE project_id = ? ORDER BY started_at DESC LIMIT 1', project.id)
  const lastDone = get<Parameters<typeof toRunInfo>[0]>(
    "SELECT * FROM runs WHERE project_id = ? AND status = 'done' ORDER BY started_at DESC LIMIT 1", project.id,
  )
  const count = (sql: string) => get<{ n: number }>(sql, project.id)!.n
  const endpoints = count('SELECT COUNT(*) AS n FROM endpoints WHERE project_id = ? AND present = 1')
  const logins = count('SELECT COUNT(*) AS n FROM logins WHERE project_id = ?')
  return {
    id: project.id, name: project.name, baseUrl: project.base_url, host,
    spec: project.spec_uploaded_at ? { title: project.spec_title, version: project.spec_version, uploadedAt: project.spec_uploaded_at } : null,
    allowWrites: project.allow_writes === 1,
    hasSigningSecret: project.signing_secret !== null,
    proof: {
      state: proofState(project), code: project.verify_token, checkedAt: project.verified_at, method: project.verified_by,
      fileUrl: `${origin}${PROOF_PATH}`, dnsName: dnsName(hostname), days: PROOF_DAYS,
    },
    counts: {
      endpoints, logins: logins - 1,
      rules: count('SELECT COUNT(*) AS n FROM rules r JOIN endpoints e ON e.id = r.endpoint_id WHERE e.project_id = ? AND e.present = 1'),
      rulesPossible: endpoints * logins,
      runs: count("SELECT COUNT(*) AS n FROM runs WHERE project_id = ? AND status = 'done'"),
      openAlerts: count("SELECT COUNT(*) AS n FROM alerts WHERE project_id = ? AND state = 'open'"),
    },
    unwatchedFields: unwatchedFields(project),
    lastRun: last ? toRunInfo(last) : null,
    lastDone: lastDone ? toRunInfo(lastDone) : null,
  }
}

projects.get('/projects', (_req, res) => {
  const rows = all<ProjectRow>('SELECT * FROM projects WHERE workspace_id = ? ORDER BY name COLLATE NOCASE', res.locals.user.workspaceId)
  res.json({ projects: rows.map(describe) })
})

projects.post('/projects', staff, (req, res) => {
  const { user } = res.locals
  const input = parse(z.object({ name: projectName, baseUrl }), req.body)
  const id = createProject(user.workspaceId, input.name, input.baseUrl, `rolecall-${newToken()}`)
  record({ ...byLine(user, { id, name: input.name }), action: 'Created the project', changes: diff({ Address: [null, input.baseUrl] }) })
  res.status(201).json({ id })
})

const one = Router({ mergeParams: true })
projects.use('/projects/:projectId', loadProject, one)

one.get('/', (_req, res) => {
  res.json(describe(res.locals.project))
})

one.patch('/', staff, (req, res) => {
  const { user, project } = res.locals
  const input = parse(
    z.object({ name: projectName.optional(), baseUrl: baseUrl.optional(), allowWrites: z.boolean().optional(), signingSecret: z.string().max(4000).nullable().optional() }),
    req.body,
  )
  if (input.allowWrites !== undefined && user.role !== 'owner') {
    throw new HttpError(403, 'Only an owner can turn on requests that change data.')
  }
  const name = input.name ?? project.name
  const address = input.baseUrl ?? project.base_url
  const moved = new URL(address).host !== new URL(project.base_url).host
  const writes = input.allowWrites ?? project.allow_writes === 1
  const secret = input.signingSecret === undefined ? project.signing_secret : input.signingSecret ? encrypt(input.signingSecret) : null
  run(
    'UPDATE projects SET name = ?, base_url = ?, allow_writes = ?, signing_secret = ? WHERE id = ?',
    name, address, Number(writes), secret, project.id,
  )
  // A proof belongs to one host. A new host has to be proved again.
  if (moved) run('UPDATE projects SET verified_at = NULL, verified_by = NULL WHERE id = ?', project.id)
  const changes = diff({
    Name: [project.name, name], Address: [project.base_url, address], 'Send requests that change data': [project.allow_writes === 1, writes],
  })
  if (input.signingSecret !== undefined) changes.push({ field: 'Test signing secret', from: project.signing_secret ? 'saved' : null, to: secret ? 'saved again' : null })
  if (changes.length) record({ ...byLine(user, { id: project.id, name }), action: 'Changed the project settings', changes })
  res.json({ ok: true, moved })
})

one.delete('/', requireRole('owner'), (_req, res) => {
  const { user, project } = res.locals
  run('DELETE FROM projects WHERE id = ?', project.id)
  reschedule(project.id)
  record({ workspaceId: user.workspaceId, user, action: `Deleted the project ${project.name}` })
  res.json({ ok: true })
})

one.post('/verify', staff, async (_req, res) => {
  const { user, project } = res.locals
  const proof = await checkProof(project)
  if ('error' in proof) throw new HttpError(400, proof.error)
  run('UPDATE projects SET verified_at = ?, verified_by = ? WHERE id = ?', now(), proof.method, project.id)
  record({ ...byLine(user, project), action: `Proved ownership of ${new URL(project.base_url).host} with a ${proof.method === 'dns' ? 'DNS record' : 'file'}` })
  res.json({ ok: true, method: proof.method })
})

one.post('/spec', staff, upload, (req, res) => {
  const { user, project } = res.locals
  if (!Buffer.isBuffer(req.body) || req.body.length === 0) throw new HttpError(400, 'Choose a Swagger or OpenAPI file.')
  const spec = parseSpec(req.body.toString('utf8'))
  const result = applySpec(project.id, spec)
  record({
    ...byLine(user, project),
    action: `Uploaded ${uploadName(req.headers['x-file-name'])}`,
    changes: [
      ...diff({ Version: [project.spec_version, spec.version], Endpoints: [project.spec_uploaded_at ? result.total - result.added.length + result.removed.length : null, result.total] }),
      ...(project.spec_uploaded_at ? result.added.map((field) => ({ field, from: null, to: 'added' })) : []),
      ...result.removed.map((field) => ({ field, from: 'present', to: 'removed' })),
    ],
  })
  res.json({ ...result, title: spec.title, version: spec.version, server: spec.server })
})

// Access rules

const publicLogin = (row: LoginRow) => {
  const secret = row.secret ? decrypt<LoginSecret>(row.secret) : {}
  const jwt = secret.token ? decodeJwt(secret.token) : null
  return {
    id: row.id, name: row.name, level: row.level, authType: row.auth_type, updatedAt: row.updated_at,
    // Enough to recognise a login. Passwords and tokens never leave the server again.
    detail:
      row.auth_type === 'login' ? `POST ${secret.loginPath}` : row.auth_type === 'header' ? secret.headerName ?? null
        : row.auth_type === 'basic' ? secret.username ?? null : null,
    expiresAt: typeof jwt?.claims.exp === 'number' ? new Date(jwt.claims.exp * 1000).toISOString() : null,
    hasExpiredToken: Boolean(secret.expiredToken),
  }
}

function accessTable(project: ProjectRow) {
  const logins = loginRows(project.id)
  const rules = readRules(project.id)
  const endpoints = endpointRows(project.id)
  return { logins, rules, endpoints }
}

one.get('/access', (_req, res) => {
  const { logins, rules, endpoints } = accessTable(res.locals.project)
  res.json({
    logins: logins.map(publicLogin),
    endpoints: endpoints.map((row) => ({
      id: row.id, method: row.method, path: row.path, summary: row.summary, tag: row.tag,
      params: JSON.parse(row.params), query: JSON.parse(row.query), body: row.body,
      rules: Object.fromEntries(logins.map((login) => [login.id, rules.get(`${row.id}:${login.id}`) ?? null])),
    })),
  })
})

const expected = z.enum(['allow', 'deny']).nullable()

one.put('/rules', staff, (req, res) => {
  const { user, project } = res.locals
  const input = parse(
    z.object({ changes: z.array(z.object({ endpointId: z.string(), loginId: z.string(), expected })).min(1, 'There is nothing to save.').max(20_000), suggested: z.boolean().optional() }),
    req.body,
  )
  const { logins, rules, endpoints } = accessTable(project)
  const loginName = new Map(logins.map((login) => [login.id, login.name]))
  const endpointName = new Map(endpoints.map((row) => [row.id, `${row.method} ${row.path}`]))
  const changes = transaction(() =>
    input.changes.flatMap(({ endpointId, loginId, expected }) => {
      const endpoint = endpointName.get(endpointId)
      const login = loginName.get(loginId)
      const before = rules.get(`${endpointId}:${loginId}`) ?? null
      if (!endpoint || !login || before === expected) return []
      setRule(endpointId, loginId, expected)
      return [{ field: `${endpoint}, ${login}`, from: before, to: expected }]
    }),
  )
  if (changes.length) {
    const rulesText = `${changes.length} ${changes.length === 1 ? 'rule' : 'rules'}`
    record({ ...byLine(user, project), action: input.suggested ? `Accepted ${rulesText} from the suggestions` : `Changed ${rulesText}`, changes })
  }
  res.json({ changed: changes.length })
})

one.get('/suggestions', (_req, res) => {
  const { logins, rules, endpoints } = accessTable(res.locals.project)
  res.json({
    suggestions: suggestRules(
      endpoints.map((row) => ({
        id: row.id, method: row.method as Method, path: row.path, scopes: JSON.parse(row.scopes), secured: row.secured === null ? null : row.secured === 1,
      })),
      logins,
      new Set(rules.keys()),
    ),
  })
})

one.patch('/endpoints/:endpointId', staff, (req, res) => {
  const { user, project } = res.locals
  const row = get<EndpointRow>('SELECT * FROM endpoints WHERE id = ? AND project_id = ?', String(req.params.endpointId), project.id)
  if (!row) throw new HttpError(404, 'This endpoint no longer exists.')
  const values = z.record(z.string().max(100), z.string().max(500))
  const input = parse(z.object({ params: values, query: values, body: z.string().max(100_000).nullable() }), req.body)
  if (input.body) {
    try {
      JSON.parse(input.body)
    } catch {
      throw new HttpError(400, 'The request body is not valid JSON.')
    }
  }
  run('UPDATE endpoints SET params = ?, query = ?, body = ? WHERE id = ?', JSON.stringify(input.params), JSON.stringify(input.query), input.body || null, row.id)
  const text = (values: Record<string, string>) => Object.entries(values).map(([key, value]) => `${key}=${value}`).join(', ')
  record({
    ...byLine(user, project), action: `Changed the sample values of ${row.method} ${row.path}`,
    changes: diff({
      'Path values': [text(JSON.parse(row.params)), text(input.params)], 'Query values': [text(JSON.parse(row.query)), text(input.query)],
      'Request body': [row.body, input.body],
    }),
  })
  res.json({ ok: true })
})

function ruleSheet(project: ProjectRow) {
  const { logins, rules, endpoints } = accessTable(project)
  const rows: RuleSheetRow[] = endpoints.map((row) => ({
    method: row.method, path: row.path, rules: logins.map((login) => rules.get(`${row.id}:${login.id}`) ?? null),
  }))
  return { names: logins.map((login) => login.name), rows }
}

one.get('/rules.xlsx', async (_req, res) => {
  const { names, rows } = ruleSheet(res.locals.project)
  sendFile(res, `${res.locals.project.name}-rules.xlsx`, XLSX, await rulesWorkbook(names, rows))
})

one.get('/rules.csv', (_req, res) => {
  const { names, rows } = ruleSheet(res.locals.project)
  sendFile(res, `${res.locals.project.name}-rules.csv`, 'text/csv; charset=utf-8', `\uFEFF${rulesCsv(names, rows)}`)
})

one.get('/rules.pdf', async (_req, res) => {
  const { names, rows } = ruleSheet(res.locals.project)
  sendFile(res, `${res.locals.project.name}-rules.pdf`, 'application/pdf', await rulesPdf(res.locals.project.name, names, rows))
})

const METHODS = new Set(['GET', 'HEAD', 'OPTIONS', 'POST', 'PUT', 'PATCH', 'DELETE'])
const WORDS: Record<string, Expected> = {
  allow: 'allow', allowed: 'allow', yes: 'allow', y: 'allow', true: 'allow', '1': 'allow', x: 'allow',
  deny: 'deny', denied: 'deny', no: 'deny', n: 'deny', false: 'deny', '0': 'deny',
}

one.post('/rules/import', staff, upload, async (req, res) => {
  const { user, project } = res.locals
  const name = uploadName(req.headers['x-file-name'])
  if (!Buffer.isBuffer(req.body) || req.body.length === 0) throw new HttpError(400, 'Choose an Excel or CSV file.')
  if (/\.xls$/i.test(name)) throw new HttpError(400, 'Save this file as .xlsx or .csv first. The old .xls format is not supported.')
  const table = await readTable(name, req.body).catch(() => {
    throw new HttpError(400, 'This file could not be read. Use an .xlsx or .csv file.')
  })
  const { logins, rules, endpoints } = accessTable(project)
  const header = (table[0] ?? []).map((cell) => cell.toLowerCase())
  const methodColumn = header.indexOf('method')
  const pathColumn = header.findIndex((cell) => cell === 'path' || cell === 'endpoint' || cell === 'url')
  if (methodColumn < 0 || pathColumn < 0) {
    throw new HttpError(400, 'The first row needs the columns "Method" and "Path", followed by one column for each login.')
  }
  const columns = header.flatMap((cell, index) => {
    const login = logins.find((entry) => entry.name.toLowerCase() === cell)
    return login ? [{ index, login }] : []
  })
  const unknownColumns = (table[0] ?? []).filter((cell, index) => cell && index !== methodColumn && index !== pathColumn && !columns.some((column) => column.index === index))

  const byKey = new Map(endpoints.map((row) => [`${row.method} ${row.path}`, row.id]))
  const problems: string[] = []
  const newEndpoints: string[] = []
  const changes: { key: string; loginId: string; loginName: string; from: Expected | null; to: Expected }[] = []
  table.slice(1, 5001).forEach((cells, index) => {
    const line = index + 2
    const method = (cells[methodColumn] ?? '').toUpperCase()
    const path = cells[pathColumn] ?? ''
    if (!METHODS.has(method)) return problems.push(`Row ${line}: "${cells[methodColumn] ?? ''}" is not a method such as GET or POST.`)
    if (!path.startsWith('/')) return problems.push(`Row ${line}: the path should start with "/".`)
    const key = `${method} ${path}`
    const endpointId = byKey.get(key)
    if (!endpointId && !newEndpoints.includes(key)) newEndpoints.push(key)
    for (const { index: column, login } of columns) {
      const word = (cells[column] ?? '').toLowerCase()
      if (!word) continue
      const to = WORDS[word]
      if (!to) {
        problems.push(`Row ${line}, ${login.name}: "${cells[column]}" should be allow or deny.`)
        continue
      }
      const from = (endpointId && rules.get(`${endpointId}:${login.id}`)) || null
      if (from !== to) changes.push({ key, loginId: login.id, loginName: login.name, from, to })
    }
  })

  const apply = req.query.apply === '1'
  if (apply && (changes.length || newEndpoints.length)) {
    transaction(() => {
      for (const key of newEndpoints) {
        const space = key.indexOf(' ')
        byKey.set(key, addEndpoint(project.id, key.slice(0, space), key.slice(space + 1)))
      }
      for (const change of changes) setRule(byKey.get(change.key)!, change.loginId, change.to)
      record({
        ...byLine(user, project), action: `Imported ${changes.length} ${changes.length === 1 ? 'rule' : 'rules'} from ${name}`,
        changes: [
          ...newEndpoints.map((field) => ({ field, from: null, to: 'added' })),
          ...changes.map((change) => ({ field: `${change.key}, ${change.loginName}`, from: change.from, to: change.to })),
        ],
      })
    })
  }
  res.json({
    applied: apply, problems, newEndpoints, unknownColumns,
    changes: changes.map(({ key, loginName, from, to }) => ({ endpoint: key, login: loginName, from, to })),
  })
})

// Test logins

const loginSchema = z.object({
  name: z.string('Give the login a name.').trim().min(1, 'Give the login a name.').max(40, 'Use a shorter name.'),
  level: z.enum(['user', 'staff', 'admin']).optional(),
  authType: z.enum(['bearer', 'login', 'basic', 'header', 'cookie'], 'Choose how this login signs in.'),
  secret: z
    .object({
      token: z.string().trim().max(8000), expiredToken: z.string().trim().max(8000), headerName: z.string().trim().max(100), headerValue: z.string().max(8000),
      username: z.string().max(300), password: z.string().max(300), cookie: z.string().max(8000), loginPath: z.string().trim().max(300),
      loginBody: z.string().max(4000), tokenPath: z.string().trim().max(200),
    })
    .partial(),
})

const required: Record<string, [key: keyof LoginSecret, message: string][]> = {
  bearer: [['token', 'Paste the token.']],
  login: [['loginPath', 'Enter the sign-in path, for example /auth/login.'], ['loginBody', 'Enter the JSON that signs this login in.']],
  basic: [['username', 'Enter the user name.'], ['password', 'Enter the password.']],
  header: [['headerName', 'Enter the header name.'], ['headerValue', 'Enter the header value.']],
  cookie: [['cookie', 'Paste the cookie.']],
}

function cleanSecret(authType: string, input: LoginSecret, previous: LoginSecret): LoginSecret {
  const keys = [...required[authType].map(([key]) => key), ...(authType === 'login' ? (['tokenPath'] as const) : []), ...(authType === 'bearer' || authType === 'login' ? (['expiredToken'] as const) : [])]
  // Saved values are never shown again, so an empty box means "keep what is saved".
  const secret = Object.fromEntries(keys.map((key) => [key, input[key] || previous[key]]).filter(([, value]) => value)) as LoginSecret
  for (const [key, message] of required[authType]) if (!secret[key]) throw new HttpError(400, message)
  if (secret.token) secret.token = secret.token.replace(/^bearer\s+/i, '')
  if (secret.loginBody) {
    try {
      JSON.parse(secret.loginBody)
    } catch {
      throw new HttpError(400, 'The sign-in request is not valid JSON.')
    }
  }
  if (secret.headerName && !/^[\w-]+$/.test(secret.headerName)) throw new HttpError(400, 'A header name can only have letters, numbers and dashes.')
  for (const value of [secret.token, secret.headerValue, secret.cookie]) {
    if (value && /[\r\n]/.test(value)) throw new HttpError(400, 'The value has a line break in it. Paste it on one line.')
  }
  return secret
}

const assertNameFree = (projectId: string, name: string, except = '') => {
  if (get('SELECT 1 FROM logins WHERE project_id = ? AND name = ? COLLATE NOCASE AND id <> ?', projectId, name, except)) {
    throw new HttpError(409, `There is already a login called ${name}.`)
  }
}

one.post('/logins', staff, (req, res) => {
  const { user, project } = res.locals
  const input = parse(loginSchema, req.body)
  assertNameFree(project.id, input.name)
  if (loginRows(project.id).length >= 12) throw new HttpError(400, 'A project can have up to 12 logins.')
  const secret = cleanSecret(input.authType, input.secret, {})
  const id = newId()
  const level = input.level ?? guessLevel(input.name)
  run(
    `INSERT INTO logins (id, project_id, name, level, auth_type, secret, position, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, (SELECT COALESCE(MAX(position), 0) + 1 FROM logins WHERE project_id = ? AND auth_type <> 'none'), ?)`,
    id, project.id, input.name, level, input.authType, encrypt(secret), project.id, now(),
  )
  record({ ...byLine(user, project), action: `Added the test login ${input.name}`, changes: diff({ Level: [null, levelLabel[level]], 'How it signs in': [null, authLabel[input.authType]] }) })
  res.status(201).json({ id })
})

function findLogin(projectId: string, id: string) {
  const row = get<LoginRow>("SELECT * FROM logins WHERE id = ? AND project_id = ? AND auth_type <> 'none'", id, projectId)
  if (!row) throw new HttpError(404, 'This login no longer exists.')
  return row
}

one.patch('/logins/:loginId', staff, (req, res) => {
  const { user, project } = res.locals
  const row = findLogin(project.id, String(req.params.loginId))
  const input = parse(loginSchema, req.body)
  assertNameFree(project.id, input.name, row.id)
  const previous = row.secret && row.auth_type === input.authType ? decrypt<LoginSecret>(row.secret) : {}
  const secret = cleanSecret(input.authType, input.secret, previous)
  const level = input.level ?? row.level
  run(
    'UPDATE logins SET name = ?, level = ?, auth_type = ?, secret = ?, updated_at = ? WHERE id = ?',
    input.name, level, input.authType, encrypt(secret), now(), row.id,
  )
  const changes = diff({ Name: [row.name, input.name], Level: [levelLabel[row.level], levelLabel[level]], 'How it signs in': [authLabel[row.auth_type], authLabel[input.authType]] })
  if (JSON.stringify(previous) !== JSON.stringify(secret)) changes.push({ field: 'Password or token', from: 'saved', to: 'replaced' })
  if (changes.length) record({ ...byLine(user, project), action: `Changed the test login ${row.name}`, changes })
  res.json({ ok: true })
})

one.delete('/logins/:loginId', staff, (req, res) => {
  const { user, project } = res.locals
  const row = findLogin(project.id, String(req.params.loginId))
  run('DELETE FROM logins WHERE id = ?', row.id)
  record({ ...byLine(user, project), action: `Deleted the test login ${row.name} and its rules` })
  res.json({ ok: true })
})

one.post('/logins/:loginId/test', staff, async (req, res) => {
  const { project } = res.locals
  if (proofState(project) !== 'valid') throw new HttpError(400, 'Prove that this API is yours first. Nothing is sent before that.')
  const login = toScanLogin(findLogin(project.id, String(req.params.loginId)))
  const client = createClient(mayReachPrivate(project))
  try {
    const session = await openSession(login, project.base_url, client.send)
    const jwt = session.token ? decodeJwt(session.token) : null
    const expired = typeof jwt?.claims.exp === 'number' && jwt.claims.exp * 1000 < Date.now()
    res.json({
      ok: !session.error && !expired,
      message:
        session.error ?? (expired ? 'This token has already expired. Paste a new one.'
          : login.authType === 'login' ? `Signed in and received a ${jwt ? 'JWT' : 'token'}.`
            : jwt ? 'This is a readable JWT and has not expired.' : 'Saved. It is used as it is when a check runs.'),
      jwt: jwt !== null,
    })
  } finally {
    client.close()
  }
})

// Private fields

one.get('/fields', (_req, res) => {
  const { project } = res.locals
  const fields = all<FieldRow>('SELECT * FROM private_fields WHERE project_id = ? ORDER BY pattern COLLATE NOCASE', project.id)
  res.json({
    logins: loginRows(project.id).map(({ id, name }) => ({ id, name })),
    fields: fields.map((field) => ({ id: field.id, pattern: field.pattern, loginIds: JSON.parse(field.login_ids) })),
    suggested: unwatchedFields(project),
  })
})

const fieldSchema = z.object({
  pattern: z.string('Enter a field name.').trim().regex(/^[\w*.-]{1,80}$/, 'Use a field name such as salary, or *token* to match part of a name.')
    .refine((value) => /[a-z0-9]/i.test(value), 'A pattern needs at least one letter or number.'),
  loginIds: z.array(z.string()).max(50),
})

const namesOf = (projectId: string, ids: string[]) =>
  loginRows(projectId).filter((login) => ids.includes(login.id)).map((login) => login.name).join(', ') || 'nobody'

one.post('/fields', staff, (req, res) => {
  const { user, project } = res.locals
  const input = parse(fieldSchema, req.body)
  if (get('SELECT 1 FROM private_fields WHERE project_id = ? AND pattern = ? COLLATE NOCASE', project.id, input.pattern)) {
    throw new HttpError(409, `${input.pattern} is already on the list.`)
  }
  run('INSERT INTO private_fields (id, project_id, pattern, login_ids) VALUES (?, ?, ?, ?)', newId(), project.id, input.pattern, JSON.stringify(input.loginIds))
  record({ ...byLine(user, project), action: `Marked ${input.pattern} as private`, changes: diff({ 'May see it': [null, namesOf(project.id, input.loginIds)] }) })
  res.status(201).json({ ok: true })
})

function findField(projectId: string, id: string) {
  const row = get<FieldRow>('SELECT * FROM private_fields WHERE id = ? AND project_id = ?', id, projectId)
  if (!row) throw new HttpError(404, 'This field is no longer on the list.')
  return row
}

one.patch('/fields/:fieldId', staff, (req, res) => {
  const { user, project } = res.locals
  const row = findField(project.id, String(req.params.fieldId))
  const input = parse(fieldSchema.pick({ loginIds: true }), req.body)
  run('UPDATE private_fields SET login_ids = ? WHERE id = ?', JSON.stringify(input.loginIds), row.id)
  const changes = diff({ 'May see it': [namesOf(project.id, JSON.parse(row.login_ids)), namesOf(project.id, input.loginIds)] })
  if (changes.length) record({ ...byLine(user, project), action: `Changed who may see ${row.pattern}`, changes })
  res.json({ ok: true })
})

one.delete('/fields/:fieldId', staff, (req, res) => {
  const { user, project } = res.locals
  const row = findField(project.id, String(req.params.fieldId))
  run('DELETE FROM private_fields WHERE id = ?', row.id)
  record({ ...byLine(user, project), action: `Stopped treating ${row.pattern} as private` })
  res.json({ ok: true })
})
