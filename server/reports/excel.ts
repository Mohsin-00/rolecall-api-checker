import ExcelJS from 'exceljs'
import { buildFindings, findingKindLabel } from '../../shared/findings.ts'
import { tokenTestLabel, verdictLabel } from '../../shared/labels.ts'
import type { Change, Expected, RunDetail } from '../../shared/types.ts'

const HEAD: ExcelJS.Fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF005387' } }
const fill = (argb: string): ExcelJS.Fill => ({ type: 'pattern', pattern: 'solid', fgColor: { argb } })
const RED = fill('FFF6D9D7')
const YELLOW = fill('FFFDEBC4')

function sheet(book: ExcelJS.Workbook, name: string, columns: { header: string; width: number }[]) {
  const page = book.addWorksheet(name, { views: [{ state: 'frozen', ySplit: 1 }] })
  page.columns = columns.map((column) => ({ ...column, key: column.header }))
  const header = page.getRow(1)
  header.font = { bold: true, color: { argb: 'FFFFFFFF' } }
  header.fill = HEAD
  page.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: columns.length } }
  return page
}

const toBuffer = async (book: ExcelJS.Workbook) => Buffer.from(await book.xlsx.writeBuffer())

export async function runWorkbook(run: RunDetail) {
  const book = new ExcelJS.Workbook()
  book.creator = 'Rolecall'
  const summary = book.addWorksheet('Summary')
  summary.columns = [{ width: 30 }, { width: 60 }]
  const s = run.summary
  summary.addRows([
    ['Project', run.projectName], ['Check', run.label], ['Address', run.baseUrl],
    ['Started', new Date(run.startedAt)], ['Started by', run.startedBy ?? 'Schedule'], [],
    ['Endpoints', s?.endpoints], ['Requests sent', s?.requests], ['As expected', s?.matched], ['Exposed', s?.exposed],
    ['Responses with private fields', s?.leaks], ['Forged or expired tokens accepted', s?.tokens], ['Blocked', s?.blocked],
    ['Unclear', s?.unclear], ['Without a rule', s?.norule], ['Not sent', s?.skipped],
  ])
  summary.getColumn(1).font = { bold: true }
  summary.getCell('B4').numFmt = 'dd mmm yyyy hh:mm'
  summary.getColumn(2).alignment = { horizontal: 'left' }

  const problems = sheet(book, 'Problems', [
    { header: 'Kind', width: 14 }, { header: 'Method', width: 10 }, { header: 'Endpoint', width: 38 },
    { header: 'Problem', width: 48 }, { header: 'Detail', width: 60 }, { header: 'How to fix it', width: 80 },
  ])
  for (const finding of buildFindings(run.results, run.tokens)) {
    const row = problems.addRow([
      findingKindLabel[finding.kind], finding.method, finding.path, finding.title, finding.detail, finding.fix.join('\n'),
    ])
    row.alignment = { wrapText: true, vertical: 'top' }
  }

  const results = sheet(book, 'All answers', [
    { header: 'Method', width: 10 }, { header: 'Endpoint', width: 38 }, { header: 'Login', width: 18 }, { header: 'Rule', width: 10 },
    { header: 'Status', width: 10 }, { header: 'Result', width: 14 }, { header: 'Private fields shown', width: 34 },
    { header: 'Milliseconds', width: 14 }, { header: 'Note', width: 60 },
  ])
  for (const result of run.results) {
    const row = results.addRow([
      result.method, result.path, result.loginName, result.expected ?? '', result.status ?? '', verdictLabel[result.verdict],
      result.leaks.map((leak) => leak.path).join(', '), result.ms ?? '', result.note ?? '',
    ])
    if (result.verdict === 'exposed' || result.leaks.length) row.fill = RED
    else if (result.verdict === 'blocked') row.fill = YELLOW
  }

  const tokens = sheet(book, 'Token tests', [
    { header: 'Method', width: 10 }, { header: 'Endpoint', width: 38 }, { header: 'Test', width: 20 },
    { header: 'Status', width: 10 }, { header: 'Result', width: 14 }, { header: 'Note', width: 50 },
  ])
  for (const token of run.tokens) {
    const row = tokens.addRow([token.method, token.path, tokenTestLabel[token.test], token.status ?? '', token.verdict, token.note ?? ''])
    if (token.verdict === 'accepted') row.fill = RED
  }
  return toBuffer(book)
}

