import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { test } from 'node:test'

process.env.DB_FILE = ':memory:'
const { parseSpec } = await import('../server/engine/openapi.ts')
const { findLeaks, fieldMatcher } = await import('../server/engine/fields.ts')
const { alterSignature, decodeJwt, editClaims, expiredToken, removeSignature, signHs256 } = await import('../server/engine/tokens.ts')
const { judge, runScan, buildRequest } = await import('../server/engine/scan.ts')
const { suggestLevel } = await import('../server/engine/suggest.ts')
const { createClient, isInternalAddress } = await import('../server/engine/client.ts')
const { parseCsv, rulesCsv } = await import('../server/reports/excel.ts')
const { decrypt, encrypt } = await import('../server/crypto.ts')
type Answer = import('../server/engine/client.ts').Answer
type Outgoing = import('../server/engine/client.ts').Outgoing

const answer = (status: number | null, body: unknown = {}, location?: string): Answer => ({
  status, headers: location ? { location } : {}, body: JSON.stringify(body), ms: 1, error: status === null ? 'No answer.' : null,
})

test('reads an OpenAPI 3 file with refs, examples and public routes', () => {
  const spec = parseSpec(readFileSync('samples/tidewater-openapi.yaml', 'utf8'))
  const find = (method: string, path: string) => spec.endpoints.find((entry) => entry.method === method && entry.path === path)!
  assert.equal(spec.title, 'Tidewater Tool Hire API')
  assert.equal(spec.version, '2.4')
  assert.equal(find('GET', '/health').secured, false)
  assert.equal(find('GET', '/invoices').secured, true)
  assert.deepEqual(find('GET', '/customers/{customerId}').params, { customerId: '3' })
  assert.deepEqual(find('POST', '/tools').body, { id: 1, name: 'Plate compactor, 90 kg', dayRate: 38, supplierCost: 21.5 })
  assert.deepEqual(spec.sensitiveFields, ['idNumber', 'salary', 'supplierCost'])
})

test('reads a Swagger 2 file', () => {
  const spec = parseSpec(JSON.stringify({
    swagger: '2.0', info: { title: 'Old', version: '1' }, host: 'api.example.com', basePath: '/v1', schemes: ['https'],
    paths: { '/orders/{id}': { get: { parameters: [{ name: 'id', in: 'path', type: 'string', required: true }, { name: 'year', in: 'query', type: 'integer', required: true, default: 2026 }], responses: {} } } },
  }))
  assert.equal(spec.server, 'https://api.example.com/v1')
  assert.deepEqual(spec.endpoints[0].params, { id: '1' })
  assert.deepEqual(spec.endpoints[0].query, { year: '2026' })
  assert.equal(spec.endpoints[0].secured, null)
})

test('survives a schema that refers to itself, and explains bad files', () => {
  const spec = parseSpec(JSON.stringify({
    openapi: '3.0.0', info: { title: 'Loop', version: '1' }, components: { schemas: { Node: { type: 'object', properties: { password: { type: 'string' }, child: { $ref: '#/components/schemas/Node' } } } } },
    paths: { '/nodes': { post: { requestBody: { content: { 'application/json': { schema: { $ref: '#/components/schemas/Node' } } } }, responses: { 200: { content: { 'application/json': { schema: { $ref: '#/components/schemas/Node' } } } } } } } },
  }))
  assert.deepEqual(spec.sensitiveFields, ['password'])
  assert.throws(() => parseSpec('{"hello": 1}'), /not a Swagger or OpenAPI file/)
  assert.throws(() => parseSpec('{"openapi": "3.0.0", "paths": {}}'), /no endpoints/)
  assert.throws(() => parseSpec('a: [1'), /not valid JSON or YAML/)
})

test('finds private fields at any depth, but not empty or masked ones', () => {
  const fields = [{ pattern: 'salary', loginIds: ['admin'] }, { pattern: '*token*', loginIds: [] }]
  const body = JSON.stringify({ items: [{ name: 'A', salary: 10 }, { salary: 20 }], meta: { refresh_token: 'abc' }, access: { accessToken: '****1234' }, Salary: null })
  assert.deepEqual(findLeaks(body, fields, 'staff').map((leak) => leak.path).sort(), ['items[].salary', 'meta.refresh_token'])
  assert.deepEqual(findLeaks(body, fields, 'admin').map((leak) => leak.path), ['meta.refresh_token'])
  assert.deepEqual(findLeaks('<html>salary</html>', fields, 'staff'), [])
  assert.equal(fieldMatcher('passwordHash')('password_hash'), true)
  assert.equal(fieldMatcher('password')('passwordHash'), false)
})

