import { useEffect } from 'react'
import { Link, Route, Routes, useLocation } from 'react-router'
import { AppLayout, ProjectLayout } from './components/shell.tsx'
import { useTitle } from './components/ui.tsx'
import { Access } from './pages/Access.tsx'
import { Alerts } from './pages/Alerts.tsx'
import { Compare } from './pages/Compare.tsx'
import { Fields } from './pages/Fields.tsx'
import { Forgot, Gate, Join, Reset, SignIn, SignUp } from './pages/Gate.tsx'
import { Home } from './pages/Home.tsx'
import { Logins } from './pages/Logins.tsx'
import { Overview } from './pages/Overview.tsx'
import { NewProject, Projects } from './pages/Projects.tsx'
import { Run, Runs } from './pages/Runs.tsx'
import { Schedule } from './pages/Schedule.tsx'
import { Settings } from './pages/Settings.tsx'
import { SharedReport } from './pages/SharedReport.tsx'
import { Account, History, People } from './pages/Workspace.tsx'

function NotFound() {
  useTitle('Page not found')
  return (
    <Gate>
      <h1>Page not found</h1>
      <p>This address does not lead anywhere. The link may be old, or mistyped.</p>
      <Link to="/" className="button primary">Go to the home page</Link>
    </Gate>
  )
}

export function App() {
  const { pathname } = useLocation()
  useEffect(() => {
    // Braces matter: newer browsers return a promise here, which React would take for a clean-up function.
    window.scrollTo(0, 0)
  }, [pathname])
  return (
    <Routes>
      <Route path="/" element={<Home />} />
      <Route path="/signin" element={<SignIn />} />
      <Route path="/signup" element={<SignUp />} />
      <Route path="/join/:token" element={<Join />} />
      <Route path="/forgot" element={<Forgot />} />
      <Route path="/reset/:token" element={<Reset />} />
      <Route path="/share/:token" element={<SharedReport />} />
      <Route path="/app" element={<AppLayout />}>
        <Route index element={<Projects />} />
        <Route path="new" element={<NewProject />} />
        <Route path="history" element={<History />} />
        <Route path="people" element={<People />} />
        <Route path="account" element={<Account />} />
        <Route path="p/:projectId" element={<ProjectLayout />}>
          <Route index element={<Overview />} />
          <Route path="runs" element={<Runs />} />
          <Route path="runs/:runId" element={<Run />} />
          <Route path="compare" element={<Compare />} />
          <Route path="alerts" element={<Alerts />} />
          <Route path="rules" element={<Access />} />
          <Route path="logins" element={<Logins />} />
          <Route path="fields" element={<Fields />} />
          <Route path="schedule" element={<Schedule />} />
          <Route path="settings" element={<Settings />} />
        </Route>
      </Route>
      <Route path="*" element={<NotFound />} />
    </Routes>
  )
}
