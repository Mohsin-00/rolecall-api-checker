import dns from 'node:dns'
import http from 'node:http'
import https from 'node:https'
import net from 'node:net'

const internal = new net.BlockList()
for (const [address, bits] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
  ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24],
  ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
] as const) internal.addSubnet(address, bits, 'ipv4')
for (const [address, bits] of [
  ['::', 128], ['::1', 128], ['64:ff9b::', 96], ['2001:db8::', 32], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8],
] as const) internal.addSubnet(address, bits, 'ipv6')

export function isInternalAddress(address: string) {
  return internal.check(address, net.isIPv6(address) ? 'ipv6' : 'ipv4')
}

export interface Outgoing {
  method: string
  url: string
  headers?: Record<string, string>
  body?: string
}

export interface Answer {
  status: number | null
  headers: http.IncomingHttpHeaders
  body: string
  ms: number
  error: string | null
}

export type Send = (request: Outgoing) => Promise<Answer>

const TIMEOUT_MS = 10_000
const MAX_BODY = 1024 * 1024
const BLOCKED = 'This address points to a private network, which this installation does not scan.'

/**
 * HTTP client for calling the API under test. It never follows redirects, so a test login is only
 * ever sent to the address the owner proved. Host names are checked as the socket connects, which
 * leaves no gap for a name that resolves to one address when checked and another when used.
 */
export function createClient(allowPrivate: boolean): { send: Send; close: () => void } {
  const options = { keepAlive: true, maxSockets: 8 }
  const agents = { 'http:': new http.Agent(options), 'https:': new https.Agent(options) }

  const lookup: net.LookupFunction = (hostname, lookupOptions, callback) => {
    dns.lookup(hostname, { ...lookupOptions, all: true }, (error, addresses) => {
      if (error) return callback(error, '', 0)
      if (!allowPrivate && addresses.some((entry) => isInternalAddress(entry.address))) {
        return callback(new Error(BLOCKED), '', 0)
      }
      if (lookupOptions.all) return callback(null, addresses)
      callback(null, addresses[0].address, addresses[0].family)
    })
  }

  const send: Send = (request) =>
    new Promise((resolve) => {
      const started = performance.now()
      let settled = false
      const finish = (answer: Partial<Answer>) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        resolve({
          status: null, headers: {}, body: '', error: null, ...answer,
          ms: Math.round(performance.now() - started),
        })
      }

      const url = URL.parse(request.url)
      if (!url || (url.protocol !== 'http:' && url.protocol !== 'https:')) {
        return resolve({ status: null, headers: {}, body: '', ms: 0, error: 'This is not a valid web address.' })
      }
      const host = url.hostname.replace(/^\[|\]$/g, '')
      if (!allowPrivate && net.isIP(host) && isInternalAddress(host)) {
        return resolve({ status: null, headers: {}, body: '', ms: 0, error: BLOCKED })
      }

      const headers: Record<string, string> = {
        accept: 'application/json, */*;q=0.5',
        'user-agent': 'Rolecall permission check',
        ...request.headers,
      }
      if (request.body !== undefined) headers['content-length'] = String(Buffer.byteLength(request.body))

      const secure = url.protocol === 'https:'
      const outgoing = (secure ? https : http).request(
        url,
        { method: request.method, headers, lookup, agent: agents[url.protocol] },
        (response) => {
          const chunks: Buffer[] = []
          let size = 0
          const done = () =>
            finish({ status: response.statusCode ?? null, headers: response.headers, body: Buffer.concat(chunks).toString('utf8') })
          response.on('data', (chunk: Buffer) => {
            size += chunk.length
            if (size > MAX_BODY) {
              done()
              return response.destroy()
            }
            chunks.push(chunk)
          })
          response.on('end', done)
          response.on('error', (error) => finish({ error: error.message }))
        },
      )
      const timer = setTimeout(() => {
        finish({ error: `No answer within ${TIMEOUT_MS / 1000} seconds.` })
        outgoing.destroy()
      }, TIMEOUT_MS)
      outgoing.on('error', (error) => finish({ error: describe(error) }))
      outgoing.end(request.body)
    })

  return {
    send,
    close: () => {
      agents['http:'].destroy()
      agents['https:'].destroy()
    },
  }
}

function describe(error: Error & { code?: string }) {
  if (error.code === 'ECONNREFUSED') return 'The server refused the connection.'
  if (error.code === 'ENOTFOUND') return 'This host name does not exist.'
  if (error.code === 'ECONNRESET') return 'The server closed the connection.'
  if (error.code?.startsWith('CERT') || error.code?.includes('SELF_SIGNED')) return 'The HTTPS certificate is not valid.'
  return error.message || 'The request failed.'
}
