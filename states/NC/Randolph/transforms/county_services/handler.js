const clean = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
const parcelPattern = /^(?!0+$)\d{10}$/
const missing =
  /\b(?:UNKNOWN|UNK|UNASSIGNED|UNNAMED|TBD|VACANT|NONE|NULL|NA|N\/A|NO NAME|NO ADDRESS|NO STREET|NO SITUS|NOT ASSIGNED|NOT AVAILABLE|UNDEFINED|MULTIPLE|AND|OR|PO BOX|P O BOX|UNAVAILABLE)\b/
const suffixes =
  'Rd Ln Ct Blvd Ave St Ter Cir Hwy Dr Pkwy Pl Trl Loop Way Run Path Walk Xing Rdg Trce Aly Sq Pt Ext Cv Bnd Drs Grv Lndg Pass Park Brg Gln Lk Vw Crk Hbr Row Hts Vly Trak'.split(
    ' ',
  )
const direction = /^(?:N|S|E|W|NE|NW|SE|SW)$/
function street(raw, city, zip, unit) {
  const line = clean(raw).replace(/\./g, '')
  const part =
    /^(0*[1-9]\d*[A-Z]?) (.+?)(?: (?:UNIT |APT |STE |SUITE |#\s*)([A-Z0-9]+(?:-[A-Z0-9]+)*))?$/.exec(line)
  city = clean(city)
  zip = clean(zip)
  unit = clean(unit).replace(/^#\s*/, '')
  if (
    !part ||
    missing.test(line) ||
    missing.test(city) ||
    missing.test(unit) ||
    (city &&
      (!/^[A-Z][A-Z '-]*$/.test(city) || /^(?:APT|SUITE|UNIT|STE|N|S|E|W|NE|NW|SE|SW)\b/.test(city))) ||
    (zip && !/^(?!00000|99999)\d{5}(?:-?\d{4})?$/.test(zip)) ||
    (unit && !/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(unit)) ||
    (unit && part[3] && unit !== part[3]) ||
    /^0+$/.test(part[3] || unit)
  )
    throw invalidSourceRecord;
  const bits = part[2].split(' ')
  const pre = direction.test(bits[0]) ? bits.shift() : null
  const post = direction.test(bits.at(-1)) ? bits.pop() : null
  const suffix = suffixes.find((x) => x.toUpperCase() === bits.at(-1))
  if (suffix) bits.pop()
  const name = bits.join(' ')
  if (
    !/^[A-Z0-9][A-Z0-9 '-]*$/.test(name) ||
    /\b(?:UNIT|APT|STE|SUITE|LOT|BLDG|BUILDING|BOX)\b/.test(name) ||
    ((!suffix || /\b\d+\b/.test(name)) && !/^(?:OLD )?(?:US |NC )?HWY \d+[A-Z]?$/.test(name))
  )
    throw invalidSourceRecord;
  return {
    country_code: 'US',
    state_code: 'NC',
    county_name: 'Randolph',
    street_number: part[1],
    street_pre_directional_text: pre,
    street_name: name,
    street_suffix_type: suffix || null,
    street_post_directional_text: post,
    route_number: null,
    unit_identifier: part[3] || unit || null,
    city_name: city || null,
    postal_code: zip.slice(0, 5) || null,
    plus_four_postal_code: zip.replace('-', '').slice(5) || null,
  }
}

const endpoint = 'https://services.nconemap.gov/secure/rest/services/NC1Map_Parcels/FeatureServer/1/query'
function parcel(data, id) {
  if (data.error || data.exceededTransferLimit || data.features?.length !== 1)
    throw invalidSourceRecord;
  const p = data.features[0].attributes
  if (
    !parcelPattern.test(id) ||
    p.parno !== id ||
    p.stcntyfips !== '37151' ||
    p.nparno !== '37151_' + id ||
    p.stfips !== '37' ||
    p.cntyfips !== '151' ||
    p.cntyname !== 'Randolph' ||
    p.sstate !== 'NC'
  )
    throw invalidSourceRecord;
  const site = street(p.siteadd, p.scity, p.szip, p.sunit)
  for (const [value, field] of [
    [p.saddno, 'street_number'],
    [p.saddstname, 'street_name'],
    [p.saddpref, 'street_pre_directional_text'],
    [p.saddstsuf, 'street_post_directional_text'],
    [p.saddsttyp, 'street_suffix_type'],
  ]) {
    if (clean(value) && clean(value) !== clean(site[field])) throw invalidSourceRecord;
  }
  if (clean(p.saddstr) && clean(p.saddstr) !== clean(p.siteadd).replace(/^\S+ /, ''))
    throw Error('Situs street mismatch')
  return { site, p }
}
function context({ input, writeJson, writeRelationship }) {
  const caps = input.captures.captures,
    used = new Set()
  let seq = 0
  const link = (type, from, to) => writeRelationship({ type, from, to, name: 'rel_' + ++seq })
  async function cite(type, key, source) {
    const req = 'source_http_request_' + source
    if (!used.has(source)) {
      const cap = caps.find((c) => c.name === source)
      if (!cap) throw Error('Missing ' + source)
      await writeJson(req, cap.request)
      await link('source_http_request_has_source_document', req, input.capture_documents[source])
      used.add(source)
    }
    await link(type + '_has_source_http_request', key, req)
  }
  async function put(type, data, source = 'parcel', key = type) {
    await writeJson(key, data)
    await cite(type, key, source)
    return key
  }
  function verify(id) {
    if (
      !parcelPattern.test(id) ||
      [input.captures.request_identifier, input.parcel?.parcel_identifier].some((x) => x != null && x !== id)
    )
      throw invalidSourceRecord;
  }
  function finish() {
    if (used.size !== caps.length) throw Error('Unexpected or repeated source')
  }
  return { caps, link, put, cite, verify, finish }
}

function lot(acres, area) {
  return {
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
    lot_size_acre: acres > 0 ? acres : null,
    lot_area_sqft: area > 0 ? Math.round(area) : null,
    lot_type:
      acres > 0 ? (acres > 0.25 ? 'GreaterThanOneQuarterAcre' : 'LessThanOrEqualToOneQuarterAcre') : null,
  }
}

async function boundary(data, put, link) {
  const rings = data.features[0].geometry?.rings
  if (data.spatialReference?.wkid !== 4326 || !rings?.length) throw invalidSourceRecord;
  // A single polygon array cannot represent multiple components or holes.
  if (rings.length !== 1) return
  const points = rings[0]
  if (
    points.length < 4 ||
    points.some(
      ([x, y]) => !Number.isFinite(x) || !Number.isFinite(y) || x < -85 || x > -75 || y < 33 || y > 37,
    ) ||
    points[0][0] !== points.at(-1)[0] ||
    points[0][1] !== points.at(-1)[1]
  )
    throw Error('Invalid parcel ring')
  await put('geometry', { polygon: points.map(([longitude, latitude]) => ({ longitude, latitude })) })
  await link('parcel_has_geometry', 'parcel', 'geometry')
}

function ownerParty(raw) {
  const name = clean(raw).replace(/,$/, '')
  if (!name || /;|\b(?:TRUST|TRUSTEE|HEIRS|ETAL|ESTATE|ET ALS?|UNKNOWN|UNASSIGNED|ETUX|AND)\b/.test(name))
    return
  if (
    /\b(?:LLC|INC|CORP|COMPANY|LTD|LLP|LP|ASSOCIATION)$/.test(name) &&
    !/, /.test(name.replace(/, (LLC|INC)$/, ' $1'))
  )
    return ['company', { name, sunbiz_document_number: null }]
  const p = /^([A-Z'-]+), ([A-Z'-]+)(?: ([A-Z'-]+))?$/.exec(name)
  if (!p || /\b(?:JR|SR|III?|IV|LLC|STATE|COUNTY|CITY|TRUSTEES|HOLDINGS|DEVELOPMENT|PROPERTIES)\b/.test(name))
    return
  const title = (s) => s?.toLowerCase().replace(/\b[a-z]/g, (x) => x.toUpperCase()) || null
  return [
    'person',
    {
      last_name: title(p[1]),
      first_name: title(p[2]),
      middle_name: title(p[3]),
      birth_date: null,
      prefix_name: null,
      suffix_name: null,
      us_citizenship_status: null,
      veteran_status: null,
    },
  ]
}
function parties(put, link) {
  const cache = new Map()
  return async function add(names, sale) {
    for (const raw of new Set(names.map(clean))) {
      const party = ownerParty(raw)
      if (!party) continue
      const [type, entity] = party
      const key = JSON.stringify(entity)
      if (!cache.has(key)) cache.set(key, await put(type, entity, 'parcel', type + '_' + (cache.size + 1)))
      if (sale) await link('sales_history_has_' + type, sale, cache.get(key))
      else await link(type + '_has_property', cache.get(key), 'property')
    }
  }
}

async function mapPreparedRecord(helpers) {
  const { caps, put, link, verify, finish } = context(helpers)
  const req = caps[0]?.request,
    q = req?.multiValueQueryString
  const id = /^stcntyfips='37151' AND parno='(\d{10})'$/.exec(q?.where?.[0])?.[1]
  if (
    !id ||
    q.where.length !== 1 ||
    req.url !== endpoint ||
    req.method !== 'GET' ||
    q.outFields?.[0] !== '*' ||
    caps[0].name !== 'parcel'
  )
    throw invalidSourceRecord;
  verify(id)
  const data = JSON.parse(await helpers.readCapture('parcel'))
  const { p, site } = parcel(data, id)
  const property = {
    parcel_identifier: id,
    property_type: p.struct === 'Y' ? 'Building' : 'LandParcel',
    property_legal_description_text: clean(p.legdecfull) || null,
  }
  if (p.struct === 'Y') property.build_status = 'Improved'
  const subdivision = clean(p.subdivisio) || /^(.+?)(?: PH \d+ LO |;L\d)/.exec(clean(p.legdecfull))?.[1]
  if (subdivision) property.subdivision = subdivision
  if (Number.isInteger(p.structyear) && p.structyear >= 1600 && p.structyear < 2100) {
    if (p.struct === 'N') throw Error('Contradictory structure year')
    if (p.multistruc !== 'Y' && !(p.structno > 1)) property.property_structure_built_year = p.structyear
  }
  if (p.parusedesc === 'SINGLE FAMILY RESIDENCE') property.property_usage_type = 'Residential'
  if (/\bLIFE ESTATE\b/.test(clean(p.ownname))) property.ownership_estate_type = 'LifeEstate'
  await put('property', property)
  await put('normalized_address', site)
  await link('property_has_address', 'property', 'normalized_address')
  await put('parcel', { parcel_identifier: id })
  await link('property_has_parcel', 'property', 'parcel')
  await boundary(data, put, link)
  const point = data.features[0].centroid
  if (
    !Number.isFinite(point?.x) ||
    !Number.isFinite(point?.y) ||
    point.x < -85 ||
    point.x > -75 ||
    point.y < 33 ||
    point.y > 37
  )
    throw Error('Invalid WGS84 centroid')
  await put('location', {
    longitude: point.x,
    latitude: point.y,
    lot: /(?:^LOT |;L| LO )([A-Z0-9-]+)\b/.exec(clean(p.legdecfull))?.[1] || null,
    block: /\bBL(?:K|OCK) ([A-Z0-9-]+)\b/.exec(clean(p.legdecfull))?.[1] || null,
    section: null,
    range: null,
    township: null,
  })
  await link('property_has_location', 'property', 'location')
  const acres = p.recareano > 0 ? p.recareano : p.gisacres
  if (acres > 0) {
    await put('lot', lot(acres, acres * 43560))
    await link('property_has_lot', 'property', 'lot')
  }
  await parties(
    put,
    link,
  )(
    [p.ownname, p.ownname2].flatMap((s) =>
      clean(s)
        .replace(/ LIFE ESTATE$/, '')
        .replace(/ \(([A-Z '-]+, [A-Z '-]+)\)$/, ';$1')
        .split(';'),
    ),
  )
  // transfdate records conversion, not a sale. No assessment year is published.
  if (
    Number.isSafeInteger(p.saledate) &&
    p.saledate > Date.UTC(1900, 0, 1) &&
    p.saledate !== 0 &&
    p.saledate < Date.UTC(2100, 0, 1)
  ) {
    const date = new Date(p.saledate).toISOString().slice(0, 10)
    if (clean(p.saledatetx) && clean(p.saledatetx).replace(/-/g, '') !== date.replace(/-/g, ''))
      throw invalidSourceRecord;
    await put('sales_history', { ownership_transfer_date: date })
    await link('property_has_sales_history', 'property', 'sales_history')
    const ref = /^DEED BOOK\/PAGE (\d+)\/(\d+)$/.exec(clean(p.sourceref))
    if (ref) {
      await put('deed', { book: ref[1], page: ref[2] })
      await link('sales_history_has_deed', 'sales_history', 'deed')
    }
  }
  finish()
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
