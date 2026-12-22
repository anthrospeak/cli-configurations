const url =
  'https://services7.arcgis.com/3c8lLdmDNevrTlaV/arcgis/rest/services/ClayCountyParcelService/FeatureServer/0/query'
function select(data, pin) {
  const a = data.features?.[0]?.attributes
  if (
    data.error ||
    data.exceededTransferLimit ||
    data.features?.length !== 1 ||
    a?.parcel_id !== pin ||
    !a.situs_num ||
    !a.situs_st_name ||
    !a.situs_display ||
    !Number.isSafeInteger(a.prop_id) ||
    a.prop_id < 1
  )
    throw invalidSourceRecord;
  return a
}
const text = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
const unknown =
  /\b(?:NONE|UNKNOWN|NULL|UNASSIGNED|UNNAMED|TBD|UNAVAILABLE|NO ADDRESS|VACANT|UNK|TEST|PENDING|N\/A|NA|UNDETERMINED|UNADDRESSED|UNIDENTIFIED|NOT ASSIGNED|NOT AVAILABLE|NO SITUS|TBA|UNKN|PLACEHOLDER)\b/
function address(street, city, state, zip, legal, mail = false) {
  const line = text(street)
  const m =
    /^([1-9]\d*[A-Z]?) (?:(N|S|E|W|NW|NE|SE|SW) )?([A-Z0-9][A-Z0-9 '-]*?) (AVE|BLVD|ST|RD|TER|PL|LN|DR|CT|CIR|WAY|TRL|PKWY|EXPY|HWY|SQ|PT|PASS|LOOP|TRFY|FWY|ROW|WALK|XING|HLS|VW|CV|PLZ|PATH|RUN|HTS|RDG)(?: (N|S|E|W|NW|NE|SE|SW))?(?: (?:UNIT |APT |STE |SUITE |#)([A-Z0-9-]+))?$/.exec(
      line,
    )
  city = text(city) || null
  state = text(state)
  zip = text(zip)
  if (
    !m ||
    /^0+$/.test(m[3]) ||
    unknown.test(line + ' ' + (city || '')) ||
    /\b(?:APT|STE|UNIT|SUITE|LOT|BLDG)\b/.test(m[3]) ||
    (city && !/^[A-Z][A-Z '-]+$/.test(city)) ||
    !/^[A-Z]{2}$/.test(state) ||
    (!mail && state !== 'MO') ||
    (zip && !/^\d{5}(-\d{4})?$/.test(zip))
  )
    throw invalidSourceRecord;
  if (zip === '00000') zip = ''
  if (zip && (/^00000/.test(zip) || (!mail && !zip.startsWith('64'))))
    throw Error('Invalid postal code')
  if (/\bUNITS?\s+(?:#?[A-Z0-9-]+)\s*(?:&|,|AND |THRU |TO )/.test(text(legal)))
    throw Error('Multiple or ambiguous unit references')
  const units = [...text(legal).matchAll(/\bUNIT\s+#?([A-Z0-9-]+)/g)]
  const unit = m[6] || units[0]?.[1] || null
  if (
    units.some((x) => x[1] !== unit) ||
    (unit &&
      (!/^[A-Z0-9][A-Z0-9-]*$/.test(unit) ||
        /^0+$/.test(unit) ||
        unknown.test(unit))) ||
    (/\bUNITS?\b/.test(text(legal)) && !units.length)
  )
    throw invalidSourceRecord;
  return {
    street_number: m[1],
    street_pre_directional_text: m[2] || null,
    street_name: m[3],
    street_suffix_type: m[4][0] + m[4].slice(1).toLowerCase(),
    street_post_directional_text: m[5] || null,
    unit_identifier: unit,
    city_name: city,
    state_code: state,
    postal_code: zip.slice(0, 5) || null,
    plus_four_postal_code: zip.slice(6) || null,
    country_code: 'US',
    route_number: null,
    ...(mail ? {} : { county_name: 'Clay' }),
  }
}
function property(pin, legal) {
  const description = text(legal) || null
  const prop = {
    parcel_identifier: pin,
    property_type: /\bUNIT\s+#?[A-Z0-9-]+\b/.test(description)
      ? 'Unit'
      : 'LandParcel',
    property_legal_description_text: description,
  }
  const subdivision = description?.match(/^(.+?) (?:PT LT|LT|UNIT|LTS) /)?.[1]
  if (subdivision && !/\b(?:SEC|TWP|TR|BEG|PT|EXC)\b/.test(subdivision))
    prop.subdivision = subdivision
  return prop
}
function location(legal, section = null, township = null, range = null) {
  const part = (re) => {
    const a = [...text(legal).matchAll(re)]
    return a.length === 1 ? a[0][1] : null
  }
  return {
    section,
    township,
    range,
    block: part(/\bBLK\s*([A-Z0-9-]+)/g),
    lot: part(/\bLT\s+([A-Z0-9-]+)/g),
  }
}
function output({ input, writeJson, writeRelationship, readCapture }) {
  const caps = input.captures.captures
  const link = (type, from, to) =>
    writeRelationship({ name: 'rel_' + from + '_' + to, type, from, to })
  const source = (k) => 'source_http_request_' + k
  const evidence = async (key, url, query, title) => {
    const items = caps.filter((c) => c.name === key),
      req = items[0]?.request
    const q = req?.multiValueQueryString ?? {}
    if (
      items.length !== 1 ||
      req?.method !== 'GET' ||
      req.url !== url ||
      Object.keys(q).length !== Object.keys(query).length ||
      Object.keys(query).some(
        (k) =>
          !Array.isArray(q[k]) || q[k].length !== 1 || q[k][0] !== query[k],
      )
    )
      throw Error('Unexpected ' + key + ' request')
    await writeJson(source(key), req)
    await link(
      'source_http_request_has_source_document',
      source(key),
      input.capture_documents[key],
    )
    const args = Object.keys(query).map(
      (k) =>
        encodeURIComponent(k) +
        '=' +
        encodeURIComponent(query[k])
          .replaceAll('*', '%2A')
          .replaceAll("'", '%27'),
    )
    await emit(
      'file',
      {
        name: title,
        original_url: url + (args.length ? '?' + args.join('&') : ''),
      },
      key,
      'file_' + key,
    )
    return readCapture(key)
  }
  const emit = async (type, value, key, name = type) => {
    await writeJson(name, value)
    await link(type + '_has_source_http_request', name, source(key))
    return name
  }
  const attach = async (type, value, key, name = type) => {
    await emit(type, value, key, name)
    await link(
      'property_has_' + (type === 'normalized_address' ? 'address' : type),
      'property',
      name,
    )
  }
  const files = async () => {
    for (const c of caps)
      await link('property_has_file', 'property', 'file_' + c.name)
  }
  return { evidence, emit, attach, link, files, source }
}
function situs(a, street, display) {
  const line = text(
    [a.situs_num, a.situs_street_prefx, street, a.situs_street_sufix].join(' '),
  )
  if (
    unknown.test(text(display)) ||
    !a.situs_num ||
    !street ||
    !a.situs_street_sufix ||
    text(display) !==
      text([line, a.situs_city, a.situs_state, a.situs_zip].join(' '))
  )
    throw invalidSourceRecord;
  const site = address(
    line,
    a.situs_city,
    a.situs_state || 'MO',
    a.situs_zip,
    a.legal_desc,
  )
  if (
    site.street_number !== text(a.situs_num) ||
    site.street_name !== text(street) ||
    text(site.street_pre_directional_text) !== text(a.situs_street_prefx) ||
    text(site.street_suffix_type) !== text(a.situs_street_sufix)
  )
    throw invalidSourceRecord;
  return site
}
async function owner({ emit, link }, key, name, other, mail) {
  const full = text(name).replace(/\s+ET ?AL$/, '')
  if (
    !full ||
    unknown.test(full) ||
    /\b(?:TRUST|TRUSTEE|TRUSTEES|TR|ESTATE|LIVING|DECD|DECEASED|REVOCABLE|LIFE EST|UAD|C\/O)\b/.test(
      full + ' ' + text(other),
    )
  )
    return
  let type, entity
  if (/\b(?:LLC|INC|CORP|LP|LTD|ASSOCIATION|LLP|COMPANY)\.?$/.test(full)) {
    type = 'company'
    entity = { name: full, sunbiz_document_number: null }
  } else {
    // Surname first. Do not expand a second given name with an unstated surname.
    const m =
      /^([A-Z'-]{2,}) ([A-Z'-]{2,})(?: ([A-Z]))?(?: (JR|SR|II|III|IV))?(?: & [A-Z'-]{2,}(?: [A-Z])?)?$/.exec(
        full,
      )
    if (
      !m ||
      /\b(?:BANK|CITY|COUNTY|SCHOOL|FAMILY|CHURCH|AUTHORITY|INVESTMENTS|GROUP|HOLDINGS|PROPERTIES|HOMES|CONSTRUCTION|PARTNERS|ENTERPRISES|ASSOCIATES|CAPITAL|MANAGEMENT|DEVELOPMENT|REALTY|REAL ESTATE)\b/.test(
        full,
      )
    )
      return
    const title = (s) => (s ? s[0] + s.slice(1).toLowerCase() : null)
    type = 'person'
    entity = {
      last_name: title(m[1]),
      first_name: title(m[2]),
      middle_name: m[3] || null,
      suffix_name: { JR: 'Jr.', SR: 'Sr.' }[m[4]] || m[4] || null,
      prefix_name: null,
      birth_date: null,
      us_citizenship_status: null,
      veteran_status: null,
    }
  }
  await emit(type, entity, key)
  await link(type + '_has_property', type, 'property')
  if (!mail) return
  let addr
  try {
    addr = address(...mail, null, true)
  } catch {
    return
  }
  await emit('normalized_address', addr, key, 'normalized_address_mail')
  await link(type + '_has_mailing_address', type, 'normalized_address_mail')
}
async function mapPreparedRecord(ctx) {
  const { emit, attach, link, evidence, files } = output(ctx)
  const where =
    ctx.input.captures.captures[0]?.request?.multiValueQueryString?.where?.[0]
  const pin = /^parcel_id='((?!000)\d{14})'$/.exec(where)?.[1]
  if (!pin || ctx.input.captures.captures.length !== 1)
    throw invalidSourceRecord;
  const data = JSON.parse(
    await evidence(
      'parcel',
      url,
      {
        where,
        outFields: '*',
        returnGeometry: 'true',
        returnCentroid: 'true',
        outSR: '4326',
        f: 'json',
      },
      'Clay County Missouri GIS parcel boundary',
    ),
  )
  const a = select(data, pin)
  const site = situs(a, a.situs_st_name, a.situs_display)
  const prop = property(pin, a.legal_desc)
  await emit('property', prop, 'parcel')
  await attach('parcel', { parcel_identifier: pin }, 'parcel')
  await attach('normalized_address', site, 'parcel')
  await files()
  const loc = location(
    a.legal_desc,
    a.township_section,
    a.township,
    a.range_code,
  )
  const { centroid, geometry } = data.features[0]
  function point(x, y) {
    if (
      !(
        typeof x === 'number' &&
        typeof y === 'number' &&
        x > -95 &&
        x < -93 &&
        y > 39 &&
        y < 40 &&
        data.spatialReference?.wkid === 4326
      )
    )
      throw Error('Unexpected Clay coordinate')
    return { longitude: x, latitude: y }
  }
  if (centroid) Object.assign(loc, point(centroid.x, centroid.y))
  await attach('location', loc, 'parcel')
  if (geometry?.rings?.length === 1) {
    const polygon = geometry.rings[0].map((p) => point(...p))
    if (
      polygon.length < 4 ||
      JSON.stringify(polygon[0]) !== JSON.stringify(polygon.at(-1))
    )
      throw Error('Open parcel polygon')
    await emit(
      'geometry',
      { polygon, ...(centroid ? point(centroid.x, centroid.y) : {}) },
      'parcel',
    )
    await link('parcel_has_geometry', 'parcel', 'geometry')
  }
  if (
    a.acres_calc > 0 &&
    typeof a.acres_calc === 'number' &&
    !site.unit_identifier &&
    !/\bCONDO/.test(text(a.legal_desc))
  ) {
    await attach(
      'lot',
      {
        lot_type:
          a.acres_calc > 0.25
            ? 'GreaterThanOneQuarterAcre'
            : 'LessThanOrEqualToOneQuarterAcre',
        lot_size_acre: a.acres_calc,
        lot_area_sqft: null,
        lot_length_feet: null,
        lot_width_feet: null,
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
  }
  await owner({ emit, link }, 'parcel', a.current_owner, a.co_owner, [
    text([a.owner_addr_1, a.owner_addr_2].join(' ')),
    a.owner_city,
    a.owner_state,
    a.owner_zip,
  ])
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
