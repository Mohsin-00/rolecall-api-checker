import { Resolver } from 'node:dns/promises'
import net from 'node:net'
import { get, run, type ProjectRow } from '../db.ts'
import { env } from '../env.ts'
import { HttpError, now } from '../http.ts'
import { createClient } from './client.ts'

export const PROOF_PATH = '/.well-known/rolecall.txt'
export const PROOF_DAYS = 30
export const dnsName = (host: string) => `_rolecall.${host}`

export function proofState(project: Pick<ProjectRow, 'verified_at'>) {
  if (!project.verified_at) return 'missing' as const
  return Date.now() - Date.parse(project.verified_at) < PROOF_DAYS * 86_400_000 ? ('valid' as const) : ('stale' as const)
}

/** Demo projects may reach the bundled sample API on this machine, and nothing else that is private. */
export function mayReachPrivate(project: Pick<ProjectRow, 'workspace_id' | 'base_url'>) {
  if (env.allowPrivateTargets) return true
  const demo = get<{ is_demo: number }>('SELECT is_demo FROM workspaces WHERE id = ?', project.workspace_id)?.is_demo === 1
  return demo && env.sampleApiPort !== null && URL.parse(project.base_url)?.host === `127.0.0.1:${env.sampleApiPort}`
}

export async function checkProof(project: ProjectRow): Promise<{ method: 'file' | 'dns' } | { error: string }> {
  const url = new URL(project.base_url)
  const client = createClient(mayReachPrivate(project))
  let fileError: string
  try {
    const answer = await client.send({ method: 'GET', url: `${url.origin}${PROOF_PATH}`, headers: { accept: 'text/plain' } })
    if (answer.status === 200 && answer.body.split(/\s+/).includes(project.verify_token)) return { method: 'file' }
    fileError =
      answer.status === null
        ? `${url.host} could not be reached. ${answer.error}`
        : answer.status === 200
          ? `${PROOF_PATH} was found, but it does not contain this project's code.`
          : `${url.origin}${PROOF_PATH} answered ${answer.status}.`
  } finally {
    client.close()
  }

  if (!net.isIP(url.hostname) && url.hostname !== 'localhost') {
    const resolver = new Resolver({ timeout: 3000, tries: 1 })
    const records = await resolver.resolveTxt(dnsName(url.hostname)).catch(() => [])
    if (records.some((parts) => parts.join('').trim() === project.verify_token)) return { method: 'dns' }
    return { error: `${fileError} There is no matching TXT record at ${dnsName(url.hostname)} either.` }
  }
  return { error: fileError }
}

/** Called before every scan. A proof that is older than 30 days has to pass again. */
export async function ensureProof(project: ProjectRow) {
  const state = proofState(project)
  if (state === 'valid') return
  if (state === 'missing') {
    throw new HttpError(400, 'Prove that this API is yours first. Nothing is scanned before that.')
  }
  const proof = await checkProof(project)
  if ('error' in proof) {
    run('UPDATE projects SET verified_at = NULL, verified_by = NULL WHERE id = ?', project.id)
    throw new HttpError(400, `The proof of ownership ran out and could not be renewed. ${proof.error}`)
  }
  run('UPDATE projects SET verified_at = ?, verified_by = ? WHERE id = ?', now(), proof.method, project.id)
}
