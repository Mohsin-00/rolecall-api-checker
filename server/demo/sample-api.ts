import { createHmac, timingSafeEqual } from 'node:crypto'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { all, run } from '../db.ts'
import { decodeJwt, signHs256 } from '../engine/tokens.ts'
import { PROOF_PATH } from '../engine/ownership.ts'
import { env } from '../env.ts'

/**
 * A small, made-up tool hire API that the demo scans for real. It is served in three releases:
 * /2.3 has one old mistake, /2.4 fixes it and adds several new ones, /2.5 cleans up most of them.
 */
type Role = 'customer' | 'staff' | 'admin'
type Release = '2.3' | '2.4' | '2.5'
interface Caller {
  sub: string
  role: Role
}
interface Route {
  method: string
  path: RegExp
  /** Who gets in. "anyone" needs no token. */
  allow: (release: Release) => 'anyone' | Role[]
  /** How carefully the token is checked. Only release 2.4 gets this wrong. */
  verify?: (release: Release) => 'full' | 'decode-only' | 'ignore-expiry'
  answer: (release: Release, caller: Caller | null) => unknown
}

export const SAMPLE_SECRET = 'tidewater-test-environment-only'

const users = [
  { id: '1', email: 'admin@tidewater.example', password: 'demo-admin-login', role: 'admin' as const, name: 'Ines Marchetti' },
  { id: '2', email: 'desk@tidewater.example', password: 'demo-staff-login', role: 'staff' as const, name: 'Callum Reid' },
  { id: '3', email: 'customer@tidewater.example', password: 'demo-customer-login', role: 'customer' as const, name: 'Priya Nair' },
]

const everyone: Role[] = ['customer', 'staff', 'admin']
const desk: Role[] = ['staff', 'admin']
const tool = { id: 1, name: 'Plate compactor, 90 kg', dayRate: 38, available: 4 }
const booking = { id: 1, toolId: 1, customerId: 3, from: '2026-11-03', to: '2026-11-05', status: 'confirmed' }
const invoice = { id: 1, bookingId: 1, customerId: 3, total: 114, currency: 'EUR', paid: true }
const customer = { id: 3, name: 'Priya Nair', email: 'customer@tidewater.example', idNumber: 'T-448-2091' }

const routes: Route[] = [
  { method: 'GET', path: /^\/health$/, allow: () => 'anyone', answer: () => ({ status: 'ok' }) },
  { method: 'GET', path: /^\/tools$/, allow: () => 'anyone', answer: () => ({ items: [tool] }) },
  {
    method: 'GET', path: /^\/tools\/1$/, allow: () => 'anyone',
    answer: (release) => (release === '2.4' ? { ...tool, supplierCost: 21.5 } : tool),
  },
  { method: 'POST', path: /^\/tools$/, allow: () => desk, answer: () => ({ id: 2 }) },
  { method: 'DELETE', path: /^\/tools\/1$/, allow: () => ['admin'], answer: () => ({ deleted: true }) },
  { method: 'GET', path: /^\/me$/, allow: () => everyone, answer: (_release, caller) => ({ id: caller?.sub, role: caller?.role }) },
  { method: 'GET', path: /^\/bookings$/, allow: () => desk, answer: () => ({ items: [booking] }) },
  { method: 'GET', path: /^\/bookings\/1$/, allow: () => everyone, answer: () => booking },
  { method: 'POST', path: /^\/bookings$/, allow: () => everyone, answer: () => ({ id: 2 }) },
  { method: 'PATCH', path: /^\/bookings\/1$/, allow: () => desk, answer: () => booking },
  { method: 'GET', path: /^\/customers$/, allow: () => desk, answer: () => ({ items: [customer] }) },
  { method: 'GET', path: /^\/customers\/3$/, allow: (release) => (release === '2.3' ? everyone : desk), answer: () => customer },
  { method: 'GET', path: /^\/invoices$/, allow: (release) => (release === '2.4' ? everyone : desk), answer: () => ({ items: [invoice] }) },
  {
    method: 'GET', path: /^\/invoices\/1$/, allow: () => everyone,
    verify: (release) => (release === '2.4' ? 'decode-only' : 'full'), answer: () => invoice,
  },
  {
    method: 'GET', path: /^\/staff$/, allow: () => desk,
    answer: () => ({ items: [{ id: 2, name: 'Callum Reid', branch: 'Harbour Road', salary: 31200 }] }),
  },
  {
    method: 'GET', path: /^\/reports\/revenue$/, allow: (release) => (release === '2.4' ? ['admin'] : desk),
    answer: () => ({ month: '2026-11', total: 48210 }),
  },
  { method: 'GET', path: /^\/admin\/users$/, allow: () => ['admin'], answer: () => ({ items: users.map(({ id, email, role }) => ({ id, email, role })) }) },
  {
    method: 'GET', path: /^\/admin\/audit-log$/, allow: (release) => (release === '2.4' ? desk : ['admin']),
    verify: (release) => (release === '2.4' ? 'ignore-expiry' : 'full'),
    answer: () => ({ items: [{ at: '2026-11-02T08:14:00Z', actor: 1, action: 'price.update' }] }),
  },
  {
    method: 'GET', path: /^\/admin\/export$/, allow: (release) => (release === '2.4' ? 'anyone' : ['admin']),
    answer: () => ({ customers: 1, bookings: 1, invoices: 1 }),
  },
]

