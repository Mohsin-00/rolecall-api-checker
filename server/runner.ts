import { readEndpoints, readFields, readLogins, readRules } from './config.ts'
import { decrypt, newId } from './crypto.ts'
import { all, get, run, transaction, type ProjectRow, type RunRow } from './db.ts'
import { createClient } from './engine/client.ts'
import { ensureProof, mayReachPrivate } from './engine/ownership.ts'
import { runScan } from './engine/scan.ts'
import { HttpError, now } from './http.ts'
import { buildFindings } from '../shared/findings.ts'
import type { Finding, Result, RunDetail, RunInfo, TokenResult } from '../shared/types.ts'

const active = new Set<string>()

interface StartOptions {
  label: string
  trigger: 'manual' | 'schedule'
  startedBy: string | null
}

/** Checks everything that can go wrong up front, then scans in the background. */
export async function startRun(project: ProjectRow, options: StartOptions) {
  if (active.has(project.id)) throw new HttpError(409, 'A check is already running for this project.')
  if (readEndpoints(project.id).length === 0) throw new HttpError(400, 'Add your Swagger file first, so there is something to check.')
  active.add(project.id)
  let runId: string
  try {
    await ensureProof(project)
    runId = newId()
    const logins = readLogins(project.id)
    run(
      `INSERT INTO runs (id, project_id, label, trigger, status, base_url, started_at, started_by, logins)
       VALUES (?, ?, ?, ?, 'running', ?, ?, ?, ?)`,
      runId, project.id, options.label, options.trigger, project.base_url, now(), options.startedBy,
      JSON.stringify(logins.map(({ id, name, level }) => ({ id, name, level }))),
    )
  } catch (error) {
    active.delete(project.id)
    throw error
  }
  const finished = execute(project, runId).finally(() => active.delete(project.id))
  return { runId, finished }
}

