import ocr from 'ocr'
const origin = 'https://www.hartselle.org'
const route =
  /^\/DocumentCenter\/View\/[1-9]\d*\/BP-(\d\d?)-(\d\d?)-(\d\d)-to-(\d\d?)-(\d\d?)-(\d\d)$/i
function day(m, d, y) {
  const s = [y, m.padStart(2, '0'), d.padStart(2, '0')].join('-')
  if (new Date(s).toISOString().slice(0, 10) !== s) throw Error('Invalid date')
  return s
}
function period(path) {
  const [, m, d, y, n, e, z] = route.exec(path)
  const from = day(m, d, '20' + y),
    to = day(n, e, '20' + z)
  if (Date.parse(to) - Date.parse(from) !== 4 * 86400000 || new Date(from).getUTCDay() !== 1)
    throw Error('Unexpected report dates')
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
      throw Error('Unverified report dates or count')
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
      throw Error('Ambiguous permit location')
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
    throw Error('Conflicting project readings')
  return rows[0]
}
const indexPath = '/170/Building-Permits'
async function get(tools, path) {
  const response = await tools.http.get(origin + path)
  if (response.status !== 200)
    throw Error(
      'Hartselle HTTP ' +
        response.status +
        ' ' +
        path +
        ' ' +
        String(response.headers.location).split('?')[0].slice(0, 95),
    )
  return response
}
async function directory(tools) {
  const html = (await get(tools, indexPath)).text()
  const paths = new Set(
    [...html.matchAll(/href="(\/DocumentCenter\/View\/[^"]+)"/g)]
      .map((m) => m[1])
      .filter((p) => route.test(p)),
  )
  if (!paths.size) throw Error('Missing weekly report index')
  return paths
}
export async function list({ from, to, params = {}, tools, ...extra }) {
  if (
    Object.keys(params).length ||
    Object.keys(extra).length ||
    from > to ||
    [from, to].some(
      (s) =>
        typeof s !== 'string' ||
        !/^20\d\d-\d\d-\d\d$/.test(s) ||
        new Date(s).toISOString().slice(0, 10) !== s,
    )
  )
    throw Error('Expected only dates')
  const paths = await directory(tools)
  const reports = new Set()
  for (let t = Date.parse(from); t <= Date.parse(to); t += 86400000) {
    const date = new Date(t)
    if ([0, 6].includes(date.getUTCDay())) throw Error('Weekly index only covers Monday to Friday')
    const monday = new Date(t - (date.getUTCDay() - 1) * 86400000).toISOString().slice(0, 10)
    const matches = [...paths].filter((p) => {
      const [, m, d, y] = route.exec(p)
      return day(m, d, '20' + y) === monday
    })
    if (matches.length !== 1) throw Error('Missing or ambiguous weekly report')
    reports.add(matches[0])
  }
  const rows = [],
    seen = new Set()
  for (const path of reports) {
    await new Promise((resolve) => setTimeout(resolve, 1100))
    const pdf = await get(tools, path)
    for (const p of report(pdf.body, path)) {
      if (p.issued < from || p.issued > to) continue
      if (seen.has(p.number)) throw Error('Duplicate project number')
      seen.add(p.number)
      rows.push({ report: path, request_identifier: p.number, issued: p.issued })
    }
  }
  return { rows, listed_count: rows.length }
}
export async function fetch({ input, params = {}, tools, ...extra }) {
  if (
    Object.keys(params).length ||
    Object.keys(extra).length ||
    Object.keys(input ?? {})
      .sort()
      .join() !== 'issued,report,request_identifier' ||
    typeof input.report !== 'string' ||
    !route.test(input.report) ||
    typeof input.request_identifier !== 'string' ||
    !/^20\d{6}$/.test(input.request_identifier) ||
    typeof input.issued !== 'string' ||
    !/^20\d\d-\d\d-\d\d$/.test(input.issued)
  )
    throw Error('Expected unchanged Hartselle list row')
  if (!(await directory(tools)).has(input.report)) throw Error('Unpublished report')
  await new Promise((resolve) => setTimeout(resolve, 1100))
  const pdf = await get(tools, input.report)
  const p = report(pdf.body, input.report).find((p) => p.number === input.request_identifier)
  if (!p || p.issued !== input.issued) throw Error('Missing or conflicting issue record')
  details(p)
  await tools.capture.save('report', pdf)
}
