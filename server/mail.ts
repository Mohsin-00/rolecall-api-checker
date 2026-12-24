import nodemailer from 'nodemailer'
import { run } from './db.ts'
import { env } from './env.ts'
import { now } from './http.ts'

const transport = env.smtpUrl ? nodemailer.createTransport(env.smtpUrl) : null

interface Mail {
  to: string
  subject: string
  text: string
  workspaceId?: string
  projectId?: string
  /** Demo workspaces never reach a real inbox. */
  hold?: boolean
  /** Reset and invite links must not be readable in the mail log. */
  sensitive?: boolean
}

export const mailConfigured = transport !== null

export async function sendMail({ to, subject, text, workspaceId, projectId, hold, sensitive }: Mail) {
  let status = 'sent'
  let error: string | null = null
  if (hold) {
    status = 'held'
    error = 'Demo workspaces do not send real email.'
  } else if (!transport) {
    status = 'held'
    error = 'No mail server is set up on this installation.'
    if (sensitive && !env.production) console.log(`\n[mail] ${subject}\n${text}\n`)
  } else {
    try {
      await transport.sendMail({ from: env.mailFrom, to, subject, text })
    } catch (cause) {
      status = 'failed'
      error = cause instanceof Error ? cause.message : 'The mail server refused the message.'
    }
  }
  run(
    `INSERT INTO mail_log (workspace_id, project_id, recipient, subject, body, status, error, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    workspaceId ?? null,
    projectId ?? null,
    to,
    subject,
    sensitive ? 'Not kept, because it contained a private link.' : text,
    status,
    error,
    now(),
  )
  return { status, error }
}
