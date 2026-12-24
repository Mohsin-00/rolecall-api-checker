import type { AuthType, Level, TokenTest, Verdict } from './types.ts'

export const tokenTestLabel: Record<TokenTest, string> = {
  missing: 'No token',
  malformed: 'Garbage token',
  edited: 'Edited claims',
  signature: 'Altered signature',
  unsigned: 'Signature removed',
  expired: 'Expired',
}

export const tokenTestSent: Record<TokenTest, string> = {
  missing: 'the request without any token',
  malformed: 'a token that is not a JWT',
  edited: 'a real token with its role changed to admin and the old signature kept',
  signature: 'a real token with one character of the signature changed',
  unsigned: 'a real token with the algorithm set to "none" and no signature',
  expired: 'a token that had already expired',
}

export const tokenTests: TokenTest[] = ['missing', 'malformed', 'edited', 'signature', 'unsigned', 'expired']

export const verdictLabel: Record<Verdict, string> = {
  ok: 'As expected',
  exposed: 'Exposed',
  blocked: 'Blocked',
  unclear: 'Unclear',
  error: 'No answer',
  norule: 'No rule',
  skipped: 'Not sent',
}

export const levelLabel: Record<Level, string> = {
  anonymous: 'No login',
  user: 'Customer or user',
  staff: 'Staff',
  admin: 'Admin',
}

export const authLabel: Record<AuthType, string> = {
  none: 'No login',
  login: 'Signs in with a password',
  bearer: 'Bearer token',
  basic: 'Basic, name and password',
  header: 'Own header, such as an API key',
  cookie: 'Cookie',
}

export const notifyLabel = {
  new: 'When something new is found',
  open: 'While any alert is open',
  always: 'After every check',
}

export function plural(count: number, one: string, many = `${one}s`) {
  return `${count} ${count === 1 ? one : many}`
}

export function joinNames(names: string[]) {
  if (names.length < 2) return names.join('')
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`
}
