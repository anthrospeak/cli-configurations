const valid = id => typeof id === 'string' && /^(?!0{10}|9{10})\d{10}$/.test(id)
const clean = v => String(v ?? '').trim().replace(/\s+/g, ' ').toUpperCase()
const placeholder = /\b(?:UNK|UNKNOWN|UNASSIGNED|NOT ASSIGNED|UNAVAILABLE|UNNAMED|NONE|NULL|UNDEFINED|NO NAME|NO ADDRESS|NO SITUS|NOT AVAILABLE|NOT APPLICABLE|UNDETERMINED|NONAME|ADDRESS|SITUS|VACANT|VARIOUS|MULTIPLE|PENDING|TBD|TEST|N\/?A|PO BOX|P O BOX|REDACTED|WITHHELD|PLACEHOLDER|MISSING|NO STREET|UNNUMBERED)\b/
const direction = /^(?:N|NE|E|SE|S|SW|W|NW)$/
const suffixes = 'Ave Blvd Cir Ct Dr Hwy Ln Pl Pkwy Rd Sq St Ter Trl Way Aly Loop Cv Pt Plz Row Walk Park Pass Run Path Bnd Ext Mews Hts Pike'.split(' ')

function site(line, city = null, zip = null) {
  const m = /^([1-9]\d*[A-Z]?) ([A-Z0-9' -]+?)(?: (?:APT |UNIT |SUITE |STE |# ?)([A-Z0-9]+(?:-[A-Z0-9]+)*))?$/.exec(line)
  if (!m || placeholder.test(line) || /^0+[A-Z]?$/.test(m[3]) ||
      (city !== null && (!/^[A-Z][A-Z '-]*$/.test(city) || placeholder.test(city))) ||
      (zip !== null && !/^4\d{4}(?:-\d{4})?$/.test(zip)))
    throw Error('Invalid property address')
  const parts = m[2].split(' ')
  const post = direction.test(parts.at(-1)) ? parts.pop() : null
  const suffix = suffixes.find(s => s.toUpperCase() === parts.at(-1))
  if (!suffix) throw Error('Unknown suffix or unmarked unit')
  parts.pop()
  const pre = parts.length > 1 && direction.test(parts[0]) ? parts.shift() : null
  if (!parts.length || parts.some(s => direction.test(s) || !/[A-Z]/.test(s) ||
      /^(?:AND|OR|APT|UNIT|STE|SUITE|BLDG|LOT)$/.test(s))) throw Error('Ambiguous street')
  return {
    street_number: m[1], street_name: parts.join(' '), street_suffix_type: suffix,
    street_pre_directional_text: pre, street_post_directional_text: post,
    unit_identifier: m[3] || null, route_number: null, city_name: city,
    postal_code: zip?.slice(0,5) || null, plus_four_postal_code: zip?.slice(6) || null,
    county_name: 'Fairfield', state_code: 'OH', country_code: 'US'
  }
}

const inCounty = (x, y) => Number.isFinite(x) && Number.isFinite(y) &&
  x > -82.9 && x < -82.3 && y > 39.5 && y < 40.05
// Ohio Geographically Referenced Information Program, Statewide Parcels Public View.
const layer = 'https://services2.arcgis.com/MlJ0G8iWUyC7jAmu/arcgis/rest/services/OhioStatewidePacels_full_view/FeatureServer/0/query'
const query = id => ({where:["County='Fairfield' AND LocalParcelID='" + id + "'"],
  outFields:['*'], returnGeometry:['true'], returnCentroid:['true'], outSR:['4326'], f:['json']})

function parcel(data, id) {
  if (!valid(id) || data.error || data.exceededTransferLimit || data.features?.length !== 1)
    throw Error('Expected one complete Ohio parcel')
  const {attributes:a, geometry, centroid} = data.features[0]
  if (a.County !== 'Fairfield' || a.LocalParcelID !== id || a.StateParcelID !== '39045-' + id ||
      (a.CAMADataSite && a.CAMADataSite !== 'https://auditorrealestate.fairfieldcountyohio.gov/Parcel?Parcel=' + id))
    throw Error('Conflicting county, parcel or CAMA link')
  // The statewide export separates the street and locality by two spaces.
  const parts = /^(.+)\s{2,}([A-Z][A-Z' -]+?)\s+(43\d{3}(?:-\d{4})?)$/.exec(a.SitusAddressAll?.trim().toUpperCase())
  const streetOnly = /^(.+)[ ]{3,}$/.exec(a.SitusAddressAll)
  if (!parts && !streetOnly) throw Error('Unrecognized statewide address')
  if (parts && ( /\s{2,}/.test(parts[2]) || direction.test(parts[2]) ||
      /^(?:APT|UNIT|STE|SUITE|BLDG|LOT)\b/.test(parts[2]))) throw Error('Ambiguous statewide situs')
  const address = parts ? site(clean(parts[1]), parts[2], parts[3]) : site(clean(streetOnly[1]))
  if (data.spatialReference?.wkid !== 4326 || !inCounty(centroid?.x, centroid?.y))
    throw Error('Invalid Fairfield parcel centroid')
  return {a, address, geometry, centroid}
}

async function acquireParcel({input, params, tools}) {
  const id = input?.parcel_id
  if (Object.keys(input ?? {}).join() !== 'parcel_id' || !valid(id) || Object.keys(params ?? {}).length)
    throw Error('Expected only parcel_id as a ten-digit string')
  const response = await tools.http.request({url:layer, method:'GET', multiValueQueryString:query(id)})
  if (response.status !== 200) throw Error('Parcel service HTTP ' + response.status)
  parcel(response.json(), id)
  await tools.capture.save('source', response)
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
