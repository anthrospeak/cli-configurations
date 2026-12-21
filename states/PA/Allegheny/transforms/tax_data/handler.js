const endpoint = 'https://data.wprdc.org/api/3/action/datastore_search'
const clean = (x) =>
  String(x ?? '')
    .trim()
    .replace(/\s+/g, ' ')
const upper = (x) => clean(x).toUpperCase()
const pin = (id) => typeof id === 'string' && /^\d{4}[A-Z]\d{5}[A-Z0-9]{6}$/.test(id)
const missing =
  /\b(?:UNKNOWN|UNASSIGNED|UNNAMED|VACANT|NOT AVAILABLE|NONE|NULL|N\/A|NO ADDRESS|UNDETERMINED|MISSING|TBA|PENDING|NOT APPLICABLE|NO SITUS|NOT ASSIGNED|NO NAME|WITHHELD|UNAVAILABLE|REDACTED|TBD|NA|NOT PROVIDED|UNDEFINED|UNDEVELOPED)\b/
function check(ok, message) {
  if (!ok) throw Error(message)
}
function date(s) {
  check(
    typeof s === 'string' &&
      /^\d{4}-\d\d-\d\d$/.test(s) &&
      s >= '1700-01-01' &&
      s !== '1899-12-30' &&
      s !== '1900-01-01' &&
      s < '2100-01-01' &&
      Number.isFinite(Date.parse(s)) &&
      new Date(s).toISOString().slice(0, 10) === s,
    'Invalid date',
  )
  return s
}
function query(filters, limit) {
  return { resource_id: [resource], filters: [JSON.stringify(filters)], limit: [String(limit)] }
}
function select(data, q) {
  const r = data.result,
    f = JSON.parse(q.filters[0])
  check(
    data.success === true &&
      !data.error &&
      r?.resource_id === resource &&
      Array.isArray(r.records) &&
      r.total === r.records.length &&
      r.total <= Number(q.limit[0]) &&
      Object.keys(r.filters).length === Object.keys(f).length &&
      Object.keys(f).every((k) => JSON.stringify(f[k]) === JSON.stringify(r.filters[k])),
    'Wrong resource, query or incomplete response',
  )
  return r.records
}
function address(num, street, unit, city, state, zip, municipality) {
  const words = street.split(' ')
  const pre = words.length >= 3 && /^(N|S|E|W|NE|SE|NW|SW)$/.test(words[0]) ? words.shift() : null
  const end = words.pop()
  const suffix =
    {
      AV: 'Ave',
      AVENUE: 'Ave',
      STREET: 'St',
      ROAD: 'Rd',
      DRIVE: 'Dr',
      LANE: 'Ln',
      BOULEVARD: 'Blvd',
      COURT: 'Ct',
      TERRACE: 'Ter',
      CIRCLE: 'Cir',
      PLACE: 'Pl',
      TRAIL: 'Trl',
    }[end] ||
    'St Ave Rd Dr Ct Blvd Way Cir Hwy Pl Ln Ter Pkwy Trl Sq Aly Path Run Loop Ext Xing Pt Vw Walk Grv Byp Hts Pass Cv Trce Row Plz Pike Park'
      .split(' ')
      .find((v) => v.toUpperCase() === end)
  const name = words.join(' ')
  check(
    /^[1-9]\d*(?:[A-Z]| 1\/2)?$/.test(num) &&
      suffix &&
      /^[A-Z0-9 '\-]+$/.test(name) &&
      /[A-Z]/.test(name) &&
      !/\b(?:APT|UNIT|SUITE|STE|BLDG|AND|BOX|ADDRESS)\b|\b(?:ST|DR|RD|AVE|LN|BLVD) \d+/.test(name) &&
      !missing.test(street),
    'Invalid or ambiguous street',
  )
  check(
    /^[A-Z][A-Z '\-]*$/.test(city) && !missing.test(city) && state === 'PA' && /^1[56]\d{3}$/.test(zip),
    'Invalid property city, state or ZIP',
  )
  check(
    !unit || (/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(unit) && !missing.test(unit) && !/^0+$/.test(unit)),
    'Invalid property unit',
  )
  const site = {
    country_code: 'US',
    state_code: state,
    county_name: 'Allegheny',
    city_name: city,
    postal_code: zip,
    plus_four_postal_code: null,
    street_number: num,
    street_name: name,
    street_pre_directional_text: pre,
    street_post_directional_text: null,
    street_suffix_type: suffix,
    unit_identifier: unit || null,
    route_number: null,
  }
  if (municipality && !missing.test(municipality))
    site.municipality_name = municipality.replace(/^\d+(?:TH|ND|ST|RD) WARD - /, '')
  return site
}

const resource = '65855e14-549e-4992-b5be-d629afc676fa'
const parcelQuery = (id) => query({ PARID: id }, 2)
function siteOf(r) {
  const f = upper(r.PROPERTYFRACTION)
  check(Object.hasOwn(r, 'PROPERTYUNIT') && (!f || /^(?:[A-Z]|1\/2)$/.test(f)), 'Unresolved fraction or unit')
  return address(
    clean(r.PROPERTYHOUSENUM) + (f === '1/2' ? ' ' : '') + f,
    upper(r.PROPERTYADDRESS),
    upper(r.PROPERTYUNIT),
    upper(r.PROPERTYCITY),
    upper(r.PROPERTYSTATE),
    clean(r.PROPERTYZIP),
    upper(r.MUNIDESC),
  )
}
function parcel(data, id) {
  const rows = select(data, parcelQuery(id))
  check(pin(id) && rows.length === 1 && rows[0].PARID === id, 'Missing or conflicting parcel')
  siteOf(rows[0])
  return rows[0]
}

async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures
  let serial = 0
  const link = (type, from, to) => writeRelationship({ type, name: 'rel_' + ++serial, from, to })
  async function evidence(key, url, q) {
    const c = captures.find((x) => x.name === key),
      r = c?.request,
      actual = r?.multiValueQueryString
    check(
      r?.method === 'GET' &&
        r.url === url &&
        actual &&
        Object.keys(actual).length === Object.keys(q).length &&
        Object.keys(q).every((k) => JSON.stringify(q[k]) === JSON.stringify(actual[k])) &&
        input.capture_documents[key],
      'Conflicting ' + key + ' evidence',
    )
    const ref = 'source_http_request_' + key
    await writeJson(ref, r)
    await link('source_http_request_has_source_document', ref, input.capture_documents[key])
  }
  async function add(type, value, key = type) {
    await writeJson(key, value)
    await link(type + '_has_source_http_request', key, 'source_http_request_parcel')
  }
  async function attach(type, value, key = type) {
    await add(type, value, key)
    await link('property_has_' + (type === 'normalized_address' ? 'address' : type), 'property', key)
  }
  const data = JSON.parse(await readCapture('parcel'))
  const id = data.result?.records?.[0]?.PARID
  const record = parcel(data, id)
  await evidence('parcel', endpoint, parcelQuery(id))

  const r = record,
    title = 'property assessment'
  const use = upper(r.USEDESC)
  const types = {
    'SINGLE FAMILY': 'SingleFamily',
    'TWO FAMILY': '2Units',
    'THREE FAMILY': '3Units',
    'FOUR FAMILY': '4Units',
    'VACANT LAND': 'VacantLand',
    TOWNHOUSE: 'Townhouse',
    CONDOMINIUM: 'Condominium',
    'MOBILE HOME': 'MobileHome',
  }
  const property = {
    parcel_identifier: id,
    property_type: types[use] || 'LandParcel',
    property_legal_description_text:
      [r.LEGAL1, r.LEGAL2, r.LEGAL3].map(clean).filter(Boolean).join(' ') || null,
  }
  const usage = {
    R: 'Residential',
    C: 'Commercial',
    I: 'Industrial',
    G: 'GovernmentProperty',
    F: 'Agricultural',
    U: 'Utility',
  }[r.CLASS]
  if (usage) property.property_usage_type = usage
  const units = { 'SINGLE FAMILY': 1, 'TWO FAMILY': 2, 'THREE FAMILY': 3, 'FOUR FAMILY': 4 }[use]
  if (units) {
    property.number_of_units = units
    property.number_of_units_type = ['', 'One', 'Two', 'Three', 'Four'][units]
  }
  if (use === 'CONDOMINIUM') property.ownership_estate_type = 'Condominium'
  if (use === 'TOWNHOUSE') property.structure_form = 'TownhouseRowhouse'
  if (use === 'VACANT LAND') property.build_status = 'VacantLand'
  if (r.YEARBLT) {
    check(
      Number.isInteger(r.YEARBLT) && r.YEARBLT >= 1600 && r.YEARBLT <= r.TAXYEAR && use !== 'VACANT LAND',
      'Invalid building year',
    )
    property.property_structure_built_year = r.YEARBLT
    property.build_status = 'Improved'
  }
  const sub =
    /^(.+? (?:SUBDIVISION|PLAN|PRD)(?: - PHASE \d+| REVISION NO \d+)?)(?= (?:#?\d+(?:-\d+)?|PT-\d+) LOT\b| (?:LOT|PARCEL) | #?\d+$|$)/.exec(
      property.property_legal_description_text || '',
    )
  if (sub) property.subdivision = sub[1]
  if (use === 'SINGLE FAMILY' && upper(r.STYLEDESC) === 'SEMI DETACHED')
    property.structure_form = 'SingleFamilySemiDetached'

  const site = siteOf(r)
  await add('property', property)
  await attach('normalized_address', site)
  const location = { township: null, range: null, section: null, block: null }
  const lotNumber = /\bLOT (\d+[A-Z]?)\s*=/.exec(property.property_legal_description_text || '')
  if (lotNumber) location.lot = lotNumber[1]
  else {
    const planLot = /\bPLAN #?(\d+) LOT\b/.exec(property.property_legal_description_text || '')
    if (planLot) location.lot = planLot[1]
  }
  await attach('location', location)
  const original_url =
    endpoint +
    '?' +
    Object.entries(parcelQuery(id))
      .map(([k, [v]]) => k + '=' + encodeURIComponent(v))
      .join('&')
  await attach('file', { name: 'Allegheny County ' + title + ' ' + id + '.json', original_url })

  const year = r.TAXYEAR
  check(Number.isInteger(year) && year >= 1900 && year < 2100, 'Missing tax year')
  for (const prefix of ['COUNTY', 'FAIRMARKET', 'LOCAL']) {
    const land = r[prefix + 'LAND'],
      bldg = r[prefix + 'BUILDING'],
      total = r[prefix + 'TOTAL']
    check(
      [land, bldg, total].every((v) => Number.isFinite(v) && v >= 0) && land + bldg === total,
      'Missing or conflicting ' + prefix + ' valuation',
    )
  }
  const tax = {
    tax_year: year,
    monthly_tax_amount: null,
    period_start_date: null,
    period_end_date: null,
    property_building_amount: r.COUNTYBUILDING,
    property_land_amount: r.COUNTYLAND,
    property_assessed_value_amount: r.COUNTYTOTAL,
    property_market_value_amount: r.FAIRMARKETTOTAL,
  }
  if (r.TAXCODE === 'T') {
    tax.county_taxable_value_amount = r.COUNTYTOTAL
    tax.property_taxable_value_amount = r.COUNTYTOTAL
    tax.school_taxable_value_amount = r.LOCALTOTAL
    if (/\bWARD - PITTSBURGH$/.test(upper(r.MUNIDESC))) tax.city_taxable_value_amount = r.LOCALTOTAL
  }
  await attach('tax', tax)
  const homestead = r.HOMESTEADFLAG === 'HOM'
  if (homestead) {
    await add('tax_exemption', { exemption_type: 'Homestead', tax_year: year })
  }

  check(captures.length === 1, 'Unexpected assessment evidence')
  await link('tax_has_file', 'tax', 'file')
  await add('tax_authority', {
    authority_name: 'Allegheny County',
    authority_category: 'County',
    authority_account_identifier: null,
  })
  await link('property_has_tax_authority', 'property', 'tax_authority')
  await link('tax_has_authority', 'tax', 'tax_authority')
  if (homestead) await link('tax_has_exemptions', 'tax', 'tax_exemption')
}




export async function handler(context) {
  const archive = context.input?.captures
  if (!Array.isArray(archive?.captures)) return context.block('UNSUPPORTED_CAPTURE_FORMAT')
  if (!archive.captures.length) return context.reject('MISSING_CAPTURE')
  if (archive.captures.some(c => !c?.name || !c.request) ||
      new Set(archive.captures.map(c => c.name)).size !== archive.captures.length) {
    return context.reject('INVALID_CAPTURE_METADATA')
  }
  // Other consumers use these captures from the same unchanged source archive.
  const other = new Set(["allocation"])
  const captures = archive.captures.filter(capture => !other.has(capture.name.replace(/\d+/g, '#')))
  if (!captures.length) return context.reject('MISSING_REQUIRED_CAPTURE')
  const input = { ...context.input, captures: { ...archive, captures } }
  return mapPreparedRecord({ ...context, input })
}
