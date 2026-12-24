import assert from 'node:assert/strict'
import dgram from 'node:dgram'
import { Resolver } from 'node:dns/promises'
import net, { type AddressInfo } from 'node:net'
import { after, test } from 'node:test'

/** A mail server that accepts everything except mail to refused@. */
const received: string[] = []
const mailServer = net.createServer((socket) => {
  let message: string | null = null
  socket.write('220 test\r\n')
  socket.on('error', () => {})
  socket.on('data', (chunk) => {
    const text = chunk.toString()
    if (message !== null) {
      message += text
      if (!message.endsWith('\r\n.\r\n')) return
      received.push(message)
      message = null
      return socket.write('250 queued\r\n')
    }
    for (const line of text.split('\r\n').filter(Boolean)) {
      if (/^DATA/i.test(line)) {
        message = ''
        socket.write('354 go on\r\n')
      } else if (/^RCPT TO:<refused@/i.test(line)) socket.write('550 no such person\r\n')
      else if (/^QUIT/i.test(line)) socket.end('221 bye\r\n')
      else socket.write('250 ok\r\n')
    }
  })
}).listen(0, '127.0.0.1')
await new Promise((resolve) => mailServer.once('listening', resolve))

/** A name server that answers every question with one TXT record. */
let record = { name: '', value: '' }
const nameServer = dgram.createSocket('udp4')
nameServer.on('message', (question, from) => {
  const labels: string[] = []
  let at = 12
  while (question[at]) {
    labels.push(question.toString('latin1', at + 1, at + 1 + question[at]))
    at += question[at] + 1
  }
  const known = labels.join('.') === record.name
  const value = Buffer.from(record.value)
  const header = Buffer.from([question[0], question[1], 0x81, known ? 0x80 : 0x83, 0, 1, 0, known ? 1 : 0, 0, 0, 0, 0])
  const answer = Buffer.from([0xc0, 12, 0, 16, 0, 1, 0, 0, 0, 5, 0, value.length + 1, value.length])
  nameServer.send(Buffer.concat([header, question.subarray(12, at + 5), ...(known ? [answer, value] : [])]), from.port, from.address)
})
await new Promise<void>((resolve) => nameServer.bind(0, '127.0.0.1', resolve))
const { resolveTxt } = Resolver.prototype
Resolver.prototype.resolveTxt = function (name) {
  this.setServers([`127.0.0.1:${nameServer.address().port}`])
  return resolveTxt.call(this, name)
}
after(() => (mailServer.close(), nameServer.close()))

process.env.DB_FILE = ':memory:'
process.env.SMTP_URL = `smtp://127.0.0.1:${(mailServer.address() as AddressInfo).port}?ignoreTLS=true`
const { sendMail } = await import('../server/mail.ts')
const { checkProof } = await import('../server/engine/ownership.ts')

test('mail is handed to the mail server, and a refusal is recorded', async () => {
  const mail = { subject: '2 new problems in Orders API', text: 'GET /admin/export is open without a login.' }
  assert.deepEqual(await sendMail({ to: 'nora@example.com', ...mail }), { status: 'sent', error: null })
  assert.match(received[0], /Subject: 2 new problems in Orders API/)
  assert.match(received[0], /GET \/admin\/export is open/)

  const refused = await sendMail({ to: 'refused@example.com', ...mail })
  assert.equal(refused.status, 'failed')
  assert.match(refused.error!, /550 no such person/)

  await sendMail({ to: 'demo@example.com', hold: true, ...mail })
  assert.equal(received.length, 1, 'the demo never sends real mail')
})

test('a TXT record proves ownership, and the wrong code does not', async () => {
  const project = { workspace_id: 'none', base_url: 'http://api.rolecall.invalid', verify_token: 'rolecall-right' } as Parameters<typeof checkProof>[0]
  record = { name: '_rolecall.api.rolecall.invalid', value: 'rolecall-wrong' }
  assert.match(((await checkProof(project)) as { error: string }).error, /no matching TXT record at _rolecall\.api\.rolecall\.invalid/)
  record.value = 'rolecall-right'
  assert.deepEqual(await checkProof(project), { method: 'dns' })
})
