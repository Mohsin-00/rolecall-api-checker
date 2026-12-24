import type { AuthType, Expected, Level, Method, Result, RunSummary, TokenResult, TokenTest, Verdict } from '../../shared/types.ts'
import type { Answer, Send } from './client.ts'
import { findLeaks, type PrivateField } from './fields.ts'
import { decodeJwt, forge } from './tokens.ts'

export interface LoginSecret {
  token?: string
  expiredToken?: string
  headerName?: string
  headerValue?: string
  username?: string
  password?: string
  cookie?: string
  loginPath?: string
  loginBody?: string
  tokenPath?: string
}

export interface ScanLogin {
  id: string
  name: string
  level: Level
  authType: AuthType
  secret: LoginSecret
}

export interface ScanEndpoint {
  id: string
  method: Method
  path: string
  secured: boolean | null
  params: Record<string, string>
  query: Record<string, string>
  body: string | null
}

export interface ScanInput {
  baseUrl: string
  allowWrites: boolean
  signingSecret: string | null
  endpoints: ScanEndpoint[]
  logins: ScanLogin[]
  /** Keyed by `${endpointId}:${loginId}`. */
  rules: Map<string, Expected>
  fields: PrivateField[]
  send: Send
  onProgress?: (done: number, total: number) => void
}

export interface ScanOutput {
  results: Result[]
  tokens: TokenResult[]
  warnings: string[]
  summary: RunSummary
}

const CONCURRENCY = 6
const READS = new Set<Method>(['GET', 'HEAD', 'OPTIONS'])
const FORGED: TokenTest[] = ['malformed', 'edited', 'signature', 'unsigned', 'expired']

export async function runScan(input: ScanInput): Promise<ScanOutput> {
  const { endpoints, logins, rules, fields, send } = input
  const warnings: string[] = []
  const ruleFor = (endpoint: ScanEndpoint, login: ScanLogin) => rules.get(`${endpoint.id}:${login.id}`) ?? null

  const sessions = new Map<string, Session>()
  for (const login of logins) {
    const session = await openSession(login, input.baseUrl, send)
    sessions.set(login.id, session)
    if (session.error) warnings.push(`${login.name}: ${session.error}`)
  }

  const pairs = endpoints.flatMap((endpoint) => logins.map((login) => ({ endpoint, login })))
  let done = 0
  input.onProgress?.(0, pairs.length)

  const results = await pool(pairs, async ({ endpoint, login }): Promise<Result> => {
    const session = sessions.get(login.id)!
    const expected = ruleFor(endpoint, login)
    const base = {
      method: endpoint.method, path: endpoint.path, loginId: login.id, loginName: login.name,
      expected, status: null, ms: null, leaks: [],
    }
    let result: Result
    if (!READS.has(endpoint.method) && !input.allowWrites) {
      result = { ...base, verdict: 'skipped', note: 'Not sent, because this request could change data.' }
    } else if (session.error) {
      result = { ...base, verdict: 'error', note: session.error }
    } else {
      const answer = await send(buildRequest(input.baseUrl, endpoint, session.headers))
      const { verdict, note } = judge(expected, answer)
      const readable = answer.status !== null && answer.status >= 200 && answer.status < 300
      result = {
        ...base, verdict, note, status: answer.status, ms: answer.ms,
        leaks: readable ? findLeaks(answer.body, fields, login.id) : [],
      }
    }
    input.onProgress?.(++done, pairs.length)
    return result
  })

  flagDeadLogins(results, logins, warnings)
  const tokens = await testTokens(input, sessions, results)
  return { results, tokens, warnings, summary: summarise(results, tokens, endpoints.length) }
}

interface Session {
  headers: Record<string, string>
  token: string | null
  error: string | null
}

