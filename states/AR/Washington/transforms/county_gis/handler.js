const layer =
  'https://gis.arkansas.gov/arcgis/rest/services/FEATURESERVICES/Planning_Cadastre/FeatureServer/6/query'
const tidy = (s) =>
  String(s ?? '')
    .trim()
    .replace(/\s+/g, ' ')
const valid = (id) => typeof id === 'string' && /^(?!000-00000-000)\d{3}-\d{5}-\d{3}$/.test(id)
function query(id) {
  return {
    where: ["county='Washington' AND parcelid='" + id + "'"],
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
  if (
    !valid(id) ||
    a.parcelid !== id ||
    a.county !== 'Washington' ||
    a.countyfips !== '143' ||
    a.countyid !== '143-' + id
  )
    throw invalidSourceRecord;
  const street = [a.adrnum, a.predir, a.pstrnam, a.pstrtype, a.psufdir]
    .map(tidy)
    .filter(Boolean)
    .join(' ')
    .toUpperCase()
  const label = tidy(a.adrlabel).toUpperCase()
  if (
    !Number.isSafeInteger(a.adrnum) ||
    a.adrnum < 1 ||
    /^9{4,}$/.test(a.adrnum) ||
    /(?:#|UNIT |STE |APT |SUITE )0+$/.test(label) ||
    (a.adrzip5 && !/^72\d{3}$/.test(a.adrzip5)) ||
    !tidy(a.pstrnam) ||
    /\b(?:NULL|NONE|UNKNOWN|UNK|TBA|NO NAME|UNDEFINED|REDACTED|WITHHELD|PENDING|PLACEHOLDER|N\/?A|TBD|VACANT|NO ADDRESS|UNASSIGNED|UNNAMED|UNAVAILABLE|MULTIPLE|NOT ASSIGNED|UNDETERMINED|P\.?O\.? BOX)\b/.test(
      label,
    ) ||
    /\b(?:UNIT|STE|APT|SUITE|BLDG)\b|#/.test(tidy(a.pstrnam)) ||
    (label !== street &&
      !(
        label.startsWith(street + ' ') &&
        /^(?:#\s*|(?:UNIT|STE|APT|SUITE)\s+#?)[A-Z0-9-]+$/.test(label.slice(street.length + 1))
      ))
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
  const id = data.features?.[0]?.attributes?.parcelid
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
  const address = situs(
    a.adrlabel,
    /^Rural Property$/i.test(tidy(a.adrcity)) ? null : a.adrcity,
    a.adrzip5 === 0 ? '' : tidy(a.adrzip5),
  )
  if (
    address.street_name !== tidy(a.pstrnam).toUpperCase() ||
    address.street_number !== String(a.adrnum) ||
    tidy(address.street_pre_directional_text) !== tidy(a.predir) ||
    tidy(address.street_post_directional_text) !== tidy(a.psufdir) ||
    Boolean(address.street_suffix_type) !== Boolean(tidy(a.pstrtype))
  )
    throw invalidSourceRecord;
  const { link, evidence, emit } = writer(ctx)
  await evidence('parcel', request)
  const property = {
    parcel_identifier: id,
    property_legal_description_text: tidy(a.parcellgl) || null,
    property_type: 'LandParcel',
    subdivision: tidy(a.subdivision) || null,
  }
  if (/PLEASE UPDATE RECORDS|SHOULD BE LOOKED AT/i.test(property.property_legal_description_text))
    property.property_legal_description_text = null
  if (/^[RCIA][IVM]$/.test(a.parceltype)) {
    property.property_usage_type = {
      R: 'Residential',
      C: 'Commercial',
      I: 'Industrial',
      A: 'Agricultural',
    }[a.parceltype[0]]
    if (a.parceltype[1] === 'I') property.build_status = 'Improved'
    if (a.parceltype[1] === 'V' && a.impvalue === 0) property.build_status = 'VacantLand'
  }
  await emit('property', 'property', property, 'parcel')
  for (const [type, name, fact, relation] of [
    ['parcel', 'parcel', { parcel_identifier: id }, 'parcel'],
    ['normalized_address', 'address', address, 'address'],
    [
      'file',
      'file',
      {
        name: 'Arkansas CAMP parcel ' + id,
        original_url: input.captures.sourceUrl.replace(/\*/g, '%2A'),
      },
      'file',
    ],
  ]) {
    await emit(type, name, fact, 'parcel')
    await link('property_has_' + relation, 'property', name)
  }
  // CAMP boundaries are approximate. The geometry class holds one exterior ring.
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
  // Only a single, explicit lot/block pair can identify this subdivision lot.
  // A partial lot stays qualified by the legal description.
  const pairs = [
    ...(property.property_legal_description_text || '').matchAll(
      /\bLOT (\d+[A-Z]?),? (?:BLK|BLOCK) (\d+[A-Z]?)\b/gi,
    ),
  ]
  const pair =
    pairs.length && pairs.every((m) => m[1] === pairs[0][1] && m[2] === pairs[0][2]) ? pairs[0] : null
  const location = {
    township: tidy(a.township) || null,
    range: tidy(a.range) || null,
    section: tidy(a.section) || null,
    block: pair?.[2] || null,
    lot: pair?.[1] || null,
  }
  if (Object.values(location).some(Boolean)) {
    await emit('location', 'location', location, 'parcel')
    await link('property_has_location', 'property', 'location')
  }
  await owners(a.ownername, emit, link)
  // CAMP's CAMA receipt and publication dates do not establish a tax year.
  const tax = {
    tax_year: null,
    property_building_amount: null,
    monthly_tax_amount: null,
    period_start_date: null,
    period_end_date: null,
  }
  for (const [src, dst] of Object.entries({
    landvalue: 'property_land_amount',
    impvalue: 'property_building_amount',
    assessvalue: 'property_assessed_value_amount',
    totalvalue: 'property_market_value_amount',
  })) {
    if (a[src] == null) continue
    if (!Number.isFinite(a[src]) || a[src] < 0) throw Error('Invalid assessment')
    tax[dst] = a[src]
  }
  if (
    [a.landvalue, a.impvalue, a.totalvalue].every(Number.isFinite) &&
    Math.abs(a.landvalue + a.impvalue - a.totalvalue) > 1
  )
    throw Error('Conflicting appraisals')
  if (Object.values(tax).some((x) => x !== null)) {
    await emit('tax', 'tax', tax, 'parcel')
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
