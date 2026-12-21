const clean = (value) =>
  String(value ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
const bad =
  /\b(?:NOT AVAILABLE|NO SITUS|UNDETERMINED|UNDEFINED|UNKNOWN|UNNAMED|UNASSIGNED|UNK|NONE|NULL|TBA|TBD|PENDING|TEST|NO ADDRESS|NO STREET|NO NAME|N\/?A|NOT APPLICABLE|VACANT|WITHHELD|UNAVAILABLE|NOT ASSIGNED|PO BOX|REDACTED|MISSING|PLACEHOLDER)\b/
function address(line, city = null, zip = null, unit = null, county = true, allowBare = false) {
  const text = clean(line).replaceAll('.', '')
  const marker = /(?: (?:APT |UNIT |STE |SUITE |# ?)|#)([0-9A-Z-]+)$/
  const inline = marker.exec(text)?.[1]
  unit = clean(unit).replace(/^(?:APT |UNIT |STE |SUITE |# ?)/, '') || null
  if (inline && unit && unit !== inline) throw invalidSourceRecord;
  unit = unit || inline || null
  const parts = text.replace(marker, '').split(' '),
    number = parts.shift()
  const dir = (s) =>
    ({ NORTH: 'N', SOUTH: 'S', EAST: 'E', WEST: 'W' })[s] ||
    (/^(N|S|E|W|NE|NW|SE|SW)$/.test(s) ? s : null)
  const pre = parts.length > 2 ? dir(parts[0]) : null
  if (pre) parts.shift()
  const post = parts.length > 2 ? dir(parts.at(-1)) : null
  if (post) parts.pop()
  const aliases = {
    ROAD: 'Rd',
    STREET: 'St',
    AVENUE: 'Ave',
    DRIVE: 'Dr',
    LANE: 'Ln',
    BOULEVARD: 'Blvd',
    HIGHWAY: 'Hwy',
    COURT: 'Ct',
    CIRCLE: 'Cir',
    PLACE: 'Pl',
    TERRACE: 'Ter',
    PARKWAY: 'Pkwy',
    TRAIL: 'Trl',
    TRACE: 'Trce',
    AV: 'Ave',
  }
  const suffix =
    aliases[parts.at(-1)] ||
    'Rd St Ave Dr Ln Blvd Hwy Ct Cir Pl Ter Pkwy Trl Trce Way Loop Cv Sq Park Pt Run Xing Pass Walk Path Bnd Plz Aly Row Rdg Gln Grv'
      .split(' ')
      .find((s) => s.toUpperCase() === parts.at(-1))
  if (suffix) parts.pop()
  const name = parts.join(' ')
  if (
    !/^[1-9]\d*[A-Z]?$/.test(number) ||
    (!suffix &&
      !(allowBare && parts.length === 1 && /^[A-Z]{3,}$/.test(name)) &&
      !/^RUE [A-Z]+$/.test(name)) ||
    !/^[A-Z0-9 '-]+$/.test(name) ||
    !/[A-Z]/.test(name) ||
    bad.test(text) ||
    parts.some((s) => /^(N|S|E|W|NE|NW|SE|SW|BLDG|APT|UNIT|STE|SUITE|FLOOR)$/.test(s)) ||
    (unit && (!/^[A-Z0-9][A-Z0-9-]*$/.test(unit) || /^0+$/.test(unit) || bad.test(unit))) ||
    (city !== null && (bad.test(city) || !/^[A-Z][A-Z '-]+$/.test(city))) ||
    (zip !== null && !/^\d{5}(?:-\d{4})?$/.test(zip))
  )
    throw invalidSourceRecord;
  return {
    street_number: number,
    street_name: name,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    street_suffix_type: suffix || null,
    unit_identifier: unit,
    route_number: null,
    city_name: city,
    state_code: 'LA',
    postal_code: zip?.slice(0, 5) || null,
    plus_four_postal_code: zip?.slice(6) || null,
    ...(county ? { county_name: 'Jefferson' } : {}),
    country_code: 'US',
  }
}

// JPSO's search balance is not the tax levied. The history dialog labels each year's NetDue as Original Tax Due.
const url = 'https://eservices.jpso.com/PropertyTax/Property/'
const post = (op, json) => ({
  method: 'POST',
  url: url + op,
  headers: { 'content-type': 'application/json' },
  json,
})
function search(id) {
  if (typeof id !== 'string' || !/^\d{10}$/.test(id) || /^0+$/.test(id))
    throw invalidSourceRecord;
  return post('Search', {
    PropertyAddress: '',
    TaxNoticeNumber: [],
    ParcelNumber: [id],
    Options: {
      GroupBy: [],
      itemsPerPage: 10,
      page: 1,
      sortBy: [{ key: 'BillNumber', order: 'asc' }],
    },
  })
}
function detail(record, kind) {
  return post('GetProperty' + kind, {
    BillNumber: record.BillNumber,
    BillYear: record.BillYear,
    Options: {
      GroupBy: [],
      itemsPerPage: 100,
      page: 1,
      sortBy: [{ key: 'TaxYear', order: 'desc' }],
    },
  })
}
function rows(data) {
  if (
    !Array.isArray(data.Records) ||
    data.Records.length !== data.TotalRecords ||
    !data.TotalRecords
  )
    throw Error('Incomplete tax response')
  return data.Records
}
function notice(data, id) {
  const [r, ...others] = rows(data)
  if (
    others.length ||
    r.Parcel !== id ||
    r.BillNumber !== id ||
    !Number.isSafeInteger(r.BillYear) ||
    r.BillYear < 1900 ||
    !r.LegalDescription ||
    !Array.isArray(r.Transactions) ||
    !r.Transactions.length
  )
    throw invalidSourceRecord;
  // The collector concatenates legal description lines without a space at the wrap.
  const legal = clean(r.LegalDescription).replace(/([0-9])PLUS AN UNDIV/g, '$1 PLUS AN UNDIV')
  const condo = /CONDO(?:MINIUM)?\s*UNIT\b/.test(legal)
  const units = [...legal.matchAll(/\bUNIT\s*#?\s*([A-Z0-9-]+)\b/g)].map((m) => m[1])
  if (units.length > 1 || /\bUNITS\b|\bUNIT\s+\S+\s+(?:AND|&|THRU)\b/.test(legal))
    throw Error('Multiple units')
  const site = address(r.MunicipalAddress, null, null, units[0])
  if (
    /CONDO/.test(legal) &&
    (!condo ||
      !site.unit_identifier ||
      !/CONDO(?:MINIUM)?\s*UNIT\s*#?\s*[A-Z0-9-]+ PLUS AN UNDIV/.test(legal))
  )
    throw invalidSourceRecord;
  return { r, site, condo }
}
function dollars(n) {
  if (!Number.isFinite(n) || n < 0 || Math.abs(n * 100 - Math.round(n * 100)) > 0.0001)
    throw Error('Invalid tax amount')
  return Math.round(n * 100)
}
function audit(r, history, millage) {
  const years = new Map()
  for (const item of rows(history)) {
    const { TaxYear: y, BillNumber, Assessment, NetDue } = item
    if (
      clean(BillNumber) !== r.BillNumber ||
      !Number.isInteger(y) ||
      y < 1900 ||
      y > r.BillYear ||
      years.has(y)
    )
      throw invalidSourceRecord;
    dollars(Assessment)
    dollars(NetDue)
    years.set(y, item)
  }
  const current = years.get(r.BillYear)
  if (!current || current.Assessment !== r.Assessment)
    throw Error('Assessment does not agree with notice')
  for (const row of r.Transactions) {
    const y = years.get(row.TaxYear)
    if (
      !y ||
      clean(row.BillNumber) !== r.BillNumber ||
      row.Assessment !== y.Assessment ||
      row.NetDue !== y.NetDue
    )
      throw invalidSourceRecord;
  }
  let mills = 0,
    total = 0
  for (const row of rows(millage)) {
    if (!row.Category || !row.Description || !Number.isFinite(row.Millage) || row.Millage < 0)
      throw invalidSourceRecord;
    mills += row.Millage
    total += dollars(row.Amount)
  }
  if (total !== dollars(current.NetDue))
    throw Error('Millage total does not agree with original levy')
  return { years, rate: Math.round(mills * 10000) / 10000 }
}

function same(a, b) {
  if (a === b) return true
  if (
    !a ||
    !b ||
    typeof a !== 'object' ||
    typeof b !== 'object' ||
    Array.isArray(a) !== Array.isArray(b)
  )
    return false
  return (
    Object.keys(a).length === Object.keys(b).length &&
    Object.keys(a).every((k) => Object.hasOwn(b, k) && same(a[k], b[k]))
  )
}
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures
  if (captures.length !== 3) throw invalidSourceRecord;
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to })
  async function source(name, expected) {
    const req = captures.find((c) => c.name === name)?.request
    if (!same(req, expected)) throw Error('Invalid ' + name + ' request')
    const key = 'source_http_request_' + name
    await writeJson(key, req)
    await link('source_http_request_has_source_document', key, input.capture_documents[name])
    return JSON.parse(await readCapture(name))
  }
  const id = captures.find((c) => c.name === 'parcel')?.request?.json?.ParcelNumber?.[0]
  const { r, site, condo } = notice(await source('parcel', search(id)), id)
  const { years, rate } = audit(
    r,
    await source('history', detail(r, 'History')),
    await source('millage', detail(r, 'Millage')),
  )
  async function emit(type, data, name = type, source = 'parcel') {
    await writeJson(name, data)
    await link(type + '_has_source_http_request', name, 'source_http_request_' + source)
    return name
  }
  const legal = clean(r.LegalDescription)
  await emit('property', {
    parcel_identifier: id,
    property_type: condo ? 'Condominium' : 'LandParcel',
    property_legal_description_text: legal,
  })
  await emit('normalized_address', site)
  await link('property_has_address', 'property', 'normalized_address')
  // JPSO concatenates some lines (e.g. a square number followed by subdivision text).
  // The group requires location even where the legal gives only a tract or condominium unit.
  const plat =
    /^LOTS? ([A-Z0-9-]+(?: (?:THRU )?[A-Z0-9-]+)*?) (?:SQ|BLK|BLOCK|PLOT) ([A-Z0-9-]+)(?: |$)/.exec(
      legal,
    )
  const block = plat && /^(?:[A-Z]|[0-9]+[A-Z]?)$/.test(plat[2]) ? plat[2] : null
  await emit('location', {
    township: null,
    section: null,
    range: null,
    block,
    ...(plat ? { lot: plat[1] } : {}),
  })
  await link('property_has_location', 'property', 'location')
  await emit('file', {
    name: 'Jefferson Parish Sheriff property tax notices',
    original_url: 'https://eservices.jpso.com/PropertyTax/',
  })
  await link('property_has_file', 'property', 'file')
  await emit('tax_authority', {
    authority_name: "Jefferson Parish Sheriff's Office",
    authority_category: 'County',
    authority_account_identifier: null,
  })
  await link('property_has_tax_authority', 'property', 'tax_authority')
  for (const [year, row] of years) {
    const current = year === r.BillYear
    const key = await emit(
      'tax',
      {
        tax_year: year,
        yearly_tax_amount: row.NetDue,
        property_assessed_value_amount: row.Assessment,
        property_building_amount: null,
        period_start_date: null,
        period_end_date: null,
        monthly_tax_amount: null,
        ...(current ? { millage_rate: rate } : {}),
      },
      'tax_' + year,
      'history',
    )
    await link('property_has_tax', 'property', key)
    await link('tax_has_file', key, 'file')
    if (!current) continue
    await link('tax_has_authority', key, 'tax_authority')
    await link('tax_has_source_http_request', key, 'source_http_request_parcel')
    await link('tax_has_source_http_request', key, 'source_http_request_millage')
    // HEX savings are tax savings, not a reduction of assessed value.
    if (r.HexSavings > 0) {
      await emit('tax_exemption', { tax_year: year, exemption_type: 'Homestead' })
      await link('tax_has_exemptions', key, 'tax_exemption')
    }
  }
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
