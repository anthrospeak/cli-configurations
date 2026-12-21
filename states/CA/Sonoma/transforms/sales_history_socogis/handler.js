// County of Sonoma, Clerk Recorder Assessor. Parcels Public, CC BY-SA 3.0 US.
const url =
  'https://socogis.sonomacounty.ca.gov/map/rest/services/CRAPublic/ParcelsPublic/FeatureServer/0/query'
const apn = (id) => typeof id === 'string' && /^(?!000-000-000)\d{3}-\d{3}-\d{3}$/.test(id)
const query = (id) => ({
  where: ["APN='" + id + "'"],
  outFields: ['*'],
  returnGeometry: ['true'], outSR: ['4326'],
  f: ['json'],
})
const clean = (v) =>
  String(v ?? '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, ' ')
const invalid =
  /\b(?:UNKNOWN|NOT ASSIGNED|NO (?:SITUS|ADDRESS|STREET)|UNASSIGNED|UNNAMED|UNAVAILABLE|NONE|NULL|PENDING|VARIOUS|MULTIPLE|N A|NA|TBA|TBD|TEST|BOX|WITHHELD|VACANT|TEMPORARY|REDACTED|PLACEHOLDER|UNDETERMINED|NOT APPLICABLE|UNDEFINED|MISSING|NO NAME|NOT PROVIDED|NOT FOUND|INVALID|UNK|NOT AVAILABLE|X{2,})\b/
const suffixes =
  'St Ave Blvd Ct Dr Ln Pl Rd Hwy Way Cir Aly Ter Trl Pkwy Loop Sq Cv Plz Park Walk Path Grv Rdg Row Run Pass Cmn Pt Ext Xing Vis'.split(
    ' ',
  )
function parcel(data, id) {
  if (
    !apn(id) ||
    data.error ||
    data.exceededTransferLimit ||
    !Array.isArray(data.features) ||
    data.features.length !== 1
  )
    throw invalidSourceRecord;
  const p = data.features[0].attributes
  if (p.APN !== id || p.Asmt !== id.replace(/-/g, '') + '000' || p.AsmtStatus !== 'A' || p.IsRestricted !== 0)
    throw invalidSourceRecord;
  const number = clean(p.SitusStreetNo),
    dir = clean(p.SitusDirection),
    street = clean(p.SitusStreetName),
    suffix = clean(p.SitusStreetType),
    unit = clean(p.SitusUnitNumber)
  const formatted = clean(p.SitusFormatted1),
    locality = /^([A-Z][A-Z '-]+)\*? CA(?: (9\d{4})(?:-(\d{4}))?)?$/.exec(clean(p.SitusFormatted2))
  const expected = [number, dir, street, suffix, unit ? '#' + unit : ''].filter(Boolean).join(' ')
  const type = suffixes.find((t) => t.toUpperCase() === suffix)
  if (
    !Object.hasOwn(p, 'SitusUnitNumber') ||
    !locality ||
    !clean(p.SitusCity) ||
    invalid.test(clean(p.SitusCity)) ||
    invalid.test(locality[1]) ||
    invalid.test(formatted) ||
    !/^[1-9]\d{0,5}[A-Z]?$/.test(number) ||
    /^9{5,}$/.test(number) ||
    !/^[A-Z0-9][A-Z0-9 '.-]*$/.test(street) ||
    !/[A-Z]/.test(street) ||
    /\b(UNIT|APT|BLDG|STE|LOT|SPACE)\b/.test(street) ||
    (dir && !/^(?:[NSEW]|[NS][EW])$/.test(dir)) ||
    (suffix && !type) ||
    formatted !== expected ||
    (unit && (!/^#?[A-Z0-9]+(?:-[A-Z0-9]+)*$/.test(unit) || /^#?0+$/.test(unit)))
  )
    throw invalidSourceRecord;
  const address = {
    street_number: number,
    street_name: street,
    street_suffix_type: type || null,
    street_pre_directional_text: dir || null,
    street_post_directional_text: null,
    route_number: null,
    unit_identifier: unit.replace(/^#/, '') || null,
    city_name: locality[1] === 'UNINCORP COUNTY' ? null : locality[1],
    state_code: 'CA',
    country_code: 'US',
    county_name: 'Sonoma',
    postal_code: locality[2] || null,
    plus_four_postal_code: locality[3] || null,
  }
  return { p, address }
}
function point(longitude, latitude) {
  if (
    !Number.isFinite(longitude) ||
    !Number.isFinite(latitude) ||
    longitude < -124 ||
    longitude > -122 ||
    latitude < 38 ||
    latitude > 39
  )
    throw invalidSourceRecord;
  return { latitude, longitude }
}
function property(p) {
  const use = clean(p.UseCodeDescription)
  const property_type =
    {
      'SINGLE FAMILY DWELLING': 'SingleFamily',
      'RURAL RES/SINGLE RES': 'SingleFamily',
      'RURAL RES SFD W/GRANNY UNIT': 'SingleFamily',
      'RURAL RES/2 OR MORE RES': 'MultipleFamily',
      'TWO SFD ON SINGLE PARCEL': '2Units',
      CONDOMINIUM: 'Condominium',
      DUPLEX: 'Duplex',
      'MOBILE HOME': 'MobileHome',
    }[use] || 'LandParcel'
  const prop = {
    parcel_identifier: p.APN,
    property_legal_description_text: p.AsmtDescription?.trim() || null,
    property_type,
  }
  if (['Residential', 'Agricultural', 'Industrial', 'Commercial', 'Recreational'].includes(p.UseCodeType))
    prop.property_usage_type = p.UseCodeType
  if (use === 'PASTURE') prop.property_usage_type = 'GrazingLand'
  if (p.BuildingIsPrimary === 1) {
    prop.build_status = 'Improved'
    for (const [key, y] of [
      ['property_structure_built_year', p.BuildingPrimaryYearBuilt],
      ['property_effective_built_year', p.BuildingPrimaryEffectiveYear],
    ])
      if (Number.isInteger(y) && y > 1700 && y < 2100) prop[key] = y
    if (
      p.BuildingPrimaryUnitCount > 0 &&
      (!p.BuildingIsSecondary || Number.isInteger(p.BuildingSecondaryUnitCount))
    )
      prop.number_of_units = p.BuildingPrimaryUnitCount + (p.BuildingSecondaryUnitCount || 0)
  }
  return prop
}
async function mapPreparedRecord({ input, readCapture, writeJson, writeRelationship }) {
  const records = input.captures.captures,
    req = records[0]?.request,
    q = req?.multiValueQueryString
  const data = JSON.parse(await readCapture('parcel')),
    id = data.features?.[0]?.attributes?.APN
  const { p, address } = parcel(data, id),
    expected = query(id)
  if (
    records.length !== 1 ||
    records[0].name !== 'parcel' ||
    req?.method !== 'GET' ||
    req.url !== url ||
    !q ||
    Object.keys(q).length !== Object.keys(expected).length ||
    Object.keys(expected).some((k) => JSON.stringify(q[k]) !== JSON.stringify(expected[k])) ||
    (input.parcel_id != null && input.parcel_id !== id)
  )
    throw invalidSourceRecord;
  const link = (type, from, to) =>
    writeRelationship({ type, from, to, name: 'rel_' + type + '_' + from + '_' + to })
  async function emit(type, value, name = type) {
    await writeJson(name, value)
    await link(type + '_has_source_http_request', name, 'source_http_request')
  }
  async function add(type, value, name = type) {
    await emit(type, value, name)
    await link('property_has_' + type, 'property', name)
  }
  await writeJson('source_http_request', req)
  await link('source_http_request_has_source_document', 'source_http_request', input.capture_documents.parcel)
  const prop = property(p)
  await emit('property', prop)
  await emit('normalized_address', address)
  await link('property_has_address', 'property', 'normalized_address')
  const text = prop.property_legal_description_text || ''
  const center = point(p.Long, p.Lat)
  const part = (key) =>
    new RegExp('\\b' + key + ' +([A-Z0-9]+)(?=,? |$)(?!,? (?:AND|&|THRU) )', 'i').exec(text)?.[1] || null
  await add('location', {
    ...center,
    lot: part('(?:LOT|LT)'),
    block: part('(?:BLOCK|BLK)'),
    township: null,
    range: null,
    section: null,
  })
  // CurrentDocDate can reflect a non-sale document. Use only labeled sale rows.
  const sales = []
  for (const prefix of ['Sale', 'SalePrior']) {
    const ms = p[prefix + 'RecordingDate'],
      doc = p[prefix + 'DocNum'],
      price = p[prefix + 'SalesPrice'],
      multi = p[prefix + 'MultiParcel']
    if (ms == null && !doc && !price) continue
    if (
      !Number.isSafeInteger(ms) ||
      ms <= Date.UTC(1900, 0, 1) ||
      ms >= Date.UTC(2100, 0, 1) ||
      (doc != null && (typeof doc !== 'string' || !/^[A-Z0-9-]+$/.test(doc))) ||
      (price != null && (!Number.isSafeInteger(price) || price < 0))
    )
      throw invalidSourceRecord;
    if (
      sales.some((s) => s.ms < ms || (doc && doc === s.doc)) ||
      (doc && p.CurrentDocNum === doc && p.CurrentDocDate != null && p.CurrentDocDate !== ms)
    )
      throw invalidSourceRecord;
    const fact = { ownership_transfer_date: new Date(ms).toISOString().slice(0, 10) }
    if (multi === 0 && price > 0) fact.purchase_price_amount = price
    sales.push({ ms, doc, fact, multi })
  }
  if (!sales.length) throw noPublishedTransfer;
  // Sales History has one primary relationship. Keep both source rows and instrument references.
  for (const [i, { doc, fact, multi }] of sales.entries()) {
    const key = 'sale_' + i
    await emit('sales_history', fact, key)
    if (i === 0) await link('property_has_sales_history', 'property', key)
    const name =
      'Sonoma APN ' +
      id +
      ' ' +
      fact.ownership_transfer_date +
      (doc ? ' instrument ' + doc : '') +
      (multi === 1 ? ' (multi-parcel)' : '')
    const original_url = url + '?where=APN%3D%27' + id + '%27&outFields=%2A&returnGeometry=true&outSR=4326&f=json'
    await add('file', { name, original_url }, 'reference_' + i)
    if (i === 0) await link('sales_history_has_file', key, 'reference_' + i)
  }
}

const invalidSourceRecord = Symbol("invalidSourceRecord")
const noPublishedTransfer = Symbol("noPublishedTransfer")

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
    if (error === noPublishedTransfer) return context.skip('NO_QUALIFYING_SALE')
    if (error === invalidSourceRecord) return context.reject('INVALID_SOURCE_EVIDENCE')
    throw error
  }
  for (const [method, args] of pending) await context[method](...args)
}
