// NJ Office of Information Technology, Office of GIS (NJOGIS). Not for survey use.
const layer =
  'https://services2.arcgis.com/XVOqAjTOJ5P6ngMu/arcgis/rest/services/Parcels_Composite_NJ_WM/FeatureServer/0'
const fields = [
  'PAMS_PIN',
  'GIS_PIN',
  'PIN_NODUP',
  'PCL_MUN',
  'CD_CODE',
  'PCLBLOCK',
  'PCLLOT',
  'PCLQCODE',
  'COUNTY',
  'MUN_NAME',
  'PROP_LOC',
  'PROP_CLASS',
  'YR_CONSTR',
  'DWELL',
  'COMM_DWELL',
  'BLDG_DESC',
  'LAND_DESC',
  'CALC_ACRE',
  'LAST_YR_TX',
  'DEED_BOOK',
  'DEED_PAGE',
  'DEED_DATE',
]
const pin =
  /^08(?:0[1-9]|1\d|2[0-4])_[A-Z0-9][A-Z0-9.-]{0,9}_[A-Z0-9][A-Z0-9.-]{0,9}(?:_[A-Z0-9-]{1,11})?$/
const query = (id) => ({
  method: 'GET',
  url: layer + '/query',
  multiValueQueryString: {
    where: ["COUNTY='GLOUCESTER' AND PAMS_PIN='" + id + "'"],
    outFields: [fields.join(',')],
    returnGeometry: ['true'],
    returnCentroid: ['true'],
    outSR: ['4326'],
    f: ['json'],
  },
})
const metadata = { method: 'GET', url: layer + '/metadata' }
function matchingParcel(data, id) {
  if (
    data?.error ||
    data?.exceededTransferLimit ||
    !Array.isArray(data?.features) ||
    data.features.length !== 1 ||
    data.spatialReference?.wkid !== 4326
  )
    return false
  const [district, block, lot, qual = ''] = id.split('_')
  const a = data.features[0]?.attributes
  return (
    a?.COUNTY === 'GLOUCESTER' &&
    a.PAMS_PIN === id &&
    a.GIS_PIN === id &&
    a.PIN_NODUP === id &&
    a.PCL_MUN === district &&
    a.CD_CODE === district &&
    a.PCLBLOCK === block &&
    a.PCLLOT === lot &&
    (a.PCLQCODE == null || typeof a.PCLQCODE === 'string') &&
    (a.PCLQCODE ?? '').trim() === qual &&
    fields.every((k) => Object.hasOwn(a, k)) &&
    Object.keys(a).every((k) => fields.includes(k))
  )
}
const clean = (s) => (typeof s === 'string' ? s.trim().toUpperCase().replace(/\s+/g, ' ') : '')
const suffixes =
  'Pike Ave Blvd Cir Ct Dr Ext Grv Hl Hwy Ln Loop Park Path Pkwy Pl Rd Rdg Run Sq St Ter Tpke Trl Way Xing Cres Cmn Cv Pt Walk Gln Hts Vw Lndg'.split(
    ' ',
  )
const aliases = {
  LA: 'Ln',
  AVENUE: 'Ave',
  AV: 'Ave',
  BOULEVARD: 'Blvd',
  CIRCLE: 'Cir',
  COURT: 'Ct',
  DRIVE: 'Dr',
  HIGHWAY: 'Hwy',
  LANE: 'Ln',
  PARKWAY: 'Pkwy',
  PLACE: 'Pl',
  ROAD: 'Rd',
  STREET: 'St',
  TERRACE: 'Ter',
  TURNPIKE: 'Tpke',
  TRAIL: 'Trl',
}
const placeholder =
  /\b(?:WITHHELD|NOT PROVIDED|NOT APPLICABLE|NO STREET|UNKNOWN|TBD|NONE|NULL|UNASSIGNED|UNNAMED|UNAVAILABLE|UNLOCATED|NOT ASSIGNED|N A|NA|VACANT|MULTIPLE|VARIOUS|NO NAME|NO ADDRESS|NO SITUS|NOT AVAILABLE|TEST|UNDEFINED|UNK|TBA|UNNUMBERED|REDACTED|MISSING|BLOCK|UNDEVELOPED|X+)\b/
