const layer = 'https://maps.fayetteville-ar.gov/server/rest/services/Land_Records/MapServer/0/query'
const tidy = (s) =>
  String(s ?? '')
    .trim()
    .replace(/\s+/g, ' ')
const valid = (id) => typeof id === 'string' && /^(?!000-00000-000)\d{3}-\d{5}-\d{3}$/.test(id)
function query(id) {
  return {
    where: ["PARCELID='" + id + "'"],
    outFields: ['*'],
    returnGeometry: ['true'],
    outSR: ['4326'],
    f: ['json'],
  }
}

function parcel(data, id) {
  if (
    data.error ||
    data.exceededTransferLimit ||
    !Array.isArray(data.features) ||
    data.features.length !== 1
  )
    throw invalidSourceRecord;
  const a = data.features[0].attributes
  // Restrict the city service to Washington County's Fayetteville tax parcels.
  if (
    !valid(id) ||
    a.PARCELID !== id ||
    !id.startsWith('765-') ||
    tidy(a.SITECITY).toUpperCase() !== 'FAYETTEVILLE' ||
    a.SITESTATE !== 'AR' ||
    !/^727(?:01|03|04|30|64)$/.test(a.SITEZIP5)
  )
    throw invalidSourceRecord;
  const street = tidy(a.SITEADDRESS).toUpperCase()
  if (
    !/^[1-9]\d*[A-Z]? [A-Z0-9]/.test(street) ||
    /^9{4,} /.test(street) ||
    /\b(?:NULL|UNKNOWN|UNK|NONE|NA|TBA|TBD|PLACEHOLDER|NO ADDRESS|NO NAME|UNASSIGNED|UNAVAILABLE|UNNAMED|UNDETERMINED|REDACTED|PENDING|VACANT|MULTIPLE|NOT ASSIGNED|PO BOX)\b/.test(
      street,
    )
  )
    throw invalidSourceRecord;
  return a
}
const suffixes =
  'Ave Blvd Cir Ct Cv Crk Dr Expy Grv Hts Hwy Ln Loop Pass Pkwy Pl Plz Pt Rd Rdg Run Sq St Ter Trce Trl Way Xing Walk Aly Bnd Vw Hl Gln Mnr Mdw Vly Park Lndg Spgs Lk Pike Path Row Byp'.split(
    ' ',
  )
