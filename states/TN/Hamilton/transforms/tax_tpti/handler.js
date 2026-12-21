const clean = (x) =>
  String(x ?? '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, ' ')
const suffix = {
  RD: 'Rd',
  ROAD: 'Rd',
  DRIVE: 'Dr',
  DR: 'Dr',
  ST: 'St',
  STREET: 'St',
  LN: 'Ln',
  LANE: 'Ln',
  WAY: 'Way',
  BLVD: 'Blvd',
  AVE: 'Ave',
  AV: 'Ave',
  AVENUE: 'Ave',
  CT: 'Ct',
  COURT: 'Ct',
  CIR: 'Cir',
  CIRCLE: 'Cir',
  PL: 'Pl',
  PLACE: 'Pl',
  TRL: 'Trl',
  TRAIL: 'Trl',
  TER: 'Ter',
  TERRACE: 'Ter',
  PKWY: 'Pkwy',
  PARKWAY: 'Pkwy',
  HWY: 'Hwy',
  HIGHWAY: 'Hwy',
  PIKE: 'Pike',
  LOOP: 'Loop',
  XING: 'Xing',
  CV: 'Cv',
  PT: 'Pt',
  TRCE: 'Trce',
  RUN: 'Run',
  PATH: 'Path',
  SQ: 'Sq',
  WALK: 'Walk',
  RDG: 'Rdg',
  BND: 'Bnd',
}
const bad =
  /\b(?:UNAVAILABLE|UNADDRESSED|UNASSIGNED|UNKNOWN|UNK|UNNAMED|NONE|NULL|N\/?A|TBD|TBA|PENDING|TEST|PLACEHOLDER|VACANT|NOT (?:ASSIGNED|AVAILABLE)|NO ADDRESS|INVALID|UNDEFINED|UNDETERMINED)\b/
function site(value) {
  const raw = clean(value)
  const m =
    /^([1-9]\d*[A-Z]?) ([A-Z0-9][A-Z0-9 '-]*?)(?: (?:UNIT |APT |STE |SUITE |# ?)([A-Z0-9-]+)| (\d+[A-Z]?))?$/.exec(
      raw,
    )
  if (!m || bad.test(raw)) throw Error('Missing or invalid property address')
  const parts = m[2].split(' '),
    unit = m[3] || m[4] || null
  const dir = /^(?:N|S|W|E|NE|NW|SE|SW)$/
  const post = parts.length > 2 && dir.test(parts.at(-1)) ? parts.pop() : null
  const type = suffix[parts.pop()]
  const pre = parts.length > 1 && dir.test(parts[0]) ? parts.shift() : null
  const name = parts.join(' ')
  if (
    !type ||
    !/[A-Z]/.test(name) ||
    /\b(?:UNIT|APT|STE|SUITE|BOX|BLDG|LOT|AND|OR|\d+)\b/.test(name) ||
    parts.some((p) => dir.test(p)) ||
    (unit && !/^(?!0+$)[A-Z0-9]+(?:-[A-Z0-9]+)?$/.test(unit))
  )
    throw invalidSourceRecord;
  return {
    country_code: 'US',
    state_code: 'TN',
    county_name: 'Hamilton',
    city_name: null,
    postal_code: null,
    plus_four_postal_code: null,
    street_number: m[1],
    street_name: name,
    street_suffix_type: type,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    unit_identifier: unit,
    route_number: null,
  }
}

const base = 'https://tpti.hamiltontn.gov/AppFolder/'
const pattern = /^(\d{3}[A-Z]?) ([A-Z]?) (\d{3}(?:\.\d{2})?)$/
const decode = (s) =>
  s
    .replace(/&nbsp;|&#160;/gi, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/<[^>]+>/g, ' ')
    .trim()
    .replace(/\s+/g, ' ')
function field(html, key) {
  const found = [
    ...html.matchAll(
      new RegExp('<span id="ctl00_MainContent_lbl' + key + '"[^>]*>([\\s\\S]*?)</span>', 'g'),
    ),
  ]
  if (found.length !== 1) throw Error('Missing or duplicate Trustee ' + key)
  return decode(found[0][1])
}
function rows(html) {
  return [...html.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)].map((m) =>
    [...m[1].matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi)].map((c) => c[1]),
  )
}
function summary(html, pmuid, id) {
  const grid = field(html, 'StateGrid'),
    address = site(field(html, 'PropAddress'))
  if (grid !== clean(id) || !html.includes('action="./Trustee_PropertyInfo.aspx?pmuid=' + pmuid + '"'))
    throw invalidSourceRecord;
  const bills = []
  for (const cells of rows(html)) {
    const m = /href='Trustee_TaxBill.aspx\?pmuid=(\d+)&tbuid=(\d+)'/.exec(cells[0] || '')
    if (!m) continue
    const [, year, label, , type, use] = cells.map(decode)
    const pickup = label?.endsWith(' P')
    const number = pickup ? label.slice(0, -2) : label
    const tag = pickup ? year + 'p' + number : year
    if (
      cells.length !== 9 ||
      m[1] !== pmuid ||
      !/^\d{4}$/.test(year) ||
      +year < 1900 ||
      +year > new Date().getUTCFullYear() + 1 ||
      !/^\d+$/.test(number) ||
      type !== 'Real Property' ||
      bills.some((b) => b.tag === tag || b.uid === m[2] || (b.year === year && b.number === number))
    )
      throw invalidSourceRecord;
    bills.push({ year, tag, pickup, number, use, uid: m[2] })
  }
  if (!bills.length || bills.length !== (html.match(/Trustee_TaxBill.aspx\?/g) || []).length)
    throw Error('Incomplete tax bill history')
  return { bills, grid, address }
}
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const caps = input.captures.captures
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to })
  const requests = {}
  for (const c of caps) {
    if (!input.capture_documents?.[c.name] || requests[c.name] || c.request.method !== 'GET')
      throw Error('Missing or invalid source capture')
    requests[c.name] = c.request
    const key = 'source_http_request_' + c.name
    await writeJson(key, c.request)
    await link('source_http_request_has_source_document', key, input.capture_documents[c.name])
  }
  async function emit(type, value, key = type, ...refs) {
    await writeJson(key, value)
    for (const ref of refs) await link(type + '_has_source_http_request', key, 'source_http_request_' + ref)
  }

  const q = requests.index?.multiValueQueryString
  const pmuid = q?.pmuid?.[0]
  if (
    !/^\d+$/.test(pmuid) ||
    q.pmuid.length !== 1 ||
    Object.keys(q).length !== 1 ||
    requests.index.url !== base + 'Trustee_PropertyInfo.aspx'
  )
    throw Error('Invalid property index request')
  const html = await readCapture('index')
  const id = /<span id="ctl00_MainContent_lblStateGrid">([^<]+)<\/span>/.exec(html)?.[1].trim()
  if (!pattern.test(id)) throw invalidSourceRecord;
  const { bills, grid, address } = summary(html, pmuid, id)
  if (caps.length !== 1 + bills.length) throw Error('Incomplete Trustee history')
  const money = (s) => {
    if (!/^\$(?:\d+|\d{1,3}(?:,\d{3})+)\.\d{2}$/.test(s)) throw Error('Invalid Trustee amount')
    return Number(s.slice(1).replace(/,/g, ''))
  }
  const current = bills.filter((b) => !b.pickup).reduce((a, b) => (a.year > b.year ? a : b))
  let legal = null
  for (const b of bills) {
    const key = 'bill' + b.tag,
      r = requests[key],
      params = r?.multiValueQueryString
    if (
      r?.url !== base + 'Trustee_TaxBill.aspx' ||
      Object.keys(params).length !== 2 ||
      params.pmuid?.join() !== pmuid ||
      params.tbuid?.join() !== b.uid
    )
      throw Error('Conflicting Trustee request')
    const h = await readCapture(key)
    if (
      !h.includes('action="./Trustee_TaxBill.aspx?pmuid=' + pmuid + '&amp;tbuid=' + b.uid + '"') ||
      field(h, 'StateGrid') !== grid ||
      field(h, 'BillYear') !== b.year ||
      field(h, 'BillNum') !== b.number ||
      field(h, 'BillType') !== 'Real Property'
    )
      throw invalidSourceRecord;
    // The history is indexed by parcel. Earlier bills may predate assignment of a house number.
    const street = clean(field(h, 'PropAddress'))
    if (b === current) {
      if (JSON.stringify(site(street)) !== JSON.stringify(address))
        throw invalidSourceRecord;
      legal =
        field(h, 'LegalDesc')
          .replace(/(?:^| )[1-4]\.(?= |$)/g, ' ')
          .trim()
          .replace(/\s+/g, ' ') || null
    } else if (
      /^\d+[A-Z]? /.test(street) &&
      !/^0+ /.test(street) &&
      JSON.stringify(site(street)) !== JSON.stringify(address)
    )
      throw invalidSourceRecord;
    const charges = rows(h)
      .map((c) => c.map(decode))
      .filter((c) => c[1] === 'Tax Billing' && c[2] === 'County Tax')
    const tax = {
      tax_year: +b.year,
      property_assessed_value_amount: money(field(h, 'Assmt')),
      property_building_amount: null,
      monthly_tax_amount: null,
      period_start_date: null,
      period_end_date: null,
    }
    if (!b.pickup && charges.length === 1 && !/Tax Adjustment/i.test(h))
      tax.yearly_tax_amount = money(charges[0].at(-1))
    const name = 'tax_' + b.tag,
      file = 'file_' + b.tag
    await emit('tax', tax, name, key, 'index')
    await emit(
      'file',
      {
        name: 'Hamilton County tax bill ' + b.number + ' (' + b.year + ')',
        original_url: r.url + '?pmuid=' + pmuid + '&tbuid=' + b.uid,
      },
      file,
      key,
    )
    await link('tax_has_file', name, file)
  }
  const property = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: legal,
  }
  if (current.use === 'Farms') property.property_usage_type = 'Agricultural'
  const sub = /^LT \d+[A-Z]? (.+?) (?:SUB )?PB\s*\d/.exec(clean(legal))
  if (sub && !/\b(?:BLK|SEC|PT|LTS|TRACT)\b/.test(sub[1])) property.subdivision = sub[1]
  if (['Residential', 'Agricultural', 'Commercial', 'Industrial'].includes(current.use))
    property.property_usage_type = current.use
  await emit('property', property, 'property', 'index', 'bill' + current.year)
  for (const b of bills) {
    await link('property_has_tax', 'property', 'tax_' + b.tag)
    await link('property_has_file', 'property', 'file_' + b.tag)
  }
  await emit('normalized_address', address, 'normalized_address', 'index', 'bill' + current.year)
  await link('property_has_address', 'property', 'normalized_address')
  await emit(
    'location',
    {
      lot: /^LT\s+(\d+[A-Z]?)\b/.exec(clean(legal))?.[1] ?? null,
      block: null,
      range: null,
      township: null,
      section: null,
    },
    'location',
    'bill' + current.year,
  )
  await link('property_has_location', 'property', 'location')
  await emit(
    'tax_authority',
    {
      authority_name: 'Hamilton County Trustee',
      authority_category: 'County',
      authority_account_identifier: null,
    },
    'tax_authority',
    'index',
  )
  await link('property_has_tax_authority', 'property', 'tax_authority')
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