export async function openSession(login: ScanLogin, baseUrl: string, send: Send): Promise<Session> {
  const { secret } = login
  const ready = (headers: Record<string, string>, token: string | null = null): Session => ({ headers, token, error: null })
  const failed = (error: string): Session => ({ headers: {}, token: null, error })

  switch (login.authType) {
    case 'none':
      return ready({})
    case 'bearer':
      return secret.token ? ready({ authorization: `Bearer ${secret.token}` }, secret.token) : failed('No token is saved for this login.')
    case 'basic':
      return ready({ authorization: `Basic ${Buffer.from(`${secret.username}:${secret.password}`).toString('base64')}` })
    case 'header':
      return secret.headerName ? ready({ [secret.headerName.toLowerCase()]: secret.headerValue ?? '' }) : failed('No header is saved for this login.')
    case 'cookie':
      return ready({ cookie: secret.cookie ?? '' })
    case 'login': {
      const answer = await send({
        method: 'POST',
        url: joinUrl(baseUrl, secret.loginPath ?? ''),
        headers: { 'content-type': 'application/json' },
        body: secret.loginBody ?? '{}',
      })
      if (answer.status === null) return failed(`Sign-in failed. ${answer.error}`)
      if (answer.status >= 300) return failed(`Sign-in was refused with status ${answer.status}.`)
      const token = readPath(answer.body, secret.tokenPath || 'token')
      return token
        ? ready({ authorization: `Bearer ${token}` }, token)
        : failed(`Sign-in worked, but there was no token at "${secret.tokenPath || 'token'}" in the answer.`)
    }
  }
}

function readPath(body: string, path: string) {
  try {
    const value = path.split('.').reduce((node: any, key) => node?.[key], JSON.parse(body))
    return typeof value === 'string' && value ? value : null
  } catch {
    return null
  }
}

export function joinUrl(baseUrl: string, path: string) {
  return `${baseUrl.replace(/\/+$/, '')}/${path.replace(/^\/+/, '')}`
}

export function buildRequest(baseUrl: string, endpoint: ScanEndpoint, headers: Record<string, string>) {
  const path = endpoint.path.replace(/\{([^}]+)\}/g, (_, name: string) => encodeURIComponent(endpoint.params[name] || '1'))
  const query = new URLSearchParams(Object.entries(endpoint.query).filter(([, value]) => value !== '')).toString()
  const url = joinUrl(baseUrl, path) + (query ? `${path.includes('?') ? '&' : '?'}${query}` : '')
  const hasBody = !READS.has(endpoint.method) && endpoint.method !== 'DELETE'
  return {
    method: endpoint.method,
    url,
    headers: hasBody ? { ...headers, 'content-type': 'application/json' } : headers,
    body: hasBody ? (endpoint.body ?? '{}') : undefined,
  }
}

const SIGN_IN_PAGE = /log-?in|sign-?in|auth|sso|unauthori[sz]ed/i

export function judge(expected: Expected | null, answer: Pick<Answer, 'status' | 'headers' | 'error'>): { verdict: Verdict; note: string | null } {
  const { status } = answer
  if (status === null) return { verdict: 'error', note: answer.error ?? 'No answer.' }
  if (!expected) return { verdict: 'norule', note: null }

  const sentToSignIn = status >= 300 && status < 400 && SIGN_IN_PAGE.test(answer.headers.location ?? '')
  const refused = status === 401 || status === 403 || sentToSignIn
  const open = status >= 200 && status < 300

  if (expected === 'deny') {
    if (open) return { verdict: 'exposed', note: `Answered ${status}, but this login should be refused.` }
    if (refused) return { verdict: 'ok', note: sentToSignIn ? 'Sent to the sign-in page.' : null }
    if (status === 404) {
      return { verdict: 'unclear', note: 'Answered 404. That may be a hidden refusal, or the sample ID may not exist.' }
    }
  } else {
    if (open) return { verdict: 'ok', note: null }
    if (refused) return { verdict: 'blocked', note: `Answered ${status}, but this login should be allowed.` }
    if (status === 404) return { verdict: 'unclear', note: 'Answered 404. Check that the sample ID exists.' }
  }
  if (status === 429) return { verdict: 'unclear', note: 'The API limited the number of requests.' }
  if (status >= 500) return { verdict: 'unclear', note: `The API failed with status ${status}.` }
  if (status === 400 || status === 422 || status === 409 || status === 415) {
    return { verdict: 'unclear', note: `Answered ${status}. The input was checked before the permission, or instead of it.` }
  }
  return { verdict: 'unclear', note: `Status ${status} does not show whether this login has access.` }
}

/**
 * An expired token is refused everywhere, which would make every "deny" rule look like a pass.
 * A login that is refused with 401 on everything it should reach is treated as broken instead.
 */
function flagDeadLogins(results: Result[], logins: ScanLogin[], warnings: string[]) {
  for (const login of logins) {
    if (login.authType === 'none') continue
    const own = results.filter((result) => result.loginId === login.id && result.status !== null)
    const allowed = own.filter((result) => result.expected === 'allow')
    if (allowed.length === 0 || !allowed.every((result) => result.status === 401)) continue
    warnings.push(`${login.name}: every request was refused with 401. The login has probably expired, so its results prove nothing.`)
    for (const result of own) {
      if (result.status !== 401) continue
      result.verdict = 'error'
      result.note = 'This login was not accepted anywhere.'
    }
  }
}

