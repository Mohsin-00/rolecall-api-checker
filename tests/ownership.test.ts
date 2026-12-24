import assert from 'node:assert/strict'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { after, test } from 'node:test'
import { startApp } from './helper.ts'

const { client } = await startApp({ allowPrivate: true })

let proof = ''
const target = http.createServer((req, res) => {
  if (req.url === '/.well-known/rolecall.txt') return proof ? res.end(proof) : res.writeHead(404).end()
  res.writeHead(req.headers.authorization === 'Bearer staff-token' ? 200 : 401, { 'content-type': 'application/json' }).end('{"salary": 1}')
}).listen(0, '127.0.0.1')
await new Promise((resolve) => target.once('listening', resolve))
after(() => (target.closeAllConnections(), target.close()))
const address = `http://127.0.0.1:${(target.address() as AddressInfo).port}`

const spec = JSON.stringify({ openapi: '3.0.0', info: { title: 'T', version: '1' }, paths: { '/v/orders': { get: { responses: {} } } } })

test('a project goes from sign-up to a finished check', async () => {
  const user = await client().signUp('Nora')
  const { body: project } = await user.post('/projects', { name: 'Orders', baseUrl: address })
  const path = `/projects/${project.id}`
  await user.upload(`${path}/spec`, 'spec.json', spec)

  assert.match((await user.post(`${path}/verify`)).body.error, /answered 404/)
  proof = 'some-other-code'
  assert.match((await user.post(`${path}/verify`)).body.error, /does not contain/)
  proof = (await user.get(path)).body.proof.code
  assert.equal((await user.post(`${path}/verify`)).status, 200)

  await user.post(`${path}/logins`, { name: 'Staff', authType: 'bearer', secret: { token: 'Bearer staff-token' } })
  await user.post(`${path}/fields`, { pattern: 'salary', loginIds: [] })
  const { suggestions } = (await user.get(`${path}/suggestions`)).body
  assert.deepEqual(suggestions[0].rules.map((rule: any) => [rule.loginName, rule.expected]), [['Staff', 'allow'], ['No login', 'deny']])
  const changes = suggestions.flatMap((entry: any) => entry.rules.map((rule: any) => ({ endpointId: entry.endpointId, loginId: rule.loginId, expected: rule.expected })))
  assert.equal((await user.send('PUT', `${path}/rules`, { changes, suggested: true })).body.changed, 2)
  assert.deepEqual((await user.get(`${path}/suggestions`)).body.suggestions, [], 'a rule that is set is not suggested again')

  const { body: run } = await user.post(`${path}/runs`, { label: 'First' })
  const { run: detail, findings } = await user.finishRun(project.id, run.id)
  assert.equal(detail.summary.matched, 2)
  assert.deepEqual(findings.map((finding: any) => finding.title), ['Shows salary to Staff'])

  // A new host needs a new proof, and an old proof has to be renewed.
  const { run: write } = await import('../server/db.ts')
  write("UPDATE projects SET verified_at = '2020-01-01T00:00:00.000Z' WHERE id = ?", project.id)
  proof = ''
  assert.match((await user.post(`${path}/runs`)).body.error, /ran out and could not be renewed/)
  assert.equal((await user.get(path)).body.proof.state, 'missing')
  await user.send('PATCH', path, { baseUrl: 'https://example.com' })
  assert.match((await user.post(`${path}/runs`)).body.error, /Prove that this API is yours/)

  const actions = (await user.get(`/history?project=${project.id}`)).body.entries.map((entry: any) => entry.action)
  assert.ok(actions.includes('Accepted 2 rules from the suggestions'))
  assert.ok(actions.includes('Changed the project settings'))
})

test('a new Swagger file keeps rules for endpoints that are still there', async () => {
  const user = await client().signUp('Omar')
  const { body: project } = await user.post('/projects', { name: 'Specs', baseUrl: address })
  const path = `/projects/${project.id}`
  const make = (...paths: string[]) => JSON.stringify({ openapi: '3.0.0', info: { title: 'T', version: String(paths.length) }, paths: Object.fromEntries(paths.map((entry) => [entry, { get: { responses: {} } }])) })
  await user.upload(`${path}/spec`, 'a.json', make('/a', '/b'))
  const access = async () => (await user.get(`${path}/access`)).body
  const { endpoints, logins } = await access()
  await user.send('PUT', `${path}/rules`, { changes: endpoints.map((entry: any) => ({ endpointId: entry.id, loginId: logins[0].id, expected: 'deny' })) })
  assert.deepEqual((await user.upload(`${path}/spec`, 'b.json', make('/a', '/c'))).body, { added: ['GET /c'], removed: ['GET /b'], total: 2, title: 'T', version: '2', server: null })
  assert.deepEqual((await access()).endpoints.map((entry: any) => [entry.path, entry.rules[logins[0].id]]), [['/a', 'deny'], ['/c', null]])
  await user.upload(`${path}/spec`, 'c.json', make('/a', '/b'))
  assert.deepEqual((await access()).endpoints.map((entry: any) => [entry.path, entry.rules[logins[0].id]]), [['/a', 'deny'], ['/b', 'deny']], 'rules return with the endpoint')
})

test('private names in the Swagger file are pointed out until they are watched', async () => {
  const user = await client().signUp('Lena')
  const { body: project } = await user.post('/projects', { name: 'Staff', baseUrl: address })
  const path = `/projects/${project.id}`
  const properties = { name: {}, salary: {}, national_id: {}, password: {} }
  const paths = { '/staff': { get: { responses: { 200: { description: 'ok', content: { 'application/json': { schema: { type: 'object', properties } } } } } } } }
  await user.upload(`${path}/spec`, 'spec.json', JSON.stringify({ openapi: '3.0.0', info: { title: 'T', version: '1' }, paths }))
  assert.deepEqual((await user.get(path)).body.unwatchedFields.sort(), ['national_id', 'salary'], 'password is watched from the start')

  await user.post(`${path}/fields`, { pattern: 'nationalId', loginIds: [] })
  await user.post(`${path}/fields`, { pattern: '*salary*', loginIds: [] })
  assert.deepEqual((await user.get(path)).body.unwatchedFields, [])
  assert.deepEqual((await user.get(`${path}/fields`)).body.suggested, [])
})