test('forged tokens differ from the real one in exactly one way', () => {
  const real = signHs256({ sub: '3', role: 'customer', exp: 4_000_000_000 }, 'secret')
  const edited = decodeJwt(editClaims(real))!
  assert.equal(edited.claims.role, 'admin')
  assert.equal(edited.signature, decodeJwt(real)!.signature)
  assert.notDeepEqual(Buffer.from(decodeJwt(alterSignature(real))!.signature, 'base64url'), Buffer.from(decodeJwt(real)!.signature, 'base64url'))
  assert.equal(decodeJwt(removeSignature(real))!.header.alg, 'none')

  const expired = decodeJwt(expiredToken(real, { signingSecret: 'secret' })!)!
  assert.equal(expired.claims.role, 'customer')
  assert.ok((expired.claims.exp as number) < Date.now() / 1000)
  assert.equal(expiredToken(real, {}), null)
  assert.equal(expiredToken(real, { savedToken: real }), null, 'a saved token that still works is not an expired token')
})

test('judges answers against the rule', () => {
  const verdict = (expected: 'allow' | 'deny' | null, status: number | null, location?: string) => judge(expected, answer(status, {}, location)).verdict
  assert.equal(verdict('deny', 200), 'exposed')
  assert.equal(verdict('deny', 403), 'ok')
  assert.equal(verdict('deny', 302, '/login'), 'ok')
  assert.equal(verdict('deny', 302, '/somewhere'), 'unclear')
  assert.equal(verdict('deny', 422), 'unclear')
  assert.equal(verdict('deny', 404), 'unclear')
  assert.equal(verdict('deny', 500), 'unclear')
  assert.equal(verdict('allow', 204), 'ok')
  assert.equal(verdict('allow', 401), 'blocked')
  assert.equal(verdict('allow', 404), 'unclear')
  assert.equal(verdict(null, 200), 'norule')
  assert.equal(verdict('deny', null), 'error')
})

const endpoint = (method: string, path: string) => ({ id: `${method} ${path}`, method: method as 'GET', path, secured: true, params: {}, query: {}, body: null })
const login = (id: string, token?: string) => ({
  id, name: id, level: (token ? 'user' : 'anonymous') as 'user', authType: (token ? 'bearer' : 'none') as 'bearer', secret: token ? { token } : {},
})

test('a login that is refused everywhere does not count as a pass', async () => {
  const output = await runScan({
    baseUrl: 'http://api.test', allowWrites: false, signingSecret: null, fields: [],
    endpoints: [endpoint('GET', '/a'), endpoint('GET', '/b')], logins: [login('Old', 'opaque')],
    rules: new Map([['GET /a:Old', 'allow'], ['GET /b:Old', 'deny']]),
    send: async () => answer(401),
  })
  assert.deepEqual(output.results.map((result) => result.verdict), ['error', 'error'])
  assert.match(output.warnings[0], /probably expired/)
  assert.equal(output.summary.matched, 0)
})

test('requests that change data are not sent unless that is turned on, and never carry forged tokens', async () => {
  const token = signHs256({ sub: '1', exp: 4_000_000_000 }, 'secret')
  const scan = async (allowWrites: boolean) => {
    const sent: Outgoing[] = []
    const output = await runScan({
      baseUrl: 'http://api.test', allowWrites, signingSecret: 'secret', fields: [],
      endpoints: [endpoint('DELETE', '/a'), endpoint('GET', '/b')], logins: [login('User', token), login('Nobody')],
      rules: new Map([['DELETE /a:User', 'allow'], ['DELETE /a:Nobody', 'deny'], ['GET /b:User', 'allow'], ['GET /b:Nobody', 'deny']]),
      send: async (request) => (sent.push(request), answer(request.headers?.authorization === `Bearer ${token}` ? 200 : 401)),
    })
    return { sent, output }
  }
  const safe = await scan(false)
  assert.equal(safe.sent.some((request) => request.method === 'DELETE'), false)
  assert.equal(safe.output.summary.skipped, 2)
  assert.deepEqual(safe.output.tokens.map((entry) => entry.verdict), Array(6).fill('rejected'))
  const full = await scan(true)
  assert.equal(full.sent.filter((request) => request.method === 'DELETE').length, 2)
})

