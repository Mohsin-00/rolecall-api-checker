import type { Expected, Level, Method, Suggestion } from '../../shared/types.ts'

interface Login {
  id: string
  name: string
  level: Level
}

interface Endpoint {
  id: string
  method: Method
  path: string
  secured: boolean | null
  scopes: string[]
}

const ADMIN_PATH = /^(admin|administration|internal|backoffice|back-office|manage|management|superuser|root|debug|actuator|metrics|audit|audit-?logs?|logs?|settings|config|configuration|roles|permissions)$/i
const PUBLIC_PATH = /^(health|healthz|status|ping|version|docs|openapi(\.json|\.yaml)?|swagger(\.json)?|login|signin|sign-in|signup|sign-up|register|forgot-password|public)$/i
const PEOPLE_PATH = /^(users|accounts|members|customers|clients|patients|employees|staff|payroll|salaries|invoices|payments|transactions|billing|reports?|exports?|analytics)$/i
const ADMIN_SCOPE = /admin|owner|superuser/i

const ladder: Level[] = ['anonymous', 'user', 'staff', 'admin']

/** The lowest level that should get in, and why. The order of the checks is the priority. */
export function suggestLevel(endpoint: Omit<Endpoint, 'id'>): { level: Level; label: string; reason: string } {
  const segments = endpoint.path.split('/').filter((segment) => segment && !segment.startsWith('{'))
  const endsWithId = /\{[^}]+\}\/?$/.test(endpoint.path)
  const adminSegment = segments.find((segment) => ADMIN_PATH.test(segment))
  const publicSegment = segments.find((segment) => PUBLIC_PATH.test(segment))
  const peopleSegment = segments.find((segment) => PEOPLE_PATH.test(segment))

  if (adminSegment) return { level: 'admin', label: 'Admin only', reason: `The path contains /${adminSegment}.` }
  if (endpoint.scopes.some((scope) => ADMIN_SCOPE.test(scope))) {
    return { level: 'admin', label: 'Admin only', reason: 'Your Swagger file lists an admin scope for it.' }
  }
  if (endpoint.secured === false) return { level: 'anonymous', label: 'Everyone', reason: 'Your Swagger file marks it as public.' }
  if (publicSegment && !endpoint.secured) {
    return { level: 'anonymous', label: 'Everyone', reason: `/${publicSegment} is normally reachable without a login.` }
  }
  if (endpoint.method === 'DELETE') return { level: 'admin', label: 'Admin only', reason: 'It deletes data.' }
  if (peopleSegment && !endsWithId) {
    return { level: 'staff', label: 'Staff and admin', reason: `It lists or changes ${peopleSegment.toLowerCase()} records for everyone.` }
  }
  return {
    level: 'user', label: 'Any signed-in user',
    reason: endpoint.secured ? 'Your Swagger file asks for a login.' : 'Nothing marks it as public, so a login is the safer default.',
  }
}

/** Only fills gaps: a rule someone already set is never part of a suggestion. */
export function suggestRules(endpoints: Endpoint[], logins: Login[], existing: Set<string>): Suggestion[] {
  return endpoints.flatMap((endpoint) => {
    const { level, label, reason } = suggestLevel(endpoint)
    const rules = logins
      .filter((login) => !existing.has(`${endpoint.id}:${login.id}`))
      .map((login) => ({
        loginId: login.id,
        loginName: login.name,
        expected: (ladder.indexOf(login.level) >= ladder.indexOf(level) ? 'allow' : 'deny') as Expected,
      }))
    return rules.length ? [{ endpointId: endpoint.id, method: endpoint.method, path: endpoint.path, label, reason, rules }] : []
  })
}

export function guessLevel(name: string): Level {
  if (/admin|owner|super|root/i.test(name)) return 'admin'
  if (/staff|manager|support|agent|employee|editor|operator|moderator/i.test(name)) return 'staff'
  return 'user'
}
