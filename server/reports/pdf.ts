import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import PDFDocument from 'pdfkit'
import { buildFindings, findingKindLabel } from '../../shared/findings.ts'
import { plural, tokenTestLabel, tokenTests } from '../../shared/labels.ts'
import type { Comparison, FindingKind, Result, RunDetail } from '../../shared/types.ts'
import type { RuleSheetRow } from './excel.ts'

const require = createRequire(import.meta.url)
const fontFile = (family: string, weight: number) =>
  join(dirname(require.resolve(`@fontsource/${family}/package.json`)), 'files', `${family}-latin-${weight}-normal.woff`)

const INK = '#14202b'
const MUTED = '#56636f'
const LINE = '#d5dbe1'
const BLUE = '#005387'
const RED = '#a8201a'
const GREEN = '#1e6b46'
const YELLOW = '#f9a800'
const MARGIN = 48
const kindColor: Record<FindingKind, string> = { exposed: RED, leak: RED, token: RED, blocked: '#8a5a00' }

type Doc = PDFKit.PDFDocument

function open(title: string) {
  const doc = new PDFDocument({ size: 'A4', margin: MARGIN, bufferPages: true, info: { Title: title, Producer: 'Rolecall', Creator: 'Rolecall' } })
  doc.registerFont('text', fontFile('overpass', 400))
  doc.registerFont('strong', fontFile('overpass', 700))
  doc.registerFont('mono', fontFile('overpass-mono', 400))
  doc.registerFont('mono-strong', fontFile('overpass-mono', 700))
  return doc
}

function close(doc: Doc, footer: string) {
  return new Promise<Buffer>((resolve, reject) => {
    const chunks: Buffer[] = []
    doc.on('data', (chunk: Buffer) => chunks.push(chunk))
    doc.on('end', () => resolve(Buffer.concat(chunks)))
    doc.on('error', reject)
    const { start, count } = doc.bufferedPageRange()
    for (let page = start; page < start + count; page++) {
      doc.switchToPage(page)
      doc.page.margins.bottom = 0
      const y = doc.page.height - 32
      doc.font('text').fontSize(8).fillColor(MUTED)
      doc.text(footer, MARGIN, y, { width: width(doc) - 60, lineBreak: false, ellipsis: true })
      doc.text(`${page + 1} / ${count}`, doc.page.width - MARGIN - 50, y, { width: 50, align: 'right', lineBreak: false })
    }
    doc.end()
  })
}

const width = (doc: Doc) => doc.page.width - MARGIN * 2
const bottom = (doc: Doc) => doc.page.height - MARGIN - 16

function room(doc: Doc, height: number) {
  if (doc.y + height > bottom(doc)) doc.addPage()
}

function heading(doc: Doc, text: string) {
  room(doc, 70)
  doc.moveDown(1.4)
  doc.font('strong').fontSize(14).fillColor(INK).text(text, MARGIN)
  doc.moveDown(0.5)
}

const date = (value: string) =>
  new Date(value).toLocaleString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'UTC' }) + ' UTC'

interface Cell {
  text: string
  font?: string
  color?: string
  fill?: string
}

// Overpass Mono joins "ff" and "fi", which makes paths hard to read and copy.
const plainLetters = { features: { liga: false, dlig: false, calt: false } } as object

function table(doc: Doc, columns: { title: string; width: number }[], rows: Cell[][]) {
  const total = columns.reduce((sum, column) => sum + column.width, 0)
  const scale = width(doc) / total
  const widths = columns.map((column) => column.width * scale)

  const line = (cells: Cell[], size: number, colour: string, thickness: number) => {
    const options = cells.map((cell, index) => ({ width: widths[index] - 8, ...(cell.font?.startsWith('mono') ? plainLetters : {}) }))
    const tall = Math.max(...cells.map((cell, index) => doc.font(cell.font ?? 'text').fontSize(size).heightOfString(cell.text || ' ', options[index])))
    const height = Math.max(18, tall + 8)
    const draw = () => {
      const y = doc.y
      let x = MARGIN
      cells.forEach((cell, index) => {
        if (cell.fill) doc.rect(x, y + 1, widths[index] - 2, height - 2).fill(cell.fill)
        doc.font(cell.font ?? 'text').fontSize(size).fillColor(cell.color ?? INK)
        doc.text(cell.text, x + 4, y + 5, options[index])
        x += widths[index]
      })
      doc.moveTo(MARGIN, y + height).lineTo(MARGIN + width(doc), y + height).lineWidth(thickness).strokeColor(colour).stroke()
      doc.y = y + height
    }
    return { height, draw }
  }
  const header = () => line(columns.map(({ title }) => ({ text: title, font: 'strong', color: MUTED })), 8, INK, 1).draw()

  room(doc, 60)
  header()
  for (const cells of rows) {
    const row = line(cells, 8.5, LINE, 0.5)
    if (doc.y + row.height > bottom(doc)) {
      doc.addPage()
      header()
    }
    row.draw()
  }
  doc.x = MARGIN
}

