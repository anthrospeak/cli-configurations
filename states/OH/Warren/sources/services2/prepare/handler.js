// Ohio Geographically Referenced Information Program, Statewide Parcels Public View.
const layer = 'https://services2.arcgis.com/MlJ0G8iWUyC7jAmu/arcgis/rest/services/OhioStatewidePacels_full_view/FeatureServer/0/query'
const cama = layer.replace('/0/query', '/1/query')
const valid = id => typeof id === 'string' && /^(?!0{11})\d{11}$/.test(id)
const query = id => ({
  where: ["County='Warren' AND LocalParcelID='" + id + "'"], outFields: ['*'],
  returnGeometry: ['true'], returnCentroid: ['true'], outSR: ['4326'], f: ['json']
})
// Some Warren land records omit leading zeros in both CAMA keys.
const local = id => id.replace(/^0+/, '')
const detail = id => ({
  where: ["County='Warren' AND StateParcelID IN ('39165-" + id + "','39165-" + local(id) + "')"],
  outFields:['*'], returnGeometry:['false'], f:['json']
})
const invalid = /\b(?:UNASSIGNED|NOT NUMBERED|NOT PROVIDED|NOT KNOWN|NO NUMBER|NO HOUSE NUMBER|UNDEVELOPED|UNNAMED|UNK|UNKNOWN|NONE|NULL|UNDEFINED|UNAVAILABLE|UNDETERMINED|NONAME|NO NAME|NO STREET|NOT ASSIGNED|NOT AVAILABLE|NOT APPLICABLE|ADDRESS|SITUS|VACANT|MULTIPLE|VARIOUS|TEST|TBD|TBA|PENDING|INVALID|PLACEHOLDER|UNNUMBERED|N\/?A|PO BOX|P O BOX|MISSING|REDACTED|WITHHELD|UNSPECIFIED)\b/
const direction = /^(?:N|NE|E|SE|S|SW|W|NW)$/
const suffixes = 'Ave Blvd Cir Ct Dr Hwy Ln Pl Pkwy Rd Sq St Ter Trl Way Aly Loop Cv Pt Plz Row Walk Park Pass Run Path Bnd Ext Mews Hts Pike Trce Xing'.split(' ')

function situs(raw, condo) {
  if (typeof raw !== 'string') throw Error('Missing Warren situs')
  let line = raw.toUpperCase().trim().replace(/\s+/g, ' ')
  if (invalid.test(line)) throw Error('Placeholder Warren situs')
  // Some records end at the street. Never substitute the mailing city or ZIP.
  const zip = / (45\d{3})(?:-(\d{4}))?$/.exec(line)
  let city = null
  if (zip) {
    const text = line.slice(0, zip.index)
    // Only accept a clearly separated city after the street or unit.
    const tail = /\s{2,}([A-Z]+(?:[ '-][A-Z]+)*)\s+45\d{3}(?:-\d{4})?$/.exec(raw.trim().toUpperCase())
    const afterUnit = /(?:\d|#\w+) ([A-Z]+(?:[ '-][A-Z]+)*)$/.exec(text)
    city = tail?.[1] || afterUnit?.[1]
    if (!city || zip[1] === '45000' || /\b(?:APT|STE|UNIT|SUITE|BLDG|LOT|OH)\b/.test(city) || direction.test(city) ||
        suffixes.some(s => city.endsWith(' ' + s.toUpperCase())))
      throw Error('Ambiguous Warren locality')
    line = text.slice(0, -city.length - 1)
  }
  const unit = / (?:APT |UNIT |STE |SUITE |# ?)([A-Z0-9]+(?:[-/][A-Z0-9]+)*)$/.exec(line)
    || (condo && / (\d+(?:[-/]\d+)*[A-Z]?)$/.exec(line))
  if (unit) line = line.slice(0, unit.index)
  if ((condo && !unit) || (unit && /^0+(?:[-/]0+)*$/.test(unit[1]))) throw Error('Invalid Warren unit')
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
    throw Error('Invalid or ambiguous Warren street')
  return {
    street_number: number, street_pre_directional_text: pre, street_name: words.join(' '),
    street_suffix_type: suffix, street_post_directional_text: post, unit_identifier: unit?.[1] || null,
    route_number: null, city_name: city, postal_code: zip?.[1] || null,
    plus_four_postal_code: zip?.[2] || null, county_name: 'Warren', state_code: 'OH', country_code: 'US'
  }
}

function record(data, id, isDetail = false) {
  const a = data.features?.[0]?.attributes
  if (!valid(id) || data.error || data.exceededTransferLimit || data.features?.length !== 1 ||
      a?.County !== 'Warren' || (a.LocalParcelID !== id && !(isDetail && a.LocalParcelID === local(id))) ||
      a.StateParcelID !== '39165-' + a.LocalParcelID ||
      (isDetail && a.Name !== '39165 | ' + a.LocalParcelID))
    throw Error('Missing or conflicting Ohio Warren County record')
  return a
}
const within = (x,y) => Number.isFinite(x) && Number.isFinite(y) &&
  x > -84.38 && x < -83.93 && y > 39.23 && y < 39.61
function parcel(data,id) {
  const a = record(data,id)
  const {centroid,geometry} = data.features[0]
  if (data.geometryType !== 'esriGeometryPolygon' || data.spatialReference?.wkid !== 4326 ||
      !within(centroid?.x,centroid?.y) || !geometry?.rings?.length ||
      geometry.rings.some(r => r.length < 4 || JSON.stringify(r[0]) !== JSON.stringify(r.at(-1)) ||
        r.some(([x,y]) => !within(x,y))) || !Number.isFinite(a.Shape__Area) || a.Shape__Area <= 0 ||
      (a.CAMADataSite && !/^https:\/\/auditor\.warrencountyohio\.gov\/PropertySearch\/Summary\/Index\?account_nbr=\d*$/.test(a.CAMADataSite)))
    throw Error('Invalid Warren parcel geometry or auditor reference')
  return {a,centroid,rings:geometry.rings}
}
function check(a, b) {
  if (b && ['StateLUC','SitusAddressAll','LandArea','LandArea_PY'].some(k => a[k] != null && a[k] !== b[k]))
    throw Error('Ohio parcel and CAMA disagree')
  const row = b || a
  const use = row.StateLUC || ''
  return {address:situs(row.SitusAddressAll, /^550:|\bCONDO/i.test(use)), use}
}

async function acquireParcel({input, params, tools}) {
  const id = input?.parcel_id
  if (!valid(id) || Object.keys(input).join() !== 'parcel_id' || Object.keys(params || {}).length)
    throw Error('Expected only an eleven-digit Warren parcel_id string')
  async function get(url, multiValueQueryString) {
    const reply = await tools.http.request({url, method:'GET', multiValueQueryString})
    if (reply.status !== 200) throw Error('Ohio parcels HTTP ' + reply.status)
    return reply
  }
  const reply = await get(layer, query(id))
  const {a} = parcel(reply.json(),id)
  // A missing statewide join can leave the polygon's CAMA columns null.
  const second = a.SitusAddressAll == null ? await get(cama,detail(id)) : null
  check(a, second && record(second.json(), id, true))
  await tools.capture.save('parcel',reply)
  if (second) await tools.capture.save('cama',second)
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
