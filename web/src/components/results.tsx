import { findingKindLabel } from '../../../shared/findings.ts'
import { plural, tokenTestLabel, tokenTests, verdictLabel } from '../../../shared/labels.ts'
import type { Finding, Result, RunDetail, RunSummary, TokenResult } from '../../../shared/types.ts'
import { columns, Endpoint } from './ui.tsx'

export function Verdict({ summary, problems }: { summary: RunSummary; problems: number }) {
  const judged = summary.matched + summary.exposed + summary.blocked + summary.unclear
  return (
    <p className="verdict">
      {problems > 0 ? <span className="bad">{plural(problems, 'problem')} to fix.</span> : <span className="good">Nothing to fix.</span>}{' '}
      <span className="rest">
        {summary.matched} of {judged} answers matched the rules, from {plural(summary.requests, 'request')} to {plural(summary.endpoints, 'endpoint')}.
      </span>
    </p>
  )
}

export function FindingList({ findings }: { findings: Finding[] }) {
  return (
    <div>
      {findings.map((finding) => (
        <article className="finding" key={finding.fingerprint}>
          <span className={`tag ${finding.kind}`}>{findingKindLabel[finding.kind]}</span>
          <div>
            <Endpoint method={finding.method} path={finding.path} />
            <h3>{finding.title}</h3>
            <p>{finding.detail}</p>
            <details>
              <summary>How to fix it</summary>
              <ul>{finding.fix.map((line) => <li key={line}>{line}</li>)}</ul>
            </details>
          </div>
        </article>
      ))}
    </div>
  )
}

export function resultLook(result: Result) {
  const status = result.status ?? (result.verdict === 'skipped' ? 'not sent' : 'none')
  if (result.verdict === 'exposed') return { look: 'exposed', text: status }
  if (result.verdict === 'blocked') return { look: 'blocked', text: status }
  if (result.leaks.length) return { look: 'leak', text: `${status} + field${result.leaks.length > 1 ? 's' : ''}` }
  if (result.verdict === 'ok') return { look: result.expected === 'allow' ? 'pass' : '', text: status }
  return { look: 'faint', text: status }
}

const keysOf = (items: { method: string; path: string }[]) => [...new Set(items.map((item) => `${item.method} ${item.path}`))]
const splitKey = (key: string) => ({ method: key.slice(0, key.indexOf(' ')), path: key.slice(key.indexOf(' ') + 1) })

export function ResultGrid({ run, onPick }: { run: RunDetail; onPick?: (result: Result) => void }) {
  const cells = new Map(run.results.map((result) => [`${result.method} ${result.path}|${result.loginId}`, result]))
  return (
    <>
      <div className="scroll">
        <table className="grid" style={columns(run.logins.length)}>
          <thead>
            <tr>
              <th scope="col">Endpoint</th>
              {run.logins.map((login) => <th scope="col" key={login.id}>{login.name}</th>)}
            </tr>
          </thead>
          <tbody>
            {keysOf(run.results).map((key) => (
              <tr key={key}>
                <th scope="row"><Endpoint {...splitKey(key)} /></th>
                {run.logins.map((login) => {
                  const result = cells.get(`${key}|${login.id}`)
                  if (!result) return <td key={login.id} />
                  const { look, text } = resultLook(result)
                  const label = `${key}, ${login.name}: ${text}, ${verdictLabel[result.verdict]}`
                  return (
                    <td key={login.id}>
                      {onPick
                        ? <button type="button" className={`cell ${look}`} aria-label={label} onClick={() => onPick(result)}>{text}</button>
                        : <span className={`cell ${look}`}>{text}</span>}
                    </td>
                  )
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="key">
        <span><i className="exposed" /> Let in, should be refused</span>
        <span><i className="leak" /> Private field in the response</span>
        <span><i className="blocked" /> Refused, should be let in</span>
      </p>
    </>
  )
}

export function TokenGrid({ tokens }: { tokens: TokenResult[] }) {
  const cells = new Map(tokens.map((token) => [`${token.method} ${token.path}|${token.test}`, token]))
  const skipped = tokens.some((token) => token.verdict === 'skipped')
  return (
    <>
      <div className="scroll">
        <table className="grid" style={columns(tokenTests.length)}>
          <thead>
            <tr>
              <th scope="col">Endpoint</th>
              {tokenTests.map((test) => <th scope="col" key={test}>{tokenTestLabel[test]}</th>)}
            </tr>
          </thead>
          <tbody>
            {keysOf(tokens).map((key) => (
              <tr key={key}>
                <th scope="row"><Endpoint {...splitKey(key)} /></th>
                {tokenTests.map((test) => {
                  const token = cells.get(`${key}|${test}`)
                  const look = token?.verdict === 'accepted' ? 'exposed' : token?.verdict === 'rejected' ? '' : 'faint'
                  return (
                    <td key={test}>
                      <span className={`cell ${look}`} title={token?.note ?? undefined}>{!token || token.verdict === 'skipped' ? 'not run' : token.status ?? 'none'}</span>
                    </td>
                  )
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="key"><span><i className="exposed" /> Accepted. Every one of these should be refused.</span></p>
      {skipped && (
        <p className="hint">
          The expiry test needs a token that is wrong only because it is old. Save an expired token with a login, or add the signing secret of your test environment in Settings.
        </p>
      )}
    </>
  )
}
