const pinPattern = /^(?!0{10}$)\d{10}$/
const clean = (s) => (typeof s === 'string' ? s.trim().replace(/\s+/g, ' ').toUpperCase() : '')
function siteAddress(line, city, state, zip) {
  const bad =
    /\b(?:UNKNOWN|UNK|UNASSIGNED|UNNAMED|TBD|VACANT|NO ADDRESS|NOT AVAILABLE|NO SITUS|UNAVAILABLE|NO NAME|NONE|NULL|UNDETERMINED|NOT ASSIGNED|UNDEVELOPED|WITHHELD|REDACTED|PENDING|PLACEHOLDER|NA|MISSING|CONFIDENTIAL|PO BOX)\b/
  const site = clean(line).replaceAll('.', '')
  city = clean(city)
  const m =
    /^((?:0*[1-9]\d*[A-Z]?|\d{1,3}[NSEW]\d{3,4})) (.+?)(?: (?:#\s*|UNIT |APT |STE |SUITE )([A-Z0-9]+(?:-[A-Z0-9]+)*))?$/.exec(
      site,
    )
  if (
    !m ||
    bad.test(site) ||
    bad.test(city) ||
    !/^([A-Z][A-Z '-]+)$/.test(city) ||
    clean(state) !== 'IL' ||
    !/^60\d{3}(-\d{4})?$/.test(clean(zip))
  )
    throw invalidSourceRecord;
  const parts = m[2].split(' '),
    dir = /^(N|NE|NW|S|SE|SW|E|W)$/
  const pre = dir.test(parts[0]) ? parts.shift() : null
  const post = dir.test(parts.at(-1)) ? parts.pop() : null
  const full = {
    STREET: 'ST',
    LANE: 'LN',
    AVENUE: 'AVE',
    ROAD: 'RD',
    COURT: 'CT',
    PLACE: 'PL',
    DRIVE: 'DR',
    CIRCLE: 'CIR',
    BOULEVARD: 'BLVD',
    PARKWAY: 'PKWY',
    TERRACE: 'TER',
    TRAIL: 'TRL',
  }
  const suffixes =
    'St Ln Ave Rd Ct Pl Dr Cir Blvd Pkwy Ter Trl Sq Way Path Walk Run Loop Xing Pt Trce Plz Hwy Aly Row Hts Grv Gln Rdg Cv Crk Mnr Park'.split(
      ' ',
    )
  const last = parts.at(-1)
  const suffix = suffixes.find((x) => x.toUpperCase() === (full[last] || last))
  if (suffix) parts.pop()
  const name = parts.join(' ')
  const route = /^(?:IL |US |STATE )?(?:ROUTE|RTE|HWY) (\d+[A-Z]?)$/.exec(name)
  if (
    (!suffix && !route) ||
    !/[A-Z]/.test(name) ||
    !/^[A-Z0-9 '-]+$/.test(name) ||
    dir.test(name) ||
    /\b(?:UNIT|APT|STE|SUITE|BLDG|LOT|REAR|FL|AND|OR|FLOOR|RD|DR|LN|AVE|BLVD|CT|PL|STREET|ROAD|DRIVE)\b/.test(
      name,
    ) ||
    (!route && /\b\d+\b/.test(name))
  )
    throw invalidSourceRecord;
  return {
    country_code: 'US',
    state_code: 'IL',
    county_name: 'Kane',
    city_name: city,
    postal_code: clean(zip).slice(0, 5),
    plus_four_postal_code: clean(zip).split('-')[1] || null,
    street_number: m[1],
    street_name: name,
    street_suffix_type: suffix || null,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    unit_identifier: m[3] || null,
    route_number: route?.[1] || null,
  }
}

const layer =
  'https://services1.arcgis.com/oRKmdBXD6EbdmVgJ/arcgis/rest/services/KaneCo_IL_Parcels/FeatureServer/0/query'
function query(id) {
  return {
    where: ["PIN='" + id + "'"],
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
    data.features?.length !== 1 ||
    data.spatialReference?.wkid !== 4326 ||
    data.geometryType !== 'esriGeometryPolygon'
  )
    throw invalidSourceRecord;
  const { attributes: r, geometry } = data.features[0]
  if (!pinPattern.test(id) || r.PIN !== id || /CONDO/i.test(r.UseCodeDescription))
    throw invalidSourceRecord;
  const address = siteAddress(r.SiteAddress, r.SiteCity, r.SiteState, r.SiteZip)
  return { r, geometry, address }
}

function context({ input, writeJson, writeRelationship }, id) {
  if (
    !pinPattern.test(id) ||
    [input.captures.request_identifier, input.parcel?.parcel_identifier].some(
      (v) => v != null && v !== id,
    )
  )
    throw invalidSourceRecord;
  let n = 0
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + ++n })
  const put = async (type, data, name = type, source = 'source_http_request') => {
    await writeJson(name, data)
    await link(type + '_has_source_http_request', name, source)
    return name
  }
  async function source(c) {
    const key = c.name === 'parcel' ? 'source_http_request' : 'source_http_request_' + c.name
    await writeJson(key, c.request)
    await link('source_http_request_has_source_document', key, input.capture_documents[c.name])
    return key
  }
  async function property(address, legal, use) {
    const p = {
      parcel_identifier: id,
      property_legal_description_text: legal,
      property_type: 'LandParcel',
    }
    const usage = /^(RESIDENTIAL|INDUSTRIAL|COMMERCIAL|AGRICULTURAL)\b/.exec(use)?.[1]
    if (usage) p.property_usage_type = usage[0] + usage.slice(1).toLowerCase()
    if (/\bIMPROVED LOT\b/.test(use)) p.build_status = 'Improved'
    if (/^VACANT LOTS-LAND$/.test(use)) p.build_status = 'VacantLand'
    const lot = /^(?:(.+?) (?:- )?)?(?:LOT|LT) ([A-Z0-9-]+)$/.exec(legal || '')
    if (lot?.[1] && /\b(?:SUBDIVISION|SUB|NEIGHBORHOOD|UNIT)\b/.test(lot[1]))
      p.subdivision = lot[1].replace(/\s+:\s+/g, ' ')
    await put('property', p)
    await put('location', {
      section: null,
      township: null,
      range: null,
      block: /\b(?:BLK|BLOCK) ([A-Z0-9-]+)\b/.exec(legal)?.[1] || null,
      lot: lot?.[2] || null,
    })
    await put('normalized_address', address)
    await link('property_has_location', 'property', 'location')
    await link('property_has_address', 'property', 'normalized_address')
  }
  return { link, put, property, source }
}

async function mapPreparedRecord(h) {
  const list = h.input.captures.captures,
    c = list[0],
    req = c.request,
    q = req.multiValueQueryString
  const id = /^PIN='(\d{10})'$/.exec(q?.where?.[0])?.[1]
  const expected = query(id)
  if (
    list.length !== 1 ||
    c.name !== 'parcel' ||
    req.method !== 'GET' ||
    req.url !== layer ||
    !id ||
    Object.keys(q).length !== Object.keys(expected).length ||
    Object.keys(expected).some((k) => JSON.stringify(q[k]) !== JSON.stringify(expected[k]))
  )
    throw invalidSourceRecord;
  const { r, geometry, address } = parcel(JSON.parse(await h.readCapture('parcel')), id)
  const { link, put, source, property } = context(h, id)
  await source(c)
  await property(address, clean(r.LegalDesc) || null, clean(r.UseCodeDescription))
  await put('parcel', { parcel_identifier: id })
  await link('property_has_parcel', 'property', 'parcel')
  if (geometry?.rings?.length === 1) {
    const polygon = geometry.rings[0].map(([longitude, latitude]) => {
      if (
        !Number.isFinite(latitude) ||
        !Number.isFinite(longitude) ||
        latitude < 41 ||
        latitude > 43 ||
        longitude < -90 ||
        longitude > -87
      )
        throw invalidSourceRecord;
      return { latitude, longitude }
    })
    if (polygon.length < 4 || JSON.stringify(polygon[0]) !== JSON.stringify(polygon.at(-1)))
      throw Error('Unclosed parcel boundary')
    await put('geometry', { polygon })
    await link('parcel_has_geometry', 'parcel', 'geometry')
  }
  // Shape__Area is the GIS footprint in square feet (native Illinois East).
  // Road rights-of-way may be excluded. Prefer a positive recorded acreage.
  const acres = Number(r.RecordedAcreage)
  const sqft = Number.isFinite(acres) && acres > 0 ? acres * 43560 : r.Shape__Area
  if (Number.isFinite(sqft) && sqft > 0) {
    await put('lot', {
      lot_area_sqft: Math.round(sqft),
      lot_size_acre: acres > 0 ? acres : sqft / 43560,
      lot_type: sqft > 10890 ? 'GreaterThanOneQuarterAcre' : 'LessThanOrEqualToOneQuarterAcre',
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
    await link('property_has_lot', 'property', 'lot')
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
