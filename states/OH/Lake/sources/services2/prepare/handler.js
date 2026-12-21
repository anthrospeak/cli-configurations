// Ohio Geographically Referenced Information Program, Statewide Parcels Public View.
const layer = 'https://services2.arcgis.com/MlJ0G8iWUyC7jAmu/arcgis/rest/services/OhioStatewidePacels_full_view/FeatureServer/0/query'
const valid = id => typeof id === 'string' && /^(?!00)\d{2}[A-Z]\d{3}[A-Z0-9]\d{2}[A-Z0-9]{3}\d$/.test(id)
// Limit the captured feature to the fields used for parcel evidence.
// Mailing addresses and related contact fields have no role in situs.
const fields = [
  'OBJECTID', 'County', 'LocalParcelID', 'StateParcelID',
  'StateLUC', 'SitusAddressAll', 'CAMADataSite', 'Shape__Area'
]
const query = id => ({
  where: ["County='Lake' AND LocalParcelID='" + id + "'"], outFields: [fields.join(',')],
  returnGeometry: ['true'], returnCentroid: ['true'], outSR: ['4326'], f: ['json']
})
const invalid = /\b(?:UNASSIGNED|NOT NUMBERED|NOT PROVIDED|NOT KNOWN|NO NUMBER|NO HOUSE NUMBER|UNDEVELOPED|UNNAMED|UNK|UNKNOWN|NONE|NULL|UNDEFINED|UNAVAILABLE|UNDETERMINED|NONAME|NO NAME|NO STREET|NOT ASSIGNED|NOT AVAILABLE|NOT APPLICABLE|ADDRESS|SITUS|VACANT|MULTIPLE|VARIOUS|TEST|TBD|TBA|PENDING|INVALID|PLACEHOLDER|UNNUMBERED|N\/?A|PO BOX|P O BOX|MISSING|REDACTED|WITHHELD|UNSPECIFIED)\b/
const direction = /^(?:N|NE|E|SE|S|SW|W|NW)$/
const suffixes = 'Ave Blvd Cir Ct Dr Hwy Ln Pl Pkwy Rd Sq St Ter Trl Way Aly Loop Cv Pt Plz Row Walk Park Pass Run Path Bnd Ext Mews Hts Pike Trce Xing'.split(' ')

