import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { DatabaseSync, type SQLInputValue, type StatementSync } from 'node:sqlite'
import { env } from './env.ts'

if (env.dbFile !== ':memory:') mkdirSync(dirname(env.dbFile), { recursive: true })

const db = new DatabaseSync(env.dbFile)
db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;')

db.exec(`
CREATE TABLE IF NOT EXISTS workspaces (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  is_demo INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  expires_at TEXT
) STRICT;

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  role TEXT NOT NULL CHECK (role IN ('owner', 'staff', 'viewer')),
  password_hash TEXT NOT NULL,
  created_at TEXT NOT NULL,
  last_seen_at TEXT
) STRICT;
CREATE INDEX IF NOT EXISTS users_workspace ON users(workspace_id);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at TEXT NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS password_resets (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at TEXT NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS invites (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  email TEXT,
  role TEXT NOT NULL CHECK (role IN ('owner', 'staff', 'viewer')),
  token_hash TEXT NOT NULL UNIQUE,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  accepted_at TEXT
) STRICT;

CREATE TABLE IF NOT EXISTS projects (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  base_url TEXT NOT NULL,
  spec_title TEXT,
  spec_version TEXT,
  spec_uploaded_at TEXT,
  spec_fields TEXT NOT NULL DEFAULT '[]',
  verify_token TEXT NOT NULL,
  verified_at TEXT,
  verified_by TEXT,
  allow_writes INTEGER NOT NULL DEFAULT 0,
  signing_secret TEXT,
  created_at TEXT NOT NULL
) STRICT;
CREATE INDEX IF NOT EXISTS projects_workspace ON projects(workspace_id);

CREATE TABLE IF NOT EXISTS endpoints (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  method TEXT NOT NULL,
  path TEXT NOT NULL,
  summary TEXT,
  tag TEXT,
  secured INTEGER,
  scopes TEXT NOT NULL DEFAULT '[]',
  params TEXT NOT NULL DEFAULT '{}',
  query TEXT NOT NULL DEFAULT '{}',
  body TEXT,
  present INTEGER NOT NULL DEFAULT 1,
  position INTEGER NOT NULL DEFAULT 0,
  UNIQUE (project_id, method, path)
) STRICT;

CREATE TABLE IF NOT EXISTS logins (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  level TEXT NOT NULL CHECK (level IN ('anonymous', 'user', 'staff', 'admin')),
  auth_type TEXT NOT NULL,
  secret TEXT,
  position INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL,
  UNIQUE (project_id, name)
) STRICT;

CREATE TABLE IF NOT EXISTS rules (
  endpoint_id TEXT NOT NULL REFERENCES endpoints(id) ON DELETE CASCADE,
  login_id TEXT NOT NULL REFERENCES logins(id) ON DELETE CASCADE,
  expected TEXT NOT NULL CHECK (expected IN ('allow', 'deny')),
  PRIMARY KEY (endpoint_id, login_id)
) STRICT;

CREATE TABLE IF NOT EXISTS private_fields (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  pattern TEXT NOT NULL,
  login_ids TEXT NOT NULL DEFAULT '[]',
  UNIQUE (project_id, pattern)
) STRICT;

CREATE TABLE IF NOT EXISTS runs (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  label TEXT NOT NULL,
  trigger TEXT NOT NULL,
  status TEXT NOT NULL,
  base_url TEXT NOT NULL,
  started_at TEXT NOT NULL,
  finished_at TEXT,
  started_by TEXT,
  total INTEGER NOT NULL DEFAULT 0,
  done INTEGER NOT NULL DEFAULT 0,
  error TEXT,
  warnings TEXT NOT NULL DEFAULT '[]',
  summary TEXT,
  logins TEXT NOT NULL DEFAULT '[]'
) STRICT;
CREATE INDEX IF NOT EXISTS runs_project ON runs(project_id, started_at);

CREATE TABLE IF NOT EXISTS run_results (
  run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  method TEXT NOT NULL,
  path TEXT NOT NULL,
  login_id TEXT NOT NULL,
  login_name TEXT NOT NULL,
  expected TEXT,
  status INTEGER,
  verdict TEXT NOT NULL,
  note TEXT,
  ms INTEGER,
  leaks TEXT NOT NULL DEFAULT '[]'
) STRICT;
CREATE INDEX IF NOT EXISTS run_results_run ON run_results(run_id);

CREATE TABLE IF NOT EXISTS run_tokens (
  run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  method TEXT NOT NULL,
  path TEXT NOT NULL,
  login_name TEXT NOT NULL,
  test TEXT NOT NULL,
  status INTEGER,
  verdict TEXT NOT NULL,
  note TEXT
) STRICT;
CREATE INDEX IF NOT EXISTS run_tokens_run ON run_tokens(run_id);

CREATE TABLE IF NOT EXISTS alerts (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  fingerprint TEXT NOT NULL,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  detail TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('open', 'accepted', 'resolved')),
  first_run_id TEXT NOT NULL,
  last_run_id TEXT NOT NULL,
  opened_at TEXT NOT NULL,
  closed_at TEXT,
  closed_by TEXT,
  UNIQUE (project_id, fingerprint)
) STRICT;

CREATE TABLE IF NOT EXISTS schedules (
  project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
  enabled INTEGER NOT NULL,
  frequency TEXT NOT NULL,
  time TEXT NOT NULL,
  weekday INTEGER NOT NULL,
  timezone TEXT NOT NULL,
  recipients TEXT NOT NULL DEFAULT '[]',
  notify TEXT NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS shares (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  project_id TEXT,
  project_name TEXT,
  user_id TEXT,
  user_name TEXT NOT NULL,
  action TEXT NOT NULL,
  changes TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL
) STRICT;
CREATE INDEX IF NOT EXISTS history_workspace ON history(workspace_id, id);

CREATE TABLE IF NOT EXISTS mail_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  workspace_id TEXT REFERENCES workspaces(id) ON DELETE CASCADE,
  project_id TEXT,
  recipient TEXT NOT NULL,
  subject TEXT NOT NULL,
  body TEXT NOT NULL,
  status TEXT NOT NULL,
  error TEXT,
  created_at TEXT NOT NULL
) STRICT;
`)

