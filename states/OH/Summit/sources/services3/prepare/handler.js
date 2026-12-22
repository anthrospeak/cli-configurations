const valid = id => typeof id === 'string' && /^[0-9]{7}$/.test(id) && !/^0+$/.test(id)
const clean = v => String(v ?? '').trim().replace(/\s+/g, ' ')
const invalid = /\b(?:UNKNOWN|UNK|UNASSIGNED|UNNAMED|NOT ASSIGNED|NOT AVAILABLE|NOT APPLICABLE|NONE|NULL|NO NAME|NO ADDRESS|NO SITUS|VACANT|VARIOUS|MULTIPLE|PENDING|TBD|TBA|TEST|N\/?A|PO BOX|ADDRESS|UNAVAILABLE|UNDEFINED|REDACTED|UNDETERMINED)\b/
function address(line, unit) {
  const marker = /(?:^| )(?:APT |STE |UNIT |SUITE |# ?)([A-Z0-9-]+)$/
  const inline = marker.exec(line)?.[1]
  unit = marker.exec(unit)?.[1] || unit
  if (inline && unit && inline !== unit) throw Error('Conflicting units')
  unit = inline || unit || null
  if (invalid.test(line + ' ' + (unit || '')) || (unit &&
      (!/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(unit) || /^(0+|APT|UNIT|STE|SUITE|BLDG|LOT)$/.test(unit))))
    throw Error('Invalid site or unit')
  const words = line.replace(marker, '').split(' ')
  const number = words.shift()
  const dir = /^(?:N|NE|E|SE|S|SW|W|NW)$/
  const post = dir.test(words.at(-1)) ? words.pop() : null
  const types = 'Ave Blvd Cir Ct Dr Hwy Ln Pl Pkwy Rd Sq St Ter Trl Way Aly Loop Cv Pt Plz Row Walk Park Pass Run Path Bnd Ext Mews Hts Pike Rdg Ctr'.split(' ')
  const end = words.pop()
  const suffix = types.find(t => t.toUpperCase() === end)
  const pre = dir.test(words[0]) ? words.shift() : null
  if (!/^[1-9]\d*[A-Z]?$/.test(number) || !suffix || !words.length ||
      words.some(w => !/^[A-Z0-9.'-]+$/.test(w) || !/[A-Z]/.test(w) || dir.test(w) ||
        /^(APT|UNIT|STE|SUITE|BLDG|LOT|AND|OR|FLOOR|RM)$/.test(w)))
    throw Error('Ambiguous Summit property street')
  return {street_number:number, street_pre_directional_text:pre, street_name:words.join(' '),
    street_suffix_type:suffix, street_post_directional_text:post, unit_identifier:unit,
    route_number:null, city_name:null, county_name:'Summit', state_code:'OH', country_code:'US',
    postal_code:null, plus_four_postal_code:null}
}

const url = 'https://services3.arcgis.com/3Ukh5HzAdI6WZ3KP/arcgis/rest/services/Parcels_07162026/FeatureServer/0/query'
const query = id => ({where:["parcelid='" + id + "'"], outFields:['*'], returnGeometry:['true'], outSR:['4326'], f:['json']})

function parcel(data, id) {
  const feature = data.features?.[0]
  const row = feature?.attributes
  if (!valid(id) || data.error || data.exceededTransferLimit || data.features?.length !== 1 ||
      row?.parcelid !== id || row.lowparcelid !== id || clean(row.building) ||
      data.geometryType !== 'esriGeometryPolygon' || data.spatialReference?.wkid !== 4326)
    throw Error('Incomplete or ambiguous Summit GIS parcel')
  const site = address(clean(row.siteaddress).toUpperCase(), clean(row.unit).toUpperCase())
  const rings = feature.geometry?.rings
  if (rings?.length !== 1 || rings[0].length < 4 || JSON.stringify(rings[0][0]) !== JSON.stringify(rings[0].at(-1)))
    throw Error('Expected a single closed parcel polygon')
  const polygon = rings[0].map(([longitude, latitude]) => {
    if (![longitude,latitude].every(Number.isFinite) || longitude < -82 || longitude > -81 || latitude < 40.8 || latitude > 41.5)
      throw Error('Invalid Summit GIS geometry')
    return {longitude, latitude}
  })
  return {row, site, polygon}
}

async function acquireParcel({input, params, tools}) {
  if (!input || Array.isArray(input) || Object.keys(input).join() !== 'parcel_id' ||
      !valid(input.parcel_id) || Object.keys(params || {}).length) throw Error('Only parcel_id is accepted')
  const reply = await tools.http.request({url, method:'GET', multiValueQueryString:query(input.parcel_id)})
  if (reply.status !== 200) throw Error('Summit GIS HTTP ' + reply.status)
  parcel(reply.json(), input.parcel_id)
  await tools.capture.save('parcel', reply)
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
