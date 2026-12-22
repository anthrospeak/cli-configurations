const source = 'parcel'
const url =
  'https://services3.arcgis.com/HESxeTbDliKKvec2/arcgis/rest/services/OpenData_ParcelPolygons/FeatureServer/0/query'
function parcel(data, id) {
  if (
    data.error ||
    data.exceededTransferLimit ||
    data.features?.length !== 1 ||
    data.geometryType !== 'esriGeometryPolygon' ||
    data.spatialReference?.wkid !== 4326
  )
    throw invalidSourceRecord;
  const feature = data.features[0]
  if (
    typeof id !== 'string' ||
    !/^(?!0{10}$)\d{10}$/.test(id) ||
    feature.attributes?.PIN !== id
  )
    throw invalidSourceRecord;
  return feature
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
    'St Ave Rd Dr Blvd Pl Ct Ln Pkwy Ter Cir Way Sq Trl Hwy Plz Bnd Crk Cv Gln Hl Is Pass Pt Rdg Run Vw Xing Path Walk Aly Expy Row Cres Loop'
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
    county_name: 'Lake',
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

  const q = req.multiValueQueryString
  const id = q.where?.[0]?.match(/^PIN='(\d{10})'$/)?.[1]
  if (
    Object.keys(q).sort().join() !== 'f,outFields,outSR,returnGeometry,where' ||
    !id ||
    q.where.length !== 1 ||
    q.outFields?.join() !== '*' ||
    q.outSR?.join() !== '4326' ||
    q.returnGeometry?.join() !== 'true' ||
    q.f?.join() !== 'json'
  )
    throw invalidSourceRecord;
  const { attributes: r, geometry } = parcel(data, id)

  const city = clean(r.situs_addr_city_First),
    state = clean(r.situs_addr_state_legdat_First)
  const zip = clean(r.situs_addr_zip_legdat_First)
  const locality = clean(r.situs_addr_line_3_First)
  if (
    !city ||
    zip.slice(0, 5) === '60000' ||
    state !== 'IL' ||
    !/^60\d{3}(?:-\d{4})?$/.test(zip) ||
    locality !== city + ' ' + state + ' ' + zip
  )
    throw Error('Missing or contradictory situs city, state or ZIP')
  let line = clean(r.situs_addr_line_1_First)
  if (
    typeof r.situs_addr_line_2_First !== 'string' &&
    r.situs_addr_line_2_First !== null
  )
    throw Error('Missing situs second line')
  const second = clean(r.situs_addr_line_2_First)
  const marker =
    /(?:^| )(?:APT |UNIT |STE |SUITE |# ?)([A-Z0-9]+(?:-[A-Z0-9]+)*)$/
  const inline = marker.exec(line),
    extra = marker.exec(second)
  if (
    (second && extra?.index !== 0) ||
    (inline && extra && inline[1] !== extra[1])
  )
    throw Error('Unresolved or conflicting unit')
  const unit = inline?.[1] || extra?.[1] || null
  if (unit && /^(0+|X+|UNK|UNDEFINED|N-A|UNIT|APT|STE|SUITE)$/.test(unit))
    throw invalidSourceRecord;
  if (inline) line = line.slice(0, inline.index)
  if (
    !/^[1-9]\d{0,5}[A-Z]? /.test(line) ||
    /^9{5,}/.test(line) ||
    /\b(?:MULTIPLE|VARIOUS|PENDING|INVALID|UNK|TEST|BOX|UNADDRESSED|X+)\b/.test(
      line + ' ' + city,
    )
  )
    throw Error('Unsupported property location')
  const site = address(line, unit, city, zip.slice(0, 5), zip.slice(6) || null)
  if (!site.street_suffix_type) throw invalidSourceRecord;
  const legal =
    [r.legdesc1, r.legdesc2, r.legdesc3]
      .map((x) => x?.trim())
      .filter(Boolean)
      .join(' ') || null
  // Treat plat units as part of the subdivision name, never as a situs unit.
  const plat = clean(legal)
  const subdivision =
    /^([A-Z0-9][A-Z0-9 '.-]*? SUB(?:DIVISION)?(?: UNIT [A-Z0-9-]+)?)(?:;| LOTS? | [NSEW] \d)/.exec(
      plat,
    )?.[1]
  const lot =
    plat.match(/\bLOT ([A-Z0-9-]+)(?: BLOCK [A-Z0-9-]+)?$/)?.[1] || null
  const block = plat.match(/\bBLOCK ([A-Z0-9-]+)$/)?.[1] || null
  await emit('property', {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: legal,
    ...(subdivision ? { subdivision } : {}),
  })
  await emit('normalized_address', site)
  await link('property_has_address', 'property', 'normalized_address')
  const point = ([longitude, latitude]) => {
    if (
      !Number.isFinite(latitude) ||
      !Number.isFinite(longitude) ||
      latitude < 42.14 ||
      latitude > 42.51 ||
      longitude < -88.23 ||
      longitude > -87.72
    )
      throw invalidSourceRecord;
    return { latitude, longitude }
  }
  const center = point([r.INSIDE_X, r.INSIDE_Y])
  await emit('location', {
    township: null,
    range: null,
    section: null,
    lot,
    block,
    ...center,
  })
  await link('property_has_location', 'property', 'location')
  await emit('parcel', { parcel_identifier: id })
  await link('property_has_parcel', 'property', 'parcel')
  if (!Array.isArray(geometry?.rings) || !geometry.rings.length)
    throw invalidSourceRecord;
  for (const ring of geometry.rings) {
    if (
      !Array.isArray(ring) ||
      ring.length < 4 ||
      JSON.stringify(ring[0]) !== JSON.stringify(ring.at(-1))
    )
      throw invalidSourceRecord;
    const polygon = ring.map(point)
    if (geometry.rings.length === 1) center.polygon = polygon
  }
  await emit('geometry', center)
  await link('parcel_has_geometry', 'parcel', 'geometry')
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
