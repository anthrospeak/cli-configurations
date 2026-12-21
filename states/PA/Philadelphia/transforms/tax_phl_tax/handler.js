function check(ok, message) {
  if (!ok) throw new Error(message)
}
const clean = (v) =>
  String(v ?? '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, ' ')
const account = (v) => typeof v === 'string' && /^(?!0{9})\d{9}$/.test(v)
const unknown =
  /\b(?:UNKNOWN|UNK|UNASSIGNED|UNNAMED|VACANT|UNAVAILABLE|UNDEFINED|NONE|NULL|NO ADDRESS|NO SITUS|MISSING|PLACEHOLDER|NA|NOT ASSIGNED|NOT AVAILABLE|REDACTED|TBD|PENDING|WITHHELD|NO NAME)\b/
function site(raw, unit, zip) {
  const m = /^([1-9]\d*[A-Z]?(?:-\d+[A-Z]?)?) (.+?)(?: (?:#\s*|UNIT |APT |STE |SUITE )([A-Z0-9-]+))?$/.exec(
    clean(raw),
  )
  check(m && !unknown.test(m[2]), 'Missing or placeholder property street')
  const words = m[2].split(' ')
  const pre = words.length >= 3 && /^(N|S|E|W|NE|NW|SE|SW)$/.test(words[0]) ? words.shift() : null
  const tail = words.pop()
  const suffix =
    'St Ave Blvd Rd Dr Pkwy Ter Ln Way Pl Ct Cir Sq Aly Pike Hwy Walk Trl Row Plz Path Mews Mall Cres Pass Grn Run Park'
      .split(' ')
      .find((x) => x.toUpperCase() === tail)
  const name = words.join(' ')
  check(
    suffix &&
      /^[A-Z0-9 '-]+$/.test(name) &&
      /[A-Z]/.test(name) &&
      !/\b(?:APT|UNIT|STE|SUITE|BLDG|AND|ADDRESS|BOX|N|S|E|W)\b|\b(?:ST|AVE|RD|DR|BLVD) \d/.test(name),
    'Ambiguous street',
  )
  const u = clean(unit) || m[3] || null
  check(
    !u ||
      (/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(u) && !/^0+$/.test(u) && !unknown.test(u) && (!m[3] || m[3] === u)),
    'Conflicting unit',
  )
  const z = /^(191\d{2})(?:-?(\d{4}))?$/.exec(clean(zip))
  check(!clean(zip) || z, 'Invalid situs ZIP')
  return {
    street_number: m[1],
    street_name: name,
    street_pre_directional_text: pre,
    street_suffix_type: suffix,
    street_post_directional_text: null,
    unit_identifier: u,
    city_name: null,
    county_name: 'Philadelphia',
    state_code: 'PA',
    country_code: 'US',
    postal_code: z?.[1] || null,
    plus_four_postal_code: z?.[2] || null,
    route_number: null,
  }
}

const url = 'https://phl.carto.com/api/v2/sql'
function rows(data) {
  check(
    !data.error && Array.isArray(data.rows) && data.total_rows === data.rows.length,
    'Invalid CARTO response',
  )
  return data.rows
}

function opaSite(r) {
  const address = site(r.location, r.unit, r.zip_code)
  const expected = [
    clean(r.house_number) + clean(r.suffix),
    clean(r.street_direction),
    clean(r.street_name),
    clean(r.street_designation),
  ]
    .filter(Boolean)
    .join(' ')
  const base = [
    address.street_number,
    address.street_pre_directional_text,
    address.street_name,
    address.street_suffix_type,
  ]
    .filter(Boolean)
    .join(' ')
    .toUpperCase()
  // OPA state_code can describe an out-of-state mailing address. It is not a situs check.
  check(expected === base, 'Conflicting OPA address fields')
  return address
}

function parcel(data, id) {
  const list = rows(data)
  check(
    account(id) && list.length === 1 && list[0].parcel_number === id,
    'Missing or conflicting OPA account',
  )
  const r = list[0]
  return { r, address: opaSite(r) }
}

// Both endpoints are the City's OPA Properties and Assessment History release.
// Request only this account's own annual schedule, never a tax year inferred from a timestamp.
const scheduleQuery = (id) => ({
  q: ["SELECT * FROM assessments WHERE parcel_number='" + id + "' ORDER BY year DESC"],
})
function schedule(data, id) {
  const list = rows(data)
  check(
    list.length && new Set(list.map((x) => x.year)).size === list.length,
    'Missing or repeated assessment year',
  )
  for (const t of list) {
    check(
      t.parcel_number === id &&
        /^20\d\d$/.test(t.year) &&
        [t.taxable_land, t.taxable_building, t.exempt_land, t.exempt_building, t.market_value].every(
          (n) => Number.isFinite(n) && n >= 0,
        ),
      'Missing or conflicting annual values',
    )
    check(
      Math.abs(t.taxable_land + t.taxable_building + t.exempt_land + t.exempt_building - t.market_value) <
        0.01,
      'Inconsistent market value',
    )
  }
  return list
}

const query = (id) => ({
  q: [
    "SELECT p.*, ST_X(p.the_geom) AS lng, ST_Y(p.the_geom) AS lat FROM opa_properties_public AS p WHERE p.parcel_number='" +
      id +
      "'",
  ],
})
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const caps = input.captures.captures
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + from + '_to_' + to })
  async function evidence(name, q) {
    const matches = caps.filter((c) => c.name === name)
    const req = matches[0]?.request
    const actual = req?.multiValueQueryString
    check(
      matches.length === 1 &&
        req.method === 'GET' &&
        req.url === url &&
        actual &&
        Object.keys(q).length === Object.keys(actual).length &&
        Object.keys(q).every((k) => JSON.stringify(actual[k]) === JSON.stringify(q[k])) &&
        input.capture_documents[name],
      'Capture does not match ' + name + ' query',
    )
    const ref = 'source_http_request_' + name
    await writeJson(ref, req)
    await link('source_http_request_has_source_document', ref, input.capture_documents[name])
  }
  async function add(type, value, key = type, source = 'record') {
    await writeJson(key, value)
    await link(type + '_has_source_http_request', key, 'source_http_request_' + source)
  }

  function file(q, name) {
    return {
      name: name + '.json',
      original_url:
        url +
        '?' +
        Object.entries(q)
          .map(
            ([k, [v]]) =>
              k + '=' + encodeURIComponent(v).replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16)),
          )
          .join('&'),
    }
  }

  const data = JSON.parse(await readCapture('record'))
  const id = data.rows?.[0]?.parcel_number
  const { address, r } = parcel(data, id)
  check(caps.length === 2, 'Unexpected capture count')
  await evidence('record', query(id))
  async function attach(type, value, key = type, source = 'record') {
    await add(type, value, key, source)
    await link('property_has_' + (type === 'normalized_address' ? 'address' : type), 'property', key)
  }
  const property = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: null,
  }

  const title = 'OPA property'
  await add('property', property)
  await attach('normalized_address', address)
  await attach('file', file(query(id), title + ' ' + id))

  const location = { township: null, range: null, section: null, block: null }
  if (r.lat != null || r.lng != null) {
    check(
      Number.isFinite(r.lat) &&
        Number.isFinite(r.lng) &&
        r.lat > 39.8 &&
        r.lat < 40.2 &&
        r.lng > -75.4 &&
        r.lng < -74.9,
      'Invalid Philadelphia point',
    )
    location.latitude = r.lat
    location.longitude = r.lng
  }
  await attach('location', location)

  await attach('tax_authority', {
    authority_name: 'City of Philadelphia',
    authority_category: 'Municipal',
    authority_account_identifier: id,
  })
  const years = schedule(JSON.parse(await readCapture('history')), id)
  await evidence('history', scheduleQuery(id))
  await attach('file', file(scheduleQuery(id), 'OPA assessments ' + id), 'file_history', 'history')
  for (const t of years) {
    const key = 'tax_' + t.year
    const taxable = t.taxable_land + t.taxable_building
    await attach(
      'tax',
      {
        tax_year: Number(t.year),
        monthly_tax_amount: null,
        period_start_date: null,
        period_end_date: null,
        property_assessed_value_amount: t.market_value,
        property_market_value_amount: t.market_value,
        property_building_amount: t.taxable_building + t.exempt_building,
        property_land_amount: t.taxable_land + t.exempt_land,
        property_taxable_value_amount: taxable,
        city_taxable_value_amount: taxable,
        property_exemption_amount: t.exempt_land + t.exempt_building,
      },
      key,
      'history',
    )

    await link('tax_has_file', key, 'file_history')
    if (t === years[0]) await link('tax_has_authority', key, 'tax_authority')

    if (
      t === years[0] &&
      r.homestead_exemption > 0 &&
      r.homestead_exemption <= t.exempt_land + t.exempt_building &&
      ['market_value', 'taxable_land', 'taxable_building', 'exempt_land', 'exempt_building'].every(
        (k) => r[k] === t[k],
      )
    ) {
      await add('tax_exemption', {
        tax_year: Number(t.year),
        exemption_type: 'Homestead',
        exemption_value: r.homestead_exemption,
      })
      await link('tax_exemption_has_source_http_request', 'tax_exemption', 'source_http_request_history')
      await link('tax_has_exemptions', key, 'tax_exemption')
    }
  }
}




