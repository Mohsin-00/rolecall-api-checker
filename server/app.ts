import { existsSync } from 'node:fs'
import { join } from 'node:path'
import express, { type NextFunction, type Request, type Response } from 'express'
import { env } from './env.ts'
import { HttpError, requireUser, sameOrigin } from './http.ts'
import { auth } from './routes/auth.ts'
import { projects } from './routes/projects.ts'
import { runs, shared } from './routes/runs.ts'
import { workspace } from './routes/workspace.ts'

const CSP = [
  "default-src 'self'", "img-src 'self' data:", "font-src 'self' data:", "style-src 'self' 'unsafe-inline'",
  "object-src 'none'", "base-uri 'none'", "form-action 'self'", "frame-ancestors 'none'",
].join('; ')

export function createApp() {
  const app = express()
  app.disable('x-powered-by')
  app.set('trust proxy', env.trustProxy)

  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('X-Frame-Options', 'DENY')
    // Share, invite and reset links carry their token in the address.
    res.setHeader('Referrer-Policy', 'no-referrer')
    if (env.production) res.setHeader('Content-Security-Policy', CSP)
    if (env.appUrl.startsWith('https://')) res.setHeader('Strict-Transport-Security', 'max-age=31536000')
    next()
  })

  const api = express.Router()
  api.use((_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store')
    next()
  })
  api.use(sameOrigin)
  api.use(express.json({ limit: '2mb' }))
  api.get('/health', (_req, res) => {
    res.json({ ok: true })
  })
  api.use(auth)
  api.use(shared)
  api.use(requireUser)
  api.use(workspace)
  api.use(projects)
  api.use(runs)
  api.use((_req, _res) => {
    throw new HttpError(404, 'There is nothing at this address.')
  })
  app.use('/api', api)

  return app
}

/** Serves the built web app. Unknown addresses get index.html, because routing happens in the browser. */
export function serveWeb(app: express.Express, folder: string) {
  if (!existsSync(join(folder, 'index.html'))) throw new Error('The web app is not built yet. Run "npm run build" first.')
  app.use('/assets', express.static(join(folder, 'assets'), { immutable: true, maxAge: '1y' }))
  app.use(express.static(folder, { index: false }))
  app.get('/{*path}', (_req, res) => {
    res.sendFile(join(folder, 'index.html'))
  })
}

export function handleErrors(app: express.Express) {
  app.use((error: Error & { status?: number; type?: string }, _req: Request, res: Response, next: NextFunction) => {
    if (res.headersSent) return next(error)
    if (error instanceof HttpError) return void res.status(error.status).json({ error: error.message })
    if (error.type === 'entity.too.large') return void res.status(413).json({ error: 'This file is too large. The limit is 5 MB.' })
    if (error.type === 'entity.parse.failed') return void res.status(400).json({ error: 'The request was not valid JSON.' })
    console.error(error)
    res.status(500).json({ error: 'Something went wrong on our side. Try again.' })
  })
}
