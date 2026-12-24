import { describeTests } from '../../../shared/findings.ts'
import type { CompareCell, CompareRow, Comparison } from '../../../shared/types.ts'
import { columns, Endpoint } from './ui.tsx'

function cellView(cell: CompareCell, row: CompareRow): { look: string; before: number | null; text: string; says?: string } {
  const before = cell.before?.status ?? null
  const after = cell.after?.status ?? null
  if (row.presence === 'removed') return { look: 'faint', before: null, text: 'gone' }
  const gained = row.newLeaks.find((leak) => leak.loginName === cell.loginName)
  const lost = row.goneLeaks.find((leak) => leak.loginName === cell.loginName)
  const text = String(after ?? (cell.after?.verdict === 'skipped' ? 'not sent' : 'none'))
  const moved = before !== null && before !== after
  switch (cell.change) {
    case 'exposed': return { look: 'exposed', before: moved ? before : null, text }
    case 'blocked': return { look: 'blocked', before: moved ? before : null, text }
    case 'fixed': return { look: 'fixed', before, text }
    case 'opened': case 'closed': return { look: 'opened', before, text }
    case 'still-exposed': return { look: 'leak', before: null, text: `still ${text}` }
  }
  if (gained) return { look: 'leak', before: null, text: gained.field, says: 'now shows' }
  if (lost) return { look: 'fixed', before: null, text: lost.field, says: 'no longer shows' }
  return { look: cell.after?.verdict === 'ok' && after !== null && after < 300 ? 'pass' : '', before: null, text }
}

export function CompareGrid({ logins, rows }: { logins: string[]; rows: CompareRow[] }) {
  const other = rows.some((row) => row.cells.some((cell) => cell.change === 'opened' || cell.change === 'closed'))
  return (
    <>
      <div className="scroll">
        <table className="grid" style={columns(logins.length)}>
          <thead>
            <tr>
              <th scope="col">Endpoint</th>
              {logins.map((name) => <th scope="col" key={name}>{name}</th>)}
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={`${row.method} ${row.path}`}>
                <th scope="row">
                  <Endpoint method={row.method} path={row.path} />
                  {row.presence === 'added' && <div className="small muted">New in this release</div>}
                  {row.presence === 'removed' && <div className="small muted">No longer in the API</div>}
                  {row.newTokenFailures.length > 0 && (
                    <div className="small" style={{ color: 'var(--red)', fontWeight: 600 }}>Now accepts bad tokens: {describeTests(row.newTokenFailures)}</div>
                  )}
                  {row.fixedTokenFailures.length > 0 && (
                    <div className="small" style={{ color: 'var(--green)', fontWeight: 600 }}>Now refuses: {describeTests(row.fixedTokenFailures)}</div>
                  )}
                </th>
                {row.cells.map((cell) => {
                  const view = cellView(cell, row)
                  return (
                    <td key={cell.loginName}>
                      <span className={`cell ${view.look}`}>
                        {view.before !== null && <><span className="was">{view.before}</span><span aria-label="changed to">→</span></>}
                        {view.says && <span className="sr">{view.says} </span>}
                        {view.text}
                      </span>
                    </td>
                  )
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="key">
        <span><i className="exposed" /> Newly exposed</span>
        <span><i className="leak" /> Private field shown, or still exposed</span>
        <span><i className="blocked" /> Newly blocked</span>
        <span><i className="fixed" /> Fixed</span>
        {other && <span><i className="opened" /> Changed, and not against a rule</span>}
      </p>
    </>
  )
}

export function CompareVerdict({ comparison }: { comparison: Comparison }) {
  const { totals, from } = comparison
  const bad = [
    totals.exposed && `${totals.exposed} newly exposed`,
    totals.leaks && `${totals.leaks} newly showing private fields`,
    totals.tokens && `${totals.tokens} newly accepting bad tokens`,
    totals.blocked && `${totals.blocked} newly blocked`,
  ].filter(Boolean)
  const rest = [
    totals.fixed && `${totals.fixed} fixed`,
    totals.stillOpen && `${totals.stillOpen} still exposed`,
    totals.added && `${totals.added} endpoints added`,
    totals.removed && `${totals.removed} endpoints removed`,
  ].filter(Boolean)
  return (
    <p className="verdict">
      {bad.length ? <span className="bad">{bad.join(', ')}.</span> : <span className="good">Nothing opened up since {from.label}.</span>}{' '}
      {rest.length > 0 && <span className="rest">{rest.join(', ')}.</span>}
    </p>
  )
}

export function compareMessage(projectName: string, { from, to, totals }: Comparison) {
  return [
    `${projectName}: ${to.label} compared with ${from.label}`,
    `Newly exposed: ${totals.exposed}`,
    `Newly showing private fields: ${totals.leaks}`,
    `Newly accepting bad tokens: ${totals.tokens}`,
    `Fixed: ${totals.fixed}`,
  ].join('\n')
}
