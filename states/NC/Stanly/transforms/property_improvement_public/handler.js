const clean = (x) =>
  String(x ?? '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, ' ')
const missing =
  /\b(?:UNKNOWN|UNK|NULL|NONE|NA|TBD|UNASSIGNED|UNNAMED|NOT ASSIGNED|NO ADDRESS|NO NAME|MULTIPLE|VACANT|UNDEFINED|NOT AVAILABLE|NO SITUS|PO BOX|P O BOX|AND|OR|UNADDRESSED|UNAVAILABLE|TBA)\b/
function unitId(value) {
  const unit = clean(value).replace(/^(?:UNIT |APT |SUITE |STE |#)\s*/, '')
  if (!/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(unit) || /^0+$/.test(unit) || missing.test(unit))
    throw invalidSourceRecord;
  return unit
}
function address(raw) {
  const line = clean(raw)
  if (typeof raw !== 'string' || missing.test(line) || /[\r\n]/.test(raw))
    throw Error('Missing or ambiguous property address')
  const unit = / (?:UNIT |STE |SUITE |APT |#)\s*([A-Z0-9-]+)$/.exec(line)
  const words = (unit ? line.slice(0, unit.index) : line).split(' ')
  const number = words.shift(),
    dir = /^(N|S|W|E|NE|NW|SE|SW)$/
  const pre = dir.test(words[0]) ? words.shift() : null
  const post = dir.test(words.at(-1)) ? words.pop() : null
  const last = words.pop()
  const suffix =
    last === 'TR'
      ? 'Trl'
      : 'St Rd Ave Dr Ln Cir Ct Blvd Trl Hwy Way Pl Ter Path Loop Pkwy Ext Run Aly Cv Pt Bnd Sq'
          .split(' ')
          .find((s) => s.toUpperCase() === last)
  const name = words.join(' ')
  if (
    !/^[1-9]\d{0,5}[A-Z]?$/.test(number) ||
    !suffix ||
    !/^[A-Z][A-Z0-9 '-]*$/.test(name) ||
    (/\b(?:UNIT|APT|SUITE|STE|BOX|LOT|BLDG|\d+)\b/.test(name) && !/^NC \d+$/.test(name))
  )
    throw invalidSourceRecord;
  return {
    country_code: 'US',
    state_code: 'NC',
    county_name: 'Stanly',
    city_name: null,
    postal_code: null,
    plus_four_postal_code: null,
    street_number: number,
    street_name: name,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    street_suffix_type: suffix,
    unit_identifier: unit ? unitId(unit[1]) : null,
    route_number: null,
  }
}
const log = 'https://public.cdpehs.com/NCENVPBLo/PDF_LOG/ShowPDF_LOGByPropAppTable.aspx'
const view = 'https://public.cdpehs.com/NCENVPBLo/Non_ISD/PDFView.aspx'
function parsedDate(raw) {
  const match = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(raw)
  if (!match) throw Error('Missing well date')
  const date = match[3] + '-' + match[1].padStart(2, '0') + '-' + match[2].padStart(2, '0')
  if (date <= '1900-01-01' || new Date(date).toISOString().slice(0, 10) !== date)
    throw invalidSourceRecord;
  return date
}
function forms(text, id) {
  const cells = Array.from(text.matchAll(/<td class="dfv">([^<>]*)<\/td>/gi), (m) =>
    clean(m[1]).replace(/\.$/, ''),
  )
  const [pin, street, city, state, zip] = cells
  const entries = Array.from(
    text.matchAll(/<td class="ttc">Well Permit<\/td><td class="ttc">([\d/]+)\s*<\/td>/gi),
  )
  if (
    !text.includes('OSW_PROPERTY=' + id + '&amp;ESTTST_CTY=C84"') ||
    !text.includes('Pin Number</td>') ||
    !text.includes('Street Address </td>') ||
    cells.length !== 6 ||
    entries.length !== 1 ||
    !/^[1-9]\d*$/.test(pin) ||
    !city ||
    missing.test(city) ||
    !/^[A-Z][A-Z '-]+$/.test(city) ||
    state !== 'NORTH CAROLINA' ||
    !/^(?!00000|99999)\d{5}$/.test(zip)
  )
    throw invalidSourceRecord;
  const site = address(street)
  site.city_name = city
  site.postal_code = zip
  return { pin, street, site, setup: parsedDate(entries[0][1]) }
}
function verify(page, id, record) {
  const text = page.replace(/\r/g, '').toUpperCase()
  const permit = /\bCDP FILE NUMBER:? *([\d ]+)(?:\n|$)/.exec(text)?.[1].replace(/ /g, '')
  const pin = /\bPIN NUMBER: *([\d ]+)(?:\n|$)/.exec(text)?.[1].replace(/ /g, '')
  if (
    !text.includes('WELL CONSTRUCTION PERMIT') ||
    !text.includes('STANLY COUNTY') ||
    (text.match(/\bCDP FILE NUMBER/g) || []).length !== 1 ||
    (text.match(/\bPIN NUMBER:/g) || []).length !== 1 ||
    id !== permit ||
    pin !== record.pin ||
    /\b(?:VOID|REVOKED|DENIED|CANCELLED)\b/.test(text.replace(/MAY BE REVOKED/g, ''))
  )
    throw invalidSourceRecord;
  const location = text
    .split('PROPERTY LOCATION & SITE INFORMATION')[1]
    ?.split(/APPLICANT EMAIL|DIRECTIONS|WELL CONTRACTOR INFORMATION/)[0]
  if (!location || !location.includes('ADDRESS/ROAD')) throw invalidSourceRecord;
  const lines = location.split('\n').map((s) => clean(s.split('*PROPOSED')[0]).replace(/\.$/, ''))
  const numbered = lines.filter((s) => /^\d+\s/.test(s))
  const place = lines.filter((s) => / NC,? \d{5}$/.test(s))
  if (
    numbered.length !== 1 ||
    numbered[0] !== record.street ||
    place.length !== 1 ||
    place[0].replace(',', '') !== record.site.city_name + ' NC ' + record.site.postal_code
  )
    throw invalidSourceRecord;
  const dates = Array.from(text.matchAll(/DATE OF ISSUE:\s*([\d/]+)/g), (m) => parsedDate(m[1]))
  if (dates.length !== 1 || dates[0] > record.setup || !text.includes('ISSUED BY:'))
    throw invalidSourceRecord;
  return { number: permit, date: dates[0] }
}
async function mapPreparedRecord({
  input,
  readCapture,
  readCaptureBytes,
  ocr,
  writeJson,
  writeRelationship,
}) {
  const { captures, request_identifier: id } = input.captures
  const get = (name) => captures.find((c) => c.name === name)?.request
  const listing = get('forms'),
    pdf = get('permit'),
    q = listing?.multiValueQueryString
  if (
    captures.length !== 2 ||
    typeof id !== 'string' ||
    !/^[1-9]\d+$/.test(id) ||
    listing?.url !== log ||
    pdf?.url !== view ||
    listing.method !== 'GET' ||
    pdf.method !== 'GET' ||
    Object.keys(q || {}).length !== 2 ||
    q.OSW_PROPERTY?.length !== 1 ||
    q.OSW_PROPERTY[0] !== id ||
    q.ESTTST_CTY?.length !== 1 ||
    q.ESTTST_CTY[0] !== 'C84' ||
    Object.keys(pdf.multiValueQueryString || {}).length
  )
    throw invalidSourceRecord;
  const record = forms(await readCapture('forms'), id)
  const bytes = readCaptureBytes('permit')
  const count = bytes.toString().match(/\/Type\s*\/Page\b/g)?.length
  if (count !== 2 && count !== 3) throw Error('Unsupported well permit length')
  const pages = ocr(bytes, { engines: true, pages: count })
  if (pages.length !== count) throw Error('Incomplete well permit OCR')
  const texts = Object.values(pages[0] || {}).filter((t) => clean(t))
  const drawings = Object.values(pages[count - 1] || {})
    .map(clean)
    .filter(Boolean)
  const fileIds = drawings.flatMap((t) =>
    Array.from(t.matchAll(/\bCDP\s*:?\s*(\d+)\b/g), (m) => m[1]),
  )
  const taxIds = drawings.flatMap((t) => Array.from(t.matchAll(/\bTR\s*:\s*(\d+)\b/g), (m) => m[1]))
  if (
    !texts.length ||
    !fileIds.length ||
    drawings.some((t) =>
      /\b(?:WELL CONSTRUCTION PERMIT|VOID|REVOKED|DENIED|CANCELLED)\b/.test(t),
    ) ||
    fileIds.some((v) => v !== id) ||
    taxIds.some((v) => v !== record.pin)
  )
    throw invalidSourceRecord;
  // The longer form has a second numbered permit page before the site drawing.
  if (count === 3) {
    const continuation = Object.values(pages[1] || {})
      .map(clean)
      .filter(Boolean)
    if (
      !taxIds.length ||
      !texts.every((t) => /\bPAGE 1 OF 2\b/.test(clean(t))) ||
      !continuation.length ||
      !continuation.every((t) => {
        const files = Array.from(t.matchAll(/\bCDP FILE NUMBER:? *(\d+)\b/g))
        const pins = Array.from(t.matchAll(/\bPIN NUMBER: *(\d+)\b/g))
        return (
          t.includes('WELL CONSTRUCTION PERMIT') &&
          /\bPAGE 2 OF 2\b/.test(t) &&
          files.length === 1 &&
          files[0][1] === id &&
          pins.length === 1 &&
          pins[0][1] === record.pin &&
          !/\b(?:VOID|REVOKED|DENIED|CANCELLED)\b/.test(t)
        )
      })
    )
      throw invalidSourceRecord;
  }
  const verified = texts.map((t) => verify(t, id, record))
  const issue = new Set(verified.map((v) => v.date))
  if (issue.size !== 1) throw Error('Inconsistent issue date')
  let seq = 0
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + ++seq })
  await writeJson('source_http_request_forms', listing)
  await writeJson('source_http_request_permit', pdf)
  async function put(type, data) {
    await writeJson(type, data)
    for (const source of ['forms', 'permit'])
      await link(type + '_has_source_http_request', type, 'source_http_request_' + source)
  }
  await put('normalized_address', record.site)
  await put('parcel', { parcel_identifier: record.pin })
  // CDP File Number is the jurisdiction record number printed on this permit.
  await put('property_improvement', {
    permit_number: verified[0].number,
    improvement_type: 'WellPermit',
    improvement_status: 'Permitted',
    permit_issue_date: [...issue][0],
    completion_date: null,
    contractor_type: null,
  })
  await link('parcel_has_property_improvement', 'parcel', 'property_improvement')
  await link('property_improvement_has_address', 'property_improvement', 'normalized_address')
  await put('file', {
    name: 'Stanly County well construction permit ' + id,
    original_url: log + '?OSW_PROPERTY=' + id + '&ESTTST_CTY=C84',
  })
  await link('property_improvement_has_file', 'property_improvement', 'file')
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