function identify(header: string | undefined, mode: 'full' | 'decode-only' | 'ignore-expiry'): Caller | null {
  const token = header?.match(/^Bearer (.+)$/)?.[1]
  const jwt = token ? decodeJwt(token) : null
  if (!token || !jwt) return null
  const caller = jwt.claims as unknown as Caller & { exp?: number }
  if (mode === 'decode-only') return caller
  const signed = createHmac('sha256', SAMPLE_SECRET).update(token.slice(0, token.lastIndexOf('.'))).digest()
  const given = Buffer.from(jwt.signature, 'base64url')
  if (jwt.header.alg !== 'HS256' || given.length !== signed.length || !timingSafeEqual(given, signed)) return null
  if (mode === 'full' && (!caller.exp || caller.exp * 1000 < Date.now())) return null
  return caller
}

/**
 * Listens on whatever port is free. A fixed one could belong to another program on the same machine,
 * and the demo would then scan that instead.
 */
export function startSampleApi() {
  const server = createSampleApi()
  return new Promise<http.Server>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      env.sampleApiPort = (server.address() as AddressInfo).port
      const demos = all<{ id: string; base_url: string }>(
        "SELECT p.id, p.base_url FROM projects p JOIN workspaces w ON w.id = p.workspace_id WHERE w.is_demo = 1 AND p.base_url LIKE 'http://127.0.0.1:%'",
      )
      // Demos that are still open keep working after a restart.
      for (const demo of demos) {
        run('UPDATE projects SET base_url = ? WHERE id = ?', `http://127.0.0.1:${env.sampleApiPort}${new URL(demo.base_url).pathname}`, demo.id)
      }
      resolve(server)
    })
  })
}

function createSampleApi() {
  return http.createServer((req, res) => {
    const reply = (status: number, body: unknown) => {
      res.writeHead(status, { 'content-type': typeof body === 'string' ? 'text/plain' : 'application/json' })
      res.end(typeof body === 'string' ? body : JSON.stringify(body))
    }
    const { pathname } = new URL(req.url ?? '/', 'http://localhost')

    if (pathname === PROOF_PATH) {
      // Serves the codes of demo workspaces only, so nobody can claim it from a normal account.
      const codes = all<{ verify_token: string }>(
        'SELECT p.verify_token FROM projects p JOIN workspaces w ON w.id = p.workspace_id WHERE w.is_demo = 1',
      )
      return reply(200, codes.map((row) => row.verify_token).join('\n'))
    }

    const [, release, path] = pathname.match(/^\/(2\.[345])(\/.*)$/) ?? []
    if (!release) return reply(404, { error: 'Unknown release. Use /2.3, /2.4 or /2.5.' })

    let body = ''
    req.on('data', (chunk) => (body = (body + chunk).slice(0, 10_000)))
    req.on('end', () => {
      if (req.method === 'POST' && path === '/auth/login') {
        let input: { email?: string; password?: string } | null = null
        try {
          input = JSON.parse(body)
        } catch {}
        const user = users.find((entry) => entry.email === input?.email && entry.password === input?.password)
        if (!user) return reply(401, { error: 'Wrong email or password.' })
        const time = Math.floor(Date.now() / 1000)
        return reply(200, { token: signHs256({ sub: user.id, role: user.role, iat: time, exp: time + 3600 }, SAMPLE_SECRET) })
      }
      const route = routes.find((entry) => entry.method === req.method && entry.path.test(path))
      if (!route) return reply(404, { error: 'Not found.' })
      const version = release as Release
      const allow = route.allow(version)
      const caller = identify(req.headers.authorization, route.verify?.(version) ?? 'full')
      if (allow !== 'anyone') {
        if (!caller) return reply(401, { error: 'Sign in first.' })
        if (!allow.includes(caller.role)) return reply(403, { error: 'Not allowed.' })
      }
      reply(200, route.answer(version, caller))
    })
  })
}

export const sampleLogins = users.map(({ email, password, role }) => ({ email, password, role }))
