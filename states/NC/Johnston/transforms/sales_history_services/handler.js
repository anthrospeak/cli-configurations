const endpoint = 'https://services.nconemap.gov/secure/rest/services/NC1Map_Parcels/FeatureServer/1/query'
const clean = (value) =>
  String(value ?? '')
    .toUpperCase()
    .trim()
    .replace(/\s+/g, ' ')
const suffixes = {
  ROAD: 'Rd',
  STREET: 'St',
  LANE: 'Ln',
  COURT: 'Ct',
  BOULEVARD: 'Blvd',
  AVENUE: 'Ave',
  TERRACE: 'Ter',
  CIRCLE: 'Cir',
  HIGHWAY: 'Hwy',
  DRIVE: 'Dr',
  PARKWAY: 'Pkwy',
  PLACE: 'Pl',
  TRAIL: 'Trl',
  LOOP: 'Loop',
  WAY: 'Way',
  RUN: 'Run',
  PATH: 'Path',
  WALK: 'Walk',
  CROSSING: 'Xing',
  RIDGE: 'Rdg',
  TRACE: 'Trce',
  ALLEY: 'Aly',
  SQUARE: 'Sq',
  POINT: 'Pt',
  EXTENSION: 'Ext',
  COVE: 'Cv',
}
function address(street, city, state, zip, unit = '') {
  const line = clean(street).replace(/\./g, '')
  const secondary = /^(.+) (?:SUITE |STE |APT |UNIT |#)\s*([A-Z0-9-]+)$/.exec(line)
  if (secondary && clean(unit) && secondary[2] !== clean(unit).replace(/^#/, '')) throw invalidSourceRecord;
  const parts = (secondary ? secondary[1] : line).split(' ')
  const unitId = secondary ? secondary[2] : clean(unit).replace(/^#/, '')
  const placeholder =
    /\b(?:UNK|UNKNOWN|NONE|NULL|UNASSIGNED|UNNAMED|TBD|NA|N\/A|NO ADDRESS|NO SITUS|NOT AVAILABLE|NOT ASSIGNED|VACANT|UNDEFINED|NOT APPLICABLE|NO STREET|UNDETERMINED|NOT PROVIDED|NO NAME)\b/
  const number = parts.shift()
  const direction = /^(?:N|S|W|E|NE|NW|SE|SW)$/
  const pre = direction.test(parts[0]) ? parts.shift() : null
  const post = direction.test(parts[parts.length - 1]) ? parts.pop() : null
  const last = parts.pop()
  const suffix = suffixes[last] || Object.values(suffixes).find((x) => x.toUpperCase() === last)
  if (
    !/^(?!0+[A-Z]?$)\d+[A-Z]?$/.test(number) ||
    !suffix ||
    !parts.length ||
    typeof city !== 'string' ||
    !/^[A-Z][A-Z '.-]*$/.test(clean(city)) ||
    placeholder.test(clean(city)) ||
    placeholder.test(line) ||
    !/^[A-Z0-9 '-]+$/.test(parts.join(' ')) ||
    !/[A-Z]/.test(parts.join(' ')) || / (?:AND|OR) |\b(?:PO BOX|P O BOX)\b/.test(line) ||
    (unitId && (!/^[A-Z0-9-]+$/.test(unitId) || placeholder.test(unitId))) ||
    /^(?:00000|99999)/.test(zip) ||
    !/^[A-Z]{2}$/.test(state) ||
    !/^\d{5}(?:-?\d{4})?$/.test(zip) ||
    /\b(?:UNIT|APT|STE)\b|#/.test(parts.join(' '))
  )
    throw invalidSourceRecord;
  const plus = String(zip).replace('-', '').slice(5)
  return {
    country_code: 'US',
    street_number: number,
    street_name: parts.join(' '),
    street_suffix_type: suffix,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    route_number: null,
    unit_identifier: unitId || null,
    city_name: clean(city),
    state_code: state,
    postal_code: String(zip).slice(0, 5),
    plus_four_postal_code: plus && plus !== '0000' ? plus : null,
  }
}

function parcel(data, id) {
  if (data.error || data.exceededTransferLimit || data.features?.length !== 1)
    throw invalidSourceRecord;
  const p = data.features[0].attributes
  if (!/^\d{6}-\d{2}-\d{4}$/.test(id) || p.parno !== id ||
      p.stcntyfips !== '37101' || p.cntyname !== 'Johnston' || p.stfips !== '37' ||
      p.cntyfips !== '101' || p.nparno !== '37101_' + id || p.sstate !== 'NC')
    throw invalidSourceRecord;
  const site = address(p.siteadd, p.scity, p.sstate, p.szip, p.sunit)
  for (const [raw, expected] of [
    [p.saddno, site.street_number], [p.saddpref, site.street_pre_directional_text],
    [p.saddstname, site.street_name], [p.saddstsuf, site.street_post_directional_text],
    [p.saddsttyp, site.street_suffix_type],
  ]) {
    if (clean(raw) && clean(raw) !== clean(expected))
      throw Error('Conflicting dedicated situs field')
  }
  if (clean(p.saddstr) && clean(p.saddstr) !== clean(p.siteadd).replace(/^\S+ /, ''))
    throw Error('Conflicting dedicated street')
  return { p, site: { ...site, county_name: 'Johnston' } }
}

function lastSale(p) {
  // ArcGIS Last Sale Date only. Transform Date and deed reference are not sale dates.
  if (p.saledate == null) return null
  if (!Number.isSafeInteger(p.saledate) || Math.abs(p.saledate) < 100000000) return null
  const date = new Date(p.saledate).toISOString().slice(0, 10)
  if (date <= '1900-01-01' || date >= '2100-01-01') return null
  if (clean(p.saledatetx) && clean(p.saledatetx).replace(/-/g, '') !== date.replace(/-/g, ''))
    throw invalidSourceRecord;
  return date
}

async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const captures = input.captures.captures
  if (captures.length !== 1 || captures[0].name !== 'parcel') throw invalidSourceRecord;
  const request = captures[0].request
  const q = request.multiValueQueryString
  const id = /^stcntyfips='37101' AND parno='(\d{6}-\d{2}-\d{4})'$/.exec(q?.where?.[0])?.[1]
  if (request.method !== 'GET' || request.url !== endpoint || !id || q.where.length !== 1 ||
      [input.captures.request_identifier, input.parcel?.parcel_identifier].some(x => x != null && x !== id))
    throw invalidSourceRecord;
  const data = JSON.parse(await readCapture('parcel'))
  const { p, site } = parcel(data, id)
  let sequence = 0
  const link = (type, from, to) => writeRelationship({ type, name: 'rel_' + ++sequence, from, to })
  async function put(type, data, name = type) {
    await writeJson(name, data)
    await link(type + '_has_source_http_request', name, 'source_http_request')
    return name
  }
  await writeJson('source_http_request', request)
  await put('normalized_address', site)
  const property = {
    parcel_identifier: p.parno,
    property_legal_description_text: clean(p.legdecfull) || null,
    property_type: p.struct === 'Y' ? 'Building' : 'LandParcel',
  }
  if (p.struct === 'Y') property.build_status = 'Improved'
  if (Number.isInteger(p.structyear) && p.structyear >= 1600 && p.structyear < 2100) {
    if (p.struct === 'N') throw Error('Contradictory structure year')
    property.property_structure_built_year = p.structyear
  }
  if (/^SINGLE FAMILY (?:RESIDENTIAL|RESORT)$/.test(clean(p.parusedesc))) {
    property.property_usage_type = 'Residential'
    if (p.struct === 'Y') property.number_of_units = 1
  }
  if (clean(p.subdivisio)) property.subdivision = clean(p.subdivisio)
  await put('property', property)
  await link('property_has_address', 'property', 'normalized_address')
  const point = data.features[0].centroid
  if (data.spatialReference?.wkid !== 4326 || !Number.isFinite(point?.x) ||
      !Number.isFinite(point?.y) || Math.abs(point.x) > 180 || Math.abs(point.y) > 90)
    throw Error('Invalid parcel centroid')
  await put('location', {
    longitude: point.x, latitude: point.y, block: null, lot: null,
    range: null, section: null, township: null,
  })
  await link('property_has_location', 'property', 'location')
  const date = lastSale(p)
  if (!date) throw invalidSourceRecord;
  await put('sales_history', { ownership_transfer_date: date })
  await link('property_has_sales_history', 'property', 'sales_history')
  await put('file', { name: 'Johnston County NC OneMap parcel ' + p.parno, original_url: input.captures.sourceUrl.replace(/\*/g, "%2A") })
  await link('property_has_file', 'property', 'file')
  await link('sales_history_has_file', 'sales_history', 'file')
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
