import { joinNames, tokenTestLabel, tokenTestSent } from './labels.ts'
import type { Finding, Result, TokenResult } from './types.ts'

const groupBy = <T>(items: T[], key: (item: T) => string) => {
  const groups = new Map<string, T[]>()
  for (const item of items) groups.set(key(item), [...(groups.get(key(item)) ?? []), item])
  return [...groups.values()]
}

const unique = (values: string[]) => [...new Set(values)]

const ANONYMOUS = 'No login'
/** "No login" is a column title. In a sentence it needs other words. */
const people = (names: string[]) => joinNames(names.map((name) => (name === ANONYMOUS ? 'anyone without a login' : name)))

/** Turns raw results into the things a person has to fix, one per endpoint and problem. */
export function buildFindings(results: Result[], tokens: TokenResult[]): Finding[] {
  const findings: Finding[] = []

  for (const group of groupBy(results.filter((result) => result.verdict === 'exposed'), (r) => `${r.method} ${r.path}`)) {
    const { method, path } = group[0]
    const logins = unique(group.map((result) => result.loginName))
    const open = logins.includes(ANONYMOUS)
    findings.push({
      fingerprint: `exposed|${method} ${path}|${[...logins].sort().join(',')}`,
      kind: 'exposed', method, path, logins,
      title: open ? 'Open without a login' : `Open to ${people(logins)}`,
      detail: open
        ? `Anyone can call this endpoint. It answered ${group[0].status} with no token at all${logins.length > 1 ? `, and also to ${people(logins.filter((name) => name !== ANONYMOUS))}` : ''}.`
        : `It answered ${group[0].status} to ${people(logins)}. Your rule says it should refuse.`,
      fix: open
        ? [
            'Put the login check in front of this route. It is probably registered before, or outside, the group that uses it.',
            'Answer 401 when there is no valid token, before any data is loaded.',
            'Refuse by default, and list public routes by name, so a new route cannot be left open by accident.',
          ]
        : [
            `Check the role on the server for ${method} ${path}, and answer 403 when it is not allowed.`,
            'Hiding the button or page in the app is not enough, because the endpoint can be called directly.',
            ...(path.includes('{') ? ['If people may see their own records here, compare the record’s owner with the signed-in user as well.'] : []),
          ],
    })
  }

  for (const group of groupBy(results.filter((result) => result.leaks.length > 0), (r) => `${r.method} ${r.path}`)) {
    const { method, path } = group[0]
    const logins = unique(group.map((result) => result.loginName))
    const paths = unique(group.flatMap((result) => result.leaks.map((leak) => leak.path)))
    findings.push({
      fingerprint: `leak|${method} ${path}|${[...paths].sort().join(',')}|${[...logins].sort().join(',')}`,
      kind: 'leak', method, path, logins,
      title: `Shows ${joinNames(paths.slice(0, 3))}${paths.length > 3 ? ` and ${paths.length - 3} more` : ''} to ${people(logins)}`,
      detail: `The response contains ${paths.length === 1 ? 'a private field' : 'private fields'} that ${people(logins)} should not receive.`,
      fix: [
        'Build the response from a list of allowed fields for each role. Do not return the database record as it is.',
        `Remove ${joinNames(paths.slice(0, 3))} on the server. A field hidden by the app is still in the response.`,
      ],
    })
  }

  const accepted = tokens.filter((token) => token.verdict === 'accepted' && token.test !== 'missing')
  for (const group of groupBy(accepted, (token) => `${token.method} ${token.path}`)) {
    const { method, path } = group[0]
    const tests = unique(group.map((token) => token.test)) as TokenResult['test'][]
    const forged = tests.some((test) => test !== 'expired')
    findings.push({
      fingerprint: `token|${method} ${path}|${[...tests].sort().join(',')}`,
      kind: 'token', method, path,
      logins: unique(group.map((token) => token.loginName)),
      title: forged ? `Accepts ${tests.length > 1 ? 'forged tokens' : 'a forged token'}` : 'Accepts an expired token',
      detail: `It answered ${group[0].status} to ${joinNames(tests.map((test) => tokenTestSent[test]))}.`,
      fix: [
        ...(forged
          ? [
              'Verify the signature with your JWT library’s verify function. Decoding a token does not check it.',
              'Pass the exact algorithm you sign with, so a token cannot choose "none" for itself.',
            ]
          : []),
        ...(tests.includes('expired') ? ['Make sure the expiry (exp) is checked. Look for an option such as ignoreExpiration.'] : []),
        'Use the same check on every route. Other endpoints may already reject these tokens.',
      ],
    })
  }

  for (const group of groupBy(results.filter((result) => result.verdict === 'blocked'), (r) => `${r.method} ${r.path}`)) {
    const { method, path } = group[0]
    const logins = unique(group.map((result) => result.loginName))
    findings.push({
      fingerprint: `blocked|${method} ${path}|${[...logins].sort().join(',')}`,
      kind: 'blocked', method, path, logins,
      title: `Refuses ${people(logins)}`,
      detail: `It answered ${group[0].status} to ${people(logins)}. Your rule says it should be allowed.`,
      fix: [
        'If the API is right, change the rule to "deny".',
        'If the rule is right, add the role to this route’s permission check.',
      ],
    })
  }
  return findings
}

export const findingKindLabel = { exposed: 'Exposed', leak: 'Private field', token: 'Token', blocked: 'Blocked' } as const

export const describeTests = (tests: TokenResult['test'][]) => joinNames(tests.map((test) => tokenTestLabel[test].toLowerCase()))
