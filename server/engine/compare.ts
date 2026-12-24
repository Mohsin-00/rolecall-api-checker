import type {
  AccessState, CompareCell, CompareRow, Comparison, Method, Result, RunDetail, TokenResult, TokenTest,
} from '../../shared/types.ts'

function stateOf(result: Result): AccessState {
  if (result.verdict === 'error' || result.status === null) return 'unknown'
  if (result.status >= 200 && result.status < 300) return 'open'
  if (result.status === 401 || result.status === 403 || (result.status >= 300 && result.status < 400)) return 'closed'
  return 'unknown'
}

const side = (result: Result | undefined) => (result ? { status: result.status, state: stateOf(result), verdict: result.verdict } : null)

function changeOf(before: CompareCell['before'], after: CompareCell['after']): CompareCell['change'] {
  if (!after) return 'none'
  if (after.verdict === 'exposed') return before?.verdict === 'exposed' ? 'still-exposed' : 'exposed'
  if (after.verdict === 'blocked') return before && before.state === 'open' ? 'blocked' : 'none'
  if (!before) return 'none'
  if (before.verdict === 'exposed' && after.state === 'closed') return 'fixed'
  if (before.verdict === 'blocked' && after.verdict === 'ok') return 'fixed'
  if (before.state === 'closed' && after.state === 'open') return 'opened'
  if (before.state === 'open' && after.state === 'closed') return 'closed'
  return 'none'
}

const keyOf = (item: { method: string; path: string }) => `${item.method} ${item.path}`

/** Logins are matched by name, so a comparison still works after a login was replaced. */
export function compareRuns(from: RunDetail, to: RunDetail): Comparison {
  const logins = [...new Set([...from.logins, ...to.logins].map((login) => login.name))]
  const index = (results: Result[]) => new Map(results.map((result) => [`${keyOf(result)}|${result.loginName}`, result]))
  const before = index(from.results)
  const after = index(to.results)
  const beforeKeys = new Set(from.results.map(keyOf))
  const afterKeys = new Set(to.results.map(keyOf))
  const accepted = (tokens: TokenResult[], key: string) =>
    new Set(tokens.filter((token) => keyOf(token) === key && token.verdict === 'accepted' && token.test !== 'missing').map((token) => token.test))
  const tested = (tokens: TokenResult[], key: string, test: TokenTest) =>
    tokens.some((token) => keyOf(token) === key && token.test === test && token.verdict !== 'skipped')

  const rows: CompareRow[] = [...new Set([...afterKeys, ...beforeKeys])].map((key) => {
    const space = key.indexOf(' ')
    const cells: CompareCell[] = logins.map((loginName) => {
      const old = before.get(`${key}|${loginName}`)
      const current = after.get(`${key}|${loginName}`)
      return { loginName, before: side(old), after: side(current), change: changeOf(side(old), side(current)) }
    })
    const leaks = (source: Map<string, Result>, other: Map<string, Result>, needsAnswer: boolean) =>
      logins.flatMap((loginName) => {
        const own = source.get(`${key}|${loginName}`)
        const counterpart = other.get(`${key}|${loginName}`)
        // A field only counts as gone when the newer run got an answer for the same request.
        if (!own || (needsAnswer && (!counterpart || counterpart.status === null))) return []
        const known = new Set(counterpart?.leaks.map((leak) => leak.path))
        return own.leaks.filter((leak) => !known.has(leak.path)).map((leak) => ({ loginName, ...leak }))
      })
    const newLeaks = leaks(after, before, false)
    const goneLeaks = leaks(before, after, true)
    const oldTokens = accepted(from.tokens, key)
    const newTokens = accepted(to.tokens, key)
    const newTokenFailures = [...newTokens].filter((test) => !oldTokens.has(test))
    const fixedTokenFailures = [...oldTokens].filter((test) => !newTokens.has(test) && tested(to.tokens, key, test))
    const presence = !beforeKeys.has(key) ? 'added' : !afterKeys.has(key) ? 'removed' : 'both'
    return {
      method: key.slice(0, space) as Method,
      path: key.slice(space + 1),
      presence, cells, newLeaks, goneLeaks, newTokenFailures, fixedTokenFailures,
      changed:
        presence !== 'both' || cells.some((cell) => cell.change !== 'none' && cell.change !== 'still-exposed') ||
        newLeaks.length + goneLeaks.length + newTokenFailures.length + fixedTokenFailures.length > 0,
    }
  })

  const cells = rows.flatMap((row) => row.cells)
  const count = (...changes: CompareCell['change'][]) => cells.filter((cell) => changes.includes(cell.change)).length
  const distinctLeaks = (pick: 'newLeaks' | 'goneLeaks') =>
    rows.reduce((sum, row) => sum + new Set(row[pick].map((leak) => leak.loginName)).size, 0)
  const { results: _r, tokens: _t, ...fromInfo } = from
  const { results: _r2, tokens: _t2, ...toInfo } = to
  return {
    from: fromInfo,
    to: toInfo,
    logins,
    rows,
    totals: {
      exposed: count('exposed'),
      leaks: distinctLeaks('newLeaks'),
      tokens: rows.filter((row) => row.newTokenFailures.length > 0).length,
      blocked: count('blocked'),
      fixed: count('fixed') + distinctLeaks('goneLeaks') + rows.filter((row) => row.fixedTokenFailures.length > 0).length,
      stillOpen: count('still-exposed'),
      added: rows.filter((row) => row.presence === 'added').length,
      removed: rows.filter((row) => row.presence === 'removed').length,
    },
  }
}
