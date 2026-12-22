const url =
  'https://services6.arcgis.com/K0qS4r8AEJxrE8em/arcgis/rest/services/Macomb_County_Parcel_Data/FeatureServer/10/query'
const fields = '*'
const clean = (v) => (typeof v === 'string' ? v.trim().replace(/\s+/g, ' ').toUpperCase() : '')
const bad =
  /\b(?:UNKNOWN|UNK|UNNAMED|UNASSIGNED|NOT ASSIGNED|NO NAME|NO STREET|NONE|NULL|VACANT|ADDRESS|TBD|TBA|PLACEHOLDER|REDACTED|MULTIPLE|VARIOUS|UNAVAILABLE|NA|N\/A|P ?O BOX|TEST|NOT APPLICABLE|NOT AVAILABLE)\b/
function site(map, assessment, place, community) {
  const locality = /^([A-Z][A-Z '-]+), MI (48\d{3})(?:-(\d{4}))?$/.exec(clean(place))
  const line = clean(assessment).replace(/ VACANT$/, '')
  const second = clean(map)
  if (
    !locality ||
    !line ||
    !second ||
    bad.test(line) ||
    bad.test(second) ||
    bad.test(locality[1]) ||
    locality[3] === '0000'
  )
    throw Error('Missing or placeholder property address')
  const marker = / (?:APT |UNIT |STE |SUITE |# ?)([A-Z0-9]+(?:-[A-Z0-9]+)*)$/
  const unit1 = line.match(marker)?.[1],
    unit2 = second.match(marker)?.[1]
  const unit = unit1 || unit2 || null
  if ((unit1 && unit2 && unit1 !== unit2) || /^0+$/.test(unit))
    throw invalidSourceRecord;
  const aliases = {
    COURT: 'CT',
    ROAD: 'RD',
    DRIVE: 'DR',
    STREET: 'ST',
    AVENUE: 'AVE',
    LANE: 'LN',
    CIRCLE: 'CIR',
    BOULEVARD: 'BLVD',
    PARKWAY: 'PKWY',
    TRAIL: 'TRL',
    PLACE: 'PL',
  }
  const canon = (s) =>
    s
      .replace(marker, '')
      .replace(/ [A-Z]+$/, (word) =>
        Object.hasOwn(aliases, word.slice(1)) ? ' ' + aliases[word.slice(1)] : word,
      )
  const full = canon(line),
    gis = canon(second)
  const number = full.split(' ')[0]
  if (!/^[1-9]\d*[A-Z]?$/.test(number)) throw Error('Missing property number')
  // Vacant sites can have only a street on the map. The assessment must print the number.
  const mapped = /^\d/.test(gis) ? gis : number + ' ' + gis
  const longer = full.length >= mapped.length ? full : mapped
  const words = longer.split(' ').slice(1)
  const dir = /^(?:N|S|W|E|NW|NE|SW|SE)$/
  const post = words.length > 2 && dir.test(words.at(-1)) ? words.pop() : null
  const suffix =
    'St Ave Rd Dr Ct Blvd Ln Cir Way Trl Pkwy Pl Hwy Ter Sq Loop Cv Path Run Park Walk Trce Grv Crk Gln Cmn Hts Holw Lk Lks Pt Rdg Row Xing Mews Aly Bnd Plz Vw'
      .split(' ')
      .find((k) => k.toUpperCase() === words.at(-1))
  if (
    !suffix ||
    (full !== mapped &&
      (post || longer.slice(0, longer.lastIndexOf(' ')) !== (longer === full ? mapped : full)))
  )
    throw Error('Ambiguous or conflicting streets')
  words.pop()
  const pre = words.length > 1 && dir.test(words[0]) ? words.shift() : null
  const name = words.join(' ')
  if (
    !/^[A-Z0-9' -]+$/.test(name) ||
    !/[A-Z]/.test(name) ||
    words.some((w) => dir.test(w)) ||
    /\b(?:UNIT|APT|SUITE|STE|BLDG|LOT|BOX|FL|FLOOR|RM)\b/.test(name) ||
    (/\b\d+\b/.test(name) && !/^\d+ MILE$/.test(name))
  )
    throw invalidSourceRecord;
  const address = {
    street_number: number,
    street_pre_directional_text: pre,
    street_name: name,
    street_suffix_type: suffix,
    street_post_directional_text: post,
    route_number: null,
    unit_identifier: unit,
    city_name: locality[1],
    state_code: 'MI',
    postal_code: locality[2],
    plus_four_postal_code: locality[3] || null,
    county_name: 'Macomb',
    country_code: 'US',
  }
  if (community !== undefined) {
    if (!/^[A-Z][A-Z '-]+$/.test(clean(community)) || bad.test(clean(community)))
      throw Error('Invalid community')
    address.municipality_name = clean(community)
  }
  return address
}
function boundary(data, feature) {
  const rings = feature.geometry?.rings
  if (
    data.geometryType !== 'esriGeometryPolygon' ||
    data.spatialReference?.wkid !== 4326 ||
    !Array.isArray(rings) ||
    rings.length !== 1 ||
    !Array.isArray(rings[0])
  )
    throw invalidSourceRecord;
  const ring = rings[0]
  if (
    ring.length < 4 ||
    ring.some(
      (p) =>
        !Array.isArray(p) ||
        p.length !== 2 ||
        !p.every(Number.isFinite) ||
        p[0] < -83.12 ||
        p[0] > -82.66 ||
        p[1] < 42.43 ||
        p[1] > 42.92,
    ) ||
    ring[0].join() !== ring.at(-1).join()
  )
    throw invalidSourceRecord;
  // Shift the origin to preserve precision on small parcels.
  const [lon, lat] = ring[0]
  let area = 0,
    x = 0,
    y = 0
  for (let i = 1; i < ring.length; i++) {
    const x0 = ring[i - 1][0] - lon,
      y0 = ring[i - 1][1] - lat,
      x1 = ring[i][0] - lon,
      y1 = ring[i][1] - lat
    const cross = x0 * y1 - x1 * y0
    area += cross
    x += (x0 + x1) * cross
    y += (y0 + y1) * cross
  }
  if (!area) throw invalidSourceRecord;
  return {
    ring,
    location: {
      longitude: lon + x / (3 * area),
      latitude: lat + y / (3 * area),
      township: null,
      range: null,
      section: null,
      block: null,
    },
  }
}
function valid(id) {
  return typeof id === 'string' && /^(?:0[1-9]|1[0-9])-\d{2}-\d{3}-\d{3}$/.test(id)
}
function query(id) {
  return {
    where: ["TAX_ID='" + id + "'"],
    outFields: [fields],
    returnGeometry: ['true'],
    outSR: ['4326'],
    f: ['json'],
  }
}
function parcel(data, id) {
  const feature = data.features?.[0],
    a = feature?.attributes
  if (
    !valid(id) ||
    data.error ||
    data.exceededTransferLimit ||
    !Array.isArray(data.features) ||
    data.features.length !== 1 ||
    a?.TAX_ID !== id ||
    typeof a.BSA_ID !== 'string' ||
    !/^\d\d-/.test(a.BSA_ID) ||
    a.BSA_ID.slice(3) !== id
  )
    throw invalidSourceRecord;
  const address = site(a.ADDRESS, a.propstreetcombined, a.propertyCityStateZip, a.CVT_NAME)
  const shape = boundary(data, feature)
  return { a, address, ...shape }
}
async function mapPreparedRecord({ input, readCaptureBytes, writeJson, writeRelationship }) {
  const captures = input.captures.captures
  const req = captures.find((c) => c.name === 'parcel')?.request
  const id = /^TAX_ID='([^']+)'$/.exec(req?.multiValueQueryString?.where?.[0])?.[1]
  if (
    !valid(id) ||
    [input.captures.request_identifier, input.parcel?.parcel_identifier, input.parcel_id].some(
      (x) => x != null && x !== id,
    )
  )
    throw invalidSourceRecord;
  let n = 0
  const link = (type, from, to) => writeRelationship({ name: 'rel_' + ++n, type, from, to })
  async function read(name, endpoint, expected) {
    const request = captures.find((c) => c.name === name)?.request,
      q = request?.multiValueQueryString
    if (
      request?.url !== endpoint ||
      request.method !== 'GET' ||
      request.body != null ||
      !q ||
      Object.keys(q).length !== Object.keys(expected).length ||
      Object.entries(expected).some(
        ([k, v]) => !Array.isArray(q[k]) || q[k].length !== 1 || q[k][0] !== v[0],
      )
    )
      throw Error('Unexpected Macomb request')
    const key = 'source_http_request_' + name
    await writeJson(key, request)
    await link('source_http_request_has_source_document', key, input.capture_documents[name])
    return JSON.parse(readCaptureBytes(name).toString())
  }
  async function emit(type, value, relation, key = type, sources = ['parcel']) {
    await writeJson(key, value)
    for (const source of sources)
      await link(type + '_has_source_http_request', key, 'source_http_request_' + source)
    if (relation) await link('property_has_' + relation, 'property', key)
  }
  const result = parcel(await read('parcel', url, query(id)), id)
  const { a, address, location, ring } = result
  if (captures.length !== 1) throw invalidSourceRecord;
  const property = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: null,
  }
  const legal = typeof a.LEGAL === 'string' ? a.LEGAL.trim() : ''
  if (legal && !/^(?:NONE|N\/A|UNKNOWN|NULL)$/i.test(legal)) {
    property.property_legal_description_text = legal
    const subdivision =
      /^"([^"]+)" LOT [\w-]+$/i.exec(legal) ||
      /^([A-Z0-9 .'-]+? SUB(?:DIVISION)?(?:\.? NO\. \d+)?) (?:\(L\d+|L\.\d+)/i.exec(legal)
    if (subdivision) property.subdivision = subdivision[1]
    const lot = /\bLOT ([A-Z0-9-]+)\.?$/i.exec(legal)
    if (lot && !/\bLOTS?\b/i.test(legal.slice(0, lot.index))) location.lot = lot[1]
    const plss = /^T(\d+N),\s*R(\d+E),\s*SEC (\d+)\b/i.exec(legal)
    if (plss) Object.assign(location, { township: plss[1], range: plss[2], section: plss[3] })
  }
  if (clean(a.zoning) && !bad.test(clean(a.zoning))) property.zoning = a.zoning.trim()
  if (/ VACANT$/.test(clean(a.propstreetcombined))) property.build_status = 'VacantLand'
  const statedAcres = /;\s*(\d+(?:\.\d+)?) AC\.$/i.exec(legal)?.[1]

  await emit('property', property)
  await emit('normalized_address', address, 'address')
  await emit('location', location, 'location')
  const original_url =
    url +
    '?' +
    Object.entries(query(id))
      .map(
        ([k, v]) =>
          k +
          '=' +
          encodeURIComponent(v[0])
            .replaceAll("'", '%27')
            .replaceAll('*', '%2A')
            .replaceAll('(', '%28')
            .replaceAll(')', '%29'),
      )
      .join('&')
  await emit('file', { name: 'Macomb County Parcel Data' + ' ' + id, original_url }, 'file')
  await emit('parcel', { parcel_identifier: id }, 'parcel')
  await emit('geometry', { polygon: ring.map(([longitude, latitude]) => ({ longitude, latitude })) })
  await link('parcel_has_geometry', 'parcel', 'geometry')
  // Both Michigan South layers store area in native square feet.
  const area = a.Shape__Area
  if (!Number.isFinite(area) || area < 1) throw invalidSourceRecord;
  await emit(
    'lot',
    {
      lot_type: area > 10890 ? 'GreaterThanOneQuarterAcre' : 'LessThanOrEqualToOneQuarterAcre',
      lot_area_sqft: Math.round(area),
      lot_size_acre: Number(statedAcres) > 0 ? Number(statedAcres) : area / 43560,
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
    'lot',
  )
  const owner = clean(a.ownername1)
  if (
    /^[A-Z0-9][A-Z0-9 '.-]+ (?:LLC|INC\.?|CORP\.?|LTD\.?)$/.test(owner) &&
    !bad.test(owner) &&
    !/\b(?:AND|ET AL|TRUST|C O|DBA)\b/.test(owner)
  ) {
    await emit('company', { name: owner, sunbiz_document_number: null })
    await link('company_has_property', 'company', 'property')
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
