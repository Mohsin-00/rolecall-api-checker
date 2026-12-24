import { createHmac } from 'node:crypto'
import type { TokenTest } from '../../shared/types.ts'

type Claims = Record<string, unknown>

const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url')

export function decodeJwt(token: string): { header: Claims; claims: Claims; signature: string } | null {
  const parts = token.split('.')
  if (parts.length !== 3) return null
  try {
    const [header, claims] = parts.slice(0, 2).map((part) => JSON.parse(Buffer.from(part, 'base64url').toString('utf8')))
    if (!header || typeof header !== 'object' || typeof header.alg !== 'string' || !claims || typeof claims !== 'object') return null
    return { header, claims, signature: parts[2] }
  } catch {
    return null
  }
}

export function signHs256(claims: Claims, secret: string) {
  const content = `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode(claims)}`
  return `${content}.${createHmac('sha256', secret).update(content).digest('base64url')}`
}

/** The same token claiming to be an admin, with the signature that belonged to the original claims. */
export function editClaims(token: string) {
  const [header, , signature] = token.split('.')
  const claims: Claims = { ...decodeJwt(token)!.claims, admin: true }
  if (Array.isArray(claims.roles)) claims.roles = ['admin']
  claims.role = 'admin'
  return `${header}.${encode(claims)}.${signature}`
}

/** Changes the first character: the last one can carry unused bits that decode to the same signature. */
export function alterSignature(token: string) {
  const [header, claims, signature] = token.split('.')
  return `${header}.${claims}.${signature.startsWith('A') ? 'B' : 'A'}${signature.slice(1)}`
}

export function removeSignature(token: string) {
  const { header, claims } = decodeJwt(token)!
  return `${encode({ ...header, alg: 'none' })}.${encode(claims)}.`
}

/**
 * A fair expiry test needs a token that is wrong only because it is old. That means either re-signing
 * with the test environment's secret, or using a token the person saved after it ran out.
 */
export function expiredToken(token: string, options: { signingSecret?: string | null; savedToken?: string | null }) {
  const past = Math.floor(Date.now() / 1000) - 3600
  if (options.signingSecret && decodeJwt(token)?.header.alg === 'HS256') {
    const { claims } = decodeJwt(token)!
    return signHs256({ ...claims, iat: past - 3600, nbf: undefined, exp: past }, options.signingSecret)
  }
  const saved = options.savedToken ? decodeJwt(options.savedToken) : null
  return saved && typeof saved.claims.exp === 'number' && saved.claims.exp < Date.now() / 1000 ? options.savedToken! : null
}

export function forge(test: TokenTest, token: string, options: { signingSecret?: string | null; savedToken?: string | null }) {
  switch (test) {
    case 'missing':
      return ''
    case 'malformed':
      return 'not-a-token'
    case 'edited':
      return editClaims(token)
    case 'signature':
      return alterSignature(token)
    case 'unsigned':
      return removeSignature(token)
    case 'expired':
      return expiredToken(token, options)
  }
}
