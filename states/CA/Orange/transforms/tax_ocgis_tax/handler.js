const layer = 'https://www.ocgis.com/arcpub/rest/services/Treasurer_Tax_Collector/TTC/MapServer/0'
function street(raw, city, zip = null) {
  const line = raw.trim().toUpperCase().replace(/\s+/g, ' ')
  const match = /^([1-9]\d*) ([A-Z0-9' -]+?)(?: (?:APT |UNIT |STE |# ?)([A-Z0-9-]+))?$/.exec(line)
  if (
    !match ||
    /\b(?:UNKNOWN|UNK|UNASSIGNED|UNAVAILABLE|VACANT|NONE|NULL|TBD|SITUS|ADDRESS|PENDING|UNNAMED|UNDETERMINED|NOT ASSIGNED|NO STREET|NO NAME|NA|PO BOX|MULTIPLE|VARIOUS|TEST)\b/.test(
      match[2],
    ) ||
    /\b(?:APT|UNIT|STE|SUITE|LOT|BLDG)\b/.test(match[2]) ||
    /^(?:NONE|NA|UNKNOWN|0+)$/.test(match[3])
  )
    throw invalidSourceRecord;
  const parts = match[2].split(' ')
  const direction = /^(?:N|S|E|W|NE|NW|SE|SW)$/
  const pre = parts.length > 1 && direction.test(parts[0]) ? parts.shift() : null
  const post = parts.length > 2 && direction.test(parts[parts.length - 1]) ? parts.pop() : null
  const suffix =
    'St Ave Way Rd Dr Ct Pl Ln Cir Blvd Pkwy Trl Hwy Ter Loop Sq Aly Vis Plz Path Cv Pt Grv Holw Cor Row Walk Park'
      .split(' ')
      .find((v) => v.toUpperCase() === parts[parts.length - 1])
  if (suffix && parts.length > 1) parts.pop()
  else throw Error('Unrecognized street suffix or unmarked unit')
  if (parts.some((p) => direction.test(p) || !/[A-Z]/.test(p)))
    throw Error('Ambiguous street or unit')
  return {
    country_code: 'US',
    state_code: 'CA',
    county_name: 'Orange',
    city_name: city,
    street_number: match[1],
    street_name: parts.join(' '),
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    street_suffix_type: suffix,
    postal_code: zip,
    plus_four_postal_code: null,
    unit_identifier: match[3] ?? null,
    route_number: null,
  }
}
// The situs includes the city but has no postal code. Require a literal city
// after the street, including for multi-word cities and unincorporated places.
function situs(value) {
  const text = value?.trim().toUpperCase().replace(/\s+/g, ' ')
  const city =
    / (ALISO VIEJO|ANAHEIM|BREA|BUENA PARK|COSTA MESA|CYPRESS|DANA POINT|FOUNTAIN VALLEY|FULLERTON|GARDEN GROVE|HUNTINGTON BEACH|IRVINE|LA HABRA|LA PALMA|LAGUNA BEACH|LAGUNA HILLS|LAGUNA NIGUEL|LAGUNA WOODS|LAKE FOREST|LOS ALAMITOS|MISSION VIEJO|NEWPORT BEACH|ORANGE|PLACENTIA|RANCHO SANTA MARGARITA|SAN CLEMENTE|SAN JUAN CAPISTRANO|SANTA ANA|SEAL BEACH|STANTON|TUSTIN|VILLA PARK|WESTMINSTER|YORBA LINDA|ROSSMOOR|LADERA RANCH|MIDWAY CITY|TRABUCO CANYON|SILVERADO|NORTH TUSTIN|COTO DE CAZA|RANCHO MISSION VIEJO|NEWPORT COAST|CORONA DEL MAR|CAPISTRANO BEACH|SUNSET BEACH|FOOTHILL RANCH|PORTOLA HILLS|EAST IRVINE|EL TORO|SANTA ANA HEIGHTS)$/.exec(
      text,
    )
  if (!city) throw Error('Missing or unknown situs city')
  return street(text.slice(0, city.index), city[1])
}
function record(data, id) {
  const feature = data.features?.[0]
  const a = feature?.attributes
  if (
    data.error ||
    data.exceededTransferLimit ||
    data.features?.length !== 1 ||
    data.spatialReference?.wkid !== 4326 ||
    data.geometryType !== 'esriGeometryPolygon' ||
    !/^\d{3}-\d{3}-\d{2}$/.test(id) ||
    id === '000-000-00' ||
    a?.assessment !== id ||
    a.apn2 !== id.replace(/-/g, '') ||
    (a.VPB && a.VPB !== 'http://tax.ocgov.com/tcweb/search_parcel.asp?t_parcel_no=' + id)
  )
    throw invalidSourceRecord;
  const address = situs(a.situs)
  const rings = feature.geometry?.rings
  if (
    rings?.length !== 1 ||
    rings[0].length < 4 ||
    rings[0].some(([x, y]) => !inCounty(x, y)) ||
    rings[0][0].join() !== rings[0][rings[0].length - 1].join()
  )
    throw invalidSourceRecord;
  return { a, address, ring: rings[0] }
}
// Broad coordinate bounds guard against malformed coordinates and wrong SRs.
function inCounty(x, y) {
  return (
    Number.isFinite(x) && Number.isFinite(y) && x > -118.4 && x < -117.2 && y > 33.3 && y < 34.1
  )
}
function rollYear(data) {
  const m = /^(\d{4})-(\d{4}) Secured Property Tax Information$/.exec(data.name)
  if (
    data.error ||
    data.id !== 0 ||
    !m ||
    +m[2] !== +m[1] + 1 ||
    data.displayField !== 'assessment'
  )
    throw invalidSourceRecord;
  return Number(m[1])
}
// The MapServer returns a polygon without a centroid. Translate the ring
// before summing signed areas to avoid cancellation in longitude/latitude.
function center(ring) {
  const [lon, lat] = ring[0]
  let area = 0,
    x = 0,
    y = 0
  for (let i = 1; i < ring.length; i++) {
    const a = ring[i - 1][0] - lon,
      b = ring[i - 1][1] - lat,
      c = ring[i][0] - lon,
      d = ring[i][1] - lat
    const cross = a * d - b * c
    area += cross
    x += (a + c) * cross
    y += (b + d) * cross
  }
  if (!area) throw invalidSourceRecord;
  return { x: lon + x / (3 * area), y: lat + y / (3 * area) }
}
function amount(raw) {
  if (typeof raw !== 'string' || !/^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{1,2})?$/.test(raw))
    throw Error('Missing or invalid tax amount')
  const value = Number(raw.replace(/,/g, ''))
  if (!Number.isSafeInteger(Math.round(value * 100))) throw Error('Invalid tax amount')
  return value
}
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const link = (type, from, to) =>
    writeRelationship({ type, name: 'rel_' + from + '_to_' + to, from, to })
  async function source(name, url) {
    const c = input.captures.captures.filter((c) => c.name === name)
    if (c.length !== 1 || c[0].request?.method !== 'GET' || c[0].request.url !== url)
      throw Error('Incorrect source request')
    const key = 'source_http_request_' + name
    await writeJson(key, c[0].request)
    await link('source_http_request_has_source_document', key, input.capture_documents[name])
    return c[0].request.multiValueQueryString
  }
  const query = await source('parcel', layer + '/query')
  const id = /^assessment='(\d{3}-\d{3}-\d{2})'$/.exec(query.where?.[0])?.[1]
  if (query.where?.length !== 1 || !id || query.outSR?.join() !== '4326')
    throw invalidSourceRecord;
  const { a, address, ring } = record(JSON.parse(await readCapture('parcel')), id)
  const gis = 'source_http_request_parcel'
  const metadata = await source('roll', layer)
  if (metadata.f?.join() !== 'json') throw Error('Unexpected roll metadata')
  const year = rollYear(JSON.parse(await readCapture('roll')))
  const land = amount(a.alv),
    improvements = amount(a.aiv),
    assessed = amount(a.tav)
  if (Math.round(land * 100) + Math.round(improvements * 100) !== Math.round(assessed * 100))
    throw Error('Conflicting assessment components')
  await writeJson('property', {
    parcel_identifier: id,
    property_type: 'LandParcel',
    property_legal_description_text: null,
  })
  await writeJson('normalized_address', address)
  await link('normalized_address_has_source_http_request', 'normalized_address', gis)
  await link('property_has_address', 'property', 'normalized_address')
  await link('property_has_source_http_request', 'property', gis)
  const { x, y } = center(ring)
  if (
    !inCounty(x, y) ||
    x < Math.min(...ring.map((p) => p[0])) ||
    x > Math.max(...ring.map((p) => p[0])) ||
    y < Math.min(...ring.map((p) => p[1])) ||
    y > Math.max(...ring.map((p) => p[1]))
  )
    throw invalidSourceRecord;
  await writeJson('location', {
    longitude: x,
    latitude: y,
    township: null,
    range: null,
    section: null,
    block: null,
    lot: null,
  })
  await link('property_has_location', 'property', 'location')
  await link('location_has_source_http_request', 'location', gis)
  await writeJson('tax', {
    tax_year: year,
    yearly_tax_amount: amount(a.ta),
    property_land_amount: land,
    property_building_amount: improvements,
    property_assessed_value_amount: assessed,
    monthly_tax_amount: null,
    period_start_date: null,
    period_end_date: null,
  })
  await link('property_has_tax', 'property', 'tax')
  await link('tax_has_source_http_request', 'tax', gis)
  await link('tax_has_source_http_request', 'tax', 'source_http_request_roll')
  await writeJson('file', {
    name: 'Orange County secured property tax ' + year + '-' + (year + 1) + ' ' + id,
    original_url:
      layer +
      '/query?where=' +
      encodeURIComponent(query.where[0]).replace(/'/g, '%27') +
      '&outFields=%2A&returnGeometry=true&outSR=4326&f=json',
  })
  await link('property_has_file', 'property', 'file')
  await link('tax_has_file', 'tax', 'file')
  await link('file_has_source_http_request', 'file', gis)
  await link('file_has_source_http_request', 'file', 'source_http_request_roll')
  await writeJson('tax_authority', {
    authority_name: 'County of Orange',
    authority_category: 'County',
    authority_account_identifier: null,
  })
  await link('tax_has_authority', 'tax', 'tax_authority')
  await link('property_has_tax_authority', 'property', 'tax_authority')
  await link('tax_authority_has_source_http_request', 'tax_authority', gis)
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
