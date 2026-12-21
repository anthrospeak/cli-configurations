// Loudoun County, Virginia, Office of Mapping and Geographic Information.
const validPin = (x) => typeof x === 'string' && /^(?!0+$)\d{12}$/.test(x)
const clean = (x) => x?.trim().toUpperCase().replace(/\s+/g, ' ') || ''
const bad =
  /\b(?:TEST|UNKNOWN|NONE|NULL|N A|NA|UNK|NOT KNOWN|NOT APPLICABLE|NOT AVAILABLE|NOT ASSIGNED|NO NAME|NO STREET|NO ADDRESS|NO SITUS|REDACTED|ADDRESS|TBD|T B D|TBA|MULTIPLE|VARIOUS|VACANT|UNAVAILABLE|UNNAMED|UNADDRESSED|UNASSIGNED|UNDETERMINED|UNDEFINED|MISSING|PENDING|PO BOX|P O BOX|X+)\b/
const dir = /^(?:N|S|E|W|NE|NW|SE|SW)$/
function situs(line, zip, city = null, town = null) {
  const street = clean(line)
  const marked = street.match(
    / (?:UNIT |APT |STE |SUITE |# ?)([A-Z0-9]+(?:-[A-Z0-9]+)?)$/,
  )
  const parts = (marked ? street.slice(0, marked.index) : street).split(' ')
  const number = parts.shift()
  const pre = dir.test(parts[0]) && parts.length > 2 ? parts.shift() : null
  const post = dir.test(parts.at(-1)) && parts.length > 2 ? parts.pop() : null
  const suffix = parts.pop()
  const type =
    'Aly Ave Blvd Bnd Cir Cmn Ct Cv Dr Fwy Gln Grv Hwy Ln Loop Mews Ml Park Pass Path Pike Pkwy Pl Plz Pt Rd Rdg Row Run Sq St Ter Trce Trl Tpke Vis Vw Walk Way Xing'
      .split(' ')
      .find((s) => s.toUpperCase() === suffix)
  const name = parts.join(' ')
  if (
    !/^[1-9]\d{0,5}[A-Z]?$/.test(number) ||
    /^9{5,}/.test(number) ||
    !type ||
    !/[A-Z]/.test(name) ||
    !/^([A-Z0-9][A-Z0-9'-]*)( [A-Z0-9][A-Z0-9'-]*)*$/.test(name) ||
    /\b(?:UNIT|SUITE|APT|STE|BLDG|LOT|PARCEL|N|E|W|S|NE|NW|SE|SW)\b/.test(
      name,
    ) ||
    bad.test(street) ||
    (marked && /^(?:0+|UNIT|SUITE|APT|STE)$/.test(marked[1])) ||
    [city, town].some(
      (x) => x != null && (!/^[A-Z][A-Z '-]+$/.test(x) || bad.test(x)),
    ) ||
    !/^201\d\d(?:-\d{4})?$/.test(zip)
  )
    throw invalidSourceRecord;
  const site = {
    street_number: number,
    street_name: name,
    street_suffix_type: type,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    unit_identifier: marked?.[1] || null,
    city_name: city,
    county_name: 'Loudoun',
    state_code: 'VA',
    postal_code: zip.slice(0, 5),
    plus_four_postal_code: zip.slice(6) || null,
    country_code: 'US',
    route_number: null,
  }
  if (town) site.municipality_name = town
  return site
}
function features(data) {
  if (data.error || data.exceededTransferLimit || !Array.isArray(data.features))
    throw invalidSourceRecord;
  return data.features.map((f) => f.attributes)
}
const url =
  'https://logis.loudoun.gov/gis/rest/services/COL/LMIS_ParcelsPlatfile/MapServer/0/query'
const query = (id) => ({
  where: ["VPC_PARCEL_KEY='" + id + "'"],
  outFields: ['*'],
  f: ['json'],
  returnGeometry: ['true'],
  outSR: ['4326'],
})
function parcel(data, id) {
  const rows = features(data),
    a = rows[0]
  if (
    !validPin(id) ||
    rows.length !== 1 ||
    !Number.isSafeInteger(a.OBJECTID) ||
    a.VPC_PARCEL_KEY?.trim() !== id
  )
    throw invalidSourceRecord;
  const place = /^([A-Z][A-Z '-]+) VA (201\d\d(?:-\d{4})?)$/.exec(
    clean(a.VPC_PRI_CTYST),
  )
  if (!place) throw Error('Missing or conflicting property city, state or ZIP')
  const site = situs(a.VPC_PRI_STR_ADDR, place[2], place[1])
  if (
    !site.unit_identifier &&
    (!id.endsWith('000') ||
      /\bCONDO(?:MINIUM)?S?\b/.test(clean(a.PA_SUBD_NAME)))
  )
    throw invalidSourceRecord;
  const rings = data.features[0].geometry?.rings
  if (
    data.spatialReference?.wkid !== 4326 ||
    !Array.isArray(rings) ||
    !rings.length ||
    rings.some(
      (ring) =>
        ring.length < 4 ||
        ring[0].join() !== ring.at(-1).join() ||
        ring.some(
          ([x, y]) =>
            !Number.isFinite(x) ||
            !Number.isFinite(y) ||
            x < -77.98 ||
            x > -77.29 ||
            y < 38.8 ||
            y > 39.35,
        ),
    )
  )
    throw invalidSourceRecord;
  if (
    a.PA_LEGAL_SQFT != null &&
    (!Number.isFinite(a.PA_LEGAL_SQFT) || a.PA_LEGAL_SQFT < 0)
  )
    throw Error('Invalid legal area')
  return { site, a, rings }
}
function verify(c, q, name) {
  const req = c.request
  const actual = req.multiValueQueryString
  if (
    c.name !== name ||
    c.type !== 'json' ||
    c.path !== 'captures/' + name + '.json' ||
    req.url !== url ||
    req.method !== 'GET' ||
    Object.keys(req).length !== 3 ||
    Object.keys(q).length !== Object.keys(actual).length ||
    Object.entries(q).some(
      ([k, [v]]) =>
        !Array.isArray(actual[k]) ||
        actual[k].length !== 1 ||
        actual[k][0] !== v,
    )
  )
    throw invalidSourceRecord;
}
async function writer({ writeJson, writeRelationship, input }, c) {
  const src = 'source_http_request'
  const link = (type, from, to) =>
    writeRelationship({ name: 'rel_' + from + '_' + to, type, from, to })
  const doc = input.capture_documents?.[c.name]
  if (!doc) throw Error('Missing embedded GIS evidence')
  await writeJson(src, c.request)
  await link('source_http_request_has_source_document', src, doc)
  async function emit(type, value) {
    await writeJson(type, value)
    await link(type + '_has_source_http_request', type, src)
  }
  const original_url =
    url +
    '?' +
    Object.entries(c.request.multiValueQueryString)
      .map(
        ([k, [v]]) =>
          k +
          '=' +
          encodeURIComponent(v).replace(/'/g, '%27').replace(/\*/g, '%2A'),
      )
      .join('&')
  return { emit, link, original_url }
}
async function mapPreparedRecord(ctx) {
  const [c, ...more] = ctx.input.captures.captures
  const id = /^VPC_PARCEL_KEY='(\d{12})'$/.exec(
    c?.request?.multiValueQueryString?.where?.[0],
  )?.[1]
  if (
    !validPin(id) ||
    more.length ||
    [
      ctx.input.captures.request_identifier,
      ctx.input.parcel?.parcel_identifier,
    ].some((x) => x != null && x !== id)
  )
    throw invalidSourceRecord;
  verify(c, query(id), 'parcel')
  const record = parcel(JSON.parse(await ctx.readCapture('parcel')), id)
  const { emit, link, original_url } = await writer(ctx, c)
  const prop = {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: null,
  }
  async function related(type, value, rel = type) {
    await emit(type, value)
    await link('property_has_' + rel, 'property', type)
  }
  const { a, rings } = record
  const sub = clean(a.PA_SUBD_NAME),
    zone = clean(a.VPC_PRIZONE_SUBCD),
    lot = clean(a.VPC_LOT)
  if (sub && !bad.test(sub)) prop.subdivision = sub
  if (zone && !bad.test(zone)) prop.zoning = zone
  if (a.VPC_RES_COM === 'R') prop.property_usage_type = 'Residential'
  if (a.VPC_RES_COM === 'C') prop.property_usage_type = 'Commercial'
  await emit('property', prop)
  await related('normalized_address', record.site, 'address')
  await related('file', {
    name: 'Loudoun County parcel ' + id + '.json',
    original_url,
  })
  await related('parcel', { parcel_identifier: id })
  await related('location', {
    lot: lot && !bad.test(lot) ? lot : null,
    block: null,
    section: null,
    township: null,
    range: null,
  })
  // A polygon with holes cannot be represented by the single-ring schema.
  if (rings.length === 1) {
    await emit('geometry', {
      polygon: rings[0].map(([longitude, latitude]) => ({
        longitude,
        latitude,
      })),
    })
    await link('parcel_has_geometry', 'parcel', 'geometry')
  }
  const area = a.PA_LEGAL_SQFT
  if (area >= 1)
    await related('lot', {
      lot_type:
        area > 10890
          ? 'GreaterThanOneQuarterAcre'
          : 'LessThanOrEqualToOneQuarterAcre',
      lot_area_sqft: Math.round(area),
      lot_size_acre: Number((area / 43560).toFixed(8)),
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
    })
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