const dirs = {
  N: 'N',
  NE: 'NE',
  E: 'E',
  SE: 'SE',
  S: 'S',
  SW: 'SW',
  W: 'W',
  NW: 'NW',
  NORTH: 'N',
  SOUTH: 'S',
  WEST: 'W',
  EAST: 'E',
}
function address(raw) {
  if (typeof raw !== 'string' || /[\r\n]|\d\.\d/.test(raw)) return null
  const line = clean(raw).replace(/\./g, '')
  if (placeholder.test(line)) return null
  const marker = /,? (?:U-|# ?|(?:UNIT|SUITE|STE|APT) #?)([A-Z0-9]+(?:-[A-Z0-9]+)?)$/
  const unit = marker.exec(line)?.[1] ?? null
  const words = line.replace(marker, '').split(' '),
    number = words.shift()
  if (!/^[1-9]\d{0,5}[A-Z]?$/.test(number) || /^0+$/.test(unit)) return null
  const pre = words.length > 2 && dirs[words[0]] ? dirs[words.shift()] : null
  const post = words.length > 2 && dirs[words.at(-1)] ? dirs[words.pop()] : null
  const type = words.pop()
  const suffix = Object.hasOwn(aliases, type)
    ? aliases[type]
    : suffixes.find((s) => s.toUpperCase() === type)
  const name = words.join(' ')
  if (
    !suffix ||
    !/[A-Z]/.test(name) ||
    !/^[A-Z0-9][A-Z0-9 '.-]*$/.test(name) ||
    /\b(?:UNIT|APT|LOT|STE|SUITE|BLDG|BOX|PO|TRLR|N|S|E|W|NE|NW|SE|SW)\b/.test(name)
  )
    return null
  return {
    street_number: number,
    street_name: name,
    street_suffix_type: suffix,
    street_pre_directional_text: pre,
    street_post_directional_text: post,
    unit_identifier: unit,
    route_number: null,
    city_name: null,
    postal_code: null,
    plus_four_postal_code: null,
    county_name: 'Gloucester',
    state_code: 'NJ',
    country_code: 'US',
  }
}
function matches(actual, expected, sourceUrl) {
  if (
    !actual ||
    actual.method !== 'GET' ||
    actual.url !== expected.url ||
    Object.keys(actual).length !== 3
  )
    return false
  const q = actual.multiValueQueryString,
    v = expected.multiValueQueryString
  if (
    !q ||
    Object.keys(q).length !== Object.keys(v).length ||
    !Object.keys(v).every((k) => Array.isArray(q[k]) && q[k].length === 1 && q[k][0] === v[k][0])
  )
    return false
  const encoded = Object.entries(q)
    .map(
      ([k, [value]]) =>
        k +
        '=' +
        encodeURIComponent(value)
          .replace(/[!~'()]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase())
          .replace(/%20/g, '+'),
    )
    .join('&')
  return sourceUrl === expected.url + '?' + encoded
}
// The extraction follows the tax year. Neither the parcel geometry update
// nor the current service publication date establishes a tax year.
function taxYear(xml) {
  const periods = [
    ...xml.matchAll(/<dataExt>\s*<exDesc>mod-iv ground condition<\/exDesc>([\s\S]*?)<\/dataExt>/gi),
  ]
  if (
    periods.length !== 1 ||
    !xml.includes(
      '<resTitle>Parcels and MOD-IV Composite of New Jersey, Web Mercator (3857)</resTitle>',
    )
  )
    return null
  const interval = periods[0][1].match(
    /<tmBegin>(20\d\d)-01-01T00:00:00<\/tmBegin>\s*<tmEnd>\1-12-31T00:00:00<\/tmEnd>/,
  )
  const join = [
    ...xml.matchAll(
      /join to the MOD-IV data for the (20\d\d) tax year\.[^<]*<\/stepDesc>\s*<stepDateTm>(20\d\d)-/g,
    ),
  ].at(-1)
  if (
    !interval ||
    !join ||
    join[1] !== interval[1] ||
    +join[2] !== +interval[1] + 1 ||
    !xml.includes(
      '<attrdef>LAST YEAR TAX: Net amount of tax for the year prior to the publication year',
    )
  )
    return null
  return Number(interval[1])
}

export async function handler({
  input,
  map,
  readCapture,
  writeJson,
  writeRelationship,
  block,
  reject,
  skip,
  retry,
}) {
  const archive = input.captures
  const caps = archive?.captures
  if (!Array.isArray(caps)) return block('UNSUPPORTED_CAPTURE_FORMAT')
  if (caps.length !== 2 || caps[0]?.name !== 'parcel' || caps[1]?.name !== 'roll')
    return reject('INVALID_CAPTURE_SET')
  const req = caps[0].request,
    roll = caps[1].request
  const where = req?.multiValueQueryString?.where?.[0]
  const id =
    typeof where === 'string' && /^COUNTY='GLOUCESTER' AND PAMS_PIN='([^']+)'$/.exec(where)?.[1]
  if (
    !id ||
    !pin.test(id) ||
    !matches(req, query(id), archive.sourceUrl) ||
    roll?.method !== metadata.method ||
    roll.url !== metadata.url ||
    Object.keys(roll).length !== 2 ||
    [archive.request_identifier, input.parcel?.parcel_identifier].some((v) => v != null && v !== id)
  )
    return reject('INVALID_MODIV_REQUEST')
  if (!input.capture_documents?.parcel || !input.capture_documents?.roll)
    return block('EMBED_CAPTURES_REQUIRED')
  let data, xml
  try {
    data = JSON.parse(await readCapture('parcel'))
    xml = await readCapture('roll')
  } catch {
    return reject('UNREADABLE_CAPTURE')
  }
  if ([429, 502, 503, 504].includes(data?.error?.code)) return retry('TEMPORARY_NJOGIS_FAILURE')
  if (!matchingParcel(data, id)) return reject('INVALID_PARCEL_JOIN')
  const year = taxYear(xml)
  if (!year) return reject('UNVERIFIED_MODIV_YEAR')
  const { attributes: a, centroid } = data.features[0]
  const site = address(a.PROP_LOC)
  const muni = clean(a.MUN_NAME)
  if (!site || !/^[A-Z][A-Z .'-]+$/.test(muni) || placeholder.test(muni))
    return reject('INVALID_SITUS')
  site.municipality_name = muni
  if (/^C/.test(clean(a.PCLQCODE)) && !site.unit_identifier) return reject('AMBIGUOUS_UNIT')
  if (
    !Number.isFinite(centroid?.x) ||
    !Number.isFinite(centroid?.y) ||
    centroid.x < -75.6 ||
    centroid.x > -74.7 ||
    centroid.y < 39.4 ||
    centroid.y > 40
  )
    return reject('INVALID_CENTROID')
  const location = {
    block: a.PCLBLOCK,
    lot: a.PCLLOT,
    township: null,
    section: null,
    range: null,
    longitude: centroid.x,
    latitude: centroid.y,
  }
  const property = {
    parcel_identifier: id,
    property_type: site.unit_identifier && /^C/.test(clean(a.PCLQCODE)) ? 'Unit' : 'LandParcel',
    property_legal_description_text: null,
  }
  // Deed consideration has no parcel allocation. The two-digit deed year
  // is interpreted within the hundred years ending with this MOD-IV roll.
  let sale = null
  if ([a.DEED_DATE, a.DEED_BOOK, a.DEED_PAGE].some((v) => v != null && v !== '')) {
    const date = typeof a.DEED_DATE === 'string' && /^(\d\d)(\d\d)(\d\d)$/.exec(a.DEED_DATE)
    if (
      !date ||
      ![a.DEED_BOOK, a.DEED_PAGE].every(
        (v) => typeof v === 'string' && /^[A-Z0-9]{1,5}$/.test(v) && !/^0+$/.test(v),
      )
    )
      return reject('INCOMPLETE_DEED')
    const y = (+date[1] <= year % 100 ? 2000 : 1900) + Number(date[1])
    const iso = y + '-' + date[2] + '-' + date[3]
    if (
      !Number.isFinite(Date.parse(iso)) ||
      new Date(iso).toISOString().slice(0, 10) !== iso ||
      iso === '1970-01-01'
    )
      return reject('INVALID_DEED_DATE')
    sale = { ownership_transfer_date: iso }
  }
  if (!sale) return skip('NO_REPORTED_TRANSFER')

  function trace(entity, field, key) {
    map('parcel', ['features', 0, 'attributes', key], { entity, field })
  }
  trace('property', 'parcel_identifier', 'PAMS_PIN')
  trace('location', 'block', 'PCLBLOCK')
  trace('location', 'lot', 'PCLLOT')
  for (const [axis, field] of [
    ['x', 'longitude'],
    ['y', 'latitude'],
  ])
    map('parcel', ['features', 0, 'centroid', axis], { entity: 'location', field })
  trace('normalized_address', 'municipality_name', 'MUN_NAME')
  trace('normalized_address', 'county_name', 'COUNTY')
  for (const field of Object.keys(site))
    if (site[field] && (field.startsWith('street_') || field === 'unit_identifier'))
      trace('normalized_address', field, 'PROP_LOC')
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + from + '_to_' + to })
  async function emit(type, value, withRoll = false, key = type) {
    await writeJson(key, value)
    await link(type + '_has_source_http_request', key, 'source_http_request_parcel')
    if (withRoll) await link(type + '_has_source_http_request', key, 'source_http_request_roll')
    if (!['property', 'deed', 'geometry'].includes(type))
      await link(
        'property_has_' + (type === 'normalized_address' ? 'address' : type),
        'property',
        key,
      )
  }
  for (const cap of caps) {
    const name = 'source_http_request_' + cap.name
    await writeJson(name, cap.request)
    await link('source_http_request_has_source_document', name, input.capture_documents[cap.name])
  }
  await emit('property', property)
  await emit('location', location)
  await emit('normalized_address', site)
  await emit('file', { name: 'Gloucester NJOGIS parcel ' + id, original_url: archive.sourceUrl })

  if (sale) {
    trace('sales_history', 'ownership_transfer_date', 'DEED_DATE')
    await emit('sales_history', sale, true)
    await link('sales_history_has_file', 'sales_history', 'file')
  }
}