async function testTokens(input: ScanInput, sessions: Map<string, Session>, results: Result[]): Promise<TokenResult[]> {
  const order: Level[] = ['admin', 'staff', 'user', 'anonymous']
  const holders = input.logins
    .filter((login) => decodeJwt(sessions.get(login.id)?.token ?? ''))
    .sort((a, b) => order.indexOf(a.level) - order.indexOf(b.level))
  if (holders.length === 0) return []

  const anonymous = input.logins.find((login) => login.authType === 'none')
  const byKey = new Map(results.map((result) => [`${result.method} ${result.path}:${result.loginId}`, result]))
  const jobs: { endpoint: ScanEndpoint; login: ScanLogin; test: TokenTest }[] = []
  const tokens: TokenResult[] = []

  for (const endpoint of input.endpoints) {
    // Forged tokens go to read endpoints only. A write that wrongly accepts one would really happen.
    if (!READS.has(endpoint.method)) continue
    const anonymousRule = anonymous ? input.rules.get(`${endpoint.id}:${anonymous.id}`) : undefined
    if (anonymousRule === 'allow' || (!anonymousRule && !endpoint.secured)) continue
    const key = `${endpoint.method} ${endpoint.path}`
    const login = holders.find((holder) => {
      const status = byKey.get(`${key}:${holder.id}`)?.status
      return status !== null && status !== undefined && status >= 200 && status < 300
    })
    if (!login) continue
    const bare = anonymous && byKey.get(`${key}:${anonymous.id}`)
    // Open without any token: that is one problem, already reported, and forged tokens add nothing to it.
    if (bare?.status && bare.status >= 200 && bare.status < 300) continue
    if (bare) tokens.push({ method: endpoint.method, path: endpoint.path, loginName: login.name, test: 'missing', ...weigh(bare.status) })
    for (const test of FORGED) jobs.push({ endpoint, login, test })
  }

  const forged = await pool(jobs, async ({ endpoint, login, test }): Promise<TokenResult> => {
    const base = { method: endpoint.method, path: endpoint.path, loginName: login.name, test }
    const token = forge(test, sessions.get(login.id)!.token!, {
      signingSecret: input.signingSecret,
      savedToken: login.secret.expiredToken,
    })
    if (token === null) {
      return { ...base, status: null, verdict: 'skipped', note: 'Needs an expired token or the test signing secret.' }
    }
    const answer = await input.send(buildRequest(input.baseUrl, endpoint, { authorization: `Bearer ${token}` }))
    return { ...base, ...weigh(answer.status) }
  })
  return [...tokens, ...forged]
}

function weigh(status: number | null): Pick<TokenResult, 'status' | 'verdict' | 'note'> {
  if (status === null) return { status, verdict: 'unclear', note: 'No answer.' }
  if (status >= 200 && status < 300) return { status, verdict: 'accepted', note: null }
  if (status === 401 || status === 403 || (status >= 300 && status < 400)) return { status, verdict: 'rejected', note: null }
  return { status, verdict: 'unclear', note: `Answered ${status} where 401 was expected.` }
}

export function summarise(results: Result[], tokens: TokenResult[], endpoints: number): RunSummary {
  const count = (verdict: Verdict) => results.filter((result) => result.verdict === verdict).length
  return {
    endpoints,
    requests: results.filter((result) => result.status !== null).length + tokens.filter((token) => token.status !== null && token.test !== 'missing').length,
    matched: count('ok'),
    exposed: count('exposed'),
    blocked: count('blocked'),
    leaks: results.filter((result) => result.leaks.length > 0).length,
    tokens: tokens.filter((token) => token.verdict === 'accepted' && token.test !== 'missing').length,
    unclear: count('unclear') + count('error'),
    norule: count('norule'),
    skipped: count('skipped'),
  }
}

async function pool<T, R>(items: T[], work: (item: T) => Promise<R>): Promise<R[]> {
  const output = new Array<R>(items.length)
  let next = 0
  await Promise.all(
    Array.from({ length: Math.min(CONCURRENCY, items.length) }, async () => {
      while (next < items.length) {
        const index = next++
        output[index] = await work(items[index])
      }
    }),
  )
  return output
}
