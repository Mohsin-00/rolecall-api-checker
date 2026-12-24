import { Navigate, NavLink, Link, Outlet, useLocation, useNavigate, useOutletContext, useParams } from 'react-router'
import type { RunInfo, WorkspaceRole } from '../../../shared/types.ts'
import { api, useData } from '../api.ts'
import { useSession, useUser } from '../session.tsx'
import { Loading, Logo, useTask } from './ui.tsx'

export interface Project {
  id: string
  name: string
  baseUrl: string
  host: string
  spec: { title: string; version: string; uploadedAt: string } | null
  allowWrites: boolean
  hasSigningSecret: boolean
  proof: { state: 'missing' | 'valid' | 'stale'; code: string; checkedAt: string | null; method: string | null; fileUrl: string; dnsName: string; days: number }
  unwatchedFields: string[]
  counts: { endpoints: number; logins: number; rules: number; rulesPossible: number; runs: number; openAlerts: number }
  lastRun: RunInfo | null
  lastDone: RunInfo | null
}

function DemoBar({ role }: { role: WorkspaceRole }) {
  const { refresh } = useSession()
  const task = useTask()
  const roles: WorkspaceRole[] = ['owner', 'staff', 'viewer']
  return (
    <div className="demo-bar">
      <div>
        <span><strong>Demo.</strong> The company is made up, the checks are real. Deleted after 24 hours.</span>
        <Link to="/signup" style={{ color: 'inherit', fontWeight: 600 }}>Create an account</Link>
        <span className="roles">
          <span>See it as</span>
          {roles.map((name) => (
            <button
              key={name}
              type="button"
              aria-pressed={role === name}
              disabled={task.busy}
              onClick={() => task.run(async () => {
                await api.post('/demo', { role: name })
                await refresh()
              })}
            >
              {name}
            </button>
          ))}
        </span>
      </div>
    </div>
  )
}

export function AppLayout() {
  const { user, ready } = useSession()
  const location = useLocation()
  if (!ready) return null
  if (!user) return <Navigate to={`/signin?next=${encodeURIComponent(location.pathname + location.search)}`} replace />
  return (
    <>
      {user.isDemo && <DemoBar role={user.role} />}
      <header className="bar">
        <div className="bar-inner">
          <Link to="/app" className="brand"><Logo /> Rolecall</Link>
          <nav aria-label="Main">
            <NavLink to="/app" end className={({ isActive }) => (isActive || location.pathname.startsWith('/app/p/') ? 'active' : '')}>Projects</NavLink>
            <NavLink to="/app/history">History</NavLink>
            <NavLink to="/app/people">People</NavLink>
          </nav>
          <div className="end">
            <Link to="/app/account" className="account">{user.name}</Link>
          </div>
        </div>
      </header>
      {/* Changing the demo role remounts the page, so it loads what that role may see. */}
      <Outlet key={user.id} />
    </>
  )
}

interface ProjectContext {
  project: Project
  reload: () => Promise<void>
}

export const useProject = () => useOutletContext<ProjectContext>()

export function ProjectLayout() {
  const { projectId } = useParams()
  const { data: project, error, reload } = useData<Project>(`/projects/${projectId}`)
  if (!project) return <main className="page"><Loading error={error} /></main>
  const tab = (to: string, label: string, count = 0) => (
    <NavLink to={to} end={to === ''}>{label}{count > 0 && <span className="count">{count}</span>}</NavLink>
  )
  return (
    <>
      <div className="project-head">
        <div className="crumb">
          <span className="project-name">{project.name}</span>
          <span className="muted mono small">{project.baseUrl}</span>
        </div>
        <nav className="tabs" aria-label="Project">
          {tab('', 'Overview')}
          {tab('runs', 'Checks')}
          {tab('compare', 'Compare')}
          {tab('alerts', 'Alerts', project.counts.openAlerts)}
          {tab('rules', 'Rules')}
          {tab('logins', 'Test logins')}
          {tab('fields', 'Private fields')}
          {tab('schedule', 'Schedule')}
          {tab('settings', 'Settings')}
        </nav>
      </div>
      <main className="page"><Outlet context={{ project, reload } satisfies ProjectContext} /></main>
    </>
  )
}

/** Starts a check and opens it. Shared by every place with a "Run a check" button. */
export function useStartRun() {
  const { project, reload } = useProject()
  const navigate = useNavigate()
  const task = useTask()
  const start = (label?: string) => task.run(async () => {
    const { id } = await api.post<{ id: string }>(`/projects/${project.id}/runs`, { label })
    await reload()
    navigate(`/app/p/${project.id}/runs/${id}`)
  })
  return { ...task, start, allowed: useUser().canEdit }
}
