import ocr from 'ocr'
const origin = 'https://www.hartselle.org'
const route =
  /^\/DocumentCenter\/View\/[1-9]\d*\/BP-(\d\d?)-(\d\d?)-(\d\d)-to-(\d\d?)-(\d\d?)-(\d\d)$/i
function day(m, d, y) {
  const s = [y, m.padStart(2, '0'), d.padStart(2, '0')].join('-')
  if (new Date(s).toISOString().slice(0, 10) !== s) throw invalidSourceRecord;
  return s
}
function period(path) {
  const [, m, d, y, n, e, z] = route.exec(path)
  const from = day(m, d, '20' + y),
    to = day(n, e, '20' + z)
  if (Date.parse(to) - Date.parse(from) !== 4 * 86400000 || new Date(from).getUTCDay() !== 1)
    throw invalidSourceRecord;
  return [from, to]
}
// RICOH weekly scans have fine type against ruled lines. Render the same scan
// at two scales by adding white margin in memory. Keep original bytes intact.
function scans(bytes) {
  if (bytes.length > 1000000) throw Error('Oversized weekly scan')
  const text = Array.from(bytes, (c) => String.fromCharCode(c)).join('')
  const box = '/MediaBox[0 0 720 1008]'
  const i = text.indexOf(box)
  if (
    !text.startsWith('%PDF-') ||
    i < 0 ||
    text.lastIndexOf(box) !== i ||
    !text.includes('/Rotate 270')
  )
    throw Error('Unsupported weekly scan format')
  return [1010, 1040].map((height) => {
    const b = Buffer.from(bytes)
    b.set(Buffer.from('/MediaBox[0 0 720 ' + height + ']'), i)
    const pages = ocr(b, { engines: true })
    if (pages.length !== 1 || !pages[0].vision || !pages[0].livetext)
      throw Error('Need one-page Vision and Live Text readings')
    return pages[0]
  })
}
function report(bytes, path) {
  const [start, end] = period(path)
  const reads = scans(bytes)
  const views = reads.map(({ vision, livetext }) => {
    const header = /ISSUED DATES: (\d+\/\d+\/\d{4}) THRU (\d+\/\d+\/\d{4})/.exec(vision)
    const count = Number(/NUMBER OF PROJECTS: (\d+)\b/.exec(vision)?.[1])
    if (
      !header ||
      day(...header[1].split('/')) !== start ||
      day(...header[2].split('/')) !== end ||
      !vision.includes('PROJECT VALUATION AND FEE REPORT') ||
      !vision.includes('PROJECT ISSUE DATE NAME LOCATION CONTRACTOR DESCRIPTION') ||
      !Number.isSafeInteger(count) ||
      !count
    )
      throw invalidSourceRecord;
    const lines = vision.split('\n')
    const projects = lines.flatMap((line, j) => {
      const m = /^(20\S+) (\d{1,2}\/\d{1,2}\/\d{4})[^0-9 ]* (.+)$/.exec(line)
      if (!m) return []
      const issued = day(...m[2].split('/'))
      if (issued < start || issued > end) throw Error('Project outside report dates')
      return [{ id: m[1], issued, row: m[3], segment: lines[j + 1] }]
    })
    const ids = livetext
      .split('\n')
      .filter((l) => /^20\S+ /.test(l))
      .map((l) => l.split(' ')[0])
    if (projects.length !== count || ids.length !== count) throw Error('Unresolved project count')
    return projects.map((p, j) => ({ ...p, other: ids[j] }))
  })
  if (views[0].length !== views[1].length) throw Error('Conflicting totals')
  const seen = new Set()
  return views[0].map((p, j) => {
    const q = views[1][j]
    const numbers = [p.id, p.other, q.id, q.other]
      .map((s) => /^(\d{8})[^0-9]*$/.exec(s)?.[1])
      .filter(Boolean)
    const number = numbers[0]
    if (
      !number ||
      numbers.some((v) => v !== number) ||
      seen.has(number) ||
      p.issued !== q.issued ||
      !number.startsWith(p.issued.slice(0, 4))
    )
      throw Error('Ambiguous permit identity')
    seen.add(number)
    return { number, issued: p.issued, views: [p, q] }
  })
}
function details(project) {
  if (!project) throw Error('Missing project')
  const rows = project.views.map(({ row, segment }) => {
    // Only accept a single numbered street in LOCATION. Reject extra tokens,
    // possible units and truncated locations instead of dropping information.
    const m =
      /^[A-Z .,‘'-]+? ([1-9]\d{0,5}) ([A-Z][A-Z '-]*?) (ST|DR|RD|LN|CIR|CT|AVE|PL|BLVD|WAY)(?: (SE|SW|NE|NW|N|E|S|W))? (?:([A-Z]{3,10}) )?(?:RESIDENTIAL|COMMERCIAL|NEW RESIDENTIAL|NEW COMMERCIAL|ROOF) /.exec(
        row,
      )
    const highway =
      /^[A-Z .,'-]+? ([1-9]\d{0,5}) (HWY \d+)() (SE|SW|NE|NW|N|E|S|W) ([A-Z]{3,10}) (?:RESIDENTIAL|COMMERCIAL) /.exec(
        row,
      )
    const a = m || highway
    if (
      !a ||
      /\b(?:UNKNOWN|NONE|TEST|TBD|UNASSIGNED|VACANT|NULL|NA|UNK|INVALID|NO NAME|NOT ASSIGNED|MULTIPLE|PENDING|PLACEHOLDER|APT|UNIT|STE|BLDG|LOT|SUITE|TRLR|REDACTED|CONFIDENTIAL)\b|#/.test(
        row,
      ) ||
      /^(?:X+|N|S|E|W|NE|NW|SE|SW)$/.test(a[2])
    )
      throw invalidSourceRecord;
    const address = {
      street_number: a[1],
      street_name: a[2],
      street_suffix_type: a[3] ? a[3][0] + a[3].slice(1).toLowerCase() : null,
      street_pre_directional_text: null,
      street_post_directional_text: a[4] || null,
      route_number: highway ? a[2].split(' ')[1] : null,
      unit_identifier: null,
      city_name: null,
      postal_code: null,
      plus_four_postal_code: null,
      state_code: 'AL',
      county_name: 'Morgan',
      country_code: 'US',
    }
    const codes = [
      [/^HVAC-RES .*HVAC/, 'MechanicalHVAC'],
      [/^ELE-RES .*ELECT/, 'Electrical'],
      [/^PLB-RES .*PLUMB/, 'Plumbing'],
      [/^ROOF-RES .*ROOF/, 'Roofing'],
      [/^DEMO-RES .*DEMO/, 'Demolition'],
      [/^06-RESGAR .*GARAGE/, 'ResidentialConstruction'],
      [/^25-\S+ .*COMMERCIAL STORAGE/, 'CommercialConstruction'],
      [/^01-NEWRES .*NEW RESIDENTIAL BUILDING/, 'ResidentialConstruction'],
      [/^21-NEWCOM .*NEW COMMERCIAL BUILDING/, 'CommercialConstruction'],
    ]
    const type = codes.find(([re]) => re.test(segment))?.[1]
    if (!type) throw Error('Unsupported project segment')
    const action =
      type === 'Demolition'
        ? 'Remove'
        : /NEW (RESIDENTIAL|COMMERCIAL) BUILDING/.test(segment)
          ? 'New'
          : /ROOF CONVERSION/.test(segment)
            ? 'Alteration'
            : null
    return { address, type, action }
  })
  if (JSON.stringify(rows[0]) !== JSON.stringify(rows[1]))
    throw invalidSourceRecord;
  return rows[0]
}
async function mapPreparedRecord({ input, readCaptureBytes, writeJson, writeRelationship }) {
  const captures = input.captures.captures
  const request = captures[0]?.request
  if (
    captures.length !== 1 ||
    captures[0].name !== 'report' ||
    request?.method !== 'GET' ||
    Object.keys(request).sort().join() !== 'method,url' ||
    !request.url.startsWith(origin) ||
    !route.test(request.url.slice(origin.length)) ||
    !input.capture_documents?.report
  )
    throw invalidSourceRecord;
  const rows = report(await readCaptureBytes('report'), request.url.slice(origin.length))
  const p = rows.find((p) => p.number === input.captures.request_identifier)
  const { address, type, action } = details(p)
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_to_' + to })
  const req = 'source_http_request'
  await writeJson(req, request)
  await link('source_http_request_has_source_document', req, input.capture_documents.report)
  const key = 'property_improvement'
  for (const [name, data] of Object.entries({
    normalized_address: address,
    property_improvement: {
      permit_number: p.number,
      permit_issue_date: p.issued,
      improvement_status: 'Permitted',
      improvement_type: type,
      improvement_action: action,
      contractor_type: null,
      completion_date: null,
    },
    file: {
      name: 'Hartselle building permits ' + p.number,
      original_url: request.url,
      file_format: 'pdf',
      document_type: 'BuildingPermit',
    },
  })) {
    await writeJson(name, data)
    await link(name + '_has_source_http_request', name, req)
  }
  await link('property_improvement_has_address', key, 'normalized_address')
  await link('property_improvement_has_file', key, 'file')
}

const invalidSourceRecord = Symbol("invalidSourceRecord")


export async function handler(context) {
  const archive = context.input?.captures
  if (!Array.isArray(archive?.captures)) return context.block('UNSUPPORTED_CAPTURE_FORMAT')
  if (!archive.captures.length) return context.reject('MISSING_CAPTURE')
  if (archive.captures.some(c => !c?.name || !c.request) ||
      new Set(archive.captures.map(c => c.name)).size !== archive.captures.length) {
    return context.reject('INVALID_CAPTURE_METADATA')
  }
  const input = context.input

  // Validate the complete record before any host writes. Host failures propagate.
  const pending = []
  try {
    await mapPreparedRecord({
      ...context, input,
      writeJson: (...args) => { pending.push(['writeJson', args]) },
      writeRelationship: (...args) => { pending.push(['writeRelationship', args]) },
    })
  } catch (error) {
    if (error === invalidSourceRecord) return context.reject('INVALID_SOURCE_EVIDENCE')
    throw error
  }
  for (const [method, args] of pending) await context[method](...args)
}
