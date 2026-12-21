const clean = (value) =>
  String(value ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
const bad =
  /\b(?:UNKNOWN|UNNAMED|UNASSIGNED|UNK|NONE|NULL|TBA|TBD|PENDING|TEST|NO ADDRESS|NO NAME|N\/?A|VACANT|WITHHELD|UNAVAILABLE|NOT ASSIGNED|PO BOX|REDACTED|MISSING|PLACEHOLDER)\b/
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
    ...(county ? { county_name: 'East Baton Rouge' } : {}),
    country_code: 'US',
  }
}

function parcel(id) {
  if (typeof id !== 'string' || !/^\d{3}-\d{4}-\d(?:-\d){0,2}$/.test(id) || !/[1-9]/.test(id))
    throw invalidSourceRecord;
  return id.replaceAll('-', '').replace(/^0+/, '')
}

const url = 'https://data.brla.gov/resource/ei2c-krsr.json'
const query = (id) => ({ assessment_num: [id] })
function select(rows, id) {
  const pin = parcel(id)
  if (
    !Array.isArray(rows) ||
    rows.length !== 1 ||
    rows[0].assessment_num !== id ||
    rows[0].prono !== pin
  )
    throw invalidSourceRecord;
  const a = rows[0]
  return { a, id, site: address(a.physical_address) }
}

async function evidence({ input, readCapture, writeJson, writeRelationship }, field, title) {
  const captures = input.captures.captures,
    request = captures[0]?.request,
    q = request?.multiValueQueryString,
    id = q?.[field]?.[0],
    expected = query(id)
  if (
    captures.length !== 1 ||
    captures[0].name !== 'source' ||
    request?.url !== url ||
    request.method !== 'GET' ||
    request.body != null ||
    !q ||
    Object.keys(q).length !== Object.keys(expected).length ||
    Object.entries(expected).some(([k, v]) => JSON.stringify(q[k]) !== JSON.stringify(v))
  )
    throw invalidSourceRecord;
  const record = select(JSON.parse(await readCapture('source')), id)
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_' + to })
  const emit = async (type, value, name = type) => {
    await writeJson(name, value)
    await link(type + '_has_source_http_request', name, 'source_http_request')
    return name
  }
  await writeJson('source_http_request', request)
  await link(
    'source_http_request_has_source_document',
    'source_http_request',
    input.capture_documents.source,
  )
  await emit('file', {
    name: 'East Baton Rouge Parish ' + title,
    original_url: input.captures.sourceUrl,
  })
  await emit('normalized_address', record.site)
  return { ...record, link, emit }
}

async function mapPreparedRecord(ctx) {
  const { a, id, site, link, emit } = await evidence(ctx, 'assessment_num', 'Tax Parcel')
  await emit('property', {
    property_type:
      site.unit_identifier && /\bCONDOMINIUM\b/.test(a.subdivision || '')
        ? 'Condominium'
        : 'LandParcel',
    parcel_identifier: id,
    property_legal_description_text: a.legal_description?.trim() || null,
    subdivision: a.subdivision?.trim() || null,
  })
  await emit('parcel', { parcel_identifier: id })
  await link('property_has_address', 'property', 'normalized_address')
  await link('property_has_parcel', 'property', 'parcel')
  await link('property_has_file', 'property', 'file')
  const plss = /\bSEC(?:TION)?\.?\s*(\d+),?\s*T(\d+[NS]),?\s*R(\d+[EW])\b/i.exec(
    a.legal_description || '',
  )
  if (a.block || a.lot || plss) {
    await emit('location', {
      block: a.block || null,
      lot: a.lot || null,
      township: plss?.[2] || null,
      range: plss?.[3] || null,
      section: plss?.[1] || null,
    })
    await link('property_has_location', 'property', 'location')
  }
  // The parcel layer gives undated totals. Its sale year cannot date this assessment.
  const amount = (value) => {
    if (value == null) return null
    if (!/^\d+(?:\.\d{1,2})?$/.test(value)) throw Error('Invalid parcel amount')
    return Number(value)
  }
  const assessed = amount(a.sum_assessed_value),
    land = amount(a.sum_land_value),
    market = amount(a.sum_fair_market_value)
  if (assessed > 0) {
    const homestead = amount(a.sum_homestead_exemption)
    if (homestead > assessed) throw Error('Exemption exceeds assessment')
    await emit('tax', {
      tax_year: null,
      monthly_tax_amount: null,
      period_start_date: null,
      period_end_date: null,
      property_assessed_value_amount: assessed,
      property_land_amount: land,
      property_exemption_amount: homestead,
      property_building_amount: amount(a.sum_improvement_value),
      ...(market > 0 ? { property_market_value_amount: market } : {}),
    })
    await link('property_has_tax', 'property', 'tax')
  }
  // Flood insurance obligation is mandatory in the schema but unavailable on the parcel.
  const geometry = a.the_geom
  if (
    geometry?.type === 'MultiPolygon' &&
    geometry.coordinates.length === 1 &&
    geometry.coordinates[0].length === 1
  ) {
    const ring = geometry.coordinates[0][0]
    if (ring.length < 4 || JSON.stringify(ring[0]) !== JSON.stringify(ring.at(-1)))
      throw invalidSourceRecord;
    const polygon = ring.map(([longitude, latitude]) => {
      if (
        !Number.isFinite(longitude) ||
        !Number.isFinite(latitude) ||
        longitude < -91.4 ||
        longitude > -90.8 ||
        latitude < 30.2 ||
        latitude > 30.8
      )
        throw invalidSourceRecord;
      return { longitude, latitude }
    })
    await emit('geometry', { polygon })
    await link('parcel_has_geometry', 'parcel', 'geometry')
  }
  const owner = clean(a.owner)
  const person = /^([A-Z'-]+), ([A-Z'-]+)(?: ([A-Z'-]+))?(?:, (JR|SR|II|III|IV))?$/.exec(owner)
  const title = (s) => s.toLowerCase().replace(/(^|[-'])[a-z]/g, (c) => c.toUpperCase())
  let who
  if (/\b(?:LLC|INC|CORP|LP|LLP|L\.L\.C)\.?$/.test(owner) && !/[;&]|\bET AL\b/.test(owner)) {
    who = await emit('company', { name: a.owner.trim(), sunbiz_document_number: null })
  } else if (
    person &&
    !/\b(?:TRUST|ESTATE|HEIRS|ET AL|AND|ETUX|TRUSTEE|LTD|COMPANY)\b/.test(owner)
  ) {
    who = await emit('person', {
      first_name: title(person[2]),
      last_name: title(person[1]),
      middle_name: person[3] ? title(person[3]) : null,
      prefix_name: null,
      suffix_name: { JR: 'Jr.', SR: 'Sr.' }[person[4]] || person[4] || null,
      birth_date: null,
      us_citizenship_status: null,
      veteran_status: null,
    })
  }
  if (!who) return
  await link(who + '_has_property', who, 'property')
  const place = /^([A-Z '-]+),? ([A-Z]{2}) (\d{5}(?:-\d{4})?)$/.exec(clean(a.owner_city_state_zip))
  if (
    place &&
    a.owner_address &&
    'AL AK AZ AR CA CO CT DE DC FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY'
      .split(' ')
      .includes(place[2])
  ) {
    let mail
    try {
      mail = address(a.owner_address, place[1], place[3], null, false)
      mail.state_code = place[2]
    } catch {
      return
    }
    await emit('normalized_address', mail, 'normalized_address_mailing')
    await link(who + '_has_mailing_address', who, 'normalized_address_mailing')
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