/** Resolves with the alerts that this run opened. Never rejects: a failure is stored on the run. */
async function execute(project: ProjectRow, runId: string): Promise<Finding[]> {
  const client = createClient(mayReachPrivate(project))
  try {
    let lastSaved = 0
    const output = await runScan({
      baseUrl: project.base_url,
      allowWrites: project.allow_writes === 1,
      signingSecret: project.signing_secret ? decrypt<string>(project.signing_secret) : null,
      endpoints: readEndpoints(project.id),
      logins: readLogins(project.id),
      rules: readRules(project.id),
      fields: readFields(project.id),
      send: client.send,
      onProgress: (done, total) => {
        if (done !== total && Date.now() - lastSaved < 400) return
        lastSaved = Date.now()
        run('UPDATE runs SET done = ?, total = ? WHERE id = ?', done, total, runId)
      },
    })
    return transaction(() => {
      // The project may have been deleted while the scan was running.
      if (!get('SELECT 1 FROM runs WHERE id = ?', runId)) return []
      for (const result of output.results) {
        run(
          `INSERT INTO run_results (run_id, method, path, login_id, login_name, expected, status, verdict, note, ms, leaks)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          runId, result.method, result.path, result.loginId, result.loginName, result.expected, result.status,
          result.verdict, result.note, result.ms, JSON.stringify(result.leaks),
        )
      }
      for (const token of output.tokens) {
        run(
          'INSERT INTO run_tokens (run_id, method, path, login_name, test, status, verdict, note) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
          runId, token.method, token.path, token.loginName, token.test, token.status, token.verdict, token.note,
        )
      }
      run(
        "UPDATE runs SET status = 'done', finished_at = ?, summary = ?, warnings = ? WHERE id = ?",
        now(), JSON.stringify(output.summary), JSON.stringify(output.warnings), runId,
      )
      return updateAlerts(project.id, runId, output.results, output.tokens)
    })
  } catch (error) {
    console.error(`[run ${runId}]`, error)
    run(
      "UPDATE runs SET status = 'failed', finished_at = ?, error = ? WHERE id = ?",
      now(), 'The check stopped because of an unexpected error. Try it again.', runId,
    )
    return []
  } finally {
    client.close()
  }
}

interface AlertRow {
  id: string
  fingerprint: string
  state: 'open' | 'accepted' | 'resolved'
}

function updateAlerts(projectId: string, runId: string, results: Result[], tokens: TokenResult[]) {
  const findings = buildFindings(results, tokens)
  const known = new Map(
    all<AlertRow>('SELECT id, fingerprint, state FROM alerts WHERE project_id = ?', projectId).map((alert) => [alert.fingerprint, alert]),
  )
  const opened: Finding[] = []
  for (const finding of findings) {
    const alert = known.get(finding.fingerprint)
    known.delete(finding.fingerprint)
    if (!alert) {
      run(
        `INSERT INTO alerts (id, project_id, fingerprint, kind, title, detail, state, first_run_id, last_run_id, opened_at)
         VALUES (?, ?, ?, ?, ?, ?, 'open', ?, ?, ?)`,
        newId(), projectId, finding.fingerprint, finding.kind, finding.title, finding.detail, runId, runId, now(),
      )
      opened.push(finding)
    } else if (alert.state === 'resolved') {
      run(
        `UPDATE alerts SET state = 'open', detail = ?, first_run_id = ?, last_run_id = ?, opened_at = ?, closed_at = NULL, closed_by = NULL WHERE id = ?`,
        finding.detail, runId, runId, now(), alert.id,
      )
      opened.push(finding)
    } else {
      run('UPDATE alerts SET last_run_id = ?, detail = ? WHERE id = ?', runId, finding.detail, alert.id)
    }
  }

  // What is left was not found this time. Only close it when the endpoint really answered.
  const answered = new Set(results.filter((r) => r.status !== null && r.verdict !== 'error').map((r) => `${r.method} ${r.path}`))
  for (const alert of known.values()) {
    if (alert.state === 'resolved' || !answered.has(alert.fingerprint.split('|')[1])) continue
    run("UPDATE alerts SET state = 'resolved', closed_at = ?, closed_by = NULL WHERE id = ?", now(), alert.id)
  }
  return opened
}

export function toRunInfo(row: RunRow): RunInfo {
  return {
    id: row.id, projectId: row.project_id, label: row.label, trigger: row.trigger, status: row.status,
    startedAt: row.started_at, finishedAt: row.finished_at, startedBy: row.started_by, baseUrl: row.base_url,
    total: row.total, done: row.done, error: row.error,
    warnings: JSON.parse(row.warnings), summary: row.summary ? JSON.parse(row.summary) : null,
  }
}

export function readRun(runId: string, projectId?: string): RunDetail {
  const row = get<RunRow & { project_name: string }>(
    'SELECT r.*, p.name AS project_name FROM runs r JOIN projects p ON p.id = r.project_id WHERE r.id = ? AND (? IS NULL OR r.project_id = ?)',
    runId, projectId ?? null, projectId ?? null,
  )
  if (!row) throw new HttpError(404, 'This check does not exist, or it was deleted.')
  return {
    ...toRunInfo(row),
    projectName: row.project_name,
    logins: JSON.parse(row.logins),
    results: all<Omit<Result, 'leaks'> & { leaks: string }>(
      `SELECT method, path, login_id AS loginId, login_name AS loginName, expected, status, verdict, note, ms, leaks
       FROM run_results WHERE run_id = ? ORDER BY rowid`, runId,
    ).map((result) => ({ ...result, leaks: JSON.parse(result.leaks) })),
    tokens: all<TokenResult>(
      'SELECT method, path, login_name AS loginName, test, status, verdict, note FROM run_tokens WHERE run_id = ? ORDER BY rowid', runId,
    ).map((token) => ({ ...token })),
  }
}

/** The finished run right before this one, which is what "since the last release" means. */
export function previousRun(run: Pick<RunInfo, 'projectId' | 'startedAt' | 'id'>) {
  return get<{ id: string }>(
    `SELECT id FROM runs WHERE project_id = ? AND status = 'done' AND started_at < ? AND id <> ? ORDER BY started_at DESC LIMIT 1`,
    run.projectId, run.startedAt, run.id,
  )?.id ?? null
}

export function failInterruptedRuns() {
  run("UPDATE runs SET status = 'failed', finished_at = ?, error = 'The app was restarted during this check.' WHERE status = 'running'", now())
}