export interface RuleSheetRow {
  method: string
  path: string
  rules: (Expected | null)[]
}

export async function rulesWorkbook(logins: string[], rows: RuleSheetRow[]) {
  const book = new ExcelJS.Workbook()
  book.creator = 'Rolecall'
  const page = sheet(book, 'Rules', [
    { header: 'Method', width: 10 }, { header: 'Path', width: 42 }, ...logins.map((name) => ({ header: name, width: 16 })),
  ])
  for (const row of rows) page.addRow([row.method, row.path, ...row.rules.map((rule) => rule ?? '')])
  const last = Math.max(rows.length + 1, 2)
  for (let r = 2; r <= last; r++) {
    for (let c = 3; c < logins.length + 3; c++) {
      page.getCell(r, c).dataValidation = { type: 'list', allowBlank: true, formulae: ['"allow,deny"'] }
    }
  }
  return toBuffer(book)
}

/** A leading =, +, - or @ would run as a formula when the CSV file is opened in Excel. */
function csvCell(value: string) {
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value
  return /[",\n\r]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe
}

export function rulesCsv(logins: string[], rows: RuleSheetRow[]) {
  return [['Method', 'Path', ...logins], ...rows.map((row) => [row.method, row.path, ...row.rules.map((rule) => rule ?? '')])]
    .map((cells) => cells.map(csvCell).join(','))
    .join('\r\n')
}

export async function historyWorkbook(entries: { at: string; person: string; projectName: string | null; action: string; changes: Change[] }[]) {
  const book = new ExcelJS.Workbook()
  book.creator = 'Rolecall'
  const page = sheet(book, 'Changes', [
    { header: 'When', width: 20 }, { header: 'Who', width: 22 }, { header: 'Project', width: 26 }, { header: 'What', width: 50 },
    { header: 'Changed', width: 44 }, { header: 'From', width: 24 }, { header: 'To', width: 24 },
  ])
  page.getColumn(1).numFmt = 'dd mmm yyyy hh:mm'
  for (const entry of entries) {
    for (const change of entry.changes.length ? entry.changes : [null]) {
      page.addRow([
        new Date(entry.at), entry.person, entry.projectName ?? '', entry.action, change?.field ?? '', change?.from ?? '', change?.to ?? '',
      ])
    }
  }
  return toBuffer(book)
}

/** Reads the first sheet of an .xlsx file, or a CSV file with commas, semicolons or tabs. */
export async function readTable(name: string, content: Buffer): Promise<string[][]> {
  if (/\.xlsx$/i.test(name)) {
    const book = new ExcelJS.Workbook()
    await book.xlsx.load(content as unknown as ExcelJS.Buffer)
    const page = book.worksheets[0]
    const rows: string[][] = []
    page?.eachRow({ includeEmpty: false }, (row) => {
      const cells: string[] = []
      for (let column = 1; column <= Math.min(row.cellCount, 60); column++) cells.push(row.getCell(column).text.trim())
      rows.push(cells)
    })
    return rows
  }
  return parseCsv(content.toString('utf8'))
}

export function parseCsv(text: string) {
  const source = text.replace(/^\uFEFF/, '')
  const firstLine = source.slice(0, source.search(/\r?\n|$/))
  const separator = [',', ';', '\t'].sort((a, b) => firstLine.split(b).length - firstLine.split(a).length)[0]
  const rows: string[][] = []
  let row: string[] = []
  let cell = ''
  let quoted = false
  for (let index = 0; index < source.length; index++) {
    const char = source[index]
    if (quoted) {
      if (char !== '"') cell += char
      else if (source[index + 1] === '"') cell += source[++index]
      else quoted = false
    } else if (char === '"') quoted = true
    else if (char === separator) row.push(cell.trim()), (cell = '')
    else if (char === '\n') {
      row.push(cell.trim())
      rows.push(row)
      row = []
      cell = ''
    } else if (char !== '\r') cell += char
  }
  if (cell || row.length) rows.push([...row, cell.trim()])
  return rows.filter((cells) => cells.some(Boolean))
}
