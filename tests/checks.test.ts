import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import ExcelJS from 'exceljs'
import { startApp } from './helper.ts'

// Private targets are off, as on a public server. The demo may still reach its own sample API.
const { client, sampleUrl } = await startApp({ allowPrivate: false })
const demo = client()
await demo.post('/demo', { role: 'owner' })
const [project] = (await demo.get('/projects')).body.projects
const base = `/projects/${project.id}`
const [newer, older] = (await demo.get(`${base}/runs`)).body.runs

test('the demo finds every fault that was built into release 2.4', async () => {
  const { run, findings } = (await demo.get(`${base}/runs/${newer.id}`)).body
  assert.equal(run.label, 'Release 2.4')
  assert.deepEqual(run.warnings, [])
  assert.deepEqual(
    findings.map((finding: any) => `${finding.kind} ${finding.path} ${finding.logins.join('+')}`).sort(),
    [
      'blocked /reports/revenue Staff',
      'exposed /admin/audit-log Staff',
      'exposed /admin/export Staff+Customer+No login',
      'exposed /invoices Customer',
      'leak /staff Staff',
      'leak /tools/{toolId} Customer+No login',
      'token /admin/audit-log Admin',
      'token /invoices/{invoiceId} Admin',
    ],
  )
  const tests = (path: string) => run.tokens.filter((token: any) => token.path === path && token.verdict === 'accepted' && token.test !== 'missing').map((token: any) => token.test)
  assert.deepEqual(tests('/admin/audit-log'), ['expired'])
  assert.deepEqual(tests('/invoices/{invoiceId}'), ['edited', 'signature', 'unsigned', 'expired'])
  assert.deepEqual(tests('/customers'), [])
  assert.equal(run.tokens.some((token: any) => token.path === '/admin/export'), false, 'open to everyone, so its tokens are not tested')
  assert.equal(JSON.stringify(run).includes('31200'), false, 'the value of a private field is never stored')
})

test('comparing two releases separates new problems, old ones and fixes', async () => {
  const { body } = await demo.get(`${base}/compare?from=${older.id}&to=${newer.id}`)
  const row = (path: string, method = 'GET') => body.rows.find((entry: any) => entry.path === path && entry.method === method)
  const change = (path: string, login: string) => row(path).cells.find((cell: any) => cell.loginName === login).change
  assert.equal(change('/invoices', 'Customer'), 'exposed')
  assert.equal(change('/admin/export', 'No login'), 'exposed')
  assert.equal(change('/customers/{customerId}', 'Customer'), 'fixed')
  assert.equal(change('/reports/revenue', 'Staff'), 'blocked')
  assert.equal(change('/bookings', 'Staff'), 'none')
  assert.deepEqual(row('/tools/{toolId}').newLeaks.map((leak: any) => leak.loginName), ['Customer', 'No login'])
  assert.deepEqual(row('/staff').newLeaks, [], 'salary was already shown in 2.3')
  assert.equal(row('/staff').changed, false)
  assert.deepEqual(row('/invoices/{invoiceId}').newTokenFailures, ['edited', 'signature', 'unsigned', 'expired'])
  assert.equal(body.totals.exposed, 5)
  assert.equal(body.totals.blocked, 1)

  const back = (await demo.get(`${base}/compare?from=${newer.id}&to=${older.id}`)).body
  assert.equal(back.totals.exposed, 1)
  assert.equal(back.rows.find((entry: any) => entry.path === '/reports/revenue').cells.find((cell: any) => cell.loginName === 'Staff').change, 'fixed', 'a login that gets in again')
  assert.equal(back.rows.find((entry: any) => entry.path === '/invoices').cells.find((cell: any) => cell.loginName === 'Customer').change, 'fixed')
})

test('a fixed release closes its alerts, and accepted alerts stay quiet', async () => {
  const before = (await demo.get(`${base}/alerts`)).body.alerts
  const salary = before.find((alert: any) => alert.endpoint === 'GET /staff')
  assert.equal((await demo.send('PATCH', `${base}/alerts/${salary.id}`, { state: 'accepted' })).status, 200)
  await demo.send('PATCH', base, { baseUrl: `${sampleUrl}/2.5` })
  assert.equal((await demo.get(base)).body.proof.state, 'valid', 'the same host keeps its proof')
  const { body } = await demo.post(`${base}/runs`, { label: 'Release 2.5' })
  const { findings } = await demo.finishRun(project.id, body.id)
  assert.deepEqual(findings.map((finding: any) => finding.path), ['/staff'])
  const after = (await demo.get(`${base}/alerts`)).body.alerts
  assert.deepEqual(after.filter((alert: any) => alert.state !== 'resolved').map((alert: any) => [alert.endpoint, alert.state]), [['GET /staff', 'accepted']])
})

test('scheduled checks report only what is new', async () => {
  const { runScheduled } = await import('../server/scheduler.ts')
  const people = (await demo.get(`${base}/schedule`)).body.people
  const plan = { enabled: true, frequency: 'weekdays', time: '06:30', weekday: 1, timezone: 'Asia/Karachi', recipients: [people[0].id], notify: 'new' }
  assert.equal((await demo.send('PUT', `${base}/schedule`, { ...plan, timezone: 'Mars/Base' })).status, 400)
  assert.equal((await demo.send('PUT', `${base}/schedule`, { ...plan, recipients: [people[0].id, 'someone-else'] })).status, 200)
  const { schedule, nextRunAt } = (await demo.get(`${base}/schedule`)).body
  assert.deepEqual(schedule.recipients, [people[0].id], 'mail only goes to people in the workspace')
  assert.equal(new Date(nextRunAt).toISOString().slice(11, 16), '01:30', '06:30 in Karachi')

  await runScheduled(project.id)
  assert.equal((await demo.get(`${base}/schedule`)).body.mail.length, 0, 'nothing new, so no email')
  await demo.send('PATCH', base, { baseUrl: `${sampleUrl}/2.4` })
  await runScheduled(project.id)
  const [mail] = (await demo.get(`${base}/schedule`)).body.mail
  assert.equal(mail.status, 'held', 'demo workspaces never send real email')
  assert.match(mail.subject, /^Hire desk API: \d+ new problems$/)
  assert.match(mail.body, /GET \/admin\/export/)
  assert.doesNotMatch(mail.body, /GET \/staff\n/)
})

