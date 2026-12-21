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
      throw invalidSourceRecord;
    line = text.slice(0, -city.length - 1)
  }
  const unit = / (?:APT |UNIT |STE |SUITE |# ?)([A-Z0-9]+(?:[-/][A-Z0-9]+)*)$/.exec(line)
    || (condo && / (\d+(?:[-/]\d+)*[A-Z]?)$/.exec(line))
  if (unit) line = line.slice(0, unit.index)
  if ((condo && !unit) || (unit && /^0+(?:[-/]0+)*$/.test(unit[1]))) throw invalidSourceRecord;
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
    throw invalidSourceRecord;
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
      data.features.length !== 1) throw invalidSourceRecord;
  const { attributes: a, centroid, geometry } = data.features[0]
  if (!a || Object.keys(a).some(k => !fields.includes(k)) ||
      a.County !== 'Lake' || a.LocalParcelID !== id || a.StateParcelID !== '39085-' + id ||
      (a.CAMADataSite && a.CAMADataSite !== 'https://auditor.lakecountyohio.gov/Datalets/Datalet.aspx?UseSearch=no&pin=' + id))
    throw invalidSourceRecord;
  const address = situs(a.SitusAddressAll, /^550:|\bCONDO/i.test(a.StateLUC))
  if (data.spatialReference?.wkid !== 4326 || !within(centroid?.x, centroid?.y) ||
      !Array.isArray(geometry?.rings) || !geometry.rings.length)
    throw invalidSourceRecord;
  for (const ring of geometry.rings) {
    if (!Array.isArray(ring) || ring.length < 4 || ring.some(([x,y]) => !within(x,y)) ||
        ring[0][0] !== ring.at(-1)[0] || ring[0][1] !== ring.at(-1)[1])
      throw invalidSourceRecord;
  }
  if (!Number.isFinite(a.Shape__Area) || a.Shape__Area <= 0) throw invalidSourceRecord
  return {a, address, centroid, rings: geometry.rings}
}

async function mapPreparedRecord({input, readCapture, writeJson, writeRelationship}) {
  const data = JSON.parse(await readCapture('source'))
  const id = data.features?.[0]?.attributes?.LocalParcelID
  const {a, address, centroid, rings} = parcel(data, id)
  const captures = input.captures.captures
  const request = captures[0]?.request
  const q = request?.multiValueQueryString
  const selector = input.captures.request_identifier
  if (selector != null && (typeof selector !== 'string' ||
      (selector !== id && !(/^\d{2}-[A-Z]-\d{3}-[A-Z0-9]-\d{2}-[A-Z0-9]{3}-\d$/.test(selector) && selector.replaceAll('-', '') === id))))
    throw invalidSourceRecord
  const expected = query(id)
  if (captures.length !== 1 || captures[0].name !== 'source' || request?.url !== layer ||
      request.method !== 'GET' || request.body != null || !q ||
      Object.keys(q).length !== Object.keys(expected).length ||
      Object.keys(expected).some(k => !Array.isArray(q[k]) || q[k].length !== 1 || q[k][0] !== expected[k][0]))
    throw invalidSourceRecord;
  const link = (type, from, to) => writeRelationship({type, from, to, name: 'rel_' + from + '_' + to})
  async function emit(type, value, name = type) {
    await writeJson(name, value)
    await link(type + '_has_source_http_request', name, 'source_http_request')
  }
  await writeJson('source_http_request', request)
  await link('source_http_request_has_source_document', 'source_http_request', input.capture_documents.source)
  const use = a.StateLUC || ''
  const usage = {Res: 'Residential', Com: 'Commercial', Ind: 'Industrial', Agr: 'Agricultural'}
  const category = /^\d{3}: (Res|Com|Ind|Agr)-/.exec(use)?.[1]
  await emit('property', {
    parcel_identifier: id, property_type: 'LandParcel', property_legal_description_text: null,
    property_usage_type: usage[category],
    number_of_units: use === '510: Res-Single Family' ? 1 : undefined,
    build_status: use === '500: Res-Vacant Land' ? 'VacantLand' : undefined
  })
  await emit('parcel', {parcel_identifier: id})
  await link('property_has_parcel', 'property', 'parcel')
  await emit('normalized_address', address)
  await link('property_has_address', 'property', 'normalized_address')
  await emit('location', {longitude: centroid.x, latitude: centroid.y,
    township: null, range: null, section: null, block: null})
  await link('property_has_location', 'property', 'location')
  // The schema cannot distinguish holes and disconnected rings.
  if (rings.length === 1) {
    await emit('geometry', {polygon: rings[0].map(([longitude, latitude]) => ({longitude, latitude}))})
    await link('parcel_has_geometry', 'parcel', 'geometry')
  }
  // OGRIP's native layer uses Ohio North feet. Shape area is mapped area,
  // not deed acreage or an individual condo owner's share.
  if (!/^550:|\bCONDO/i.test(use) && a.Shape__Area >= 1) {
    await emit('lot', {
      lot_area_sqft: Math.round(a.Shape__Area),
      lot_type: a.Shape__Area > 10890 ? 'GreaterThanOneQuarterAcre' : 'LessThanOrEqualToOneQuarterAcre',
      lot_length_feet: null, lot_width_feet: null, landscaping_features: null, view: null,
      fencing_type: null, fence_height: null, fence_length: null, driveway_material: null,
      driveway_condition: null, lot_condition_issues: null
    })
    await link('property_has_lot', 'property', 'lot')
  }
  const original_url = layer + '?' + Object.entries(expected)
    .map(([key, [value]]) => key + '=' + encodeURIComponent(value).replaceAll("'", '%27').replaceAll('*', '%2A'))
    .join('&')
  await emit('file', {name: 'Ohio OGRIP parcel ' + a.StateParcelID, original_url})
  await link('property_has_file', 'property', 'file')
  if (a.CAMADataSite) {
    await emit('file', {name: 'Lake County Auditor parcel ' + id, original_url: a.CAMADataSite}, 'file_auditor')
    await link('property_has_file', 'property', 'file_auditor')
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
