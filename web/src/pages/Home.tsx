import { Link, useNavigate } from 'react-router'
import type { CompareCell, CompareRow } from '../../../shared/types.ts'
import { api } from '../api.ts'
import { CompareGrid } from '../components/compare.tsx'
import { columns, Logo, Notice, useTask, useTitle } from '../components/ui.tsx'
import { useSession } from '../session.tsx'

const logins = ['Admin', 'Staff', 'Customer', 'No login']

type Entry = number | [before: number, after: number, change: CompareCell['change']]

/** Part of what the demo really finds between its two releases. */
function row(path: string, entries: Entry[], leak?: string): CompareRow {
  return {
    method: 'GET', path, presence: 'both', changed: true, goneLeaks: [], newTokenFailures: [], fixedTokenFailures: [],
    newLeaks: leak ? ['Customer', 'No login'].map((loginName) => ({ loginName, field: leak, path: leak })) : [],
    cells: entries.map((entry, index) => {
      const [before, after, change] = typeof entry === 'number' ? [entry, entry, 'none' as const] : entry
      const side = (status: number) => ({ status, state: status < 300 ? ('open' as const) : ('closed' as const), verdict: 'ok' as const })
      return { loginName: logins[index], before: side(before), after: side(after), change }
    }),
  }
}

const board: CompareRow[] = [
  row('/admin/export', [200, [403, 200, 'exposed'], [403, 200, 'exposed'], [401, 200, 'exposed']]),
  row('/admin/audit-log', [200, [403, 200, 'exposed'], 403, 401]),
  row('/invoices', [200, 200, [403, 200, 'exposed'], 401]),
  row('/tools/{toolId}', [200, 200, 200, 200], 'supplierCost'),
  row('/customers/{customerId}', [200, 200, [200, 403, 'fixed'], 401]),
  row('/bookings/{bookingId}', [200, 200, 200, 401]),
]

const sent: [string, string][] = [
  ['Every endpoint, once for each login', 'The status is compared with your rule for that login.'],
  ['The same endpoints with no login', 'Anything that is not public has to refuse.'],
  ['Tokens with edited claims, an altered signature, or no signature', 'Each one has to be refused, on every endpoint.'],
  ['A token that has expired', 'Signed correctly and wrong only because it is old.'],
  ['Every response, searched for private fields', 'You decide who may see salary or passwordHash. Values are never stored.'],
]

const rights: [string, boolean[]][] = [
  ['Read results, download reports', [true, true, true]],
  ['Change rules and logins, run checks', [true, true, false]],
  ['Invite people, delete projects', [true, false, false]],
]

export function Home() {
  useTitle('Rolecall')
  const { user, demoEnabled, refresh } = useSession()
  const navigate = useNavigate()
  const task = useTask()
  const openDemo = () => task.run(async () => {
    await api.post('/demo', { role: 'owner' })
    await refresh()
    navigate('/app')
  })

  return (
    <div className="home">
      <div className="sign">
        <div className="wrap">
          <header>
            <span className="brand"><Logo /> Rolecall</span>
            <div className="actions">{user ? <Link to="/app">Go to your projects</Link> : <Link to="/signin">Sign in</Link>}</div>
          </header>
          <h1>See what your API opened up since the last release</h1>
          <p className="lead">
            Give Rolecall your Swagger file and a test login for each role. It calls every endpoint as every role, checks the
            answers against your rules, and compares them with the release before.
          </p>
          <div className="actions cta">
            {demoEnabled && <button type="button" className="button" disabled={task.busy} onClick={openDemo}>{task.busy ? 'Setting up the demo…' : 'Open the demo'}</button>}
            <Link to="/signup" className={`button ${demoEnabled ? 'line' : ''}`}>Create an account</Link>
          </div>
          {task.error && <Notice kind="bad">{task.error}</Notice>}
        </div>
      </div>

      <main className="wrap">
        <figure className="board">
          <figcaption>
            <strong>Release 2.4 compared with 2.3</strong>
            <span className="muted">Tidewater Tool Hire, the made-up company in the demo</span>
          </figcaption>
          <CompareGrid logins={logins} rows={board} />
        </figure>

        <section>
          <h2>What one check does</h2>
          <div>
            <table className="sent stack">
              <tbody>{sent.map(([what, then]) => <tr key={what}><td>{what}</td><td>{then}</td></tr>)}</tbody>
            </table>
          </div>
        </section>

        <section>
          <h2>It only calls APIs you own</h2>
          <div>
            <p>Before the first check, you put a code on your server or in your DNS. Without it, nothing is sent. The code is checked again every 30 days.</p>
            <pre>https://api.example.com/.well-known/rolecall.txt{'\n'}rolecall-k3Vh81mQxT0sYb7dWc2n</pre>
            <p>Only requests that read data are sent. An owner can turn on POST, PUT, PATCH and DELETE for a test environment.</p>
          </div>
        </section>

        <section>
          <h2>Keep it running between releases</h2>
          <div>
            <p>Run checks on a schedule and get an email when something new opens up. Each problem comes with steps to fix it, and the whole report downloads as PDF or Excel.</p>
            <p>Rules can come from the built-in suggestions, or from an Excel or CSV file your team already has.</p>
          </div>
        </section>

        <section>
          <h2>Roles for your own team</h2>
          <div className="scroll">
            <table className="grid" style={columns(3)}>
              <thead><tr><th scope="col"><span className="sr">Right</span></th><th scope="col">Owner</th><th scope="col">Staff</th><th scope="col">Viewer</th></tr></thead>
              <tbody>
                {rights.map(([what, allowed]) => (
                  <tr key={what}>
                    <th scope="row">{what}</th>
                    {allowed.map((yes, index) => <td key={index} className={yes ? 'yes' : ''}>{yes ? 'Yes' : 'No'}</td>)}
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="hint" style={{ marginTop: 14 }}>Every change is kept in the history, with who made it and what it was before.</p>
          </div>
        </section>

        <footer>
          <span>Rolecall, API permission checker</span>
          <a href="https://github.com/Mohsin-00/rolecall-api-checker">Source code</a>
          <Link to="/signin">Sign in</Link>
          <Link to="/signup">Create an account</Link>
        </footer>
      </main>
    </div>
  )
}
