const clean = (v) =>
  String(v ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase()
const parcelPattern = /^(?!0000|9999)\d{4}-\d{2}-\d{4}\.\d{3}$/
const missing =
  /\b(?:REDACTED|VARIOUS|TEST|MISSING|X+|UNDETERMINED|NO PHYSICAL ADDRESS|UNKNOWN|UNK|UNASSIGNED|UNNAMED|TBD|VACANT|NONE|NULL|NA|N\/A|NO NAME|NO ADDRESS|NO STREET|NO SITUS|NOT ASSIGNED|NOT AVAILABLE|UNDEFINED|MULTIPLE|AND|OR|PO BOX|P O BOX|UNAVAILABLE)\b/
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
    /^99999/.test(part[1]) ||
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
    !/[A-Z]/.test(name) ||
    !/^[A-Z0-9][A-Z0-9 '-]*$/.test(name) ||
    /\b(?:RD|DR|LN|CT|AVE)\b/.test(name) ||
    /\b(?:UNIT|APT|STE|SUITE|LOT|BLDG|BUILDING|BOX)\b/.test(name) ||
    ((!suffix || /\b\d+\b/.test(name)) &&
      !/^(?:US |NC )?HWY \d+[A-Z]?$/.test(name) &&
      !(suffix === 'Hwy' && /^(?:US|NC) \d+[A-Z]?$/.test(name)))
  )
    throw invalidSourceRecord;
  return {
    country_code: 'US',
    state_code: 'NC',
    county_name: 'Wilson',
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
    typeof id !== 'string' ||
    !parcelPattern.test(id) ||
    p.stname !== 'NC' ||
    p.parno !== id ||
    p.stcntyfips !== '37195' ||
    p.nparno !== '37195_' + id ||
    p.stfips !== '37' ||
    p.cntyfips !== '195' ||
    p.cntyname !== 'Wilson' ||
    p.sstate !== 'NC'
  )
    throw invalidSourceRecord;
  const site = street(p.siteadd, p.scity, p.szip, p.sunit)
  for (const [value, field] of [
    [p.saddstr, 'street_number'],
    [p.saddstname, 'street_name'],
    [p.saddpref, 'street_pre_directional_text'],
    [p.saddstsuf, 'street_post_directional_text'],
    [p.saddsttyp, 'street_suffix_type'],
  ]) {
    if (clean(value) && clean(value) !== clean(site[field])) throw invalidSourceRecord;
  }
  // Wilson exports the seven-digit location key in saddno and the house
  // number in saddstr. Require the latter to corroborate the full situs.
  if (
    clean(p.saddstr) !== site.street_number ||
    (clean(p.saddno) && !/^[1-9]\d{6}$/.test(clean(p.saddno)) && clean(p.saddno) !== site.street_number)
  )
    throw invalidSourceRecord;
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

async function mapPreparedRecord(helpers) {
  const { caps, put, link, verify, finish } = context(helpers)
  const req = caps[0]?.request,
    q = req?.multiValueQueryString
  const id = /^stcntyfips='37195' AND parno='((?!0000|9999)\d{4}-\d{2}-\d{4}\.\d{3})'$/.exec(
    q?.where?.[0],
  )?.[1]
  if (
    !id ||
    q.where.length !== 1 ||
    req.url !== endpoint ||
    req.method !== 'GET' ||
    Object.keys(q).length !== 6 ||
    Object.entries({
      outFields: '*',
      f: 'json',
      returnGeometry: 'true',
      returnCentroid: 'true',
      outSR: '4326',
    }).some(([key, v]) => q[key]?.length !== 1 || q[key][0] !== v) ||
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
  if (clean(p.parusedsc2) === 'RESIDENTIAL SINGLE FAMILY' && p.struct === 'Y')
    property.property_type = 'SingleFamily'
  if (clean(p.parusedsc2) === 'MANUFACTURED HOME' && p.struct === 'Y')
    property.property_type = 'ManufacturedHome'
  if (clean(p.parusedesc) === 'RESIDENTIAL') property.property_usage_type = 'Residential'
  if (clean(p.parusedesc) === 'AGRICULTURAL') property.property_usage_type = 'Agricultural'
  if (p.struct === 'Y') property.build_status = 'Improved'
  if (clean(p.subdivisio)) property.subdivision = clean(p.subdivisio)
  if (Number.isInteger(p.structyear) && p.structyear >= 1600 && p.structyear < 2100) {
    if (p.struct === 'N') throw Error('Contradictory structure year')
    property.property_structure_built_year = p.structyear
  }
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
    lot: /^LOT ([A-Z0-9-]+)\b/.exec(clean(p.legdecfull))?.[1] || null,
    block: /\bBL(?:K|OCK) ([A-Z0-9-]+)\b/.exec(clean(p.legdecfull))?.[1] || null,
    section: null,
    range: null,
    township: null,
  })
  await link('property_has_location', 'property', 'location')
  // Record area may be a count of lots. Use acreage only with explicit units.
  const acres =
    p.gisacres > 0 ? p.gisacres : /^[\d.]+ AC(?:RE)?S?$/.test(clean(p.recareatx)) ? p.recareano : null
  if (acres > 0 || p.Shape__Area > 0) {
    await put('lot', lot(acres, p.Shape__Area))
    await link('property_has_lot', 'property', 'lot')
  }
  // Wilson often splits a joint name between the two owner lines. Never complete it by inference.
  const owner = clean(p.ownname)
  if (
    !clean(p.ownname2) &&
    /^[A-Z0-9 .'-]+ (?:LLC|CORP|INC|LTD|COMPANY|LP)\.?$/.test(owner) &&
    !missing.test(owner)
  ) {
    await put('company', { name: owner, sunbiz_document_number: null })
    await link('company_has_property', 'company', 'property')
  }
  // SALEDATETX is the published last-sale text. Exclude administrative
  // split dates, incomplete dates, and dates that disagree with SALEDATE.
  const raw = clean(p.saledatetx)
  const date = raw.replace(/^(\d{4})(\d\d)(\d\d)$/, '$1-$2-$3')
  if (
    p.saledate != null &&
    (!Number.isSafeInteger(p.saledate) || new Date(p.saledate).toISOString().slice(0, 10) !== date)
  )
    throw invalidSourceRecord;
  if (
    /^\d{8}$/.test(raw) &&
    date > '1900-01-01' &&
    date !== '1970-01-01' &&
    date < '2100-01-01' &&
    new Date(date).toISOString().slice(0, 10) === date &&
    /^DEED BOOK\/PAGE \d+\/(?:\d+|CDTH)$/.test(clean(p.sourceref))
  ) {
    await put('sales_history', { ownership_transfer_date: date })
    await link('property_has_sales_history', 'property', 'sales_history')
    const ref = /^DEED BOOK\/PAGE (\d+)\/(\d+)$/.exec(clean(p.sourceref))
    if (ref) {
      await put('deed', { book: ref[1], page: ref[2] })
      await link('sales_history_has_deed', 'sales_history', 'deed')
    }
  }
  await put('file', {
    name: 'Wilson County NC OneMap parcel ' + id,
    original_url: helpers.input.captures.sourceUrl.replace(/\*/g, '%2A'),
  })
  await link('property_has_file', 'property', 'file')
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
