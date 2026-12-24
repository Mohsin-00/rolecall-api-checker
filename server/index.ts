import { createServer } from 'node:http'
import { resolve } from 'node:path'
import { createApp, handleErrors, serveWeb } from './app.ts'
import { closeDatabase, run } from './db.ts'
import { startSampleApi } from './demo/sample-api.ts'
import { removeExpiredDemos } from './demo/seed.ts'
import { env } from './env.ts'
import { now } from './http.ts'
import { failInterruptedRuns } from './runner.ts'
import { startScheduler, stopScheduler } from './scheduler.ts'

const app = createApp()
const server = createServer(app)

if (env.production) {
  serveWeb(app, resolve('dist'))
} else {
  const { createServer: createVite } = await import('vite')
  const vite = await createVite({ server: { middlewareMode: true, hmr: { server } } })
  app.use(vite.middlewares)
}
handleErrors(app)

const sampleApi = env.demoEnabled
  ? await startSampleApi().catch((error: Error) => (console.error(`The demo is off, because its sample API could not start: ${error.message}`), null))
  : null

function cleanUp() {
  removeExpiredDemos()
  for (const table of ['sessions', 'password_resets', 'shares']) run(`DELETE FROM ${table} WHERE expires_at < ?`, now())
}

failInterruptedRuns()
cleanUp()
setInterval(cleanUp, 3_600_000).unref()
startScheduler()

server.listen(env.port, () => console.log(`Rolecall is running at ${env.appUrl}`))

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    stopScheduler()
    sampleApi?.close()
    server.close(() => {
      closeDatabase()
      process.exit(0)
    })
    setTimeout(() => process.exit(0), 5000).unref()
  })
}
