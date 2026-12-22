const clean = value => (value ?? '').trim().toUpperCase().replace(/\s+/g, ' ')
const invalid = /\b(?:UNKNOWN|N\/A|T B D|NOT AVAILABLE|NOT PROVIDED|NO SITUS|UNNAMED|UNASSIGNED|UNDETERMINED|INVALID|NA|N A|NOT ASSIGNED|NO ADDRESS|NO NAME|NO STREET|UNAVAILABLE|REDACTED|VACANT|TBD|PENDING|NONE|NULL|UNK|VARIOUS|MULTIPLE|TEST|MISSING|UNADDRESSED)\b|^X+$/
const direction = /^(?:N|S|E|W|NE|NW|SE|SW)$/
const suffixes = 'Ave Blf Blvd Bnd Cir Crst Ct Cv Dr Fls Gln Grv Hl Holw Hwy Byp Knl Ln Lndg Loop Park Pass Path Pkwy Pl Pt Rd Rdg Run Spur Sq St Ter Trce Trl Vis Vw Walk Way Xing'.split(' ')
function suffixOf(type) {
  return suffixes.find(t => t.toUpperCase() === type) ||
    ({STREET:'St', ROAD:'Rd', AVENUE:'Ave', BOULEVARD:'Blvd', DRIVE:'Dr', LANE:'Ln',
      COURT:'Ct', PLACE:'Pl', HIGHWAY:'Hwy', PARKWAY:'Pkwy', CIRCLE:'Cir', TRAIL:'Trl'})[type]
}
function address(number, pre, name, type, post, unit, city, zip) {
  const suffix = suffixOf(type)
  const route = /^(?:(?:US|STATE|ID) )?(?:HWY|HIGHWAY|ROUTE) (\d+[A-Z]?)$/.exec(name)
  if (!/^[1-9]\d{0,5}[A-Z]?$/.test(number) || /^9{5,}/.test(number) ||
      !/^[A-Z0-9][A-Z0-9 .'-]*$/.test(name) || !/[A-Z]/.test(name) ||
      /\b(?:UNIT|SUITE|STE|APT|APARTMENT|BLDG|LOT|TRLR|BOX|AND|N|E|S|W|NW|NE|SE|SW)\b/.test(name) ||
      [name, unit, city].some(x => invalid.test(x.replaceAll('.', ''))) ||
      (pre && !direction.test(pre)) || (post && !direction.test(post)) ||
      (type && !suffix) || (unit && (!/^[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(unit) || /^(?:0+|APT|UNIT|SUITE|STE|BLDG)$/.test(unit))) ||
      !/^[A-Z][A-Z '-]+$/.test(city) || !/^83[67]\d\d(?:-\d{4})?$/.test(zip))
    throw Error('Invalid or ambiguous Ada County situs')
  return {
    street_number: number, street_pre_directional_text: pre || null, street_name: name,
    street_suffix_type: suffix || null, street_post_directional_text: post || null,
    route_number: route?.[1] || null, unit_identifier: unit || null,
    city_name: city, state_code: 'ID', county_name: 'Ada', country_code: 'US',
    postal_code: zip.slice(0, 5), plus_four_postal_code: zip.slice(6) === '0000' ? null : zip.slice(6) || null,
  }
}

// Ada County Assessor, Parcel Boundaries. Attribute definitions in GISUserGuide_PUBLICac.pdf, p. 4.
const endpoint = 'https://services2.arcgis.com/dgGjZc6xAH5m5JyP/arcgis/rest/services/Parcels/FeatureServer/5/query'
// AdaCountyGIS item c3c3a02008e7433a860938d693eba7b0 (CC0). Only request the fields used here.
const fields = [
  'OBJECTID', 'PARCEL', 'PROPYEAR', 'PROPCODE', 'ADDRESS', 'PROPADDNUM', 'PROPPREDIR',
  'PROPSTNM', 'PROPSTTYPE', 'PROPPOST', 'PROPUNIT', 'PROPUNUM', 'CITY_STATE',
  'LEGAL1', 'LEGAL2', 'LEGAL3', 'LEGAL4', 'LEGAL5', 'ZONING', 'TOTALVALUE',
  'HOMEEXEMPT', 'ACRES', 'SECTION', 'SUBNM',
]
function query(id) {
  if (typeof id !== 'string' || !/^[A-Z](?!0{10}$)\d{10}$/.test(id)) throw Error('Expected an Ada parcel number')
  return {where:["PARCEL='" + id + "'"], outFields:[fields.join(',')], returnGeometry:['true'], outSR:['4326'], f:['json']}
}
function parcel(data) {
  if (data.error || data.exceededTransferLimit || !Array.isArray(data.features) || !data.features.length ||
      data.geometryType !== 'esriGeometryPolygon' || data.spatialReference?.wkid !== 4326)
    throw Error('Missing or incomplete parcel response')
  if (!Array.isArray(data.fields) || data.fields.length !== fields.length ||
      data.fields.some(field => !fields.includes(field?.name)) ||
      Object.keys(data.fieldAliases || {}).some(key => !fields.includes(key)))
    throw Error('Unexpected parcel fields')
  const a = data.features[0].attributes, ids = new Set()
  // Condo interests can span separate mapped footprints, e.g. dwelling and garage.
  // All non-geometric attributes must establish exactly one parcel assessment.
  for (const {attributes:b} of data.features) {
    if (!b || Object.keys(b).length !== fields.length || !fields.every(key => Object.hasOwn(b, key)))
      throw Error('Unexpected parcel fields')
    if (!Number.isSafeInteger(b.OBJECTID) || ids.has(b.OBJECTID) ||
        fields.some(k => k !== 'OBJECTID' && a[k] !== b[k]))
      throw Error('Conflicting parcel features')
    ids.add(b.OBJECTID)
  }
  const parts = [a.PROPADDNUM,a.PROPPREDIR,a.PROPSTNM,a.PROPSTTYPE,a.PROPPOST,a.PROPUNIT,a.PROPUNUM].map(clean)
  const place = /^([A-Z '-]+),\s*ID (\d{5}(?:-\d{4})?)$/.exec(clean(a.CITY_STATE))
  if (!place || parts.filter(Boolean).join(' ') !== clean(a.ADDRESS) || Boolean(parts[5]) !== Boolean(parts[6]) ||
      (parts[5] && !/^(?:APT|UNIT|STE|SUITE|#|SPC|BLDG)$/.test(parts[5])))
    throw Error('Missing or conflicting parcel address or unit')
  const site = address(...parts.slice(0,5), parts[6], place[1], place[2])
  return {a, site}
}
function assessment(a) {
  if (!Number.isInteger(a.PROPYEAR) || a.PROPYEAR < 1900 || a.PROPYEAR > new Date().getUTCFullYear() + 1 ||
      !Number.isSafeInteger(a.TOTALVALUE) || a.TOTALVALUE < 0 ||
      (a.HOMEEXEMPT != null && (!Number.isSafeInteger(a.HOMEEXEMPT) || Math.abs(a.HOMEEXEMPT) > a.TOTALVALUE)))
    throw Error('Invalid parcel assessment')
  return {tax_year:a.PROPYEAR, property_assessed_value_amount:a.TOTALVALUE, property_building_amount:null,
    monthly_tax_amount:null, period_start_date:null, period_end_date:null}
}

async function acquireParcel({input, params, tools}) {
  if (!input || Array.isArray(input) || Object.keys(input).length !== 1 ||
      !Object.hasOwn(input, 'parcel_id') || Object.keys(params || {}).length)
    throw Error('Only parcel_id is accepted')
  const response = await tools.http.request({url:endpoint, method:'GET', multiValueQueryString:query(input.parcel_id)})
  if (response.status !== 200) throw Error('Ada parcel HTTP ' + response.status)
  const {a} = parcel(response.json())
  if (a.PARCEL !== input.parcel_id) throw Error('Unexpected parcel identifier')
  assessment(a)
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