const direction = /^(N|S|E|W|NE|NW|SE|SW)$/
function situs(line, city, zip, plus) {
  let raw = tidy(line).toUpperCase()
  if (
    /\b(?:NULL|NONE|UNKNOWN|UNK|TBA|NO NAME|UNDEFINED|REDACTED|WITHHELD|PENDING|PLACEHOLDER|N\/?A|TBD|VACANT|NO ADDRESS|UNASSIGNED|UNNAMED|UNAVAILABLE|MULTIPLE|NOT ASSIGNED|UNDETERMINED|P\.?O\.? BOX)\b/.test(
      raw,
    )
  )
    throw invalidSourceRecord;
  const unit = raw.match(/\s+(?:#\s*|(?:UNIT|APT|STE|SUITE)\s+#?)([A-Z0-9]+(?:-[A-Z0-9]+)?)$/)
  if (unit) raw = raw.slice(0, unit.index)
  if (/\b(?:UNIT|APT|STE|SUITE|BLDG|BUILDING)\b|[^A-Z0-9 '-]/.test(raw)) throw invalidSourceRecord;
  const tokens = raw.split(' ')
  const number = tokens.shift()
  const pre = direction.test(tokens[0]) ? tokens.shift() : null
  const post = direction.test(tokens.at(-1)) ? tokens.pop() : null
  const long = {
    STREET: 'ST',
    ROAD: 'RD',
    DRIVE: 'DR',
    COURT: 'CT',
    AVENUE: 'AVE',
    CIRCLE: 'CIR',
    LANE: 'LN',
    BOULEVARD: 'BLVD',
    TERRACE: 'TER',
    PLACE: 'PL',
    TRAIL: 'TRL',
    PARKWAY: 'PKWY',
    HIGHWAY: 'HWY',
  }
  const last = tokens.at(-1)
  const suffix = suffixes.find((s) => s.toUpperCase() === (long[last] || last))
  if (suffix) tokens.pop()
  const town = tidy(city).toUpperCase()
  if (
    !/^[1-9]\d*[A-Z]?$/.test(number) ||
    !tokens.length ||
    tokens.some((t) => direction.test(t)) ||
    !/[A-Z]/.test(tokens.join(' ')) ||
    /\b(?:UNKNOWN|NULL|TBD|NONE|VACANT|UNAVAILABLE|UNASSIGNED|REDACTED|UNDETERMINED|PENDING|PLACEHOLDER|N A|NA|UNK)\b/.test(
      town,
    ) ||
    !/^[A-Z '-]*$/.test(town) ||
    (zip && (!/^\d{5}$/.test(zip) || zip === '00000')) ||
    (plus && !/^\d{4}$/.test(plus))
  )
    throw Error('Invalid site components')
  return {
    street_number: number,
    street_pre_directional_text: pre,
    street_name: tokens.join(' '),
    street_suffix_type: suffix || null,
    street_post_directional_text: post,
    unit_identifier: unit?.[1] || null,
    route_number: null,
    city_name: town || null,
    county_name: 'Washington',
    state_code: 'AR',
    country_code: 'US',
    postal_code: zip || null,
    plus_four_postal_code: plus || null,
  }
}
function writer({ input, writeJson, writeRelationship }) {
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to })
  async function evidence(key, request) {
    await writeJson('request_' + key, request)
    await link('source_http_request_has_source_document', 'request_' + key, input.capture_documents[key])
  }
  async function emit(type, name, data, ...keys) {
    await writeJson(name, data)
    for (const key of keys) await link(type + '_has_source_http_request', name, 'request_' + key)
  }
  return { link, evidence, emit }
}
async function owners(value, emit, link) {
  const name = tidy(value)
  if (
    !name ||
    /\b(?:ESTATE|ET AL|UNKNOWN|NONE|TRUST|TRUSTEE|LIFE EST|DECEASED|HEIRS|REDACTED|EXEMPT)\b/i.test(name)
  )
    return
  if (
    /\b(?:LLC|L L C|INC|LP|LLP|CORP|CORPORATION|COMPANY|LTD)\.?$/i.test(name) &&
    !/\b(?:LLC|INC)\s+&/.test(name)
  ) {
    await emit('company', 'owner', { name, sunbiz_document_number: null }, 'parcel')
    await link('company_has_property', 'owner', 'property')
    return
  }
  const title = (s) => s?.toLowerCase().replace(/(^|[ '-])[a-z]/g, (m) => m.toUpperCase()) || null
  const people = []
  let surname
  for (const part of name.split(' & ')) {
    const ending = / (JR|SR|II|III|IV)\.?$/.exec(part)
    const core = ending ? part.slice(0, ending.index) : part
    const m = /^(?:([A-Z][A-Z '-]+), )?([A-Z]{2,})(?: ([A-Z]+))?$/.exec(core)
    if (!m || (!surname && !m[1]) || /^(JR|SR|II|III|IV)$/.test(m[3])) return
    surname = m[1] || surname
    people.push({
      first_name: title(m[2]),
      middle_name: title(m[3]),
      last_name: title(surname),
      prefix_name: null,
      suffix_name: ending ? { JR: 'Jr.', SR: 'Sr.' }[ending[1]] || ending[1] : null,
      birth_date: null,
      us_citizenship_status: null,
      veteran_status: null,
    })
  }
  for (const [i, p] of people.entries()) {
    await emit('person', 'owner_' + i, p, 'parcel')
    await link('person_has_property', 'owner_' + i, 'property')
  }
}
async function mapPreparedRecord(ctx) {
  const { input, readCapture } = ctx
  const [cap] = input.captures.captures
  const request = cap?.request
  const data = JSON.parse(await readCapture('parcel'))
  const id = data.features?.[0]?.attributes?.PARCELID
  const a = parcel(data, id)
  const expected = query(id)
  const q = request?.multiValueQueryString
  if (
    input.captures.captures.length !== 1 ||
    cap.name !== 'parcel' ||
    request?.url !== layer ||
    request.method !== 'GET' ||
    request.body != null ||
    !q ||
    Object.keys(q).length !== 5 ||
    Object.keys(expected).some((k) => JSON.stringify(q[k]) !== JSON.stringify(expected[k]))
  )
    throw invalidSourceRecord;

  const address = situs(a.SITEADDRESS, a.SITECITY, a.SITEZIP5)
  if (!address.street_suffix_type || /^0+$/.test(address.unit_identifier))
    throw invalidSourceRecord;
  const { link, evidence, emit } = writer(ctx)
  await evidence('parcel', request)
  await emit(
    'property',
    'property',
    {
      parcel_identifier: id,
      property_type: 'LandParcel',
      property_legal_description_text: null,
      subdivision: tidy(a.SUBDIVISION) || null,
    },
    'parcel',
  )
  await emit('parcel', 'parcel', { parcel_identifier: id }, 'parcel')
  await link('property_has_parcel', 'property', 'parcel')
  await emit('normalized_address', 'address', address, 'parcel')
  await link('property_has_address', 'property', 'address')
  await emit(
    'file',
    'file',
    {
      name: 'Fayetteville land record ' + id,
      original_url: input.captures.sourceUrl.replace(/\*/g, '%2A'),
    },
    'parcel',
  )
  await link('property_has_file', 'property', 'file')
  // Preserve the city-provided parcel link without following the redirect.
  if (a.URL) {
    if (!/^https:\/\/maps\.fayetteville-ar\.gov\/predirect\.html\?rpid=\d+$/.test(a.URL))
      throw Error('Unexpected city parcel URL')
    await emit(
      'file',
      'parcel_link',
      { name: 'Fayetteville parcel link ' + id, original_url: a.URL },
      'parcel',
    )
    await link('property_has_file', 'property', 'parcel_link')
  }
  // City boundaries are approximate. The geometry class holds one exterior ring.
  const rings = data.features[0].geometry?.rings
  if (rings?.length === 1) {
    const ring = rings[0]
    if (
      data.spatialReference?.wkid !== 4326 ||
      ring.length < 4 ||
      JSON.stringify(ring[0]) !== JSON.stringify(ring.at(-1)) ||
      ring.some(
        ([x, y]) =>
          !Number.isFinite(x) ||
          !Number.isFinite(y) ||
          x < -94.55 ||
          x > -93.85 ||
          y < 35.7 ||
          y > 36.25,
      )
    )
      throw invalidSourceRecord;
    await emit(
      'geometry',
      'boundary',
      { polygon: ring.map(([longitude, latitude]) => ({ latitude, longitude })) },
      'parcel',
    )
    await link('parcel_has_geometry', 'parcel', 'boundary')
  }

  const str = tidy(a.S_T_R).match(/^(\d{1,2})-(\d{1,2})-(\d{1,2})$/)
  const location = {
    section: str?.[1] || null,
    township: str?.[2] || null,
    range: str?.[3] || null,
    block: tidy(a.BLOCK) || null,
    lot: tidy(a.LOT) || null,
  }
  if (Object.values(location).some(Boolean)) {
    await emit('location', 'location', location, 'parcel')
    await link('property_has_location', 'property', 'location')
  }
  if (a.ACRES != null && a.ACRES !== 0) {
    if (!Number.isFinite(a.ACRES) || a.ACRES < 0) throw Error('Invalid lot acreage')
    await emit(
      'lot',
      'lot',
      {
        lot_size_acre: a.ACRES,
        lot_type: null,
        lot_length_feet: null,
        lot_width_feet: null,
        lot_area_sqft: null,
        landscaping_features: null,
        view: null,
        fencing_type: null,
        fence_height: null,
        fence_length: null,
        driveway_material: null,
        driveway_condition: null,
        lot_condition_issues: null,
      },
      'parcel',
    )
    await link('property_has_lot', 'property', 'lot')
  }
  await owners(a.OWNERNME1, emit, link)
  if (a.LNDVALUE != null) {
    if (!Number.isFinite(a.LNDVALUE) || a.LNDVALUE < 0) throw Error('Invalid land value')
    await emit(
      'tax',
      'tax',
      {
        tax_year: null,
        property_land_amount: a.LNDVALUE,
        property_building_amount: null,
        monthly_tax_amount: null,
        period_start_date: null,
        period_end_date: null,
      },
      'parcel',
    )
    await link('property_has_tax', 'property', 'tax')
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