async function transformReport(context) {
  const archive = context.input?.captures
  if (!Array.isArray(archive?.captures)) return context.block('UNSUPPORTED_CAPTURE_FORMAT')
  if (!archive.captures.length) return context.reject('MISSING_CAPTURE')
  if (archive.captures.some(c => !c?.name || !c.request) ||
      new Set(archive.captures.map(c => c.name)).size !== archive.captures.length) {
    return context.reject('INVALID_CAPTURE_METADATA')
  }
  const input = context.input
  return mapPreparedRecord({ ...context, input })
}

// Read only this report's captures. Keep original request objects and map
// each local name back to the actual embedded document in the shared ZIP.
export async function handler(context) {
  const archive = context.input?.captures
  if (!Array.isArray(archive?.captures)) return context.block('UNSUPPORTED_CAPTURE_FORMAT')
  const captures = [], names = new Map(), documents = Object.create(null)
  for (const item of archive.captures) {
    const parts = /^([cst]+)-(.+)$/.exec(item?.name)
    if (!parts || !item.request) return context.reject('INVALID_CAPTURE_METADATA')
    if (!parts[1].includes('t')) continue
    const name = parts[2]
    if (names.has(name)) return context.reject('DUPLICATE_CAPTURE')
    names.set(name, item.name)
    documents[name] = context.input.capture_documents?.[item.name]
    captures.push({ ...item, name })
  }
  if (!captures.length) return context.reject('MISSING_REPORT')
  function resolve(name) {
    if (!names.has(name)) throw Error('UNKNOWN_CAPTURE')
    return names.get(name)
  }
  return transformReport({
    ...context,
    input: { ...context.input, capture_documents: documents, captures: { ...archive, captures } },
    readCapture: name => context.readCapture(resolve(name)),
    readCaptureBytes: name => context.readCaptureBytes(resolve(name)),
  })
}