test('reports open as PDF and Excel', async () => {
  const pdf = await demo.get(`${base}/runs/${newer.id}/report.pdf`)
  assert.equal(pdf.status, 200)
  assert.equal(pdf.body.subarray(0, 5).toString(), '%PDF-')
  const book = new ExcelJS.Workbook()
  await book.xlsx.load((await demo.get(`${base}/runs/${newer.id}/report.xlsx`)).body)
  assert.deepEqual(book.worksheets.map((sheet) => sheet.name), ['Summary', 'Problems', 'All answers', 'Token tests'])
  assert.equal(book.getWorksheet('Problems')!.rowCount, 9)
  assert.equal((await demo.get(`${base}/rules.pdf`)).body.subarray(0, 5).toString(), '%PDF-')
  assert.equal((await demo.get('/history.xlsx')).status, 200)
})

test('rules come back from Excel, with a preview before anything changes', async () => {
  const exported = (await demo.get(`${base}/rules.xlsx`)).body
  const same = await demo.upload(`${base}/rules/import`, 'rules.xlsx', exported)
  assert.deepEqual(same.body.changes, [])
  assert.deepEqual(same.body.problems, [])

  const csv = 'Method,Path,Admin,Customer,Ghost\nGET,/invoices,allow,yes,deny\nGET,/new/{id},allow,no,\nFETCH,/x,allow,,\nGET,/staff,maybe,,'
  const preview = (await demo.upload(`${base}/rules/import`, 'rules.csv', csv)).body
  assert.deepEqual(preview.newEndpoints, ['GET /new/{id}'])
  assert.deepEqual(preview.unknownColumns, ['Ghost'])
  assert.equal(preview.problems.length, 2)
  assert.equal(preview.changes.length, 3)
  const count = async () => (await demo.get(`${base}/access`)).body.endpoints.length
  const before = await count()
  await demo.upload(`${base}/rules/import?apply=1`, 'rules.csv', csv)
  assert.equal(await count(), before + 1)
  const [entry] = (await demo.get('/history')).body.entries
  assert.equal(entry.action, 'Imported 3 rules from rules.csv')
  assert.equal(entry.person, 'Farah Siddiqui')
  assert.deepEqual(entry.changes[1], { field: 'GET /invoices, Customer', from: 'deny', to: 'allow' })
  assert.equal((await demo.upload(`${base}/rules/import`, 'rules.xlsx', 'not a workbook')).status, 400)
})

test('a share link shows one report without an account, until it is turned off', async () => {
  const { body } = await demo.post(`${base}/runs/${newer.id}/shares`, { days: 7 })
  const token = body.link.split('/share/')[1]
  const visitor = client()
  const report = await visitor.get(`/share/${token}`)
  assert.equal(report.status, 200)
  assert.equal(report.body.run.id, newer.id)
  assert.equal((await visitor.get(`/share/${token}/report.pdf`)).status, 200)
  assert.equal((await visitor.get(`${base}/runs/${newer.id}`)).status, 401)
  const [share] = (await demo.get(`${base}/runs/${newer.id}/shares`)).body.shares
  await demo.send('DELETE', `${base}/runs/${newer.id}/shares/${share.id}`)
  assert.equal((await visitor.get(`/share/${token}`)).status, 404)
})

test('nothing is scanned before ownership is proved, and private networks stay out of reach', async () => {
  const user = await client().signUp('Rita')
  const { body } = await user.post('/projects', { name: 'Mine', baseUrl: `${sampleUrl}/2.4` })
  const path = `/projects/${body.id}`
  const upload = await user.upload(`${path}/spec`, 'openapi.yaml', readFileSync('samples/tidewater-openapi.yaml'))
  assert.equal(upload.body.total, 20)
  assert.match((await user.post(`${path}/runs`)).body.error, /Prove that this API is yours/)
  assert.match((await user.post(`${path}/verify`)).body.error, /private network/)
  assert.equal((await user.get(`${path}/runs`)).body.runs.length, 0)
})

test('saved logins are never sent back', async () => {
  const { body } = await demo.get(`${base}/access`)
  assert.equal(JSON.stringify(body).includes('demo-admin-login'), false)
  assert.equal(body.logins.length, 4)
  const { run: stored } = (await demo.get(`${base}/runs/${newer.id}`)).body
  assert.equal(JSON.stringify(stored).includes('eyJ'), false, 'no token is kept in a result')
})

test('every visitor gets a separate demo, and can look at it as each role', async () => {
  const other = client()
  await other.post('/demo', { role: 'viewer' })
  assert.equal((await other.get(base)).status, 404)
  const [own] = (await other.get('/projects')).body.projects
  assert.equal((await other.post(`/projects/${own.id}/runs`)).status, 403)
  await other.post('/demo', { role: 'staff' })
  assert.equal((await other.get('/projects')).body.projects[0].id, own.id, 'the same workspace, seen by someone else')
  assert.equal((await other.get('/session')).body.user.role, 'staff')
})