const statements = new Map<string, StatementSync>()

function prepare(sql: string) {
  let statement = statements.get(sql)
  if (!statement) {
    statement = db.prepare(sql)
    statements.set(sql, statement)
  }
  return statement
}

export function all<T>(sql: string, ...params: SQLInputValue[]) {
  return prepare(sql).all(...params) as T[]
}

export function get<T>(sql: string, ...params: SQLInputValue[]) {
  return prepare(sql).get(...params) as T | undefined
}

export function run(sql: string, ...params: SQLInputValue[]) {
  return Number(prepare(sql).run(...params).changes)
}

let depth = 0

/** Runs synchronous work in a transaction. Nested calls join the outer one. */
export function transaction<T>(work: () => T): T {
  if (depth > 0) return work()
  db.exec('BEGIN IMMEDIATE')
  depth++
  try {
    const result = work()
    db.exec('COMMIT')
    return result
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  } finally {
    depth--
  }
}

export function closeDatabase() {
  statements.clear()
  db.close()
}

export interface UserRow {
  id: string
  workspace_id: string
  name: string
  email: string
  role: 'owner' | 'staff' | 'viewer'
  password_hash: string
  created_at: string
  last_seen_at: string | null
}

export interface ProjectRow {
  id: string
  workspace_id: string
  name: string
  base_url: string
  spec_title: string | null
  spec_version: string | null
  spec_uploaded_at: string | null
  spec_fields: string
  verify_token: string
  verified_at: string | null
  verified_by: string | null
  allow_writes: number
  signing_secret: string | null
  created_at: string
}

export interface EndpointRow {
  id: string
  project_id: string
  method: string
  path: string
  summary: string | null
  tag: string | null
  secured: number | null
  scopes: string
  params: string
  query: string
  body: string | null
  present: number
  position: number
}

export interface LoginRow {
  id: string
  project_id: string
  name: string
  level: 'anonymous' | 'user' | 'staff' | 'admin'
  auth_type: 'none' | 'bearer' | 'login' | 'basic' | 'header' | 'cookie'
  secret: string | null
  position: number
  updated_at: string
}

export interface FieldRow {
  id: string
  project_id: string
  pattern: string
  login_ids: string
}

export interface RunRow {
  id: string
  project_id: string
  label: string
  trigger: 'manual' | 'schedule'
  status: 'running' | 'done' | 'failed'
  base_url: string
  started_at: string
  finished_at: string | null
  started_by: string | null
  total: number
  done: number
  error: string | null
  warnings: string
  summary: string | null
  logins: string
}
