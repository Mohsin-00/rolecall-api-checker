import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

if (!process.argv.includes('--production') && !process.env.DB_FILE && existsSync('.env')) {
  process.loadEnvFile('.env')
}

const production = process.argv.includes('--production') || process.env.NODE_ENV === 'production'
const dataDir = resolve(process.env.DATA_DIR || './data')
const port = Number(process.env.PORT || 4000)

function flag(name: string, fallback: boolean) {
  const value = process.env[name]
  return value ? value === 'true' || value === '1' : fallback
}

function appSecret() {
  if (process.env.APP_SECRET) {
    if (process.env.APP_SECRET.length < 32) throw new Error('APP_SECRET must be at least 32 characters long.')
    return process.env.APP_SECRET
  }
  if (process.env.DB_FILE === ':memory:') return randomBytes(32).toString('hex')
  // Without a configured secret, keep a generated one next to the database.
  mkdirSync(dataDir, { recursive: true })
  const file = join(dataDir, 'app.key')
  if (!existsSync(file)) writeFileSync(file, randomBytes(32).toString('hex'), { mode: 0o600 })
  return readFileSync(file, 'utf8').trim()
}

export const env = {
  production,
  port,
  dataDir,
  dbFile: process.env.DB_FILE || join(dataDir, 'rolecall.db'),
  appUrl: (process.env.APP_URL || `http://localhost:${port}`).replace(/\/+$/, ''),
  secret: appSecret(),
  smtpUrl: process.env.SMTP_URL || '',
  mailFrom: process.env.MAIL_FROM || 'Rolecall <no-reply@localhost>',
  allowPrivateTargets: flag('ALLOW_PRIVATE_TARGETS', !production),
  demoEnabled: flag('DEMO_ENABLED', true),
  /** Set once the bundled sample API is listening. The demo stays closed until then. */
  sampleApiPort: null as number | null,
  trustProxy: Number(process.env.TRUST_PROXY || 0),
}