function situs(raw, condo) {
  if (typeof raw !== 'string') throw Error('Missing Lake situs')
  let line = raw.toUpperCase().trim().replace(/\s+/g, ' ')
  if (invalid.test(line)) throw Error('Placeholder Lake situs')
  // Some records end at the street. Never substitute the mailing city or ZIP.
  const zip = / (440\d{2})(?:-(\d{4}))?$/.exec(line)
  let city = null
  if (zip) {
    const text = line.slice(0, zip.index)
    // Only accept a clearly separated city after the street or unit.
    const tail = /\s{2,}([A-Z]+(?:[ '-][A-Z]+)*)\s+440\d{2}(?:-\d{4})?$/.exec(raw.trim().toUpperCase())
    const afterUnit = /(?:\d|#\w+) ([A-Z]+(?:[ '-][A-Z]+)*)$/.exec(text)
    city = tail?.[1] || afterUnit?.[1]
    if (!city || zip[1] === '44000' || /\b(?:APT|STE|UNIT|SUITE|BLDG|LOT|OH)\b/.test(city) || direction.test(city) ||
        suffixes.some(s => city.endsWith(' ' + s.toUpperCase())))
      throw Error('Ambiguous Lake locality')
    line = text.slice(0, -city.length - 1)
  }
  const unit = / (?:APT |UNIT |STE |SUITE |# ?)([A-Z0-9]+(?:[-/][A-Z0-9]+)*)$/.exec(line)
    || (condo && / (\d+(?:[-/]\d+)*[A-Z]?)$/.exec(line))
  if (unit) line = line.slice(0, unit.index)
  if ((condo && !unit) || (unit && /^0+(?:[-/]0+)*$/.test(unit[1]))) throw Error('Invalid Lake unit')
  const words = line.split(' ')
  const number = words.shift()
  const post = direction.test(words.at(-1)) ? words.pop() : null
  const suffix = suffixes.find(s => s.toUpperCase() === words.at(-1))
  if (!suffix) throw Error('Unknown street suffix or ambiguous unit')
  words.pop()
  const pre = direction.test(words[0]) ? words.shift() : null
  if (words.some((w, i) => i > 0 && suffixes.some(s => s.toUpperCase() === w)) ||
      !/^[1-9]\d{0,5}[A-Z]?$/.test(number) || /^9{5,}$/.test(number) || !words.length ||
      words.some(w => direction.test(w) || !/^[A-Z0-9'-]*[A-Z][A-Z0-9'-]*$/.test(w) ||
        /^(?:AND|OR|APT|UNIT|STE|SUITE|BLDG|LOT|BOX)$/.test(w)))
    throw Error('Invalid or ambiguous Lake street')
  return {
    street_number: number, street_pre_directional_text: pre, street_name: words.join(' '),
    street_suffix_type: suffix, street_post_directional_text: post, unit_identifier: unit?.[1] || null,
    route_number: null, city_name: city, postal_code: zip?.[1] || null,
    plus_four_postal_code: zip?.[2] || null, county_name: 'Lake', state_code: 'OH', country_code: 'US'
  }
}

const within = (x, y) => Number.isFinite(x) && Number.isFinite(y) &&
  x > -81.54 && x < -80.98 && y > 41.53 && y < 41.95

function parcel(data, id) {
  if (!valid(id) || data.error || data.exceededTransferLimit || !Array.isArray(data.features) ||
      data.features.length !== 1) throw Error('Expected one complete Lake County parcel')
  const { attributes: a, centroid, geometry } = data.features[0]
  if (!a || Object.keys(a).some(k => !fields.includes(k)) ||
      a.County !== 'Lake' || a.LocalParcelID !== id || a.StateParcelID !== '39085-' + id ||
      (a.CAMADataSite && a.CAMADataSite !== 'https://auditor.lakecountyohio.gov/Datalets/Datalet.aspx?UseSearch=no&pin=' + id))
    throw Error('Conflicting Lake County parcel identifiers')
  const address = situs(a.SitusAddressAll, /^550:|\bCONDO/i.test(a.StateLUC))
  if (data.spatialReference?.wkid !== 4326 || !within(centroid?.x, centroid?.y) ||
      !Array.isArray(geometry?.rings) || !geometry.rings.length)
    throw Error('Missing or inconsistent Lake geometry')
  for (const ring of geometry.rings) {
    if (!Array.isArray(ring) || ring.length < 4 || ring.some(([x,y]) => !within(x,y)) ||
        ring[0][0] !== ring.at(-1)[0] || ring[0][1] !== ring.at(-1)[1])
      throw Error('Invalid Lake parcel boundary')
  }
  if (!Number.isFinite(a.Shape__Area) || a.Shape__Area <= 0) throw Error('Invalid mapped area')
  return {a, address, centroid, rings: geometry.rings}
}

async function acquireParcel({input, params, tools}) {
  const raw = input?.parcel_id
  if (typeof raw !== 'string' || Array.isArray(input) || Object.keys(input).join() !== 'parcel_id' ||
      Object.keys(params || {}).length) throw Error('Only parcel_id is supported')
  const id = /^\d{2}-[A-Z]-\d{3}-[A-Z0-9]-\d{2}-[A-Z0-9]{3}-\d$/.test(raw)
    ? raw.replaceAll('-', '') : raw
  if (!valid(id)) throw Error('Expected a Lake County parcel ID')
  const response = await tools.http.request({method: 'GET', url: layer, multiValueQueryString: query(id)})
  if (response.status !== 200) throw Error('Ohio parcel service HTTP ' + response.status)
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
