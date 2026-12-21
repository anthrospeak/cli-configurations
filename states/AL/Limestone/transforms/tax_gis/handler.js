const url =
  'https://gis.limestonecounty-al.gov/arcgis/rest/services/Limestone_Public_ISV_ReMap/MapServer/103/query'
const query = (id) => ({
  where: ["PID='" + id + "'"],
  outFields: ['*'],
  returnGeometry: ['true'], outSR: ['4326'],
  f: ['json'],
})
function parcel(data, id) {
  const feature = data.features?.[0],
    r = feature?.attributes
  if (
    data.error ||
    data.exceededTransferLimit ||
    data.features?.length !== 1 ||
    !r ||
    r.PID !== id ||
    typeof r.ParcelNo !== 'string' ||
    r.ParcelNo.trim() !== id.replace(/^(..)(..)(..)(.)(...)(...)(...)$/, '$1 $2 $3 $4 $5 $6.$7')
  )
    throw invalidSourceRecord;
  if (
    r.RetiredByRecord ||
    !/^[1-9]\d*[A-Z]? +\S/.test(r.PropertyAddr1?.trim() || '') ||
    (r.PropertyState?.trim() && r.PropertyState.trim() !== 'AL')
  )
    throw Error('Missing Alabama situs')
  return feature
}
const clean = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
const upper = (v) => clean(v).toUpperCase()
function address(street, city, state, zip, mail = false) {
  const line = upper(street).replace(/\./g, '')
  const missing =
    /\b(?:UNKNOWN|UNK|NONE|NULL|UNASSIGNED|UNDEVELOPED|UNDEFINED|UNDETERMINED|UNNUMBERED|UNLOCATED|TO BE ASSIGNED|NOT APPLICABLE|PLACEHOLDER|NO ADDRESS AVAILABLE|UNAVAILABLE|NOT ASSIGNED|PENDING|NO NAME|NO NUMBER|UNNAMED|TBD|TO BE DETERMINED|VACANT|UNADDRESSED|NOT AVAILABLE|NO (?:SITUS|ADDRESS|STREET)|N\/?A|BOX|TEST|INVALID|MULTIPLE|TBA|MISSING|NOT PROVIDED|UNLISTED|NONAME|REDACTED|NA|CONFIDENTIAL|X{2,})\b/
  const place = upper(city),
    region = upper(state)
  const postal = /^(?!00000|99999)(\d{5})(?:-?(\d{4}))?$/.exec(clean(zip))
  const parsed =
    /^([1-9]\d*[A-Z]?) (.+?)(?: (?:#|UNIT |APT |SUITE |STE )\s*#?([A-Z0-9]+(?:-[A-Z0-9]+)?))?$/.exec(
      line,
    )
  if (
    !parsed ||
    /^9{5,}$/.test(parsed[1]) ||
    missing.test(line) ||
    missing.test(place) ||
    !/^[A-Z][A-Z '-]+$/.test(place) ||
    (!mail && / (?:AL|TN|GA|FL|MS)$/.test(place)) ||
    !postal ||
    (!mail && !/^35[678]/.test(postal[1])) ||
    !(mail ? /^[A-Z]{2}$/.test(region) : region === 'AL') ||
    /^(?:0+|UNIT|APT|STE|SUITE|X+)$/.test(parsed[3])
  )
    throw invalidSourceRecord;
  const parts = parsed[2].split(' ')
  const dir = /^(?:N|S|E|W|NE|NW|SE|SW)$/
  const post = dir.test(parts.at(-1)) ? parts.pop() : null
  const pre = parts.length > 2 && dir.test(parts[0]) ? parts.shift() : null
  const full = {
    AVENUE: 'AVE',
    STREET: 'ST',
    BOULEVARD: 'BLVD',
    HIGHWAY: 'HWY',
    ROAD: 'RD',
    LANE: 'LN',
    DRIVE: 'DR',
    COURT: 'CT',
    CIRCLE: 'CIR',
    PLACE: 'PL',
    PARKWAY: 'PKWY',
    TERRACE: 'TER',
    TRAIL: 'TRL',
  }
  const suffix =
    'Ave Rd St Ln Dr Ct Cir Blvd Pl Pkwy Ter Trl Hwy Vlg Way Cv Loop Path Pass Run Trce Xing Sq Pt Aly Row Walk Rdg Grv Bnd Gln Hts Pike Vw Park Plz'
      .split(' ')
      .find((s) => upper(s) === (full[parts.at(-1)] || parts.at(-1)))
  if (suffix) parts.pop()
  const name = parts.join(' ')
  if (
    !/^[A-Z0-9][A-Z0-9 '-]*$/.test(name) ||
    !/[A-Z]/.test(name) ||
    /\b(?:APT|UNIT|STE|SUITE|LOT|BLDG|TRLR|AND|OR|N|S|E|W|NE|NW|SE|SW)\b/.test(name) ||
    (!suffix && !/^(?:(?:STATE|COUNTY|US|AL) )?(?:HWY|ROAD|RD|HIGHWAY) \d+[A-Z]?$/.test(name))
  )
    throw invalidSourceRecord;
  return {
    street_number: parsed[1],
    street_name: name,
    street_suffix_type: suffix || null,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    unit_identifier: parsed[3] || null,
    route_number: null,
    city_name: place,
    ...(mail ? {} : { county_name: 'Limestone' }),
    state_code: region,
    country_code: 'US',
    postal_code: postal[1],
    plus_four_postal_code: postal[2] === '0000' ? null : postal[2] || null,
  }
}
async function context({ input, writeJson, writeRelationship }, name) {
  const captures = input.captures.captures
  const request = captures[0]?.request
  if (
    captures.length !== 1 ||
    captures[0].name !== name ||
    request?.method !== 'GET' ||
    !input.capture_documents?.[name]
  )
    throw invalidSourceRecord;
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_to_' + to })
  await writeJson('source_http_request', request)
  await link(
    'source_http_request_has_source_document',
    'source_http_request',
    input.capture_documents[name],
  )
  async function emit(type, data, id = type) {
    await writeJson(id, data)
    await link(type + '_has_source_http_request', id, 'source_http_request')
    return id
  }
  async function put(type, data, id = type) {
    await emit(type, data, id)
    if (type !== 'property')
      await link(
        'property_has_' + (type === 'normalized_address' ? 'address' : type),
        'property',
        id,
      )
  }
  return { request, emit, put, link }
}
async function mapPreparedRecord(ctx) {
  const { request, put, link } = await context(ctx, 'parcel')
  const q = request.multiValueQueryString
  const id = /^PID='((?!0{16})\d{16})'$/.exec(q?.where?.[0])?.[1]
  if (
    !id ||
    request.url !== url ||
    Object.keys(request).some((k) => !['method', 'url', 'multiValueQueryString'].includes(k)) ||
    Object.keys(q).length !== 5 ||
    Object.entries(query(id)).some(([k, v]) => JSON.stringify(q[k]) !== JSON.stringify(v))
  )
    throw invalidSourceRecord;
  const data = JSON.parse(await ctx.readCapture('parcel'))
  const { attributes: r } = parcel(data, id)
  // Some situs city cells contain the ZIP. Never fill from the owner's address.
  const match = /^([A-Z][A-Z '-]*?)(?:,? (AL))?(?: (\d{5}))?$/.exec(
    upper(r.PropertyCity).replace(/, */g, ', '),
  )
  const state = upper(r.PropertyState),
    zip = clean(r.PropertyZip)
  if (
    !match ||
    (match[2] && state && match[2] !== state) ||
    (match[3] && zip && match[3] !== zip.slice(0, 5))
  )
    throw Error('Conflicting property locality')
  const site = address(r.PropertyAddr1, match[1], state || match[2] || 'AL', zip || match[3])
  const label = (value) =>
    /^(?:0+|UNKNOWN|NONE|N\/A|NULL)?$/i.test(clean(value)) ? null : clean(value)
  const names = [...new Set([label(r.SubDiv1), label(r.SubDiv2)].filter(Boolean))]
  await put('property', {
    parcel_identifier: r.PID,
    property_type: 'LandParcel',
    property_legal_description_text: null,
    subdivision: names.join(' / ') || undefined,
  })
  await put('normalized_address', site)
  const locations = new Set()
  for (const i of [1, 2]) {
    const lot = label(r['Lot' + i]),
      block = label(r['Block' + i])
    if ((lot || block) && !locations.has(JSON.stringify([lot, block]))) {
      if (locations.size) throw Error('Multiple distinct lot locations')
      locations.add(JSON.stringify([lot, block]))
      await put(
        'location',
        { lot, block, section: null, township: null, range: null },
        'location_' + i,
      )
    }
  }
  if (!locations.size)
    await put('location', { lot: null, block: null, section: null, township: null, range: null })
  const {
    RecordYear: year,
    TotalLandValue: land,
    TotalImpValue: improvement,
    TotalValue: total,
  } = r
  if (
    !Number.isInteger(year) ||
    year < 1900 ||
    year > 2100 ||
    ![land, improvement, total].every((n) => Number.isFinite(n) && n >= 0) ||
    land + improvement !== total
  )
    throw invalidSourceRecord;
  await put('tax', {
    tax_year: year,
    property_land_amount: land,
    property_building_amount: improvement,
    property_market_value_amount: total,
    monthly_tax_amount: null,
    period_start_date: null,
    period_end_date: null,
  })
  const original_url =
    url +
    '?' +
    Object.entries(q)
      .map(
        ([k, v]) => k + '=' + encodeURIComponent(v[0]).replace(/'/g, '%27').replace(/\*/g, '%2A'),
      )
      .join('&')
  await put('file', { name: 'Limestone County ' + year + ' assessment ' + id, original_url })
  await link('tax_has_file', 'tax', 'file')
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
