import type { AddressInfo } from 'node:net'
import { after } from 'node:test'

/** Starts the real app on a free port, with its own database in memory and its own sample API. */
export async function startApp(options: { allowPrivate: boolean }) {
  Object.assign(process.env, {
    DB_FILE: ':memory:', ALLOW_PRIVATE_TARGETS: String(options.allowPrivate),
    APP_URL: 'http://rolecall.test', SMTP_URL: '', DEMO_ENABLED: 'true',
  })
  const { createApp, handleErrors } = await import('../server/app.ts')
  const { startSampleApi } = await import('../server/demo/sample-api.ts')
  const { stopScheduler } = await import('../server/scheduler.ts')
  const app = createApp()
  handleErrors(app)
  const server = app.listen(0, '127.0.0.1')
  const sample = await startSampleApi()
  if (!server.listening) await new Promise((resolve) => server.once('listening', resolve))
  after(() => {
    stopScheduler()
    server.closeAllConnections()
    sample.closeAllConnections()
    server.close()
    sample.close()
  })
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  return { origin, sampleUrl: `http://127.0.0.1:${(sample.address() as AddressInfo).port}`, client: () => new Client(origin) }
}

interface Reply {
  status: number
  body: any
  headers: Headers
}

/** Keeps one browser session. */
export class Client {
  cookie = ''
  origin: string
  constructor(origin: string) {
    this.origin = origin
  }

  async send(method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<Reply> {
    const file = Buffer.isBuffer(body)
    const response = await fetch(`${this.origin}/api${path}`, {
      method,
      headers: { cookie: this.cookie, ...(body === undefined ? {} : { 'content-type': file ? 'application/octet-stream' : 'application/json' }), ...headers },
      body: body === undefined ? undefined : file ? new Uint8Array(body) : JSON.stringify(body),
    })
    const cookie = response.headers.getSetCookie()[0]?.split(';')[0]
    if (cookie) this.cookie = cookie
    const type = response.headers.get('content-type') ?? ''
    return {
      status: response.status, headers: response.headers,
      body: type.includes('json') ? await response.json() : Buffer.from(await response.arrayBuffer()),
    }
  }

  get = (path: string) => this.send('GET', path)
  post = (path: string, body: unknown = {}) => this.send('POST', path, body)
  upload = (path: string, name: string, content: Buffer | string) =>
    this.send('POST', path, Buffer.from(content), { 'x-file-name': encodeURIComponent(name) })

  async signUp(name: string) {
    const reply = await this.post('/auth/signup', { name, email: `${name.toLowerCase()}@example.com`, password: 'a long enough password', workspace: `${name} Ltd` })
    if (reply.status !== 201) throw new Error(JSON.stringify(reply.body))
    return this
  }

  async finishRun(projectId: string, runId: string) {
    for (let attempt = 0; attempt < 200; attempt++) {
      const { body } = await this.get(`/projects/${projectId}/runs/${runId}`)
      if (body.run.status !== 'running') return body
      await new Promise((resolve) => setTimeout(resolve, 25))
    }
    throw new Error('The run did not finish.')
  }
}
