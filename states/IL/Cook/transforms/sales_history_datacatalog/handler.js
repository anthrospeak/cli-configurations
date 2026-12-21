const source = 'sales'
// Archived residential sales have their own situs. The newer sales feed has no street.
const url = 'https://datacatalog.cookcountyil.gov/resource/5pge-nu6u.json'
function check(rows, id) {
  if (
    typeof id !== 'string' ||
    !/^\d{14}$/.test(id) ||
    !Array.isArray(rows) ||
    !rows.length ||
    rows.length >= 1001 ||
    rows.some((r) => r.pin !== id)
  )
    throw invalidSourceRecord;
}

const clean = (x) =>
  typeof x === 'string' ? x.trim().toUpperCase().replace(/\s+/g, ' ') : ''
function address(line, unit = null, city = null, zip = null, extra = null) {
  const parts = clean(line).replace(/\./g, '').split(' ')
  const number = parts.shift()
  const direction = /^(N|E|S|W|NE|NW|SE|SW)$/
  const pre =
    parts.length > 1 && direction.test(parts[0]) ? parts.shift() : null
  const post =
    parts.length > 2 && direction.test(parts.at(-1)) ? parts.pop() : null
  const full = {
    STREET: 'ST',
    AVENUE: 'AVE',
    ROAD: 'RD',
    DRIVE: 'DR',
    BOULEVARD: 'BLVD',
    PLACE: 'PL',
    COURT: 'CT',
    LANE: 'LN',
    PARKWAY: 'PKWY',
    TERRACE: 'TER',
  }
  const end = parts.at(-1)
  const suffix =
    'St Ave Rd Dr Blvd Pl Ct Ln Pkwy Ter Cir Way Sq Trl Hwy Plz Path Walk Aly Expy Row Cres Loop'
      .split(' ')
      .find((v) => v.toUpperCase() === (full[end] || end))
  if (suffix) parts.pop()
  const name = parts.join(' ')
  // Reject stray locality or unit text after an apparent suffix.
  if (
    /\S ST /.test(name) ||
    (/\b(AVE|AVENUE|STREET|ROAD|RD|BLVD|LANE|LN|DRIVE|DR|PL|CT|HWY) /.test(
      name,
    ) &&
      !/^AVENUE [A-Z]$/.test(name))
  )
    throw invalidSourceRecord;
  if (
    !/^[1-9]\d*[A-Z]?$/.test(number) ||
    direction.test(name) ||
    /^(?:ST|STREET|AVE|AVENUE|ROAD|RD|DR|DRIVE|CT|BLVD|PL|LN)$/.test(name) ||
    !/[A-Z]/.test(name) ||
    !/^[A-Z0-9 '\-]+$/.test(name) ||
    /\b(APT|STE|SUITE|UNIT|FLOOR|FL|REAR)\b/.test(name) ||
    / \d+$/.test(name) ||
    /\b(UNKNOWN|UNASSIGNED|NOT APPLICABLE|NOT PROVIDED|NO STREET|UNDEVELOPED|ADDRESS PENDING|UNINCORPORATED AREA|UNDISCLOSED|CONFIDENTIAL|MASKED|UNDETERMINED|REDACTED|VACANT|NO ADDRESS|NO NAME|NOT AVAILABLE|UNAVAILABLE|NOT ASSIGNED|UNNAMED|NO SITUS|TBD|NONE|NULL|NA|WITHHELD|MISSING|PLACEHOLDER)\b/.test(
      [name, unit, city].join(' '),
    ) ||
    (unit !== null && !/^[A-Z0-9][A-Z0-9-]*$/.test(unit)) ||
    (city !== null && !/^[A-Z][A-Z '\-]*$/.test(city)) ||
    (zip !== null && !/^60\d{3}$/.test(zip)) ||
    (extra !== null && !/^\d{4}$/.test(extra))
  )
    throw invalidSourceRecord;
  return {
    country_code: 'US',
    state_code: 'IL',
    county_name: 'Cook',
    city_name: city,
    street_number: number,
    street_pre_directional_text: pre,
    street_name: name,
    street_suffix_type: suffix || null,
    street_post_directional_text: post,
    postal_code: zip,
    plus_four_postal_code: extra,
    unit_identifier: unit,
    route_number: null,
  }
}

async function mapPreparedRecord({
  input,
  readCapture,
  writeJson,
  writeRelationship,
}) {
  const captures = input.captures.captures
  if (captures.length !== 1 || captures[0].name !== source)
    throw invalidSourceRecord;
  const req = captures[0].request
  if (req.method !== 'GET' || req.url !== url)
    throw Error('Unexpected source request')
  const data = JSON.parse(await readCapture(source))
  const link = (type, from, to) =>
    writeRelationship({ type, name: 'rel_' + from + '_to_' + to, from, to })
  const emit = async (type, value, key = type) => {
    await writeJson(key, value)
    await link(type + '_has_source_http_request', key, 'source_http_request')
    return key
  }
  await writeJson('source_http_request', req)
  await link(
    'source_http_request_has_source_document',
    'source_http_request',
    input.capture_documents[source],
  )

  const q = req.multiValueQueryString,
    id = q.pin?.[0]
  if (
    Object.keys(q).sort().join() !== '$limit,$order,pin' ||
    q.pin?.length !== 1 ||
    q.$limit?.join() !== '1001' ||
    q.$order?.join() !== 'sale_date DESC,doc_no DESC'
  )
    throw invalidSourceRecord;
  check(data, id)
  const primary = data[0]
  const site = address(primary.addr)
  const latitude = Number(primary.centroid_y),
    longitude = Number(primary.centroid_x)
  if (!(latitude > 41 && latitude < 43 && longitude > -89 && longitude < -87))
    throw invalidSourceRecord;
  const property = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_usage_type: 'Residential',
    property_legal_description_text: null,
  }
  if (/^[1-9]\d+$/.test(primary.bldg_sf)) {
    property.total_area = primary.bldg_sf
    property.build_status = 'Improved'
  }
  await emit('property', property)
  await emit('normalized_address', site)
  await link('property_has_address', 'property', 'normalized_address')
  await emit('location', {
    township: null,
    section: null,
    range: null,
    block: null,
    latitude,
    longitude,
  })
  await link('property_has_location', 'property', 'location')
  const docs = new Set()
  let previous = null
  for (const [i, row] of data.entries()) {
    if (JSON.stringify(address(row.addr)) !== JSON.stringify(site))
      throw invalidSourceRecord;
    const date = row.sale_date?.slice(0, 10)
    if (
      !/^\d{4}-\d\d-\d\dT00:00:00\.000$/.test(row.sale_date) ||
      new Date(date).toISOString().slice(0, 10) !== date ||
      row.sale_year !== date.slice(0, 4) ||
      (previous && date > previous)
    )
      throw invalidSourceRecord;
    previous = date
    if (
      typeof row.doc_no !== 'string' ||
      !/^\d+$/.test(row.doc_no) ||
      docs.has(row.doc_no)
    )
      throw invalidSourceRecord;
    docs.add(row.doc_no)
    const sale = { ownership_transfer_date: date }
    if (row.sale_price != null) {
      if (
        !/^\d+(?:\.\d{1,2})?$/.test(row.sale_price) ||
        Number(row.sale_price) > Number.MAX_SAFE_INTEGER
      )
        throw invalidSourceRecord;
      sale.purchase_price_amount = Number(row.sale_price)
    }
    if (row.pure_market_filter === '1') sale.sale_type = 'TypicallyMotivated'
    const key = await emit('sales_history', sale, 'sales_history_' + (i + 1))
    const file = await emit(
      'file',
      {
        name:
          'Cook County archived residential sale ' +
          date +
          ' (deed ' +
          row.doc_no +
          ')',
        original_url:
          url +
          '?pin=' +
          id +
          '&%24limit=1001&%24order=sale_date%20DESC%2Cdoc_no%20DESC',
      },
      'file_' + (i + 1),
    )
    await link('property_has_file', 'property', file)
    // Sales History allows a single primary sale and a single sale-file link.
    if (!i) {
      await link('property_has_sales_history', 'property', key)
      await link('sales_history_has_file', key, file)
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
