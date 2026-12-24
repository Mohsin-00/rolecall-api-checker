import type { Leak } from '../../shared/types.ts'

export interface PrivateField {
  pattern: string
  loginIds: string[]
}

const normalise = (name: string) => name.toLowerCase().replace(/[^a-z0-9*]/g, '')

/** "salary" matches salary, "*token*" matches accessToken. Case, dashes and underscores do not matter. */
export function fieldMatcher(pattern: string) {
  const parts = normalise(pattern).split('*')
  const expression = new RegExp(`^${parts.join('.*')}$`)
  return (name: string) => expression.test(normalise(name))
}

const SENSITIVE =
  /^(password|passwordhash|passwd|pin|cvv|cvc|ssn|salary|wage|iban|dob|dateofbirth|birthdate|nationalid|idnumber|passport.*|taxid|taxnumber|bankaccount|accountnumber|cardnumber|creditcard|apikey|secret|privatekey|clientsecret|homeaddress|medical.*|diagnosis|suppliercost|costprice|internalnotes?)$/

export const isSensitiveName = (name: string) => SENSITIVE.test(name.toLowerCase().replace(/[^a-z0-9]/g, ''))

export const defaultFields = ['password', 'passwordHash', 'apiKey', 'secret', 'cardNumber', 'cvv']

const MAX_NODES = 20_000

/** Returns where private fields appear in a response. Values are never kept, only their position. */
export function findLeaks(body: string, fields: PrivateField[], loginId: string): Leak[] {
  const watched = fields
    .filter((field) => !field.loginIds.includes(loginId))
    .map((field) => ({ field: field.pattern, matches: fieldMatcher(field.pattern) }))
  if (watched.length === 0 || !/^\s*[[{]/.test(body)) return []
  let root: unknown
  try {
    root = JSON.parse(body)
  } catch {
    return []
  }

  const found = new Map<string, Leak>()
  const queue: { value: unknown; path: string }[] = [{ value: root, path: '' }]
  for (let index = 0; index < queue.length && index < MAX_NODES; index++) {
    const { value, path } = queue[index]
    if (Array.isArray(value)) {
      for (const item of value) queue.push({ value: item, path: `${path}[]` })
    } else if (value && typeof value === 'object') {
      for (const [name, child] of Object.entries(value)) {
        const childPath = path ? `${path}.${name}` : name
        const match = watched.find((entry) => entry.matches(name))
        if (match && holdsData(child)) found.set(childPath, { field: match.field, path: childPath })
        else queue.push({ value: child, path: childPath })
      }
    }
  }
  return [...found.values()]
}

/** Empty and masked values ("****1234") do not count as shown. */
function holdsData(value: unknown) {
  if (value === null || value === undefined || value === '' || value === false) return false
  if (Array.isArray(value)) return value.length > 0
  return !(typeof value === 'string' && /^[*•xX.\s-]{3,}\w{0,4}$/.test(value))
}
