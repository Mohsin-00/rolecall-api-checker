export type WorkspaceRole = 'owner' | 'staff' | 'viewer'
export type Level = 'anonymous' | 'user' | 'staff' | 'admin'
export type Expected = 'allow' | 'deny'
export type AuthType = 'none' | 'bearer' | 'login' | 'basic' | 'header' | 'cookie'
export type Method = 'GET' | 'HEAD' | 'OPTIONS' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'

/**
 * ok       answered the way the rule says
 * exposed  the rule says deny, the API let the login in
 * blocked  the rule says allow, the API refused the login
 * unclear  the answer proves nothing either way (404, 422, 500 ...)
 * error    no answer at all, or the login itself did not work
 * norule   answered, but nobody has said what should happen
 * skipped  not sent, because it would change data
 */
export type Verdict = 'ok' | 'exposed' | 'blocked' | 'unclear' | 'error' | 'norule' | 'skipped'

export type TokenTest = 'missing' | 'malformed' | 'edited' | 'signature' | 'unsigned' | 'expired'
export type TokenVerdict = 'rejected' | 'accepted' | 'unclear' | 'skipped'

export interface Leak {
  field: string
  path: string
}

export interface Result {
  method: Method
  path: string
  loginId: string
  loginName: string
  expected: Expected | null
  status: number | null
  verdict: Verdict
  note: string | null
  ms: number | null
  leaks: Leak[]
}

export interface TokenResult {
  method: Method
  path: string
  loginName: string
  test: TokenTest
  status: number | null
  verdict: TokenVerdict
  note: string | null
}

export interface RunSummary {
  requests: number
  matched: number
  exposed: number
  blocked: number
  leaks: number
  tokens: number
  unclear: number
  norule: number
  skipped: number
  endpoints: number
}

export interface RunInfo {
  id: string
  projectId: string
  label: string
  trigger: 'manual' | 'schedule'
  status: 'running' | 'done' | 'failed'
  startedAt: string
  finishedAt: string | null
  startedBy: string | null
  baseUrl: string
  total: number
  done: number
  error: string | null
  warnings: string[]
  summary: RunSummary | null
}

export interface RunDetail extends RunInfo {
  projectName: string
  logins: { id: string; name: string; level: Level }[]
  results: Result[]
  tokens: TokenResult[]
}

export type FindingKind = 'exposed' | 'leak' | 'token' | 'blocked'

export interface Finding {
  fingerprint: string
  kind: FindingKind
  method: Method
  path: string
  logins: string[]
  title: string
  detail: string
  fix: string[]
}

export type AccessState = 'open' | 'closed' | 'unknown'

export interface CompareCell {
  loginName: string
  before: { status: number | null; state: AccessState; verdict: Verdict } | null
  after: { status: number | null; state: AccessState; verdict: Verdict } | null
  change: 'exposed' | 'opened' | 'fixed' | 'closed' | 'blocked' | 'still-exposed' | 'none'
}

export interface CompareRow {
  method: Method
  path: string
  presence: 'both' | 'added' | 'removed'
  cells: CompareCell[]
  newLeaks: { loginName: string; path: string; field: string }[]
  goneLeaks: { loginName: string; path: string; field: string }[]
  newTokenFailures: TokenTest[]
  fixedTokenFailures: TokenTest[]
  changed: boolean
}

export interface CompareTotals {
  exposed: number
  leaks: number
  tokens: number
  blocked: number
  fixed: number
  stillOpen: number
  added: number
  removed: number
}

export interface Comparison {
  from: RunInfo
  to: RunInfo
  logins: string[]
  totals: CompareTotals
  rows: CompareRow[]
}

export interface Change {
  field: string
  from: string | null
  to: string | null
}

export interface Suggestion {
  endpointId: string
  method: Method
  path: string
  reason: string
  label: string
  rules: { loginId: string; loginName: string; expected: Expected }[]
}
