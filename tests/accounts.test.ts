import assert from 'node:assert/strict'
import { test } from 'node:test'
import { startApp } from './helper.ts'

const { client, sampleUrl } = await startApp({ allowPrivate: true })
const owner = await client().signUp('Olga')

async function invite(role: string) {
  const { body } = await owner.post('/people/invites', { role })
  return body.link.split('/join/')[1] as string
}

test('sign-up validates input and refuses a second account with the same email', async () => {
  const visitor = client()
  assert.equal((await visitor.post('/auth/signup', { name: 'A', email: 'nope', password: 'a long enough password', workspace: 'W' })).status, 400)
  assert.match((await visitor.post('/auth/signup', { name: 'A', email: 'a@example.com', password: 'short', workspace: 'W' })).body.error, /10 characters/)
  assert.equal((await visitor.post('/auth/signup', { name: 'O', email: 'OLGA@example.com', password: 'a long enough password', workspace: 'W' })).status, 409)
})

test('signing in needs the right password, and signing out ends the session', async () => {
  const visitor = client()
  assert.equal((await visitor.post('/auth/login', { email: 'olga@example.com', password: 'wrong password' })).status, 401)
  assert.equal((await visitor.post('/auth/login', { email: 'olga@example.com', password: 'a long enough password' })).status, 200)
  const session = visitor.cookie
  assert.equal((await visitor.get('/projects')).status, 200)
  await visitor.post('/auth/logout')
  visitor.cookie = session
  assert.equal((await visitor.get('/projects')).status, 401)
})

test('each workspace role can do what it should and nothing more', async () => {
  const people: Record<string, ReturnType<typeof client>> = { owner }
  for (const role of ['staff', 'viewer']) {
    people[role] = client()
    const token = await invite(role)
    assert.equal((await people[role].get(`/invites/${token}`)).body.role, role)
    assert.equal((await people[role].post(`/invites/${token}`, { name: role, email: `${role}@example.com`, password: 'a long enough password' })).status, 201)
    assert.equal((await client().post(`/invites/${token}`, { name: 'again', email: 'again@example.com', password: 'a long enough password' })).status, 404, 'an invite works once')
  }
  const { body: created } = await owner.post('/projects', { name: 'Matrix', baseUrl: `${sampleUrl}/2.4` })
  const base = `/projects/${created.id}`
  const attempts: [string, string, unknown, Record<string, number>][] = [
    ['GET', base, undefined, { owner: 200, staff: 200, viewer: 200 }],
    ['GET', `${base}/access`, undefined, { owner: 200, staff: 200, viewer: 200 }],
    ['GET', '/history', undefined, { owner: 200, staff: 200, viewer: 200 }],
    ['PATCH', base, { name: 'Matrix 2' }, { viewer: 403, staff: 200, owner: 200 }],
    ['PATCH', base, { allowWrites: true }, { viewer: 403, staff: 403, owner: 200 }],
    ['POST', `${base}/fields`, { pattern: 'salary', loginIds: [] }, { viewer: 403, staff: 201 }],
    ['POST', `${base}/logins`, { name: 'Admin', authType: 'bearer', secret: { token: 'abc' } }, { viewer: 403, staff: 201 }],
    ['POST', `${base}/runs`, {}, { viewer: 403, staff: 400 }],
    ['PUT', `${base}/schedule`, { enabled: false, frequency: 'daily', time: '06:30', weekday: 1, timezone: 'Europe/London', recipients: [], notify: 'new' }, { viewer: 403, staff: 200 }],
    ['POST', '/people/invites', { role: 'viewer' }, { viewer: 403, staff: 403, owner: 201 }],
    ['DELETE', base, undefined, { viewer: 403, staff: 403, owner: 200 }],
  ]
  for (const [method, path, body, expected] of attempts) {
    for (const [role, status] of Object.entries(expected)) {
      const reply = await people[role].send(method, path, body)
      assert.equal(reply.status, status, `${role}: ${method} ${path} answered ${JSON.stringify(reply.body)}`)
    }
  }
})

test('one workspace cannot reach anything in another', async () => {
  const { body } = await owner.post('/projects', { name: 'Private', baseUrl: `${sampleUrl}/2.4` })
  const stranger = await client().signUp('Sam')
  const visitor = client()
  for (const path of ['', '/access', '/fields', '/runs', '/alerts', '/schedule', '/rules.csv', '/suggestions']) {
    assert.equal((await stranger.get(`/projects/${body.id}${path}`)).status, 404, path)
    assert.equal((await visitor.get(`/projects/${body.id}${path}`)).status, 401, path)
  }
  assert.equal((await stranger.send('DELETE', `/projects/${body.id}`)).status, 404)
  const { people } = (await owner.get('/people')).body
  assert.equal((await stranger.send('DELETE', `/people/${people[0].id}`)).status, 404)
  assert.equal((await stranger.get('/projects')).body.projects.length, 0)
})

test('requests from another site are refused', async () => {
  const reply = await owner.send('POST', '/projects', { name: 'X', baseUrl: 'https://example.com' }, { origin: 'https://evil.example' })
  assert.equal(reply.status, 403)
})

test('the last owner cannot be removed or demoted', async () => {
  const me = (await owner.get('/people')).body.people.find((person: { role: string }) => person.role === 'owner')
  assert.equal((await owner.send('PATCH', `/people/${me.id}`, { role: 'viewer' })).status, 400)
  assert.equal((await owner.send('DELETE', `/people/${me.id}`)).status, 400)
})

test('a password reset gives nothing away and works once', async () => {
  const { sha256 } = await import('../server/crypto.ts')
  const { get, run } = await import('../server/db.ts')
  const visitor = client()
  assert.deepEqual((await visitor.post('/auth/forgot', { email: 'nobody@example.com' })).body, { ok: true })
  assert.deepEqual((await visitor.post('/auth/forgot', { email: 'sam@example.com' })).body, { ok: true })
  assert.match(get<{ body: string }>("SELECT body FROM mail_log WHERE recipient = 'sam@example.com'")!.body, /Not kept/)
  run('UPDATE password_resets SET token_hash = ?', sha256('known-token'))
  assert.equal((await visitor.post('/auth/reset', { token: 'known-token', password: 'another long password' })).status, 200)
  assert.equal((await visitor.post('/auth/reset', { token: 'known-token', password: 'another long password' })).status, 400)
  assert.equal((await client().post('/auth/login', { email: 'sam@example.com', password: 'another long password' })).status, 200)
})