function resultCell(result: Result | undefined): Cell {
  if (!result) return { text: '' }
  const text = result.status === null ? (result.verdict === 'skipped' ? 'not sent' : 'no answer') : String(result.status)
  if (result.verdict === 'exposed') return { text, font: 'mono-strong', color: '#ffffff', fill: RED }
  if (result.verdict === 'blocked') return { text, font: 'mono-strong', fill: YELLOW }
  if (result.leaks.length) return { text: `${text} + field`, font: 'mono-strong', color: RED }
  if (result.verdict === 'ok') return { text, font: 'mono', color: result.expected === 'allow' ? GREEN : MUTED }
  return { text, font: 'mono', color: MUTED }
}

export async function runPdf(run: RunDetail, comparison: Comparison | null) {
  const doc = open(`${run.projectName}, ${run.label}`)
  const findings = buildFindings(run.results, run.tokens)
  const summary = run.summary!
  const judged = summary.matched + summary.exposed + summary.blocked + summary.unclear

  doc.rect(0, 0, doc.page.width, 8).fill(BLUE)
  doc.font('text').fontSize(10).fillColor(MUTED).text('API permission report', MARGIN, 44)
  doc.font('strong').fontSize(24).fillColor(INK).text(run.projectName, { lineGap: 2 })
  doc.font('text').fontSize(11).fillColor(MUTED).text(`${run.label}  |  ${date(run.startedAt)}  |  ${run.baseUrl}`)

  doc.moveDown(1.2)
  const problems = findings.length
  doc.font('strong').fontSize(13).fillColor(problems ? RED : GREEN)
  doc.text(problems ? `${plural(problems, 'problem')} to fix.` : 'No problems found.', { continued: true })
  doc.font('text').fillColor(INK).text(`  ${summary.matched} of ${judged} answers matched the rules, from ${plural(summary.requests, 'request')} to ${plural(summary.endpoints, 'endpoint')}.`)
  doc.moveDown(0.8)
  table(
    doc,
    [{ title: 'Exposed', width: 1 }, { title: 'Private fields shown', width: 1.3 }, { title: 'Token tests failed', width: 1.2 }, { title: 'Blocked', width: 1 }, { title: 'Unclear', width: 1 }, { title: 'Without a rule', width: 1.1 }],
    [[summary.exposed, summary.leaks, summary.tokens, summary.blocked, summary.unclear, summary.norule].map((value, index) => ({
      text: String(value), font: 'strong', color: value && index < 3 ? RED : INK,
    }))],
  )
  for (const warning of run.warnings) {
    doc.moveDown(0.6)
    doc.font('text').fontSize(9.5).fillColor('#8a5a00').text(warning)
  }

  if (comparison) {
    heading(doc, `Since ${comparison.from.label}`)
    const { totals } = comparison
    const nothing = !comparison.rows.some((row) => row.changed)
    doc.font('text').fontSize(10).fillColor(INK).text(
      nothing
        ? 'Nothing changed between these two checks.'
        : [
            totals.exposed && `${totals.exposed} newly exposed`, totals.leaks && `${totals.leaks} newly showing private fields`,
            totals.tokens && `${plural(totals.tokens, 'endpoint')} newly accepting bad tokens`, totals.blocked && `${totals.blocked} newly blocked`,
            totals.fixed && `${totals.fixed} fixed`, totals.stillOpen && `${totals.stillOpen} still exposed`,
            totals.added && `${plural(totals.added, 'endpoint')} added`, totals.removed && `${plural(totals.removed, 'endpoint')} removed`,
          ].filter(Boolean).join(', ') + '.',
    )
    const rows = comparison.rows.flatMap((row) => [
      ...row.cells
        .filter((cell) => cell.change !== 'none' && cell.change !== 'still-exposed')
        .map((cell) => [row, cell.loginName, String(cell.before?.status ?? 'new'), String(cell.after?.status ?? '-'), cell.change] as const),
      ...row.newLeaks.map((leak) => [row, leak.loginName, 'hidden', leak.path, 'field shown'] as const),
      ...row.goneLeaks.map((leak) => [row, leak.loginName, leak.path, 'hidden', 'fixed'] as const),
    ])
    if (rows.length) {
      doc.moveDown(0.6)
      const bad = new Set(['exposed', 'field shown'])
      table(
        doc,
        [{ title: 'Endpoint', width: 3.4 }, { title: 'Login', width: 1.3 }, { title: 'Before', width: 1.3 }, { title: 'Now', width: 1.3 }, { title: 'Change', width: 1.1 }],
        rows.map(([row, login, before, after, change]) => [
          { text: `${row.method} ${row.path}`, font: 'mono' }, { text: login }, { text: before, font: 'mono' }, { text: after, font: 'mono' },
          { text: change, font: 'strong', color: bad.has(change) ? RED : change === 'fixed' ? GREEN : INK },
        ]),
      )
    }
  }

  if (findings.length) heading(doc, 'What to fix')
  findings.forEach((finding, index) => {
    const inner = width(doc) - 16
    doc.font('text').fontSize(9.5)
    const needed = 44 + [finding.detail, ...finding.fix].reduce((sum, line) => sum + doc.heightOfString(line, { width: inner - 14 }) + 3, 0)
    room(doc, needed)
    if (index > 0) doc.moveDown(0.9)
    doc.font('strong').fontSize(8.5).fillColor(kindColor[finding.kind]).text(findingKindLabel[finding.kind], MARGIN)
    doc.font('mono-strong').fontSize(10.5).fillColor(INK).text(`${finding.method} ${finding.path}`, plainLetters)
    doc.font('strong').fontSize(10.5).text(finding.title)
    doc.font('text').fontSize(9.5).fillColor(MUTED).text(finding.detail, { width: inner })
    doc.moveDown(0.25)
    for (const line of finding.fix) {
      const y = doc.y
      doc.rect(MARGIN + 2, y + 4, 3, 3).fill(BLUE)
      doc.font('text').fontSize(9.5).fillColor(INK).text(line, MARGIN + 14, y, { width: inner - 14 })
      doc.moveDown(0.15)
    }
    doc.x = MARGIN
  })

  heading(doc, 'Every answer')
  const keys = [...new Set(run.results.map((result) => `${result.method} ${result.path}`))]
  const byCell = new Map(run.results.map((result) => [`${result.method} ${result.path}|${result.loginId}`, result]))
  table(
    doc,
    [{ title: 'Endpoint', width: 3.6 }, ...run.logins.map((login) => ({ title: login.name, width: 1.1 }))],
    keys.map((key) => [{ text: key, font: 'mono' }, ...run.logins.map((login) => resultCell(byCell.get(`${key}|${login.id}`)))]),
  )
  doc.moveDown(0.5)
  doc.font('text').fontSize(8.5).fillColor(MUTED).text('Red: answered a login that should be refused. Yellow: refused a login that should be allowed. "+ field": a private field in the response.')

  if (run.tokens.length) {
    heading(doc, 'Token tests')
    const tokenKeys = [...new Set(run.tokens.map((token) => `${token.method} ${token.path}`))]
    const byTest = new Map(run.tokens.map((token) => [`${token.method} ${token.path}|${token.test}`, token]))
    table(
      doc,
      [{ title: 'Endpoint', width: 4 }, ...tokenTests.map((test) => ({ title: tokenTestLabel[test], width: 1.05 }))],
      tokenKeys.map((key) => [
        { text: key, font: 'mono' },
        ...tokenTests.map((test): Cell => {
          const token = byTest.get(`${key}|${test}`)
          if (!token || token.verdict === 'skipped') return { text: 'not run', color: MUTED }
          if (token.verdict === 'accepted') return { text: String(token.status), font: 'mono-strong', color: '#ffffff', fill: RED }
          return { text: String(token.status ?? 'no answer'), font: 'mono', color: MUTED }
        }),
      ]),
    )
    doc.moveDown(0.5)
    doc.font('text').fontSize(8.5).fillColor(MUTED).text('Red: a token that should be refused was accepted.')
  }
  return close(doc, `${run.projectName}, ${run.label}. Made with Rolecall.`)
}

export async function rulesPdf(projectName: string, logins: string[], rows: RuleSheetRow[]) {
  const doc = open(`${projectName}, access rules`)
  doc.rect(0, 0, doc.page.width, 8).fill(BLUE)
  doc.font('text').fontSize(10).fillColor(MUTED).text('Access rules', MARGIN, 44)
  doc.font('strong').fontSize(24).fillColor(INK).text(projectName)
  doc.font('text').fontSize(11).fillColor(MUTED).text(`${plural(rows.length, 'endpoint')}, printed ${date(new Date().toISOString())}`)
  doc.moveDown(1.2)
  table(
    doc,
    [{ title: 'Endpoint', width: 3.6 }, ...logins.map((title) => ({ title, width: 1.1 }))],
    rows.map((row) => [
      { text: `${row.method} ${row.path}`, font: 'mono' },
      ...row.rules.map((rule): Cell => (rule ? { text: rule, font: rule === 'allow' ? 'strong' : 'text', color: rule === 'allow' ? GREEN : INK } : { text: 'no rule', color: MUTED })),
    ]),
  )
  return close(doc, `${projectName}, access rules. Made with Rolecall.`)
}
