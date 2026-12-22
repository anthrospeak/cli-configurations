const months = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
]
const sheet = 'xl/worksheets/sheet1.xml'
const shared = 'xl/sharedStrings.xml'
// Only these columns may enter an assembled record. AB-AG contain contractor data.
const columns = {
  A: 'Permit #', C: 'Issued Date', D: 'Final Date', G: 'Type of Permit',
  L: 'Str Nbr', M: 'Str Dir', N: 'Str Name', O: 'Str Suffix', P: 'Unit #',
  Q: 'Str City', R: 'Str State', S: 'Str Zip', T: 'Parcel',
  AH: 'Class of Work', AI: 'Actual Valuation',
}

function* worksheet(tools, capture) {
  const members = tools.listZipMembers(capture)
  if (members.filter(m => /^xl\/worksheets\/sheet\d+\.xml$/.test(m.name)).length !== 1 ||
      [sheet, shared].some(name => members.filter(m => m.name === name && m.size <= 8000000).length !== 1))
    throw Error('Expected one Pinal worksheet and shared strings')
  const strings = []
  const table = tools.readText({ capture, member: shared })
  for (const [, node] of table.matchAll(/<si>([\s\S]*?)<\/si>/g)) {
    const text = Array.from(node.matchAll(/<t(?: [^>]*)?>([^<]*)<\/t>/g), m => m[1]).join('')
    strings.push(text.replace(/&(amp|lt|gt|quot|apos);/g,
      (_, entity) => ({ amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" })[entity]).trim())
  }
  if (strings.length !== Number(table.match(/uniqueCount="(\d+)"/)?.[1]))
    throw Error('Incomplete shared strings')
  const xml = tools.readText({ capture, member: sheet })
  let count = 0
  for (const [, row, cells] of xml.matchAll(/<row r="(\d+)"[^>]*?(?:\/>|>([\s\S]*?)<\/row>)/g)) {
    const r = {}
    if (+row !== ++count) throw Error('Nonconsecutive worksheet rows')
    for (const [, col, n, attrs, inner] of (cells || "").matchAll(
      /<c r="([A-Z]+)(\d+)"([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g,
    )) {
      if (!inner || !(col in columns || col === 'F')) continue
      const v = inner.match(/^<v>([^<]*)<\/v>$/)
      if (!v || n !== row || col in r) throw Error('Unexpected permit cell at row ' + row)
      r[col] = attrs.includes('t="s"') ? strings[+v[1]] : v[1]
      if (r[col] === undefined) throw Error('Missing shared string')
    }
    yield { row: count, r }
  }
  if (count !== (xml.match(/<row\b/g) || []).length) throw Error('Incomplete worksheet')
}

function parseDate(value) {
  const parts = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(value)
  if (!parts) throw Error('Missing or invalid report date')
  const iso = parts[3] + '-' + parts[1].padStart(2, '0') + '-' + parts[2].padStart(2, '0')
  if (new Date(iso).toISOString().slice(0, 10) !== iso) throw Error('Invalid report date')
  return iso
}

function permits(tools, capture, month, title) {
  const records = []
  let period = false, section = '', header = false, application = 0, construction = 0, total = false
  for (const { row, r } of worksheet(tools, capture)) {
    if (row === 12) period = r.F?.replace(/\s+/g, ' ') === title
    if (!r.A && !r.C && !r.G) continue
    if (!period || total) throw Error('Wrong report period or misplaced permit row')
    if (r.A === 'Construction Code') {
      if (section || !r.G) throw Error('Missing construction subtotal')
      section = r.G
    } else if (r.A === 'Permit #') {
      if (!section || header || Object.keys(columns).some(k => columns[k] !== r[k]))
        throw Error('Permit report layout changed')
      header = true
    } else if (r.A === 'Application Type Total') {
      if (!application || String(application) !== r.G) throw Error('Application subtotal mismatch')
      application = 0
    } else if (r.A === 'Construction Type Total') {
      if (application || !construction || String(construction) !== r.G)
        throw Error('Construction subtotal mismatch')
      construction = 0
      section = ''
      header = false
    } else if (r.A === 'Report Total') {
      if (section || !records.length || String(records.length) !== r.G) throw Error('Report total mismatch')
      total = true
    } else {
      if (!header || !/^[A-Z]+\d{2}-\d+$/.test(r.A) || !r.G?.startsWith('Building/') || !r.T)
        throw Error('Invalid detail row ' + row)
      const issued = parseDate(r.C)
      if (!issued.startsWith(month + '-')) throw Error('Issue date outside report period')
      const fields = Object.fromEntries(Object.keys(columns).map(k => [k, r[k] || '']))
      records.push({ row, section, fields, issued, final: r.D ? parseDate(r.D) : null })
      application++
      construction++
    }
  }
  if (!total) throw Error('Missing report total')
  return records
}

export async function assemble({ sources, tools, emit }) {
  const seen = new Set()
  for (const input of sources.monthly_reports) {
    const [capture] = input.captures
    const m = /^permits-(\d{4})-(0[1-9]|1[0-2])$/.exec(capture?.name)
    const path = /^https:\/\/www\.pinal\.gov\/DocumentCenter\/View\/\d+\/-?([A-Za-z]+)-Pe(?:r)?mit-Excel(?:-File)?$/.exec(capture?.request?.url)
    if (input.captures.length !== 1 || !m || !path || months[+m[2] - 1] !== path[1] ||
        capture.request.method !== 'GET') throw Error('Unexpected monthly permit workbook')
    const day = new Date(Date.UTC(+m[1], +m[2], 0)).getUTCDate()
    const title = path[1] + ' 1, ' + m[1] + ' - ' + path[1] + ' ' + day + ', ' + m[1]
    for (const record of permits(tools, capture, capture.name.slice(8), title)) {
      const record_key = record.issued + '-' + record.fields.A
      if (seen.has(record_key)) throw Error('Duplicate permit and issue date')
      seen.add(record_key)
      await emit({
        record_key,
        captures: [{
          name: 'permit', type: 'json', json: record,
          provenance: { from: capture, member: sheet, row: record.row },
        }],
      })
    }
  }
  if (!seen.size) throw Error('No monthly permit reports')
}