test('sample values are escaped, so they cannot change the path', () => {
  const request = buildRequest('http://api.test/v1/', { ...endpoint('GET', '/users/{id}'), params: { id: '../admin?x' }, query: { q: 'a b' } }, {})
  assert.equal(request.url, 'http://api.test/v1/users/..%2Fadmin%3Fx?q=a+b')
})

test('suggests who should get in', () => {
  const level = (method: string, path: string, secured: boolean | null = true, scopes: string[] = []) => suggestLevel({ method: method as 'GET', path, secured, scopes }).level
  assert.equal(level('GET', '/admin/users'), 'admin')
  assert.equal(level('GET', '/v1/internal/jobs'), 'admin')
  assert.equal(level('GET', '/things', true, ['admin:read']), 'admin')
  assert.equal(level('GET', '/health', false), 'anonymous')
  assert.equal(level('POST', '/auth/login', null), 'anonymous')
  assert.equal(level('DELETE', '/orders/{id}'), 'admin')
  assert.equal(level('GET', '/invoices'), 'staff')
  assert.equal(level('GET', '/invoices/{id}'), 'user')
  assert.equal(level('GET', '/administer'), 'user', 'only whole path segments count')
})

test('private addresses are refused, whichever way they are written', async () => {
  for (const address of ['127.0.0.1', '10.1.2.3', '172.20.0.1', '192.168.1.1', '169.254.169.254', '100.64.0.1', '::1', 'fd00::1', 'fe80::1', '::ffff:10.0.0.1']) {
    assert.equal(isInternalAddress(address), true, address)
  }
  assert.equal(isInternalAddress('93.184.216.34'), false)

  let hits = 0
  const target = http.createServer((_req, res) => (hits++, res.end('{}'))).listen(0)
  await new Promise((resolve) => target.once('listening', resolve))
  const { port } = target.address() as AddressInfo
  const guarded = createClient(false)
  for (const host of ['127.0.0.1', 'localhost', '[::1]', '2130706433', '0x7f.1', '[::ffff:127.0.0.1]']) {
    const reply = await guarded.send({ method: 'GET', url: `http://${host}:${port}/` })
    assert.equal(reply.status, null, host)
    assert.match(reply.error!, /private network/, host)
  }
  assert.equal(hits, 0)
  const trusted = createClient(true)
  assert.equal((await trusted.send({ method: 'GET', url: `http://127.0.0.1:${port}/` })).status, 200)
  guarded.close()
  trusted.close()
  target.closeAllConnections()
  target.close()
})

test('redirects are not followed, so a login never reaches another host', async () => {
  const seen: string[] = []
  const target = http.createServer((req, res) => {
    seen.push(req.url!)
    res.writeHead(302, { location: '/elsewhere' }).end()
  }).listen(0, '127.0.0.1')
  await new Promise((resolve) => target.once('listening', resolve))
  const client = createClient(true)
  const reply = await client.send({ method: 'GET', url: `http://127.0.0.1:${(target.address() as AddressInfo).port}/a` })
  assert.equal(reply.status, 302)
  assert.deepEqual(seen, ['/a'])
  client.close()
  target.closeAllConnections()
  target.close()
})

test('CSV files round-trip and cannot smuggle formulas', () => {
  const csv = rulesCsv(['Admin', '=cmd()'], [{ method: 'GET', path: '/a,"b"', rules: ['allow', null] }])
  assert.match(csv, /'=cmd\(\)/)
  assert.deepEqual(parseCsv(csv)[1], ['GET', '/a,"b"', 'allow', ''])
  assert.deepEqual(parseCsv('\uFEFFMethod;Path;Admin\r\nGET;/a;deny\r\n\r\n'), [['Method', 'Path', 'Admin'], ['GET', '/a', 'deny']])
})

test('stored secrets are encrypted and tampering is noticed', () => {
  const stored = encrypt({ token: 'top-secret-value' })
  assert.equal(Buffer.from(stored, 'base64').includes('top-secret-value'), false)
  assert.deepEqual(decrypt(stored), { token: 'top-secret-value' })
  const raw = Buffer.from(stored, 'base64')
  raw[raw.length - 1] ^= 1
  assert.throws(() => decrypt(raw.toString('base64')))
})
