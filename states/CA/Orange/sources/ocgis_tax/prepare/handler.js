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
    throw Error('Missing or ambiguous situs')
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
    throw Error('Missing, incomplete or conflicting parcel')
  const address = situs(a.situs)
  const rings = feature.geometry?.rings
  if (
    rings?.length !== 1 ||
    rings[0].length < 4 ||
    rings[0].some(([x, y]) => !inCounty(x, y)) ||
    rings[0][0].join() !== rings[0][rings[0].length - 1].join()
  )
    throw Error('Expected one closed parcel boundary')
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
    throw Error('Missing secured tax year')
  return Number(m[1])
}
async function acquireParcel({ input, params, tools }) {
  if (
    Object.keys(params ?? {}).length ||
    !input ||
    Object.keys(input).join() !== 'parcel_id' ||
    typeof input.parcel_id !== 'string' ||
    !/^(?:\d{8}|\d{3}-\d{3}-\d{2})$/.test(input.parcel_id)
  )
    throw Error('Expected only a string parcel_id')
  const id = input.parcel_id.replace(/^(\d{3})(\d{3})(\d{2})$/, '$1-$2-$3')
  if (id === '000-000-00') throw Error('Invalid parcel identifier')
  const response = await tools.http.get(
    layer +
      '/query?where=' +
      encodeURIComponent("assessment='" + id + "'") +
      '&outFields=*&returnGeometry=true&outSR=4326&f=json',
  )
  if (response.status !== 200) throw Error('OCGIS HTTP ' + response.status)
  record(response.json(), id)
  const roll = await tools.http.get(layer + '?f=json')
  if (roll.status !== 200) throw Error('Missing roll metadata')
  rollYear(roll.json())
  await tools.capture.save('roll', roll)
  await tools.capture.save('parcel', response)
}

// Direct CSV selectors remain strings, including padding and leading zeroes.
export async function fetch(context) {
  const row = context.input
  const keys = row && typeof row === 'object' && !Array.isArray(row) ? Object.keys(row) : []
  if (keys.length !== 1 || !['request_identifier', 'parcel_id'].includes(keys[0]) ||
      typeof row[keys[0]] !== 'string' || !row[keys[0]].trim()) {
    throw Error('INVALID_PARCEL_SELECTOR')
  }
  return acquireParcel({ ...context, input: { parcel_id: row[keys[0]] } })
}
